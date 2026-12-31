import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import { Fail } from './core.ts';
import type { Db } from './db.ts';
import * as report from './report.ts';

export interface Plugin { id: string; name: string; about: string; version: string; author: string; included: boolean; on: boolean; hash: string; css: boolean }
const ID = /^[a-z0-9][a-z0-9-]{1,40}$/;
const ALLOWED = /^(plugin\.json|client\.js|style\.css|README\.md|[\w-]+\.(svg|png|js|css))$/;

/** Plugins are folders with a plugin.json and a client.js. Some come with Wikeep, others are added by the owner. */
export class Plugins {
  private found = new Map<string, { dir: string; plugin: Omit<Plugin, 'on'> }>();
  constructor(private db: Db, private included: string) { this.scan(); }

  scan() {
    this.found.clear();
    for (const [root, included] of [[this.included, true], [join(this.db.dir, 'plugins'), false]] as const) {
      if (!existsSync(root)) continue;
      for (const id of readdirSync(root)) {
        const dir = join(root, id);
        if (!ID.test(id) || !existsSync(join(dir, 'plugin.json')) || !existsSync(join(dir, 'client.js'))) continue;
        try {
          const j = JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf8'));
          const css = existsSync(join(dir, 'style.css'));
          const hash = createHash('sha256').update(readFileSync(join(dir, 'client.js'))).update(css ? readFileSync(join(dir, 'style.css')) : '').digest('hex').slice(0, 12);
          this.found.set(id, { dir, plugin: { id, name: String(j.name ?? id).slice(0, 60), about: String(j.about ?? '').slice(0, 200), version: String(j.version ?? '').slice(0, 20), author: String(j.author ?? '').slice(0, 60), included, hash, css } });
        } catch (e) { report.problem(`Skipped the plugin in ${dir}: ${(e as Error).message}`); }
      }
    }
  }
  private choices() { return this.db.json<Record<string, boolean>>('plugins', {}); }
  /** Plugins that come with Wikeep start switched on. Anything added later waits for the owner. */
  list(): Plugin[] { const c = this.choices(); return [...this.found.values()].map(({ plugin }) => ({ ...plugin, on: c[plugin.id] ?? plugin.included })).sort((a, b) => a.name.localeCompare(b.name)); }
  active() { return this.list().filter((p) => p.on).map(({ id, hash, css }) => ({ id, hash, css })); }
  set(id: string, on: boolean) { if (!this.found.has(id)) throw new Fail(404, 'That plugin does not exist.'); this.db.setSetting('plugins', JSON.stringify({ ...this.choices(), [id]: on })); }

  file(id: string, name: string): Buffer | null {
    const p = this.found.get(id);
    if (!p || !ALLOWED.test(name) || !this.list().find((x) => x.id === id)?.on) return null;
    const path = join(p.dir, name);
    return existsSync(path) ? readFileSync(path) : null;
  }

  add(data: Uint8Array): string {
    let total = 0;
    let files: Record<string, Uint8Array>;
    try { files = unzipSync(data, { filter: (f) => { if ((total += f.originalSize) > 20_000_000) throw new Fail(413, 'That plugin is too large.'); return !f.name.endsWith('/') && !f.name.startsWith('__MACOSX'); } }); } catch (e) { if (e instanceof Fail) throw e; throw new Fail(400, 'That file is not a zip we can read.'); }
    const at = Object.keys(files).find((n) => /(^|\/)plugin\.json$/.test(n));
    if (!at) throw new Fail(400, 'There is no plugin.json in that zip.');
    const root = at.slice(0, -'plugin.json'.length);
    let j: any;
    try { j = JSON.parse(new TextDecoder().decode(files[at]!)); } catch { throw new Fail(400, 'The plugin.json in that zip is not valid.'); }
    const id = String(j.id ?? '');
    if (!ID.test(id)) throw new Fail(400, 'The plugin needs an "id" made of small letters, numbers and dashes.');
    if (this.found.get(id)?.plugin.included) throw new Fail(409, 'A plugin that comes with Wikeep already has that id.');
    if (!files[`${root}client.js`]) throw new Fail(400, 'There is no client.js in that zip.');
    const dir = join(this.db.dir, 'plugins', id);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    for (const [name, body] of Object.entries(files)) { const n = name.slice(root.length); if (name.startsWith(root) && ALLOWED.test(n)) writeFileSync(join(dir, n), body); }
    this.scan();
    this.set(id, false);
    return id;
  }
  remove(id: string) {
    const p = this.found.get(id);
    if (!p) throw new Fail(404, 'That plugin does not exist.');
    if (p.plugin.included) throw new Fail(400, 'This plugin comes with Wikeep. Switch it off instead.');
    rmSync(p.dir, { recursive: true, force: true });
    this.scan();
  }
}
