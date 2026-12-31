import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { constants, setPriority } from 'node:os';
import { join } from 'node:path';
import { type Away, Faraway, NO_AWAY, awayFromEnv } from './away.ts';
import type { Db } from './db.ts';
import { backup } from './files.ts';
import * as report from './report.ts';

export interface Copy { name: string; made: string; pages: number; files: number; bytes: number; fileBytes: number }
const DAY = /^\d{4}-\d\d-\d\d$/;

/** Full copies of the wiki, made every day in a program of their own so that nobody has to wait for them. */
export class Copies {
  busy: Promise<void> | null = null;
  /** What went wrong last time, until a copy succeeds. */
  trouble = '';
  constructor(private db: Db, private program?: string) {}
  get where() { return join(this.db.dir, 'backups'); }
  get settings() { return this.db.json('copies', { daily: false, keep: 7 }); }

  // ---------- copies somewhere else ----------
  get away(): Away { return awayFromEnv(process.env) ?? this.db.json('away', NO_AWAY); }
  /** How sending went last time. */
  get awayState() { return this.db.json('awayState', { at: 0, trouble: '' }); }
  sending = false;
  /** Tells the copies of this wiki from those of another one in the same bucket. */
  get wiki() { let id = this.db.setting('wiki'); if (!id) this.db.setSetting('wiki', (id = randomBytes(12).toString('hex'))); return id; }
  test(a: Away) { return new Faraway(a).test(this.wiki); }
  /** Sends the newest copy from this computer. */
  async sendNewest(say?: (text: string) => void) {
    const [c] = this.list();
    if (!c) throw new Error('There is no copy here that could be sent.');
    return { ...(await new Faraway(this.away).send(join(this.where, c.name), c.name, this.wiki, say)), name: c.name };
  }
  private async sendAway() {
    this.sending = true;
    try {
      if (this.program) await this.child(['upload']); else await this.sendNewest();
      this.db.setSetting('awayState', JSON.stringify({ at: Date.now(), trouble: '' }));
    } catch (e) {
      this.db.setSetting('awayState', JSON.stringify({ at: this.awayState.at, trouble: (e as Error).message }));
      report.problem(`The copy could not be sent to ${new URL(this.away.endpoint).host}: ${(e as Error).message}`);
      throw e;
    } finally { this.sending = false; }
  }

  list(): Copy[] {
    if (!existsSync(this.where)) return [];
    return readdirSync(this.where).filter((d) => DAY.test(d) && existsSync(join(this.where, d, 'wiki.db'))).sort().reverse().map((name) => {
      try { return { name, ...JSON.parse(readFileSync(join(this.where, name, 'about.json'), 'utf8')) }; } catch { return { name, made: `${name}T00:00:00.000Z`, pages: 0, files: 0, bytes: 0, fileBytes: 0 }; }
    });
  }

  /** Makes today's copy if there is none yet. */
  daily() {
    if (this.busy || !(this.settings.daily || this.away.on)) return;
    const made = this.list().some((c) => c.name === today());
    // A copy that could not be sent is tried again every time, without making it anew.
    if (!made || (this.away.on && this.awayState.trouble)) void this.make(!made).catch(() => {});
  }

  /** Makes today's copy now, in place of any earlier one from today. */
  make(fresh = true): Promise<void> {
    this.busy ??= (async () => {
      if (fresh) await this.run().then(() => { this.trouble = ''; }, (e: Error) => { this.trouble = e.message; report.problem(`The copy failed: ${e.message}`); throw e; });
      if (this.away.on) await this.sendAway();
    })().finally(() => { this.busy = null; });
    return this.busy;
  }
  private async run() {
    const [fresh, dir] = [join(this.where, `${today()}.new`), join(this.where, today())];
    rmSync(fresh, { recursive: true, force: true });
    if (this.program) await this.child(['backup', fresh]); else backup(this.db, fresh);
    rmSync(dir, { recursive: true, force: true });
    renameSync(fresh, dir);
    for (const old of this.list().slice(Math.max(1, this.settings.keep))) rmSync(join(this.where, old.name), { recursive: true, force: true });
  }
  /** Runs one of our own commands in a process of its own, at low priority. */
  private child(words: string[]) {
    return new Promise<void>((done, fail) => {
      const p = spawn(process.execPath, [this.program!, ...words, '--data', this.db.dir], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
      let said = '';
      p.stderr.on('data', (d) => { said = (said + d).slice(-2000); });
      p.on('error', fail);
      p.on('spawn', () => { try { setPriority(p.pid!, constants.priority.PRIORITY_LOW); } catch { /* not allowed here */ } });
      p.on('close', (code) => (code === 0 ? done() : fail(new Error(said.trim().split('\n').pop() || `It stopped with code ${code}`))));
    });
  }
}
const today = () => new Date().toISOString().slice(0, 10);
