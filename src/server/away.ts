import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scryptSync } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip, gunzipSync, gzipSync } from 'node:zlib';

// Copies that live somewhere else: any storage that speaks the S3 protocol. Files never change, so each
// is sent once. The database is sent whole every day. With a passphrase, everything is locked before it leaves.

export interface Away { on: boolean; endpoint: string; region: string; bucket: string; folder: string; keyId: string; secret: string; phrase: string; keep: number }
export const NO_AWAY: Away = { on: false, endpoint: '', region: 'us-east-1', bucket: '', folder: 'wikeep', keyId: '', secret: '', phrase: '', keep: 30 };
export class AwayError extends Error {}

/** Settings from the environment win, so a server can be set up without clicking, and a lost one can fetch its copy. */
export function awayFromEnv(env: NodeJS.ProcessEnv): Away | null {
  if (!env.WIKEEP_S3_BUCKET) return null;
  return {
    on: true, endpoint: (env.WIKEEP_S3_ENDPOINT ?? `https://s3.${env.WIKEEP_S3_REGION ?? 'us-east-1'}.amazonaws.com`).replace(/\/+$/, ''), region: env.WIKEEP_S3_REGION ?? 'us-east-1', bucket: env.WIKEEP_S3_BUCKET,
    folder: (env.WIKEEP_S3_FOLDER ?? 'wikeep').replace(/^\/+|\/+$/g, ''), keyId: env.WIKEEP_S3_KEY ?? '', secret: env.WIKEEP_S3_SECRET ?? '', phrase: env.WIKEEP_S3_PASSPHRASE ?? '', keep: Math.max(1, Number(env.WIKEEP_S3_KEEP) || 30),
  };
}

// ---------- the S3 protocol, as much of it as copies need ----------

