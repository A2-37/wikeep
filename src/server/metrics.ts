import { monitorEventLoopDelay } from 'node:perf_hooks';

/** Upper ends of the time buckets, in seconds. */
const BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
type Kind = 'counter' | 'gauge';
export interface Reading { name: string; help: string; kind: Kind; value: number | [labels: Record<string, string>, value: number][] }

const escape = (v: string) => v.replace(/[\\"\n]/g, (c) => (c === '\n' ? '\\n' : `\\${c}`));
const labels = (l: Record<string, string>) => { const all = Object.entries(l); return all.length ? `{${all.map(([k, v]) => `${k}="${escape(v)}"`).join(',')}}` : ''; };

/** Counts what happens, in the words Prometheus and everything that copies it understands. */
export class Metrics {
  private asked = new Map<string, { method: string; route: string; status: string; n: number; seconds: number }>();
  private buckets = BUCKETS.map(() => 0);
  private n = 0;
  private seconds = 0;
  private lag = monitorEventLoopDelay({ resolution: 20 });
  constructor() { this.lag.enable(); }
  stop() { this.lag.disable(); }

  /** `route` is the pattern, such as /api/pages/:id, so the number of lines stays small and says nothing about single pages. */
  answered(method: string, route: string, status: number, ms: number) {
    const s = ms / 1000;
    const key = `${method} ${route} ${Math.floor(status / 100)}`;
    let a = this.asked.get(key);
    if (!a) this.asked.set(key, (a = { method, route, status: `${Math.floor(status / 100)}xx`, n: 0, seconds: 0 }));
    a.n++; a.seconds += s;
    this.n++; this.seconds += s;
    for (let i = 0; i < BUCKETS.length; i++) if (s <= BUCKETS[i]!) this.buckets[i]!++;
  }

  /** How long everyone waits while the program is busy with something else, in milliseconds. */
  delay() { const at = (p: number) => { const v = this.lag.percentile(p) / 1e6; return Number.isFinite(v) ? Math.max(0, v - 20) : 0; }; return { middle: at(50), slow: at(99) }; }

  text(more: Reading[]): string {
    const out: string[] = [];
    const say = (r: Reading) => {
      const name = `wikeep_${r.name}`;
      out.push(`# HELP ${name} ${r.help}`, `# TYPE ${name} ${r.kind}`);
      for (const [l, v] of Array.isArray(r.value) ? r.value : [[{}, r.value] as [Record<string, string>, number]]) out.push(`${name}${labels(l)} ${v}`);
    };
    const each = [...this.asked.values()];
    say({ name: 'requests_total', help: 'Answered requests.', kind: 'counter', value: each.map((a) => [{ method: a.method, route: a.route, status: a.status }, a.n]) });
    say({ name: 'request_seconds_total', help: 'Time spent on answering, by route.', kind: 'counter', value: each.map((a) => [{ method: a.method, route: a.route, status: a.status }, a.seconds]) });
    out.push('# HELP wikeep_request_seconds How long answers took.', '# TYPE wikeep_request_seconds histogram', ...BUCKETS.map((b, i) => `wikeep_request_seconds_bucket{le="${b}"} ${this.buckets[i]}`), `wikeep_request_seconds_bucket{le="+Inf"} ${this.n}`, `wikeep_request_seconds_sum ${this.seconds}`, `wikeep_request_seconds_count ${this.n}`);
    const d = this.delay();
    say({ name: 'event_loop_delay_seconds', help: 'How long work has to wait its turn, since the last time this was read.', kind: 'gauge', value: [[{ quantile: '0.5' }, d.middle / 1000], [{ quantile: '0.99' }, d.slow / 1000]] });
    this.lag.reset();
    const cpu = process.cpuUsage();
    say({ name: 'cpu_seconds_total', help: 'Processor time used.', kind: 'counter', value: (cpu.user + cpu.system) / 1e6 });
    say({ name: 'memory_bytes', help: 'Memory used.', kind: 'gauge', value: process.memoryUsage.rss() });
    say({ name: 'started_seconds', help: 'When the program started, in seconds since 1970.', kind: 'gauge', value: Math.floor(Date.now() / 1000 - process.uptime()) });
    more.forEach(say);
    return `${out.join('\n')}\n`;
  }
}
