import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { totpCode } from '../src/server/signin.ts';
import { Typist, type Who, wiki } from './helpers.ts';

type Wiki = Awaited<ReturnType<typeof wiki>>;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const code = (key: string, ahead = 0) => totpCode(key, Math.floor(Date.now() / 30_000) + ahead);

describe('devices', () => {
  let w: Wiki;
  before(async () => { w = await wiki(); });
  after(() => w.stop());
  const signIn = (email: string, agent: string) => w.nobody.raw('/api/login', { method: 'POST', body: JSON.stringify({ email, password: w.password }), headers: { 'content-type': 'application/json', 'user-agent': agent } }).then((r) => w.as({ cookie: r.headers.get('set-cookie')!.split(';')[0]! }));

  it('lists where someone is signed in, and signs out one device at once', async () => {
    const laptop = await w.invite('Dee');
    const phone = await signIn('dee@example.com', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/605.1');
    const list = (await laptop.get('/me/sessions')).data;
    assert.equal(list.length, 2);
    assert.equal(list.filter((s: any) => s.here).length, 1);
    const other = list.find((s: any) => /iPhone/.test(s.agent));
    assert.ok(!other.here && other.way === 'password' && other.ip);
    assert.ok(!JSON.stringify(list).includes(w.db.raw.prepare('SELECT hash FROM sessions LIMIT 1').get()!['hash'] as string), 'nothing that could be used to sign in');
    // The phone has a page open, and is listening for news.
    const page = await w.page(laptop);
    const tab = new Typist(w.base, page, phone.cookie);
    await tab.ready;
    const news = await phone.raw('/api/stream');
    const ended = (async () => { for await (const _ of news.body as any) void _; return true; })();
    const mine = new Typist(w.base, page, laptop.cookie);
    await mine.ready;
    assert.equal((await laptop.del(`/me/sessions/${other.id}`)).status, 200);
    assert.equal(await tab.closed, 4401);
    assert.equal(await ended, true);
    assert.equal((await phone.get('/home')).status, 401);
    assert.equal(mine.ws.readyState, 1, 'the laptop stays');
    assert.equal((await laptop.get('/home')).status, 200);
    mine.stop();
    // Nobody can touch someone else's.
    const sam = await w.invite('Sam');
    const [here] = (await laptop.get('/me/sessions')).data;
    assert.equal((await sam.del(`/me/sessions/${here.id}`)).status, 404);
    // All the others in one go.
    const [a, b] = [await signIn('dee@example.com', 'A'), await signIn('dee@example.com', 'B')];
    await laptop.del('/me/sessions');
    assert.deepEqual([(await a.get('/home')).status, (await b.get('/home')).status, (await laptop.get('/home')).status], [401, 401, 200]);
  });

  it('keeps people signed in while they keep coming back, and not after', async () => {
    await w.owner.put('/admin/rules', { signOutDays: 7 });
    const kim = await w.invite('Kim');
    const row = () => w.db.raw.prepare("SELECT s.expires_at, s.seen_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.name = 'Kim'").get() as any;
    const day = 86_400_000;
    assert.ok(Math.abs(row().expires_at - Date.now() - 7 * day) < 10_000);
    // Six days later they come back, and get seven more.
    w.db.raw.exec(`UPDATE sessions SET seen_at = seen_at - ${6 * day}, expires_at = expires_at - ${6 * day}`);
    const r = await kim.raw('/api/home');
    assert.match(r.headers.get('set-cookie') ?? '', /Max-Age=604800/);
    assert.ok(Math.abs(row().expires_at - Date.now() - 7 * day) < 10_000);
    assert.equal((await kim.raw('/api/home')).headers.get('set-cookie'), null, 'not with every request');
    w.db.raw.exec(`UPDATE sessions SET expires_at = ${Date.now() - 1}`);
    assert.equal((await kim.get('/home')).status, 401);
  });

  it('signs someone out everywhere when an admin says so', async () => {
    const owner = await signIn('olga@example.com', 'x');
    const admin = await w.session('/login', { email: 'olga@example.com', password: w.password });
    const lost = await signIn('sam@example.com', 'a lost laptop');
    const id = await w.id(lost);
    assert.equal((await lost.post(`/people/${id}/signout`)).status, 403);
    assert.equal((await admin.post(`/people/${id}/signout`)).status, 200);
    assert.equal((await lost.get('/home')).status, 401);
    void owner;
  });
});

describe('rules for everyone', () => {
  let w: Wiki, sam: Who;
  before(async () => { w = await wiki(); sam = await w.invite('Sam'); });
  after(() => w.stop());

  it('asks everyone who uses a password for a second step, and lets them do nothing else first', async () => {
    const page = await w.page(w.owner, { body: 'x' });
    const key = w.as({ authorization: `Bearer ${await w.key(sam, 'read')}` });
    assert.match((await w.owner.put('/admin/rules', { twoStep: true })).data.error, /for yourself first/);
    const mine = (await w.owner.post('/me/two-step/start')).data.key;
    await w.owner.post('/me/two-step', { key: mine, code: code(mine), password: w.password });
    assert.equal((await w.owner.put('/admin/rules', { twoStep: true })).status, 200);
    assert.equal((await sam.put('/admin/rules', { twoStep: false })).status, 403);
    // Sam sees that something is needed, and nothing of the wiki.
    const me = (await sam.get('/me')).data;
    assert.equal(me.mustTwoStep, true);
    assert.deepEqual(me.spaces, []);
    for (const path of ['/home', `/pages/${page}`, '/people', '/me/sessions', '/stream', '/search?q=x']) assert.equal((await sam.get(path)).status, 403, path);
    assert.equal((await sam.post('/pages', { space: w.team, title: 'x' })).status, 403);
    await assert.rejects(new Typist(w.base, page, sam.cookie).ready, /401/);
    assert.equal((await key.get('/home')).status, 200, 'scripts keep working');
    const k = (await sam.post('/me/two-step/start')).data.key;
    assert.equal((await sam.post('/me/two-step', { key: k, code: code(k), password: w.password })).status, 200);
    assert.equal((await sam.get('/home')).status, 200);
    assert.equal((await sam.get('/me')).data.mustTwoStep, undefined);
    // Someone new has to do it straight away as well.
    const nia = await w.invite('Nia');
    assert.equal((await nia.get('/home')).status, 403);
    await w.owner.put('/admin/rules', { twoStep: false });
    assert.equal((await nia.get('/home')).status, 200);
  });

  it('can switch off public links, and back on', async () => {
    const page = await w.page(w.owner, { body: 'shared' });
    const id = (await sam.post(`/pages/${page}/shares`, {})).data.link.split('/').pop();
    assert.equal((await w.nobody.get(`/shared/${id}`)).status, 200);
    await w.owner.put('/admin/rules', { publicLinks: false });
    assert.equal((await w.nobody.get(`/shared/${id}`)).status, 404);
    assert.equal((await sam.post(`/pages/${page}/shares`, {})).status, 403);
    assert.equal((await sam.get('/me')).data.rules.publicLinks, false);
    await w.owner.put('/admin/rules', { publicLinks: true });
    assert.equal((await w.nobody.get(`/shared/${id}`)).status, 200);
  });

  it('can leave new spaces to admins, and exports to those who manage a space', async () => {
    await w.owner.put('/admin/rules', { spaces: 'admins', exports: 'managers' });
    assert.equal((await sam.post('/spaces', { name: 'Mine' })).status, 403);
    assert.equal((await sam.get('/me')).data.rules.canMakeSpaces, false);
    assert.equal((await sam.raw(`/api/spaces/${w.team}/export`)).status, 403);
    assert.equal((await w.owner.raw(`/api/spaces/${w.team}/export`)).status, 200);
    await w.owner.put('/admin/rules', { spaces: 'everyone', exports: 'readers' });
    assert.equal((await sam.post('/spaces', { name: 'Mine' })).status, 200);
    assert.equal((await sam.raw(`/api/spaces/${w.team}/export`)).status, 200);
    assert.equal((await w.owner.put('/admin/rules', { signOutDays: 0 })).status, 400);
  });

  it('slows down a key that asks too often, and nobody else', async () => {
    const key = w.as({ authorization: `Bearer ${await w.key(sam, 'read')}` });
    // In small groups, because some systems refuse a thousand new connections at the same moment.
    const all: number[] = [];
    while (all.length < 1300) all.push(...await Promise.all(Array.from({ length: 50 }, () => key.raw('/api/spaces/none/tree').then((r) => r.status))));
    assert.ok(all.filter((s) => s === 429).length === 100, String(all.filter((s) => s === 429).length));
    const r = await key.raw('/api/home');
    assert.equal(r.status, 429);
    assert.ok(Number(r.headers.get('retry-after')) > 0);
    assert.equal((await sam.get('/home')).status, 200);
  });

  it('keeps itself out of search engines and other sites', async () => {
    const r = await w.nobody.raw('/api/me');
    assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow');
    assert.equal(r.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.match(await (await w.nobody.raw('/robots.txt')).text(), /Disallow: \//);
  });
});

describe('leaving, and taking over', () => {
  it('hands the wiki to someone else, who can then do what the owner does', async (t) => {
    const w = await wiki();
    t.after(w.stop);
    const [sam, gus] = [await w.invite('Sam'), await w.invite('Gus', 'guest')];
    const to = await w.id(sam);
    assert.equal((await sam.post(`/people/${to}/owner`, { password: w.password })).status, 403);
    assert.equal((await w.owner.post(`/people/${to}/owner`, { password: 'wrong wrong wrong' })).status, 403);
    assert.equal((await w.owner.post(`/people/${await w.id(gus)}/owner`, { password: w.password })).status, 400);
    assert.equal((await w.owner.post(`/people/${to}/owner`, { password: w.password })).status, 200);
    assert.deepEqual([(await sam.get('/me')).data.user.role, (await w.owner.get('/me')).data.user.role], ['owner', 'admin']);
    assert.equal((await w.owner.put('/admin/rules', { signOutDays: 5 })).status, 403);
    assert.equal((await sam.put('/admin/rules', { signOutDays: 5 })).status, 200);
    assert.equal(w.db.raw.prepare("SELECT count(*) c FROM users WHERE role = 'owner'").get()!['c'], 1);
  });

  it('rescues a private space whose only manager left, and no other', async (t) => {
    const w = await wiki();
    t.after(w.stop);
    const [pat, sam] = [await w.invite('Pat'), await w.invite('Sam')];
    const left = (await pat.post('/spaces', { name: 'Payroll', private: true })).data.id;
    const kept = (await sam.post('/spaces', { name: 'Diary', private: true })).data.id;
    const page = await w.page(pat, { space: left, body: 'salaries' });
    assert.deepEqual((await w.owner.get('/spaces/left')).data, []);
    assert.equal((await w.owner.post(`/spaces/${left}/adopt`)).status, 404);
    await w.owner.patch(`/people/${await w.id(pat)}`, { disabled: true });
    assert.deepEqual((await w.owner.get('/spaces/left')).data.map((s: any) => [s.name, s.pages]), [['Payroll', 1]]);
    assert.equal((await w.owner.get(`/pages/${page}`)).status, 404, 'still closed until taken over');
    assert.equal((await sam.post(`/spaces/${left}/adopt`)).status, 403);
    assert.equal((await w.owner.post(`/spaces/${left}/adopt`)).status, 200);
    assert.equal((await w.owner.get(`/pages/${page}`)).data.body, 'salaries');
    assert.equal((await w.owner.post(`/spaces/${kept}/adopt`)).status, 404);
    assert.ok((await w.owner.get('/activity')).data.some((a: any) => a.action === 'space.adopted'));
  });

  it('looks through the whole activity list, and saves it as a file', async (t) => {
    const w = await wiki();
    t.after(w.stop);
    const sam = await w.invite('Sam');
    const [olga, him] = [await w.id(w.owner), await w.id(sam)];
    w.db.run('DELETE FROM activity');
    const day = 86_400_000;
    const now = Date.now();
    const add = (ago: number, who: string | null, action: string, detail: string) => w.db.run('INSERT INTO activity (at, user_id, action, detail, ip) VALUES (?, ?, ?, ?, ?)', now - ago * day, who, action, detail, '::1');
    add(60, olga, 'space.member', 'Payroll: sam@example.com');
    for (let i = 0; i < 1200; i++) add(59 - i / 100, i % 2 ? olga : him, 'login', `n${i}`);
    add(1, him, 'space.member', 'Diary');
    add(1, null, 'login.failed', '=HYPERLINK("http://example.com")');
    const list = async (q = '') => (await w.owner.get(`/activity${q}`)).data as { id: number; who: string; action: string; detail: string }[];

    const all = await list();
    assert.equal(all.length, 300);
    for (let next = all; next.length === 300;) { next = await list(`?before=${all.at(-1)!.id}`); all.push(...next); }
    assert.deepEqual([all.length, new Set(all.map((a) => a.id)).size, all.at(-1)!.detail], [1203, 1203, 'Payroll: sam@example.com']);

    assert.deepEqual((await list('?action=space.member')).map((a) => a.detail), ['Diary', 'Payroll: sam@example.com']);
    assert.deepEqual((await list(`?action=space.member&who=${olga}`)).map((a) => a.detail), ['Payroll: sam@example.com']);
    assert.ok((await list(`?who=${him}`)).every((a) => a.who === 'Sam'));
    assert.deepEqual((await list(`?from=${now - 61 * day}&to=${now - 59.5 * day}`)).map((a) => a.detail), ['Payroll: sam@example.com']);
    assert.deepEqual(await list("?action=' OR 1=1 --"), []);

    const file = async (q = '') => { const r = await w.owner.raw(`/api/activity/csv${q}`); assert.match(r.headers.get('content-type')!, /^text\/csv/); return Buffer.from(await r.arrayBuffer()).toString('utf8'); };
    const lines = (await file()).split('\r\n');
    assert.equal(lines[0], '\ufeffWhen,Who,What,Details,Address');
    assert.equal(lines.length, 1205, 'a heading, every entry, and the end');
    assert.ok(lines[1]!.endsWith(`,"","login.failed","'=HYPERLINK(""http://example.com"")","::1"`), lines[1]);
    assert.equal((await file(`?action=space.member&who=${him}`)).split('\r\n').length, 3);
    for (const start of ['=1', '+1', '-1', '@x', ' =1', '\t=1']) {
      await w.db.run('UPDATE users SET name = ? WHERE id = ?', start, him);
      assert.ok((await file('?action=space.member')).includes(`"'${start}"`), JSON.stringify(start));
    }

    const key = w.as({ authorization: `Bearer ${await w.key(w.owner, 'write')}` });
    for (const who of [sam, key]) for (const path of ['/activity', '/activity/csv']) assert.equal((await who.get(path)).status, 403);
    assert.equal((await w.nobody.get('/activity/csv')).status, 401);
  });

  it('forgets a person and keeps what they wrote', async (t) => {
    const w = await wiki();
    t.after(w.stop);
    const eve = await w.invite('Eve Example', 'member', 'eve.private.first@example.com');
    const id = await w.id(eve);
    // Without email there is no link that could go to the wrong place, so an admin can fix an address.
    const admin = await w.invite('Ann', 'admin');
    assert.match((await eve.post('/me/email', { email: 'x@example.com', password: w.password })).data.error, /Ask an admin/);
    assert.equal((await eve.patch(`/people/${id}`, { email: 'x@example.com' })).status, 403);
    assert.equal((await admin.patch(`/people/${id}`, { email: 'olga@example.com' })).status, 409);
    for (const email of ['eve.private.second@example.com', 'eve.private@example.com']) assert.equal((await admin.patch(`/people/${id}`, { email })).status, 200);
    assert.equal((await admin.patch(`/people/${await w.id(w.owner)}`, { email: 'x@example.com' })).status, 403);
    assert.equal((await w.owner.post('/me/email', { email: 'olga@new.example', password: 'wrong wrong wrong' })).status, 403);
    assert.deepEqual((await w.owner.post('/me/email', { email: 'olga@new.example', password: w.password })).data, { moved: true });
    assert.equal((await w.owner.get('/me')).data.user.email, 'olga@new.example');
    const page = await w.page(eve, { title: 'Written by Eve', body: 'words' });
    await eve.post(`/pages/${page}/comments`, { body: 'my comment' });
    await w.owner.post(`/pages/${page}/comments`, { body: 'thanks @Eve Example' });
    await w.key(eve, 'write');
    await w.owner.patch(`/pages/${page}`, { owner: id });
    await w.owner.post('/login', { email: 'eve.private@example.com', password: 'wrong wrong wrong' });
    assert.equal((await w.owner.del(`/people/${id}`)).status, 400, 'remove first');
    await w.owner.patch(`/people/${id}`, { disabled: true });
    assert.equal((await w.owner.del(`/people/${id}`)).status, 200);
    const p = (await w.owner.get(`/pages/${page}`)).data;
    assert.deepEqual([p.body, p.createdBy.name, p.owner], ['words', 'Former member', null]);
    assert.equal((await w.owner.get(`/pages/${page}/comments`)).data[0].who.name, 'Former member');
    assert.ok(!(await w.owner.get('/people')).data.some((x: any) => x.id === id));
    assert.equal((await w.owner.del(`/people/${id}`)).status, 404);
    assert.equal((await w.owner.patch(`/people/${id}`, { disabled: false })).status, 404, 'cannot come back');
    // Nothing that says who it was is left anywhere, apart from what others wrote themselves.
    await pause(50);
    for (const { name } of w.db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '%fts%' AND name NOT LIKE 'pages_vocab%'").all() as any[]) {
      const found = w.db.raw.prepare(`SELECT * FROM "${name}"`).all().filter((r) => /eve\.private|Eve Example/i.test(JSON.stringify(r)));
      if (['comments'].includes(name)) assert.equal(found.length, 1); else assert.deepEqual(found, [], name);
    }
    // The address is free again.
    assert.ok(await w.invite('Eve Again', 'member', 'eve.private@example.com'));
  });

  it('gives people everything the wiki knows about them, and nobody else', async (t) => {
    const w = await wiki();
    t.after(w.stop);
    const sam = await w.invite('Sam');
    const page = await w.page(sam, { title: 'Mine' });
    await sam.post(`/pages/${page}/comments`, { body: 'a note to self' });
    const mine = (await sam.get('/me/data')).data;
    assert.equal(mine.profile.email, 'sam@example.com');
    assert.deepEqual(mine.pagesCreated.map((p: any) => p.title), ['Mine']);
    assert.equal(mine.comments[0].text, 'a note to self');
    assert.ok(!/s1\$|"hash"/.test(JSON.stringify(mine)), 'no secrets');
    const key = w.as({ authorization: `Bearer ${await w.key(sam, 'write')}` });
    assert.equal((await key.get('/me/data')).status, 403);
    assert.equal((await w.owner.get(`/people/${await w.id(sam)}/data`)).status, 404);
  });
});

describe('accounts kept up to date by a company system (SCIM)', () => {
  let w: Wiki, call: (method: string, path: string, body?: object, key?: string) => Promise<{ status: number; data: any; headers: Headers }>, key: string;
  const core = 'urn:ietf:params:scim:schemas:core:2.0:User';
  const patch = (...Operations: object[]) => ({ schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations });
  before(async () => {
    w = await wiki();
    call = async (method, path, body, k = key) => { const r = await w.nobody.raw(`/scim/v2${path}`, { method, headers: { authorization: `Bearer ${k}`, 'content-type': 'application/scim+json' }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: r.status, data: await r.json().catch(() => null), headers: r.headers }; };
  });
  after(() => w.stop());

  it('is off until the owner makes a key', async () => {
    assert.equal((await call('GET', '/Users', undefined, 'x')).status, 401);
    const sam = await w.invite('Sam', 'admin');
    assert.equal((await sam.put('/admin/scim', { on: true })).status, 403);
    key = (await w.owner.put('/admin/scim', { on: true })).data.key;
    assert.match(key, /^wks_/);
    assert.equal((await call('GET', '/ServiceProviderConfig')).data.patch.supported, true);
    assert.equal((await call('GET', '/Users', undefined, `${key}x`)).status, 401);
    assert.equal((await w.nobody.raw('/api/home', { headers: { authorization: `Bearer ${key}` } })).status, 401, 'it opens nothing else');
    assert.equal((await call('GET', '/Schemas')).data.totalResults, 2);
    assert.equal((await call('GET', '/Nonsense')).status, 404);
  });

  it('adds, changes and removes people the way Okta does it', async () => {
    const none = await call('GET', `/Users?filter=${encodeURIComponent('userName eq "ana@corp.example"')}&startIndex=1&count=100`);
    assert.deepEqual([none.status, none.data.totalResults, none.data.Resources], [200, 0, []]);
    const made = await call('POST', '/Users', { schemas: [core], userName: 'ana@corp.example', name: { givenName: 'Ana', familyName: 'Silva' }, emails: [{ primary: true, value: 'ana@corp.example', type: 'work' }], displayName: 'Ana Silva', locale: 'en-US', externalId: '00ujl29u0le5T6Aj10h7', groups: [], password: '1mz050nq', active: true });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    assert.match(made.headers.get('content-type')!, /scim\+json/);
    const { id } = made.data;
    assert.equal(made.headers.get('location'), made.data.meta.location);
    assert.deepEqual([made.data.userName, made.data.active, made.data.externalId], ['ana@corp.example', true, '00ujl29u0le5T6Aj10h7']);
    assert.equal((await call('GET', `/Users?filter=${encodeURIComponent('userName eq "ana@corp.example"')}`)).data.Resources[0].id, id);
    assert.equal((await call('POST', '/Users', { userName: 'ana@corp.example', emails: [{ value: 'ana@corp.example' }] })).status, 409);
    // A new surname, sent as a whole.
    const put = await call('PUT', `/Users/${id}`, { schemas: [core], id, userName: 'ana@corp.example', name: { givenName: 'Ana', familyName: 'Costa' }, displayName: 'Ana Costa', emails: [{ primary: true, value: 'ana.costa@corp.example' }], active: true });
    assert.deepEqual([put.data.displayName, put.data.emails[0].value], ['Ana Costa', 'ana.costa@corp.example']);
    assert.equal(w.db.raw.prepare('SELECT password FROM users WHERE id = ?').get(id)!['password'], 'none', 'the password sent along is not used');
    // Switched off, and still known as switched off.
    const off = await call('PATCH', `/Users/${id}`, patch({ op: 'replace', value: { active: false } }));
    assert.equal(off.data.active, false);
    assert.equal((await call('GET', `/Users/${id}`)).data.active, false);
    assert.equal((await call('PATCH', `/Users/${id}`, patch({ op: 'replace', value: { active: true } }))).data.active, true);
  });

  it('understands Microsoft Entra, with its own way of writing things', async () => {
    const { data: u } = await call('POST', '/Users', { schemas: [core, 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User'], externalId: 'jyoung', userName: 'jyoung@testuser.example', active: true, displayName: 'Joy Young', emails: [{ type: 'work', value: 'joy.young@testuser.example', primary: true }], meta: { resourceType: 'User' }, name: { formatted: 'Joy Young', familyName: 'Young', givenName: 'Joy' }, roles: [] });
    const r = await call('PATCH', `/Users/${u.id}`, patch({ op: 'Replace', path: 'active', value: 'False' }, { op: 'Add', path: 'name.givenName', value: 'Joyce' }, { op: 'Replace', path: 'emails[type eq "work"].value', value: 'joyce@testuser.example' }));
    assert.deepEqual([r.status, r.data.active, r.data.displayName, r.data.emails[0].value], [200, false, 'Joyce Young', 'joyce@testuser.example']);
    await call('PATCH', `/Users/${u.id}`, patch({ op: 'Replace', path: 'active', value: 'True' }));
    // Groups come with members added one by one, and asked for without their members.
    const g = await call('POST', '/Groups', { schemas: ['urn:ietf:params:scim:schemas:core:2.0:Group'], externalId: '8aa1a0c0', displayName: 'Finance', meta: { resourceType: 'Group' } });
    assert.equal(g.status, 201);
    assert.equal((await call('PATCH', `/Groups/${g.data.id}`, patch({ op: 'Add', path: 'members', value: [{ $ref: null, value: u.id }] }))).data.members[0].display, 'Joyce Young');
    const lean = await call('GET', `/Groups/${g.data.id}?excludedAttributes=members`);
    assert.equal(lean.data.members, undefined);
    assert.equal((await call('GET', `/Groups?excludedAttributes=members&filter=${encodeURIComponent('displayName eq "finance"')}`)).data.totalResults, 1);
    assert.equal((await call('PATCH', `/Groups/${g.data.id}`, patch({ op: 'Remove', path: 'members', value: [{ $ref: null, value: u.id }] }))).data.members.length, 0);
    await call('PATCH', `/Groups/${g.data.id}`, patch({ op: 'Add', path: 'members', value: [{ value: u.id }] }));
    assert.equal((await call('PATCH', `/Groups/${g.data.id}`, patch({ op: 'remove', path: `members[value eq "${u.id}"]` }))).data.members.length, 0);
    assert.equal((await call('PATCH', `/Groups/${g.data.id}`, patch({ op: 'Replace', path: 'displayName', value: 'Money' }))).data.displayName, 'Money');
  });

  it('gives a group its access, and takes it away with the membership', async () => {
    const { data: u } = await call('POST', '/Users', { userName: 'raj@corp.example', displayName: 'Raj', active: true });
    const { data: g } = await call('POST', '/Groups', { displayName: 'Legal', members: [{ value: u.id }] });
    const space = (await w.owner.post('/spaces', { name: 'Contracts', private: true })).data.id;
    await w.owner.put(`/spaces/${space}/groups/${g.id}`, { role: 'edit' });
    const level = () => w.app.access.space(w.db.raw.prepare('SELECT * FROM users WHERE id = ?').get(u.id) as any, space);
    assert.equal(level(), 2);
    // Admins do not change such a group by hand, so the two never disagree.
    assert.match((await w.owner.put(`/groups/${g.id}/people/${u.id}`, { on: false })).data.error, /by your company/);
    await call('PUT', `/Groups/${g.id}`, { displayName: 'Legal', members: [] });
    assert.equal(level(), 0);
    // A group made by hand is never taken over by one with the same name.
    await w.owner.post('/groups', { name: 'Directors' });
    assert.equal((await call('POST', '/Groups', { displayName: 'directors', members: [{ value: u.id }] })).status, 409);
    assert.equal((await call('GET', `/Groups?filter=${encodeURIComponent('displayName eq "Directors"')}`)).data.totalResults, 0);
  });

  it('switches off someone who is deleted, and welcomes them back', async () => {
    const { data: u } = await call('POST', '/Users', { userName: 'tom@corp.example', displayName: 'Tom', active: true });
    assert.equal((await call('DELETE', `/Users/${u.id}`)).status, 204);
    assert.equal((await call('GET', `/Users/${u.id}`)).status, 404);
    assert.equal((await call('GET', `/Users?filter=${encodeURIComponent('userName eq "tom@corp.example"')}`)).data.totalResults, 0);
    const again = await call('POST', '/Users', { userName: 'tom@corp.example', displayName: 'Tom', active: true });
    assert.deepEqual([again.status, again.data.id], [201, u.id], 'the same person, with everything they wrote');
  });

  it('never locks out the owner, and explains what it refuses', async () => {
    const olga = (await call('GET', `/Users?filter=${encodeURIComponent('userName eq "olga@example.com"')}`)).data.Resources[0];
    const no = await call('PATCH', `/Users/${olga.id}`, patch({ op: 'replace', path: 'active', value: false }));
    assert.deepEqual([no.status, no.data.schemas[0]], [403, 'urn:ietf:params:scim:api:messages:2.0:Error']);
    assert.equal((await w.owner.get('/home')).status, 200);
    // Links for a new password go to that address, so it is not theirs to change.
    const moved = await call('PATCH', `/Users/${olga.id}`, patch({ op: 'replace', path: 'emails[type eq "work"].value', value: 'olga@evil.example' }));
    assert.equal(moved.data.emails[0].value, 'olga@example.com');
    assert.equal((await call('GET', '/Users/%E0%A4%A')).status, 400);
    assert.equal((await call('GET', '/Users?filter=name%20co%20%22x%22')).data.scimType, 'invalidFilter');
    assert.equal((await call('POST', '/Users', { userName: 'no-email' })).status, 400);
    assert.equal((await call('PATCH', `/Users/${olga.id}`, {})).status, 400);
    const page = await call('GET', '/Users?startIndex=2&count=2');
    assert.deepEqual([page.data.startIndex, page.data.itemsPerPage, page.data.Resources.length], [2, 2, 2]);
    assert.equal((await call('GET', '/Users?count=0')).data.Resources.length, 0);
    await w.owner.put('/admin/scim', { on: false });
    assert.equal((await call('GET', '/Users')).status, 401);
  });
});
