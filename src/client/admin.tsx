import { Download, Globe, KeyRound, Mail as MailIcon, Plug, Upload, Users } from 'lucide';
import { useRef, useState } from 'preact/hooks';
import { type Me, type Person, ago, api, attempt, count, loadMe, size, t, toast, tx, useLoad } from './lib.ts';
import { Avatar, Check, Choice, Copy, Dialog, Field, Form, Icon, close, confirmThen, open } from './ui.tsx';

const put = (part: string, body: object = {}) => api(`/admin/${part}`, { method: 'PUT', body });
const kept = (set: boolean) => (set ? '••••••••  (saved)' : '');

// ---------- the wiki itself ----------
export function WikiSettings() {
  const { data: a, reload } = useLoad(() => api<any>('/admin'), []);
  if (!a) return null;
  return (
    <>
      <section><h2>{t('At a glance')}</h2><dl class="facts"><div><dt>{t('Pages')}</dt><dd>{a.counts.pages.toLocaleString()}</dd></div><div><dt>{t('People')}</dt><dd>{a.counts.people}</dd></div><div><dt>{t('Active this month')}</dt><dd>{a.counts.active}</dd></div><div><dt>{t('Saved versions')}</dt><dd>{a.counts.versions.toLocaleString()}</dd></div><div><dt>{t('Files')}</dt><dd>{a.counts.files} ({size(a.counts.bytes)})</dd></div></dl></section>
      {a.mail && <><section><h2>{t('Address')}</h2><p>{t('Emails and chat messages link to this address.')}</p>{a.baseFixed ? <p><code>{a.base}</code></p> : <Form action={t('Save')} run={async (d) => { await put('base', { base: d.base }); toast(t('Saved')); reload(); }}><Field label={t('Address people use')} name="base" type="url" required defaultValue={a.base} placeholder="https://wiki.example.com" /></Form>}</section>
      <section><h2>{t('Email')}</h2><p>{t('Used for invites, forgotten passwords and notices. Any mail service that offers SMTP works.')}</p>
        <Form action={t('Save')} run={async (d) => { await put('mail', { host: d.host, port: Number(d.port), secure: d.secure === 'tls', user: d.user, password: d.password, from: d.from }); await loadMe(); toast(t('Saved')); reload(); }}>
          <div class="pair"><Field label={t('Mail server')} name="host" defaultValue={a.mail.host} placeholder="smtp.example.com" /><Field label={t('Port')} name="port" type="number" defaultValue={String(a.mail.port)} class="tiny" /></div>
          <Choice label={t('Connection')} name="secure" value={a.mail.secure ? 'tls' : 'auto'} options={[['auto', t('Start plain, then encrypt (port 587)')], ['tls', t('Encrypted from the start (port 465)')]]} />
          <div class="pair"><Field label={t('User name')} name="user" defaultValue={a.mail.user} autocomplete="off" /><Field label={t('Password')} name="password" type="password" placeholder={kept(a.mail.passwordSet)} autocomplete="new-password" /></div>
          <Field label={t('Emails come from')} name="from" defaultValue={a.mail.from} placeholder="Our wiki <wiki@example.com>" />
        </Form>
        {a.mail.host && <button type="button" onClick={() => attempt(() => put('mailtest'), t('Sent. Look in your inbox.'))}><Icon i={MailIcon} size={16} />{t('Send me a test')}</button>}</section></>}
      <section><h2>{t('Daily copies')}</h2><p>{tx('Keeps full copies in {0}. Put them on another disk or computer too.', <code>{a.copies.where}</code>)}</p>
        <Form action={t('Save')} run={async (d) => { await put('copies', { daily: !!d.daily, keep: Number(d.keep) }); toast(t('Saved')); reload(); }}><Check label={t('Make a copy every day')} name="daily" checked={a.copies.daily} /><Field label={t('Copies to keep')} name="keep" type="number" min={1} max={365} defaultValue={String(a.copies.keep)} class="tiny" /></Form>
        <p class="quiet">{a.copies.have.length ? count(a.copies.have.length, '{0} copy. The newest was made {1}.', '{0} copies. The newest was made {1}.', ago(Date.parse(a.copies.have[0].made))) : t('No copies yet.')}</p>
        {a.copies.trouble && <p class="error">{t('The last copy failed: {0}', a.copies.trouble)}</p>}
        <button type="button" onClick={async () => { await attempt(() => put('copynow'), t('Copied')); reload(); }}><Icon i={Download} size={16} />{t('Make a copy now')}</button></section>
    </>
  );
}

