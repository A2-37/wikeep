import { statSync, statfsSync } from 'node:fs';
import { join } from 'node:path';
import type { Copies } from './copies.ts';
import type { Db } from './db.ts';
import type { Live } from './live.ts';
import type { Metrics, Reading } from './metrics.ts';
import type { Mail } from './outgoing.ts';
import { info, problems, said } from './report.ts';

/** bad: people lose something now. warn: they will. tip: it could be better. ok: nothing to do. */
export interface Check { id: string; state: 'ok' | 'tip' | 'warn' | 'bad'; n?: number; m?: number; at?: number; text?: string }
interface Parts { db: Db; live: Live; copies: Copies; mail: Mail; metrics: Metrics; version: string; home: () => string; trustProxy: boolean }
export interface Latest { version: string; url: string; at: number }

const DAY = 86_400_000;
const GB = 1024 ** 3;
const RELEASES = 'https://api.github.com/repos/uniqueopensource/wikeep/releases/latest';
const newer = (a: string, b: string) => { const [x, y] = [a, b].map((v) => v.replace(/^v/, '').split('-')[0]!.split('.').map(Number)); for (let i = 0; i < 3; i++) if ((x![i] ?? 0) !== (y![i] ?? 0)) return (x![i] ?? 0) > (y![i] ?? 0); return false; };
const sizeOf = (path: string) => { try { return statSync(path).size; } catch { return 0; } };

/** Knows how the wiki itself is doing, so whoever runs it hears about trouble before the team does. */
export class Health {
  /** A proxy in front was seen, but nobody said it can be trusted. */
  proxySeen = false;
  constructor(private p: Parts) {}

  disk() { try { const s = statfsSync(this.p.db.dir); return { free: s.bavail * s.bsize, total: s.blocks * s.bsize }; } catch { return null; } }
  private files = { at: 0, bytes: 0 };
  sizes() {
    const dir = this.p.db.dir;
    // This looks at every file there is, so not more often than every five minutes.
    if (Date.now() - this.files.at > 300_000) this.files = { at: Date.now(), bytes: this.p.db.get<{ b: number }>('SELECT coalesce(sum(size), 0) b FROM files')!.b };
    const files = this.files.bytes;
    return { db: sizeOf(join(dir, 'wiki.db')) + sizeOf(join(dir, 'wiki.db-wal')), files };
  }

  look(now = Date.now()) {
    const { db, live, copies, mail, metrics } = this.p;
    const disk = this.disk();
    const sizes = this.sizes();
    const checks: Check[] = [];
    const add = (id: string, state: Check['state'], more: Partial<Check> = {}) => checks.push({ id, state, ...more });

    if (live.trouble) add('saving', 'bad', { text: live.trouble.message, at: live.trouble.since }); else add('saving', 'ok');
    // A copy needs about as much room as the database, so count that in.
    if (disk) add('disk', disk.free < Math.max(0.2 * GB, sizes.db) ? 'bad' : disk.free < Math.max(GB, sizes.db * 3) ? 'warn' : 'ok', { n: disk.free, m: disk.total });
    const newest = copies.list()[0];
    const made = newest ? Date.parse(newest.made) : 0;
    if (copies.trouble) add('copies', 'bad', { text: copies.trouble, at: made });
    else if (!copies.settings.daily) add('copies', 'warn', { at: made });
    else if (made && now - made > 2 * DAY) add('copies', 'warn', { at: made, text: 'old' });
    else add('copies', 'ok', { at: made });
    const away = copies.awayState;
    if (!copies.away.on) add('away', 'tip'); else if (away.trouble) add('away', 'bad', { text: away.trouble, at: away.at }); else if (away.at && now - away.at > 2 * DAY) add('away', 'warn', { at: away.at }); else add('away', 'ok', { at: away.at });
    const home = this.p.home();
    if (!/^http:\/\/(localhost|127\.|\[::1\])/.test(home)) add('https', home.startsWith('http:') ? 'warn' : 'ok');
    if (this.proxySeen && !this.p.trustProxy) add('proxy', 'warn');
    if (!mail.on) add('mail', 'tip'); else add('mail', mail.trouble ? 'warn' : 'ok', { text: mail.trouble });
    const failing = db.all<{ name: string }>("SELECT name FROM hooks WHERE last_result <> 'ok' AND last_at IS NOT NULL").map((h) => h.name);
    if (failing.length) add('hooks', 'warn', { text: failing.join(', ') });
    const waiting = db.get<{ c: number }>('SELECT count(*) c FROM to_index')!.c;
    add('search', waiting > 1000 ? 'warn' : 'ok', { n: waiting });
    const { all, without } = db.get<{ all: number; without: number }>("SELECT count(*) \"all\", count(*) FILTER (WHERE totp IS NULL AND id NOT IN (SELECT user_id FROM identities)) without FROM users WHERE role IN ('owner', 'admin') AND disabled = 0")!;
    if (without) add('twostep', 'tip', { n: without, m: all });
    const lately = problems.filter((x) => now - x.at < DAY).length;
    if (lately) add('log', 'warn', { n: lately });
    const latest = db.json<Latest | null>('latest', null);
    if (latest && newer(latest.version, this.p.version)) add('update', 'tip', { text: latest.version });

    const lag = metrics.delay();
    const { pages, people } = live.count();
    return {
      checks, problems: problems.slice(0, 20),
      facts: { version: this.p.version, node: process.versions.node, system: `${process.platform} ${process.arch}`, started: now - Math.round(process.uptime() * 1000), data: db.dir, disk, sizes, memory: process.memoryUsage.rss(), delay: lag.slow, pages, people },
      updates: { on: db.setting('updates') === '1', latest: latest && newer(latest.version, this.p.version) ? latest : null },
    };
  }

