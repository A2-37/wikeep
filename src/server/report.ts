// What the program says while it runs. One place, so it can be read by people, by log collectors, and on the health page.

export interface Problem { at: number; text: string }
export type More = Record<string, string | number | boolean | undefined>;

let json = false;
export const said = { info: 0, problem: 0 };
/** The newest problems, newest first, for the health page. */
export const problems: Problem[] = [];

/** One JSON object on every line, for programs such as Loki, Datadog or CloudWatch. */
export function speakJson(on: boolean) { json = on; }

const time = () => new Date().toISOString();
const line = (level: string, text: string, more: object) => `${JSON.stringify({ at: time(), level, text, ...more })}\n`;

export function info(text: string, more: More = {}) {
  said.info++;
  if (json) process.stdout.write(line('info', text, more));
  else console.log(`${time().slice(0, 19).replace('T', ' ')}  ${text}`);
}

/** Something did not work. `cause` is written in full to the log and never leaves the server. */
export function problem(text: string, cause?: unknown, more: More = {}) {
  said.problem++;
  problems.unshift({ at: Date.now(), text });
  problems.length = Math.min(problems.length, 50);
  if (json) process.stderr.write(line('error', text, { ...more, ...(cause instanceof Error ? { error: cause.message, stack: cause.stack } : cause === undefined ? {} : { error: String(cause) }) }));
  else console.error(`${time().slice(0, 19).replace('T', ' ')}  ${text}`, ...(cause === undefined ? [] : [cause]));
}

/** For the few lines that greet whoever starts the program. */
export function greet(text: string, more: More = {}) { if (json) process.stdout.write(line('info', text.replace(/\s+/g, ' ').trim(), more)); else console.log(text); }