// ---------- chat apps and webhooks ----------
const KINDS = (): [string, string][] => ([['slack', t('Slack')], ['mattermost', t('Mattermost')], ['discord', t('Discord')], ['teams', t('Microsoft Teams')], ['webhook', t('Your own program (webhook)')]]);
const EVENTS = (): [string, string][] => ([['created', t('A new page')], ['changed', t('A page changes')], ['comment', t('A comment')], ['suggestion', t('A suggested edit')], ['due', t('A page is due for a check')]]);
export function ChatSettings({ me }: { me: Me }) {
  const { data, reload } = useLoad(() => api<any[]>('/hooks'), []);
  const owner = me.user.role === 'owner';
  const { data: a, reload: again } = useLoad(() => api<any>('/admin'), []);
  const [key, setKey] = useState('');
  const mine = me.spaces.filter((s) => s.level === 3);
  const about = (space?: string) => <Choice label={t('About')} name="space" value={space} options={[['', t('Every space that is open to the team')], ...mine.map((s) => [s.id, s.name] as [string, string])]} hint={t('Private spaces are never included unless you choose one here.')} />;
  const news = (on: (event: string) => boolean) => <fieldset><legend>{t('Send a message for')}</legend>{EVENTS().map(([e, label]) => <Check key={e} name={e} label={label} checked={on(e)} />)}</fieldset>;
  const chosen = (d: Record<string, string>) => ({ name: d.name, space: d.space || null, events: EVENTS().map(([e]) => e).filter((e) => d[e]) });
  const edit = (h: any) => open(
    <Dialog title={t('Edit {0}', h.name)}>
      <Form action={t('Save')} cancel run={async (d) => { await api(`/hooks/${h.id}`, { method: 'PATCH', body: { ...chosen(d), url: d.url } }); close(); toast(t('Saved')); reload(); }}>
        <Field label={t('Name')} name="name" required maxLength={60} defaultValue={h.name} />
        <Field label={t('New webhook address')} name="url" type="url" autocomplete="off" hint={t('Leave empty to keep the address it has. It is not shown, because anyone who knows it can post there.')} />
        {about(h.space ?? '')}
        {news((e) => h.events.includes(e))}
      </Form>
    </Dialog>);
  return (
    <>
      <section><h2>{t('Send news to chat')}</h2><p>{t('Make an “incoming webhook” in your chat app, then paste its address here.')}</p>
        {key ? <><p><strong>{t('Copy this secret now.')}</strong>{' '}{t('Your program uses it to check that messages really come from this wiki.')}</p><Copy text={key} label={t('Copy secret')} /><button type="button" onClick={() => setKey('')}>{t('Done')}</button></> :
          <Form action={t('Add')} run={async (d) => { const r = await api<{ secret: string }>('/hooks', { body: { kind: d.kind, url: d.url, ...chosen(d) } }); if (r.secret) setKey(r.secret); toast(t('Added')); reload(); }}>
            <div class="pair"><Choice label={t('Where')} name="kind" options={KINDS()} /><Field label={t('Name')} name="name" required maxLength={60} placeholder="#docs" /></div>
            <Field label={t('Webhook address')} name="url" type="url" required placeholder="https://hooks.slack.com/services/…" autocomplete="off" />
            {about()}
            {news((e) => e !== 'changed')}
          </Form>}
        <div class="rows">{data?.map((h) => <div class="row" key={h.id}><Icon i={Globe} /><span class="grow"><strong>{h.name}</strong><small>{KINDS().find(([k]) => k === h.kind)?.[1]}{h.space_name ? `, ${h.space_name}` : ''}. {h.at ? (h.result === 'ok' ? t('Last message {0}.', ago(h.at)) : <span class="error">{h.result}.</span>) : t('Nothing sent yet.')}</small></span><button type="button" onClick={async () => { await attempt(() => api(`/hooks/${h.id}/test`, { method: 'POST' }), t('Sent')); reload(); }}>{t('Test')}</button>{(!h.space || mine.some((s) => s.id === h.space)) && <button type="button" onClick={() => edit(h)}>{t('Edit')}</button>}<button type="button" class="plain bad" onClick={async () => { await attempt(() => api(`/hooks/${h.id}`, { method: 'DELETE' })); reload(); }}>{t('Remove')}</button></div>)}</div>
      </section>
      {owner && a && <section><h2>{t('Search from Slack')}</h2><p>{tx('Make a Slack app with a “slash command” called {0} that points to the address below, then paste the app’s signing secret. It finds pages in spaces that are open to the team.', <code>/wiki</code>)}</p>
        <Copy text={`${me.base}/api/slack/command`} label={t('Copy address')} />
        <Form action={t('Save')} run={async (d) => { await put('slack', { secret: d.secret }); toast(t('Saved')); again(); }}><Field label={t('Signing secret')} name="secret" type="password" autocomplete="new-password" placeholder={kept(a.slack)} hint={t('Save it empty to switch this off.')} /></Form></section>}
    </>
  );
}