  /** Asks GitHub whether there is a newer version. Only when the owner switched it on, and nothing about the wiki is sent along. */
  async askForUpdate(from = RELEASES) {
    const { db, version } = this.p;
    if (db.setting('updates') !== '1') return;
    const r = await fetch(from, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'wikeep' }, signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
    const d = await r.json() as { tag_name?: string; html_url?: string };
    const found = String(d.tag_name ?? '').replace(/^v/, '');
    if (!/^\d+\.\d+\.\d+/.test(found) || !/^https:\/\/github\.com\//.test(String(d.html_url))) return;
    const before = db.json<Latest | null>('latest', null);
    if (before?.version === found) return;
    db.setSetting('latest', JSON.stringify({ version: found, url: d.html_url, at: Date.now() }));
    if (newer(found, version)) info(`Wikeep ${found} is out. This is ${version}. ${d.html_url}`);
  }

  readings(now = Date.now()): Reading[] {
    const { db, live, copies, mail } = this.p;
    const disk = this.disk();
    const sizes = this.sizes();
    const c = live.count();
    const g = (name: string, help: string, value: Reading['value']): Reading => ({ name, help, kind: 'gauge', value });
    const total = (name: string, help: string, value: Reading['value']): Reading => ({ name, help, kind: 'counter', value });
    const newest = copies.list()[0];
    const n = db.get<any>('SELECT (SELECT count(*) FROM pages WHERE trashed_at IS NULL) pages, (SELECT count(*) FROM users WHERE disabled = 0) people, (SELECT count(*) FROM to_index) waiting, (SELECT count(*) FROM outbox) outbox');
    return [
      g('info', 'Which version runs.', [[{ version: this.p.version, node: process.versions.node }, 1]]),
      g('pages', 'Pages, without the trash.', n.pages), g('people', 'People with an account.', n.people),
      g('open_pages', 'Pages someone has open.', c.pages), g('connected_tabs', 'Browser tabs with a page open.', c.people),
      total('saves_total', 'Times that typed text was stored.', live.saves), total('save_failures_total', 'Times that storing did not work.', live.failures),
      g('unsaved_pages', 'Pages with words that are not stored yet.', c.waiting), g('saving_ok', '1 while changes can be stored.', live.trouble ? 0 : 1),
      g('search_waiting', 'Pages that search does not know the newest text of.', n.waiting), g('messages_waiting', 'Messages for chat apps and webhooks that are not sent yet.', n.outbox),
      g('mail_ok', '1 while emails can be sent.', mail.trouble ? 0 : 1),
      g('data_bytes', 'Room used.', [[{ part: 'database' }, sizes.db], [{ part: 'files' }, sizes.files]]),
      ...(disk ? [g('disk_free_bytes', 'Room left on the disk.', disk.free), g('disk_size_bytes', 'Size of the disk.', disk.total)] : []),
      g('copy_ok', '1 while daily copies work.', copies.trouble ? 0 : 1), ...(newest ? [g('copy_age_seconds', 'Age of the newest copy.', Math.max(0, Math.round((now - Date.parse(newest.made)) / 1000)))] : []),
      total('log_lines_total', 'Lines written to the log.', [[{ level: 'info' }, said.info], [{ level: 'error' }, said.problem]]),
    ];
  }
}
