import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import TurndownService from 'turndown';
// @ts-expect-error this small library has no types
import { gfm } from 'turndown-plugin-gfm';

function writer() {
  const td = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-', emDelimiter: '*' });
  td.use(gfm);
  td.remove(['script', 'style', 'noscript', 'iframe', 'object']);
  return td;
}
/** Tables from other programs often leave out what Markdown needs: a first row of headings, and cells without paragraphs. */
function mendTables(doc: Document) {
  for (const row of doc.querySelectorAll('table')) { const first = row.querySelector('tr'); if (first && !row.querySelector('th')) for (const c of [...first.children]) { const th = doc.createElement('th'); th.append(...c.childNodes); c.replaceWith(th); } }
  for (const p of doc.querySelectorAll('td p, th p')) p.replaceWith(...p.childNodes, ' ');
}
type Entries = Record<string, Uint8Array>;
const front = (title: string) => `---\ntitle: ${JSON.stringify(title)}\n---\n\n`;

/** What Confluence and Notion give people is a zip of their own kind. This makes it one of Markdown files in folders. Anything else is left as it is. */
export async function mendZip(file: File): Promise<Blob> {
  if (file.size > 1_500_000_000) return file;
  const data = new Uint8Array(await file.arrayBuffer());
  const names: string[] = [];
  try { unzipSync(data, { filter: (f) => { names.push(f.name); return false; } }); } catch { return file; } // the server says what is wrong with it
  const is = (re: RegExp) => names.some((n) => re.test(n) && !n.startsWith('__MACOSX/'));
  let all: Entries;
  if (!is(/\.(md|markdown|html?)$/i) && is(/\.zip$/i)) {
    // Large Notion exports come as zips inside a zip.
    all = {};
    for (const inner of Object.values(unzipSync(data, { filter: (f) => /\.zip$/i.test(f.name) }))) Object.assign(all, unzipSync(inner));
  } else if ((is(/(^|\/)index\.html$/i) && !is(/\.md$/i)) || (is(/\.csv$/i) && is(/ [0-9a-f]{32}/i))) all = unzipSync(data);
  else return file;
  const keys = Object.keys(all);
  const out = keys.some((k) => /(^|\/)index\.html$/i.test(k)) && !keys.some((k) => /\.md$/i.test(k)) ? fromConfluence(all) : withTables(all);
  return new Blob([zipSync(out, { level: 1 }) as Uint8Array<ArrayBuffer>], { type: 'application/zip' });
}
/** Notion writes each database as a CSV file next to the folder with its pages. It becomes a table on the page of that folder. */
function withTables(all: Entries): Zippable {
  const out: Zippable = { ...all };
  for (const [name, bytes] of Object.entries(all)) {
    if (!/\.csv$/i.test(name) || /_all\.csv$/i.test(name) || bytes.length > 200_000) continue;
    const page = name.replace(/csv$/i, 'md');
    if (!out[page]) out[page] = strToU8(`\`\`\`csv\n${strFromU8(bytes).replace(/^\ufeff/, '').replace(/```/g, "'''").trim()}\n\`\`\`\n`);
  }
  return out;
}
function fromConfluence(all: Entries): Zippable {
  const td = writer();
  const index = Object.keys(all).filter((k) => /(^|\/)index\.html$/i.test(k)).sort((a, b) => a.length - b.length)[0]!;
  const root = index.slice(0, index.lastIndexOf('/') + 1);
  const read = (name: string) => new DOMParser().parseFromString(strFromU8(all[name]!), 'text/html');
  const plain = (href: string) => { const s = href.replace(/[?#].*$/, ''); try { return decodeURIComponent(s); } catch { return s; } };
  const places = new Map<string, { path: string; title: string }>();
  const taken = new Set<string>();
  const place = (name: string, title: string, above: string) => {
    const base = title.replace(/[\\/:*?"<>|#%]+/g, ' ').replace(/\s+/g, ' ').replace(/^\.+|\.+$/g, '').trim().slice(0, 100) || 'Untitled';
    let path = above + base;
    for (let n = 2; taken.has(path.toLowerCase()); n++) path = `${above}${base} ${n}`;
    taken.add(path.toLowerCase());
    places.set(name, { path, title });
    return `${path}/`;
  };
  // The first page of the export has all others as a list, with the pages inside a page one level deeper.
  const walk = (list: Element, above: string) => { for (const li of list.children) {
    const a = li.querySelector(':scope > a, :scope > span > a');
    const name = root + plain(a?.getAttribute('href') ?? '');
    const inside = a && all[name] && !places.has(name) && name !== index ? place(name, a.textContent!.trim(), above) : above;
    for (const ul of li.querySelectorAll(':scope > ul')) walk(ul, inside);
  } };
  const start = read(index);
  for (const ul of start.querySelectorAll('ul')) if (!ul.parentElement?.closest('ul')) walk(ul, '');
  for (const name of Object.keys(all)) if (/\.html?$/i.test(name) && name !== index && !places.has(name)) { const doc = read(name); if (doc.querySelector('#main-content')) place(name, doc.title.replace(/^.*? : /, '').trim(), ''); }
  const out: Zippable = {};
  for (const [name, bytes] of Object.entries(all)) if (!/\.html?$/i.test(name) && name.startsWith(root)) out[name.slice(root.length)] = bytes;
  for (const [name, { path, title }] of places) {
    const doc = read(name);
    const main = doc.querySelector<HTMLElement>('#main-content') ?? doc.body;
    const up = '../'.repeat(path.split('/').length - 1);
    const address = (p: string) => encodeURI(up + p).replace(/[()#?]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);
    for (const a of main.querySelectorAll('a[href]')) {
      const href = a.getAttribute('href')!;
      if (/^([a-z][\w+.-]*:|#|\/)/i.test(href)) continue;
      const to = root + plain(href);
      const page = places.get(to);
      if (page) a.setAttribute('href', address(`${page.path}.md`)); else if (all[to]) a.setAttribute('href', address(plain(href)));
    }
    for (const i of main.querySelectorAll('img')) { const src = i.getAttribute('src') ?? ''; if (all[root + plain(src)]) i.setAttribute('src', address(plain(src))); else if (!/^https?:/i.test(src)) i.remove(); }
    for (const pre of main.querySelectorAll('pre')) { const lang = /brush:\s*([\w+#-]+)/.exec(pre.getAttribute('data-syntaxhighlighter-params') ?? '')?.[1] ?? ''; const code = doc.createElement('code'); if (lang && lang !== 'none' && lang !== 'plain') code.className = `language-${lang}`; code.textContent = pre.textContent; pre.replaceChildren(code); }
    mendTables(doc);
    out[`${path}.md`] = strToU8(`${front(title)}${td.turndown(main)}\n`);
  }
  return out;
}

/** Turns Word and HTML files into Markdown here in the browser, so the server never has to open them. */
export async function toZip(files: File[]): Promise<Blob> {
  const out: Zippable = {};
  const td = writer();
  const taken = new Set<string>();
  for (const f of files) {
    const name = f.name.replace(/\.[^.]+$/, '');
    // "Plan.docx" and "plan.html" become "Plan" and "plan 2", so neither replaces the other or its pictures.
    let base = name;
    for (let n = 2; taken.has(base.toLowerCase()); n++) base = `${name} ${n}`;
    taken.add(base.toLowerCase());
    if (/\.(md|markdown|txt)$/i.test(f.name)) { out[`${base}.md`] = new Uint8Array(await f.arrayBuffer()); continue; }
    let source: string;
    if (/\.docx$/i.test(f.name)) {
      const mammoth = (await import('mammoth')).default;
      let n = 0;
      const r = await mammoth.convertToHtml({ arrayBuffer: await f.arrayBuffer() }, {
        convertImage: mammoth.images.imgElement(async (image) => { const picture = `${base}-${++n}.${image.contentType.split('/')[1]?.replace('jpeg', 'jpg') ?? 'png'}`; out[`pictures/${picture}`] = Uint8Array.from(atob(await image.read('base64')), (c) => c.charCodeAt(0)); return { src: `pictures/${encodeURIComponent(picture)}` }; }),
      });
      source = r.value;
    } else source = await f.text();
    const doc = new DOMParser().parseFromString(source, 'text/html');
    mendTables(doc);
    const main = doc.querySelector('main, article, #main-content') ?? doc.body;
    // A title that only repeats the file name would undo the number.
    const title = base !== name && doc.title.trim().toLowerCase() === name.toLowerCase() ? '' : doc.title.trim();
    out[`${base}.md`] = strToU8(`${title && !/\.docx$/i.test(f.name) ? `---\ntitle: ${JSON.stringify(title)}\n---\n\n` : ''}${td.turndown(main as HTMLElement)}\n`);
  }
  return new Blob([zipSync(out, { level: 1 }) as Uint8Array<ArrayBuffer>], { type: 'application/zip' });
}