// ---------- ways to sign in ----------
const PRESETS = (): Record<string, { name: string; kind: string; issuer: string; help: string }> => ({
  google: { name: 'Google', kind: 'oidc', issuer: 'https://accounts.google.com', help: t('Make an OAuth client of type “Web application” in the Google Cloud console.') },
  microsoft: { name: 'Microsoft', kind: 'oidc', issuer: 'https://login.microsoftonline.com/YOUR-TENANT-ID/v2.0', help: t('Register an app in Microsoft Entra, then put your tenant ID in the address.') },
  github: { name: 'GitHub', kind: 'github', issuer: '', help: t('Make an OAuth app in your GitHub organization’s developer settings.') },
  other: { name: '', kind: 'oidc', issuer: '', help: t('Works with Okta, Keycloak, Authentik, Auth0, GitLab, Zitadel and anything else that speaks OpenID Connect.') },
});
export function SignInSettings({ me }: { me: Me }) {
  const { data: a, reload } = useLoad(() => api<any>('/admin'), []);
  if (!a) return null;
  const save = async (list: any[], only = a.ssoOnly) => { await put('sso', { list, only }); toast(t('Saved')); reload(); };
  const edit = (p: any, preset: string) => {
    const was = p ?? PRESETS()[preset];
    open(
      <Dialog title={p ? was.name : t('Add a way to sign in')}>
        {!p && <p>{PRESETS()[preset]!.help}</p>}
        {p ? <><p>{t('Give the provider this return address:')}</p><Copy text={`${me.base}/api/sso/${p.id}/back`} label={t('Copy address')} /></> : <p class="quiet">{t('After you add it, you get a return address to give the provider.')}</p>}
        <Form action={t('Save')} cancel run={async (d) => { const next = { id: p?.id, kind: was.kind, name: d.name, issuer: d.issuer ?? '', clientId: d.clientId, clientSecret: d.clientSecret, join: !!d.join, trustEmail: !!d.trustEmail, groups: d.groups ?? '', domains: (d.domains ?? '').split(/[\s,]+/).filter(Boolean) }; await save(p ? a.sso.map((x: any) => (x.id === p.id ? next : x)) : [...a.sso, next]); close(); if (!p) toast(t('Added. Now open it to get the return address.')); }}>
          <Field label={t('Name on the button')} name="name" required maxLength={40} defaultValue={was.name} />
          {was.kind === 'oidc' && <Field label={t('Provider address')} name="issuer" type="url" required defaultValue={was.issuer} placeholder="https://company.okta.com" />}
          <Field label={t('Client ID')} name="clientId" required defaultValue={p?.clientId ?? ''} autocomplete="off" />
          <Field label={t('Client secret')} name="clientSecret" type="password" required={!p} placeholder={kept(!!p?.clientSecretSet)} autocomplete="new-password" />
          <Check label={t('New people can join by themselves')} name="join" checked={p?.join} hint={t('If off, only people who already have an account can use this.')} />
          <Field label={t('Only these email domains')} name="domains" defaultValue={(p?.domains ?? []).join(', ')} placeholder="example.com" hint={t('Leave empty to allow any address.')} />
          {was.kind === 'oidc' && <Check label={t('Our company controls every address at this provider')} name="trustEmail" checked={p?.trustEmail} hint={t('Turn this on for your own Okta, Keycloak or single Microsoft tenant. Leave it off for anything the public can join.')} />}
          {was.kind === 'oidc' && <Field label={t('Copy groups from this claim')} name="groups" defaultValue={p?.groups ?? ''} placeholder="groups" hint={t('Leave empty to not copy groups. Otherwise people join and leave them each time they sign in.')} />}
        </Form>
      </Dialog>);
  };
  const d = a.directory;
  return (
    <>
      <section><h2>{t('Single sign-on')}</h2><p>{t('Let people sign in with an account they already have at work.')}</p>
        <div class="start">{Object.entries(PRESETS()).map(([k, p]) => <button type="button" key={k} onClick={() => edit(null, k)}>{p.name || t('OpenID Connect')}</button>)}</div>
        {a.sso.length > 0 && <div class="rows spaced">{a.sso.map((p: any) => <div class="row" key={p.id}><Icon i={KeyRound} /><span class="grow"><strong>{p.name}</strong><small>{p.join ? t('New people can join') : t('Only people with an account')}{p.domains.length ? `, ${p.domains.join(', ')}` : ''}</small></span><button type="button" onClick={() => edit(p, 'other')}>{t('Open')}</button><button type="button" class="plain bad" onClick={() => confirmThen(t('Remove {0}?', p.name), t('People who only sign in this way will need a new password.'), t('Remove'), async () => { await save(a.sso.filter((x: any) => x.id !== p.id)); return true; })}>{t('Remove')}</button></div>)}</div>}
        {a.sso.length > 0 && <label class="check"><input type="checkbox" checked={a.ssoOnly} onChange={(e) => attempt(() => save(a.sso, e.currentTarget.checked))} /><span>{t('Turn off passwords')}<small>{t('Everyone except you must use single sign-on. You keep your password so you can never be locked out.')}</small></span></label>}
      </section>
      <section><h2>{t('Company directory')}</h2><p>{t('Let people sign in with their work name and password from LDAP or Active Directory.')}</p>
        <Form action={t('Save')} run={async (x) => { await put('directory', { on: !!x.on, url: x.url, startTls: !!x.startTls, bindDn: x.bindDn, bindPassword: x.bindPassword, base: x.base, loginAttr: x.loginAttr, emailAttr: x.emailAttr, nameAttr: x.nameAttr, groupAttr: x.groupAttr, join: !!x.join }); toast(t('Saved')); reload(); }}>
          <Check label={t('Use a company directory')} name="on" checked={d.on} />
          <Field label={t('Directory address')} name="url" defaultValue={d.url} placeholder="ldaps://directory.example.com" />
          <Check label={t('Switch to an encrypted connection after connecting (StartTLS)')} name="startTls" checked={d.startTls} hint={t('Not needed when the address starts with ldaps://')} />
          <div class="pair"><Field label={t('Account that can look people up')} name="bindDn" defaultValue={d.bindDn} placeholder="cn=reader,dc=example,dc=com" autocomplete="off" /><Field label={t('Its password')} name="bindPassword" type="password" placeholder={kept(d.bindPasswordSet)} autocomplete="new-password" /></div>
          <Field label={t('Where people are kept')} name="base" defaultValue={d.base} placeholder="ou=people,dc=example,dc=com" />
          <div class="pair"><Field label={t('Work name field')} name="loginAttr" defaultValue={d.loginAttr} hint={t('sAMAccountName for Active Directory')} /><Field label={t('Email field')} name="emailAttr" defaultValue={d.emailAttr} /><Field label={t('Full name field')} name="nameAttr" defaultValue={d.nameAttr} /></div>
          <Field label={t('Copy groups from this field')} name="groupAttr" defaultValue={d.groupAttr} placeholder="memberOf" hint={t('Leave empty to not copy groups. Otherwise people join and leave them each time they sign in.')} />
          <Check label={t('New people can join by themselves')} name="join" checked={d.join} />
        </Form>
      </section>
    </>
  );
}

