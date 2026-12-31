import aws4 from 'aws4';
import { createHash } from 'node:crypto';
import { type Server, createServer } from 'node:http';

/** A small storage server that speaks S3. It checks every signature with a library other people wrote, so our own way of signing is not judged by itself. */
export class Storage {
  things = new Map<string, Buffer>();
  asked: string[] = [];
  /** Answers with this error a number of times, to see what happens then. */
  broken: { status: number; times: number; on?: RegExp } | null = null;
  private uploads = new Map<string, Map<number, Buffer>>();
  private server!: Server;
  endpoint = '';
  readonly keyId = 'AKIDEXAMPLE';
  readonly secret = 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY';

  async start() {
    this.server = createServer((req, res) => {
      const got: Buffer[] = [];
      req.on('data', (d) => got.push(d));
      req.on('end', () => { try { this.answer(req.method!, req.url!, req.headers as any, Buffer.concat(got), (status, body = '', headers = {}) => res.writeHead(status, headers).end(body)); } catch (e) { res.writeHead(500).end(String(e)); } });
    });
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    this.endpoint = `http://127.0.0.1:${(this.server.address() as any).port}`;
    return this;
  }
  stop() { this.server.closeAllConnections(); return new Promise((r) => this.server.close(r)); }

  private answer(method: string, path: string, headers: Record<string, string>, body: Buffer, say: (status: number, body?: string | Buffer, headers?: Record<string, string>) => void) {
    const no = (status: number, code: string) => say(status, `<?xml version="1.0"?><Error><Code>${code}</Code><Message>About ${code}</Message></Error>`);
    this.asked.push(`${method} ${path}`);
    if (this.broken && this.broken.times > 0 && (!this.broken.on || this.broken.on.test(`${method} ${path}`))) { this.broken.times--; return no(this.broken.status, 'SlowDown'); }
    if (createHash('sha256').update(body).digest('hex') !== headers['x-amz-content-sha256']) return no(400, 'XAmzContentSHA256Mismatch');
    const wanted = aws4.sign({ service: 's3', region: 'eu-test-1', method, host: headers['host'], path, headers: { 'X-Amz-Date': headers['x-amz-date']!, 'X-Amz-Content-Sha256': headers['x-amz-content-sha256']! } }, { accessKeyId: this.keyId, secretAccessKey: this.secret }).headers!['Authorization'];
    if (headers['authorization'] !== wanted) return no(403, 'SignatureDoesNotMatch');
    const url = new URL(path, 'http://x');
    const [, bucket, ...rest] = url.pathname.split('/').map(decodeURIComponent);
    if (bucket !== 'copies') return no(404, 'NoSuchBucket');
    const key = rest.join('/');
    const q = url.searchParams;
    const x = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
    if (method === 'GET' && !key) {
      // Three at a time, so that long lists come in pieces.
      const all = [...this.things.keys()].filter((k) => k.startsWith(q.get('prefix') ?? '')).sort();
      const from = Number(q.get('continuation-token') ?? 0);
      const more = from + 3 < all.length;
      return say(200, `<?xml version="1.0"?><ListBucketResult><IsTruncated>${more}</IsTruncated>${all.slice(from, from + 3).map((k) => `<Contents><Key>${x(k)}</Key><Size>${this.things.get(k)!.length}</Size></Contents>`).join('')}${more ? `<NextContinuationToken>${from + 3}</NextContinuationToken>` : ''}</ListBucketResult>`);
    }
    if (method === 'POST' && q.has('uploads')) { const id = `up/${this.uploads.size}+=`; this.uploads.set(id, new Map()); return say(200, `<InitiateMultipartUploadResult><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`); }
    if (q.has('uploadId')) {
      const parts = this.uploads.get(q.get('uploadId')!);
      if (!parts) return no(404, 'NoSuchUpload');
      if (method === 'DELETE') { this.uploads.delete(q.get('uploadId')!); return say(204); }
      if (method === 'PUT') { parts.set(Number(q.get('partNumber')), body); return say(200, '', { etag: `"${createHash('md5').update(body).digest('hex')}"` }); }
      const said = [...body.toString().matchAll(/<PartNumber>(\d+)<\/PartNumber><ETag>([^<]+)<\/ETag>/g)];
      if (said.length !== parts.size || said.some(([, n, e]) => e !== `"${createHash('md5').update(parts.get(Number(n))!).digest('hex')}"`)) return say(200, '<Error><Code>InvalidPart</Code><Message>About InvalidPart</Message></Error>');
      if ([...parts.values()].slice(0, -1).some((p) => p.length < 5 * 1024 * 1024)) return no(400, 'EntityTooSmall');
      this.things.set(key, Buffer.concat([...parts].sort(([a], [b]) => a - b).map(([, p]) => p)));
      this.uploads.delete(q.get('uploadId')!);
      return say(200, '<CompleteMultipartUploadResult/>');
    }
    if (method === 'PUT') { this.things.set(key, body); return say(200, '', { etag: '"x"' }); }
    if (method === 'DELETE') { this.things.delete(key); return say(204); }
    const found = this.things.get(key);
    return found ? say(200, found) : no(404, 'NoSuchKey');
  }
  get open() { return this.uploads.size; }
}
