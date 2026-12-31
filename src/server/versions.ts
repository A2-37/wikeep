import { promisify } from 'node:util';
import { brotliCompress, brotliCompressSync, brotliDecompressSync, constants } from 'node:zlib';
import type { Db } from './db.ts';

// Every version of every page is kept. The versions of one page are nearly the same, so old ones are
// packed together, which takes a small part of the room. Nothing else needs to know where a text is.

const DAY = 86_400_000;
const LARGEST = 1_000_000; // characters in one pack, so that opening one never takes long
const pressure = { params: { [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT, [constants.BROTLI_PARAM_QUALITY]: 5, [constants.BROTLI_PARAM_LGWIN]: 22 } };
type Texts = Record<string, string>;
const unpack = (b: Uint8Array): Texts => JSON.parse(brotliDecompressSync(b).toString('utf8'));

export class Versions {
  /** Whoever looks through the history asks for the same pack again and again. */
  private last: { id: number; texts: Texts } | null = null;
  private stopped = false;
  constructor(private db: Db) {}
  stop() { this.stopped = true; }

  text(r: { id: number; body: string; pack: number | null }): string {
    if (r.pack === null) return r.body;
    if (this.last?.id !== r.pack) this.last = { id: r.pack, texts: unpack(this.db.get<{ body: Uint8Array }>('SELECT body FROM packs WHERE id = ?', r.pack)!.body) };
    return this.last.texts[r.id] ?? '';
  }

  /** Packs what has not changed for a day, page by page, and lets others go first in between. Returns how many versions it packed. */
  async pack(now = Date.now()): Promise<number> {
    let done = 0;
    // Twenty at a time packs well. After a month, a few are worth it too.
    const pages = this.db.all<{ page: string }>('SELECT page_id page FROM revisions INDEXED BY revisions_loose WHERE pack IS NULL AND saved_at < ? GROUP BY page_id HAVING count(*) >= 20 OR (count(*) >= 4 AND min(saved_at) < ?)', now - DAY, now - 30 * DAY);
    for (const { page } of pages) {
      for (;;) {
        await new Promise((r) => setTimeout(r, 5));
        if (this.stopped) return done;
        const n = await this.packOne(page, now);
        done += n;
        if (n < 2) break;
      }
    }
    return done;
  }
  private async packOne(page: string, now: number): Promise<number> {
    const texts: Texts = {};
    let size = 0;
    for (const r of this.db.all<{ id: number; body: string }>('SELECT id, body FROM revisions INDEXED BY revisions_loose WHERE page_id = ? AND pack IS NULL AND saved_at < ? ORDER BY saved_at LIMIT 100', page, now - DAY)) {
      if (size && size + r.body.length > LARGEST) break;
      texts[r.id] = r.body;
      size += r.body.length;
    }
    const ids = Object.keys(texts);
    if (ids.length < 2) return 0;
    const packed = await promisify(brotliCompress)(JSON.stringify(texts), pressure);
    if (this.stopped) return 0;
    return this.db.tx(() => {
      // Someone may have deleted a version, or the whole page, in the meantime.
      if (this.db.get<{ c: number }>('SELECT count(*) c FROM revisions WHERE page_id = ? AND pack IS NULL AND id IN (SELECT value FROM json_each(?))', page, JSON.stringify(ids.map(Number)))!.c !== ids.length) return 0;
      const { lastInsertRowid } = this.db.run('INSERT INTO packs (page_id, body) VALUES (?, ?)', page, packed);
      this.db.run("UPDATE revisions SET size = length(body), body = '', pack = ? WHERE id IN (SELECT value FROM json_each(?))", lastInsertRowid, JSON.stringify(ids.map(Number)));
      return ids.length;
    });
  }

  /** Takes one version out for good, and writes over the place where it was. */
  remove(id: number) {
    const r = this.db.get<{ pack: number | null }>('SELECT pack FROM revisions WHERE id = ?', id);
    if (!r) return;
    this.db.raw.exec('PRAGMA secure_delete = ON');
    try {
      this.db.tx(() => {
        if (r.pack !== null) {
          const texts = unpack(this.db.get<{ body: Uint8Array }>('SELECT body FROM packs WHERE id = ?', r.pack)!.body);
          delete texts[id];
          if (Object.keys(texts).length) this.db.run('UPDATE packs SET body = ? WHERE id = ?', brotliCompressSync(JSON.stringify(texts), pressure), r.pack); else this.db.run('DELETE FROM packs WHERE id = ?', r.pack);
        }
        this.db.run('DELETE FROM revisions WHERE id = ?', id);
      });
      this.last = null;
      this.db.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } finally { this.db.raw.exec('PRAGMA secure_delete = OFF'); }
  }

  /** For "wikeep check": the packs that cannot be read, or lack a version they should have. */
  broken(): number {
    let bad = 0;
    for (const p of this.db.raw.prepare('SELECT id, body FROM packs').iterate() as Iterable<any>) {
      let texts: Texts = {};
      try { texts = unpack(p.body); } catch { bad++; continue; }
      if (this.db.raw.prepare('SELECT id FROM revisions WHERE pack = ?').all(p.id).some((r: any) => texts[r.id] === undefined)) bad++;
    }
    return bad;
  }
}