// ---------- plugins, look and Ask ----------
export function ExtraSettings() {
  const { data: a, reload } = useLoad(() => api<any>('/admin'), []);
  const file = useRef<HTMLInputElement>(null);
  if (!a) return null;
  return (
    <>
      <section><h2>{t('Ask the wiki')}</h2><p>{t('People ask a question and get an answer from pages they can open. It works with any service that speaks the OpenAI chat format, including one running on your own computers.')}</p>
        <Form action={t('Save')} run={async (d) => { await put('ask', { url: d.url, model: d.model, key: d.key }); await loadMe(); toast(t('Saved')); reload(); }}>
          <Field label={t('Service address')} name="url" type="url" defaultValue={a.ask.url} placeholder="http://localhost:11434/v1" hint={t('Leave empty to switch Ask off. The parts of pages that match a question are sent to this service.')} />
          <div class="pair"><Field label={t('Model')} name="model" defaultValue={a.ask.model} /><Field label={t('Key')} name="key" type="password" placeholder={kept(a.ask.keySet)} autocomplete="new-password" /></div>
        </Form></section>
      <section><h2>{t('Plugins')}</h2><p>{t('Plugins add new things to pages. They run with the access of whoever is reading, so only add ones you trust.')}</p>
        <div class="rows">{a.plugins.map((p: any) => <div class="row" key={p.id}><Icon i={Plug} /><span class="grow"><strong>{p.name}</strong><small>{p.about}{p.author ? ` ${p.author}, ${p.version}` : ''}</small></span>{!p.included && <button type="button" class="plain bad" onClick={async () => { await attempt(() => api(`/plugins/${p.id}`, { method: 'DELETE' })); reload(); }}>{t('Remove')}</button>}<button type="button" onClick={async () => { await attempt(() => api(`/plugins/${p.id}`, { method: 'PATCH', body: { on: !p.on } }), p.on ? t('Switched off. Reload to see it.') : t('Switched on. Reload to see it.')); reload(); }}>{p.on ? t('Switch off') : t('Switch on')}</button></div>)}</div>
        <input ref={file} type="file" accept=".zip,application/zip" hidden onChange={async (e) => { const f = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (f && (await attempt(() => api('/plugins', { raw: f }), t('Added. Switch it on when you are ready.')))) reload(); }} />
        <button type="button" class="spaced" onClick={() => file.current?.click()}><Icon i={Upload} size={16} />{t('Add a plugin')}</button></section>
      <section><h2>{t('Your own look')}</h2><p>{t('CSS added here applies to everyone, and to public links.')}</p><Form action={t('Save')} run={async (d) => { await put('css', { css: d.css }); await loadMe(); toast(t('Saved')); }}><textarea name="css" rows={6} class="code-in" aria-label={t('CSS')} spellcheck={false} defaultValue={a.css} placeholder=":root { --act: #1c4563; }" /></Form></section>
    </>
  );
}