const PART = 16 * 1024 * 1024;
const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const hex = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
const mac = (key: string | Uint8Array, data: string) => createHmac('sha256', key).update(data).digest();
const xml = (text: string, tag: string) => [...text.matchAll(new RegExp(`<${tag}>([^<]*)</${tag}>`, 'g'))].map((m) => m[1]!.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&'));

/** Signs a request the way Amazon describes as "Signature Version 4". */
export function sign(a: Pick<Away, 'region' | 'keyId' | 'secret'>, method: string, url: URL, bodyHash: string, now = new Date()): Record<string, string> {
  const time = now.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const day = time.slice(0, 8);
  const query = [...url.searchParams].map(([k, v]) => `${enc(k)}=${enc(v)}`).sort().join('&');
  const path = url.pathname.split('/').map((p) => enc(decodeURIComponent(p))).join('/');
  const headers = 'host;x-amz-content-sha256;x-amz-date';
  const request = [method, path, query, `host:${url.host}`, `x-amz-content-sha256:${bodyHash}`, `x-amz-date:${time}`, '', headers, bodyHash].join('\n');
  const scope = `${day}/${a.region}/s3/aws4_request`;
  const key = mac(mac(mac(mac(`AWS4${a.secret}`, day), a.region), 's3'), 'aws4_request');
  const signature = createHmac('sha256', key).update(['AWS4-HMAC-SHA256', time, scope, hex(request)].join('\n')).digest('hex');
  return { 'x-amz-date': time, 'x-amz-content-sha256': bodyHash, authorization: `AWS4-HMAC-SHA256 Credential=${a.keyId}/${scope}, SignedHeaders=${headers}, Signature=${signature}` };
}

export class Bucket {
  /** How long to wait before the first new try. The tests make it shorter. */
  static patience = 500;
  constructor(private a: Away) {}

  private async ask(method: string, key: string, query: Record<string, string> = {}, body?: Uint8Array): Promise<Response> {
    const url = new URL(`${this.a.endpoint}/${enc(this.a.bucket)}${key ? `/${key.split('/').map(enc).join('/')}` : ''}`);
    // Written by hand, because URLSearchParams writes a space as a plus sign, which is not what gets signed.
    url.search = Object.entries(query).map(([k, v]) => `${enc(k)}=${enc(v)}`).join('&');
    const bodyHash = hex(body ?? '');
    for (let tries = 0; ; tries++) {
      let trouble: string;
      try {
        const r = await fetch(url, { method, headers: { ...sign(this.a, method, url, bodyHash), 'user-agent': 'wikeep' }, ...(body ? { body: body as BodyInit } : {}), signal: AbortSignal.timeout(600_000), redirect: 'manual' });
        if (r.ok || r.status === 404) return r;
        const text = await r.text().catch(() => '');
        const [code, message] = [xml(text, 'Code')[0], xml(text, 'Message')[0]];
        trouble = `${r.status}${code ? ` ${code}` : ''}${message ? `: ${message}` : ''}`;
        if (r.status < 500 && r.status !== 429) throw new AwayError(`The storage refused that. ${trouble}`);
      } catch (e) {
        if (e instanceof AwayError) throw e;
        trouble = String((e as any).cause?.code ?? (e as Error).message);
      }
      if (tries >= 4) throw new AwayError(`The storage at ${url.host} does not answer. ${trouble}`);
      await new Promise((r) => setTimeout(r, Bucket.patience * 3 ** tries));
    }
  }
  private async need(r: Response, what: string) { if (r.status === 404) { const code = xml(await r.text(), 'Code')[0]; throw new AwayError(code === 'NoSuchBucket' ? `There is no bucket called ${this.a.bucket}.` : `${what} is not there.`); } return r; }

  async put(key: string, body: Uint8Array) { await this.need(await this.ask('PUT', key, {}, body), 'The bucket'); }
  /** Sends something of any length, a part at a time. */
  async send(key: string, from: AsyncIterable<Uint8Array>) {
    const parts: string[] = [];
    let id = '';
    let have: Uint8Array[] = [];
    let size = 0;
    const next = async (last: boolean) => {
      const body = Buffer.concat(have);
      have = []; size = 0;
      if (last && !id) return this.put(key, body);
      if (!id) id = xml(await (await this.need(await this.ask('POST', key, { uploads: '' }), 'The bucket')).text(), 'UploadId')[0] ?? '';
      if (!id) throw new AwayError('The storage did not start the upload.');
      if (body.length || !parts.length) parts.push((await this.need(await this.ask('PUT', key, { partNumber: String(parts.length + 1), uploadId: id }, body), 'The upload')).headers.get('etag') ?? '');
    };
    try {
      for await (const c of from) { have.push(c); size += c.length; if (size >= PART) await next(false); }
      await next(true);
      if (!id) return;
      const list = `<CompleteMultipartUpload>${parts.map((e, i) => `<Part><PartNumber>${i + 1}</PartNumber><ETag>${e.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</ETag></Part>`).join('')}</CompleteMultipartUpload>`;
      const text = await (await this.need(await this.ask('POST', key, { uploadId: id }, Buffer.from(list)), 'The upload')).text();
      // This one can say "200 OK" first and fail afterwards.
      if (/<Error>/.test(text)) throw new AwayError(`The storage could not put the upload together. ${xml(text, 'Message')[0] ?? ''}`);
    } catch (e) {
      if (id) await this.ask('DELETE', key, { uploadId: id }).catch(() => {});
      throw e;
    }
  }
  async get(key: string): Promise<Response> { return this.need(await this.ask('GET', key), key); }
  async read(key: string): Promise<Buffer> { return Buffer.from(await (await this.get(key)).arrayBuffer()); }
  async has(key: string): Promise<boolean> { const r = await this.ask('GET', key); await r.body?.cancel(); return r.status !== 404; }
  async list(prefix: string): Promise<string[]> {
    const keys: string[] = [];
    for (let token = ''; ;) {
      const text = await (await this.need(await this.ask('GET', '', { 'list-type': '2', prefix, ...(token ? { 'continuation-token': token } : {}) }), 'The bucket')).text();
      keys.push(...xml(text, 'Key'));
      token = xml(text, 'IsTruncated')[0] === 'true' ? xml(text, 'NextContinuationToken')[0] ?? '' : '';
      if (!token) return keys;
    }
  }
  async remove(key: string) { await this.ask('DELETE', key); }
}

// ---------- locking with a passphrase ----------

interface Lock { salt: string; check: string }
const CHUNK = 1024 * 1024;
const MAGIC = Buffer.from('WKC1');
export function makeKey(phrase: string, salt = randomBytes(16)): { key: Buffer; lock: Lock } {
  const key = scryptSync(phrase, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return { key, lock: { salt: salt.toString('hex'), check: createHmac('sha256', key).update('wikeep copies').digest('hex').slice(0, 16) } };
}
const nonce = (start: Buffer, n: number) => { const b = Buffer.alloc(12); start.copy(b); b.writeUInt32BE(n, 8); return b; };
/** Each piece is sealed with its number and whether it is the last, so pieces cannot be swapped, changed or cut off unnoticed. */
export async function* locked(from: AsyncIterable<Uint8Array>, key: Buffer): AsyncGenerator<Buffer> {
  const start = randomBytes(8);
  yield Buffer.concat([MAGIC, start]);
  let n = 0;
  let wait = Buffer.alloc(0);
  const seal = (piece: Buffer, last: boolean) => { const c = createCipheriv('aes-256-gcm', key, nonce(start, n++)); c.setAAD(Buffer.from([last ? 1 : 0])); return Buffer.concat([c.update(piece), c.final(), c.getAuthTag()]); };
  for await (const c of from) {
    wait = Buffer.concat([wait, c]);
    while (wait.length > CHUNK) { yield seal(wait.subarray(0, CHUNK), false); wait = wait.subarray(CHUNK); }
  }
  yield seal(wait, true);
}
export async function* unlocked(from: AsyncIterable<Uint8Array>, key: Buffer): AsyncGenerator<Buffer> {
  let start: Buffer | null = null;
  let n = 0;
  let wait = Buffer.alloc(0);
  const open = (piece: Buffer, last: boolean) => {
    const d = createDecipheriv('aes-256-gcm', key, nonce(start!, n++));
    d.setAAD(Buffer.from([last ? 1 : 0]));
    d.setAuthTag(piece.subarray(-16));
    try { return Buffer.concat([d.update(piece.subarray(0, -16)), d.final()]); } catch { throw new AwayError('Part of the copy is damaged, or the passphrase is wrong.'); }
  };
  for await (const c of from) {
    wait = Buffer.concat([wait, c]);
    if (!start) { if (wait.length < 12) continue; if (!wait.subarray(0, 4).equals(MAGIC)) throw new AwayError('This does not look like a copy made by Wikeep.'); start = wait.subarray(4, 12); wait = wait.subarray(12); }
    while (wait.length > CHUNK + 16) { yield open(wait.subarray(0, CHUNK + 16), false); wait = wait.subarray(CHUNK + 16); }
  }
  if (!start || wait.length < 16) throw new AwayError('Part of the copy is missing.');
  yield open(wait, true);
}

// ---------- copies ----------

interface About { made: string; pages: number; files: number; bytes: number; fileBytes: number; store: string; lock: Lock | null; plugins: string[] }
const DAY = /^\d{4}-\d\d-\d\d$/;
async function* once(b: Buffer) { yield b; }
const gather = async (from: AsyncIterable<Uint8Array>) => { const all: Uint8Array[] = []; for await (const c of from) all.push(c); return Buffer.concat(all); };
async function together<T>(items: T[], run: (item: T) => Promise<void>, at = 6) { const queue = items.values(); await Promise.all(Array.from({ length: Math.min(at, items.length) }, async () => { for (const i of queue) await run(i); })); }
const under = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => relative(dir, join(f.parentPath, f.name)).split(sep).join('/')) : []);

export class Faraway {
  private bucket: Bucket;
  private root: string;
  constructor(private a: Away) { this.bucket = new Bucket(a); this.root = a.folder ? `${a.folder}/` : ''; }

  /** Checks that things can be written, listed, read and removed. `wiki` is the id of this wiki, so that two never mix their copies. */
  async test(wiki: string) {
    const key = `${this.root}test-${randomBytes(4).toString('hex')}`;
    const word = randomBytes(8);
    await this.bucket.put(key, word);
    if (!(await this.bucket.list(key)).includes(key) || !(await this.bucket.read(key)).equals(word)) throw new AwayError('What was written did not come back the same.');
    await this.bucket.remove(key);
    await this.mine(wiki);
  }
  private async mine(wiki: string) {
    const key = `${this.root}wiki.json`;
    if (!(await this.bucket.has(key))) { await this.bucket.put(key, Buffer.from(JSON.stringify({ wiki }))); return; }
    if (JSON.parse((await this.bucket.read(key)).toString()).wiki !== wiki) throw new AwayError(`The folder “${this.a.folder}” holds the copies of another wiki. Choose another folder.`);
  }

  async copies(): Promise<(About & { name: string })[]> {
    const names = [...new Set((await this.bucket.list(this.root)).filter((k) => k.endsWith('/about.json')).map((k) => k.slice(this.root.length).split('/')[0]!))].filter((n) => DAY.test(n)).sort().reverse();
    return Promise.all(names.map(async (name) => ({ name, ...JSON.parse((await this.bucket.read(`${this.root}${name}/about.json`)).toString()) })));
  }

  /** Sends a finished copy from the disk. What says that it is complete goes last. */
  async send(dir: string, name: string, wiki: string, say: (text: string) => void = () => {}) {
    await this.mine(wiki);
    const before = await this.copies();
    // The same passphrase keeps its key, so files that are there already stay readable.
    let key: Buffer | null = null;
    let lock: Lock | null = null;
    if (this.a.phrase) {
      for (const c of before) if (c.lock && !key) { const k = makeKey(this.a.phrase, Buffer.from(c.lock.salt, 'hex')); if (k.lock.check === c.lock.check) ({ key, lock } = k); }
      if (!key) ({ key, lock } = makeKey(this.a.phrase));
    }
    const store = lock ? `files-${lock.check}` : 'files';
    const shut = (from: AsyncIterable<Uint8Array>) => (key ? locked(from, key) : from);
    const files = readdirSync(join(dir, 'files'));
    const there = new Set((await this.bucket.list(`${this.root}${store}/`)).map((k) => k.slice(k.lastIndexOf('/') + 1)));
    const missing = files.filter((f) => !there.has(f));
    let sent = 0;
    await together(missing, async (f) => { await this.bucket.send(`${this.root}${store}/${f}`, shut(createReadStream(join(dir, 'files', f)))); if (++sent % 500 === 0) say(`${sent} of ${missing.length} new files sent`); });
    const day = `${this.root}${name}/`;
    // Today's copy may be there already. It counts as unfinished until the new one is complete.
    await this.bucket.remove(`${day}about.json`);
    const packed = createGzip({ level: 6 });
    const reading = pipeline(createReadStream(join(dir, 'wiki.db')), packed);
    await Promise.all([reading, this.bucket.send(`${day}wiki.db.gz`, shut(packed))]);
    await this.bucket.send(`${day}files.json.gz`, shut(once(gzipSync(JSON.stringify(files)))));
    const plugins = under(join(dir, 'plugins'));
    await together(plugins, (p) => this.bucket.send(`${day}plugins/${p}`, shut(createReadStream(join(dir, 'plugins', p)))));
    const about: About = { ...JSON.parse(readFileSync(join(dir, 'about.json'), 'utf8')), store, lock, plugins };
    await this.bucket.put(`${day}about.json`, Buffer.from(JSON.stringify(about)));
    await this.tidy(key, name);
    return { files: missing.length, all: files.length };
  }

  /** Removes copies that are older than wanted, and files that no copy needs any more. */
  private async tidy(key: Buffer | null, today: string) {
    const all = await this.copies();
    // What is left of an upload that was cut off on an earlier day.
    const whole = new Set([today, ...all.map((c) => c.name)]);
    for (const k of await this.bucket.list(this.root)) { const day = k.slice(this.root.length).split('/')[0]!; if (DAY.test(day) && !whole.has(day)) await this.bucket.remove(k); }
    const [keep, old] = [all.slice(0, this.a.keep), all.slice(this.a.keep)];
    for (const c of old) {
      // First the note that calls it complete, so that nobody finds half a copy.
      await this.bucket.remove(`${this.root}${c.name}/about.json`);
      await together(await this.bucket.list(`${this.root}${c.name}/`), (k) => this.bucket.remove(k));
    }
    if (!old.length) return;
    const stores = new Map<string, Set<string>>();
    for (const c of keep) {
      const needed = stores.get(c.store) ?? stores.set(c.store, new Set()).get(c.store)!;
      const mine = c.lock ? key && this.a.phrase && makeKey(this.a.phrase, Buffer.from(c.lock.salt, 'hex')) : null;
      // A list that cannot be read means that nothing from that store may be thrown away.
      if (c.lock && (!mine || mine.lock.check !== c.lock.check)) { needed.add('*'); continue; }
      const raw = await this.bucket.read(`${this.root}${c.name}/files.json.gz`);
      for (const f of JSON.parse(gunzipSync(mine ? await gather(unlocked(once(raw), mine.key)) : raw).toString()) as string[]) needed.add(f);
    }
    for (const k of await this.bucket.list(`${this.root}files`)) {
      const [store, file] = k.slice(this.root.length).split('/') as [string, string?];
      const needed = stores.get(store);
      if (file && !needed?.has('*') && !needed?.has(file)) await this.bucket.remove(k);
    }
  }

  /** Brings a copy back to this computer, ready for "wikeep restore". */
  async fetch(dir: string, name = '', say: (text: string) => void = () => {}) {
    const all = await this.copies();
    const c = name ? all.find((x) => x.name === name) : all[0];
    if (!c) throw new AwayError(name ? `There is no copy from ${name}. There are: ${all.map((x) => x.name).join(', ') || 'none'}.` : 'There is no copy there yet.');
    let key: Buffer | null = null;
    if (c.lock) {
      if (!this.a.phrase) throw new AwayError('This copy is locked. Set WIKEEP_S3_PASSPHRASE to its passphrase.');
      const k = makeKey(this.a.phrase, Buffer.from(c.lock.salt, 'hex'));
      if (k.lock.check !== c.lock.check) throw new AwayError('That is not the passphrase this copy was locked with.');
      key = k.key;
    }
    const open = async (k: string) => { const from = Readable.fromWeb((await this.bucket.get(k)).body as any); return key ? unlocked(from, key) : from; };
    const save = async (k: string, to: string, packed = false) => { mkdirSync(dirname(to), { recursive: true }); const from = await open(k); if (packed) await pipeline(from, createGunzip(), createWriteStream(to)); else await pipeline(from, createWriteStream(to)); };
    mkdirSync(join(dir, 'files'), { recursive: true });
    const files = JSON.parse(gunzipSync(await gather(await open(`${this.root}${c.name}/files.json.gz`))).toString()) as string[];
    let got = 0;
    // Files that are here already, from a try that was cut off, are not fetched twice.
    await together(files.filter((f) => /^[\w.-]+$/.test(f) && !/^\.+$/.test(f)), async (f) => {
      const to = join(dir, 'files', f);
      if (!existsSync(to)) { await save(`${this.root}${c.store}/${f}`, `${to}.part`); renameSync(`${to}.part`, to); }
      if (++got % 500 === 0) say(`${got} of ${files.length} files`);
    });
    for (const p of c.plugins) if (!p.split('/').includes('..')) await save(`${this.root}${c.name}/plugins/${p}`, join(dir, 'plugins', p));
    rmSync(join(dir, 'wiki.db'), { force: true });
    await save(`${this.root}${c.name}/wiki.db.gz`, join(dir, 'wiki.db'), true);
    writeFileSync(join(dir, 'about.json'), `${JSON.stringify({ made: c.made, pages: c.pages, files: c.files, bytes: statSync(join(dir, 'wiki.db')).size, fileBytes: c.fileBytes }, null, 2)}\n`);
    return c;
  }
}
