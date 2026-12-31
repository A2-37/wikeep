import { statSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { type Actor, Fail } from './core.ts';
import type { Db } from './db.ts';
import type { Pages } from './pages.ts';
import * as report from './report.ts';

type Question = 'search' | 'related' | 'care' | 'map';
interface Waiting { done: (v: any) => void; fail: (e: Error) => void; timer: NodeJS.Timeout }
/** Questions that take longer than this on average are worth a thread of their own. */
const SLOW = 6;
const TOO_LONG = 30_000;

/** Answers questions that may read a lot. In a small wiki that is quick and happens right here. In a large one a second thread does it, so typing never waits for a search. */
export class Readers {
  private worker: Worker | null = null;
  private waiting = new Map<number, Waiting>();
  private n = 0;
  private average = 0;
  private stopped = false;
  private idle: NodeJS.Timeout | undefined;
  private tidying: NodeJS.Timeout | undefined;
  constructor(private pages: Pages, private db: Db, private file?: URL) {}
  get separate() { return !!this.worker; }

  search(actor: Actor, q: string, opts: Parameters<Pages['search']>[2] = {}) { return this.ask('search', [actor, q, opts]); }
  related(actor: Actor, q: string, limit: number) { return this.ask('related', [actor, q, limit]); }
  care(actor: Actor) { return this.ask('care', [actor]); }
  map(actor: Actor, space: string) { return this.ask('map', [actor, space]); }

  private async ask<Q extends Question>(what: Q, args: Parameters<Pages[Q]>): Promise<ReturnType<Pages[Q]>> {
    this.pages.finder.fresh();
    if (!this.file || (!this.worker && this.average < SLOW)) return this.here(what, args);
    try { return await this.there(what, args); } catch (e) {
      if (e instanceof Fail || this.stopped) throw e;
      report.problem(`The reading thread stopped: ${(e as Error).message}. Answering without it.`);
      return this.here(what, args);
    }
  }
  private here<Q extends Question>(what: Q, args: Parameters<Pages[Q]>): ReturnType<Pages[Q]> {
    const began = performance.now();
    try { return (this.pages[what] as any)(...args); } finally { this.average = this.average * 0.8 + (performance.now() - began) * 0.2; }
  }
  private there<Q extends Question>(what: Q, args: Parameters<Pages[Q]>): Promise<ReturnType<Pages[Q]>> {
    const w = this.start();
    const n = ++this.n;
    return new Promise((done, fail) => {
      const timer = setTimeout(() => { this.waiting.delete(n); fail(new Fail(503, 'That took too long. Try fewer or longer words.')); void w.terminate(); }, TOO_LONG);
      this.waiting.set(n, { done, fail, timer });
      w.postMessage({ n, what, args });
    });
  }

  private start(): Worker {
    clearTimeout(this.idle);
    // After a quiet while the thread is let go, and its memory with it.
    this.idle = setTimeout(() => { const w = this.worker; this.worker = null; void w?.terminate(); }, 15 * 60_000);
    this.idle.unref();
    if (this.worker) return this.worker;
    const w = new Worker(this.file!, { workerData: { dir: this.db.dir } });
    w.unref();
    // The database now and then moves its journal into the main file, and whoever saves at that moment waits for the disk. This thread takes that over.
    this.db.raw.exec('PRAGMA wal_autocheckpoint = 25000');
    this.tidying = setInterval(() => { try { if (statSync(join(this.db.dir, 'wiki.db-wal')).size > 4_000_000) w.postMessage({ what: 'tidy' }); } catch { /* no journal yet */ } }, 1500);
    this.tidying.unref();
    w.on('message', ({ n, result, error }) => {
      const q = this.waiting.get(n);
      if (!q) return;
      this.waiting.delete(n);
      clearTimeout(q.timer);
      if (error) q.fail(error.status ? new Fail(error.status, error.message) : new Error(error.message)); else q.done(result);
    });
    const gone = (e: Error) => {
      if (this.worker === w || !this.worker) { this.worker = null; clearInterval(this.tidying); if (!this.stopped) this.db.raw.exec('PRAGMA wal_autocheckpoint = 1000'); }
      for (const [n, q] of this.waiting) { clearTimeout(q.timer); this.waiting.delete(n); q.fail(e); }
    };
    w.on('error', gone);
    w.on('exit', () => gone(new Error('it ended')));
    this.worker = w;
    return w;
  }
  async stop() { this.stopped = true; clearTimeout(this.idle); clearInterval(this.tidying); await this.worker?.terminate(); }
}