// ---------- groups ----------
export function Groups() {
  const { data, reload } = useLoad(() => api<{ id: string; name: string; outside: string; people: Person[] }[]>('/groups'), []);
  const { data: people } = useLoad(() => api<(Person & { disabled?: boolean })[]>('/people'), []);
  const set = async (g: string, p: string, on: boolean) => { await attempt(() => api(`/groups/${g}/people/${p}`, { method: 'PUT', body: { on } })); reload(); };
  return (
    <section><h2>{t('Groups')}</h2><p>{t('Add a group to a space once, instead of adding each person.')}</p>
      <Form action={t('Create group')} run={async (d) => { await api('/groups', { body: { name: d.name } }); reload(); }}><Field label={t('Group name')} name="name" required maxLength={60} placeholder={t('Finance')} /></Form>
      {data?.map((g) => <div class="group" key={g.id}><h3><Icon i={Users} size={16} />{g.name}<button type="button" class="plain bad" onClick={() => confirmThen(t('Delete the group “{0}”?', g.name), t('People in it lose the access it gave them.'), t('Delete group'), async () => { await api(`/groups/${g.id}`, { method: 'DELETE' }); reload(); return true; })}>{t('Delete')}</button></h3>
        {g.outside && <p class="quiet">{t('Kept up to date by your company.')}</p>}
        <div class="chips">{g.people.map((p) => <span class="tag" key={p.id}><Avatar who={p} size={18} />{p.name}{!g.outside && <button type="button" aria-label={t('Remove {0}', p.name)} onClick={() => void set(g.id, p.id, false)}>×</button>}</span>)}
          {!g.outside && <select aria-label={t('Add someone to {0}', g.name)} value="" onChange={(e) => { const v = e.currentTarget.value; e.currentTarget.value = ''; if (v) void set(g.id, v, true); }}><option value="">{t('Add someone')}</option>{people?.filter((p) => !p.disabled && !g.people.some((x) => x.id === p.id)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}</div></div>)}
    </section>
  );
}
