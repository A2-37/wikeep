import { Download, Laptop, Lock, Smartphone } from 'lucide';
import { useState } from 'preact/hooks';
import { type Me, ago, api, attempt, count, exact, loadMe, t, toast, useLoad } from './lib.ts';
import { Check, Choice, Copy, Field, Form, Icon, confirmThen } from './ui.tsx';

const put = (part: string, body: object = {}) => api(`/admin/${part}`, { method: 'PUT', body });

/** "Mozilla/5.0 (Windows NT 10.0; …) Chrome/140" is Chrome on Windows to a person. */
export function device(agent: string): { name: string; phone: boolean } {
  const has = (re: RegExp) => re.test(agent);
  const browser = has(/Edg\w*\//) ? 'Edge' : has(/OPR\//) ? 'Opera' : has(/SamsungBrowser/) ? 'Samsung Internet' : has(/Firefox\/|FxiOS/) ? 'Firefox' : has(/Chrome\/|CriOS/) ? 'Chrome' : has(/Safari\//) ? 'Safari' : '';
  const system = has(/iPhone/) ? 'iPhone' : has(/iPad/) ? 'iPad' : has(/Android/) ? 'Android' : has(/Windows/) ? 'Windows' : has(/Mac OS X|Macintosh/) ? 'Mac' : has(/CrOS/) ? 'ChromeOS' : has(/Linux/) ? 'Linux' : '';
  return { name: browser && system ? t('{0} on {1}', browser, system) : browser || system || t('Unknown device'), phone: has(/iPhone|Android.*Mobile/) };
}

interface Device { id: string; made: number; seen: number; ip: string; agent: string; way: string; here: boolean }
/** Where someone is signed in, so a lost phone can be signed out from anywhere. */
export function Devices() {
  const { data, reload } = useLoad(() => api<Device[]>('/me/sessions'), []);
  if (!data) return null;
  const others = data.filter((d) => !d.here);
  return (
    <section><h2>{t('Where you are signed in')}</h2>
      <div class="rows">{data.map((d) => { const { name, phone } = device(d.agent); return (
        <div class="row" key={d.id}><Icon i={phone ? Smartphone : Laptop} /><span class="grow"><strong>{name}</strong><small title={exact(d.seen)}>{d.here ? t('This device') : t('Last used {0}.', ago(d.seen))}{d.ip ? `, ${d.ip}` : ''}{d.way && d.way !== 'password' && d.way !== 'directory' ? `, ${d.way}` : ''}</small></span>
          {!d.here && <button type="button" onClick={async () => { await attempt(() => api(`/me/sessions/${d.id}`, { method: 'DELETE' }), t('Signed out')); reload(); }}>{t('Sign out')}</button>}</div>); })}</div>
      {others.length > 1 && <button type="button" class="spaced" onClick={async () => { await attempt(() => api('/me/sessions', { method: 'DELETE' }), t('Signed out')); reload(); }}>{t('Sign out everywhere else')}</button>}
    </section>
  );
}
export function MyData() {
  return <section><h2>{t('Your data')}</h2><p>{t('Everything this wiki knows about you, in one file.')}</p><a class="button" href="/api/me/data" download><Icon i={Download} size={16} />{t('Download')}</a></section>;
}

// ---------- rules an owner sets for everyone ----------
export function RulesSettings({ me }: { me: Me }) {
  const { data: a, reload } = useLoad(() => api<any>('/admin'), []);
  const { data: people } = useLoad(() => api<any[]>('/people'), []);
  if (!a) return null;
  const without = people?.filter((p) => !p.disabled && p.passwordOnly).length ?? 0;
  return (
    <section><h2>{t('Rules for everyone')}</h2>
      <Form key={JSON.stringify(a.rules)} action={t('Save')} run={async (d) => { await put('rules', { twoStep: !!d.twoStep, signOutDays: Number(d.days), publicLinks: !!d.publicLinks, spaces: d.spaces, exports: d.exports, trashDays: Number(d.trashDays) }); await loadMe(); toast(t('Saved')); reload(); }}>
        <Check label={t('Everyone needs two-step sign-in')} name="twoStep" checked={a.rules.twoStep} hint={a.rules.twoStep || !without ? t('People who use single sign-on are not asked, because their provider checks them already.') : count(without, '{0} person does not have it yet. They set it up the next time they open the wiki.', '{0} people do not have it yet. They set it up the next time they open the wiki.')} />
        <Check label={t('Pages can be shared with a public link')} name="publicLinks" checked={a.rules.publicLinks} hint={t('If off, links that were made earlier stop working too.')} />
        <div class="pair">
          <Field label={t('Signed out after')} hint={t('Days without a visit.')} name="days" type="number" min={1} max={365} required defaultValue={String(a.rules.signOutDays)} />
          <Choice label={t('Who can create spaces')} name="spaces" value={a.rules.spaces} options={[['everyone', t('Everyone except guests')], ['admins', t('Admins only')]]} />
          <Choice label={t('Who can export a space')} name="exports" value={a.rules.exports} options={[['readers', t('Everyone who can read it')], ['managers', t('Only people who manage it')]]} />
        </div>
        <Choice label={t('Delete pages in the trash for good')} name="trashDays" value={String(a.rules.trashDays)} options={[['0', t('Never')], ['30', t('After 30 days')], ['90', t('After 90 days')], ['365', t('After a year')]]} />
      </Form>
      {!me.user.twoStep && me.user.hasPassword && <p class="quiet">{t('Turn on two-step sign-in for yourself first.')}</p>}
    </section>
  );
}

/** Lets a company's own system add and remove people. */
export function AutomaticAccounts() {
  const { data: a, reload } = useLoad(() => api<any>('/admin'), []);
  const [key, setKey] = useState('');
  if (!a) return null;
  const make = () => attempt(async () => { setKey(((await put('scim', { on: true })) as { key: string }).key); reload(); });
  return (
    <section><h2>{t('Automatic accounts')}</h2><p>{t('Okta, Microsoft Entra and other systems that speak SCIM can add people and groups here, and remove them the moment they leave.')}</p>
      {a.scim.on || key ? <>
        <h3>{t('Address')}</h3><Copy text={a.scim.address} label={t('Copy address')} />
        {key && <><p><strong>{t('Copy this key now.')}</strong>{' '}{t('It is not shown again.')}</p><Copy text={key} label={t('Copy key')} /></>}
        <button type="button" onClick={() => confirmThen(t('Make a new key?'), t('The old key stops working at once.'), t('Make a new key'), async () => { await make(); return true; })}>{t('Make a new key')}</button>{' '}
        <button type="button" class="plain bad" onClick={async () => { await attempt(() => put('scim', { on: false }), t('Switched off')); setKey(''); reload(); }}>{t('Switch off')}</button>
      </> : <button type="button" onClick={() => void make()}>{t('Switch on')}</button>}
    </section>
  );
}

/** Private spaces are closed to admins, so when everyone who managed one has left, somebody has to be able to pick it up. */
export function LeftSpaces() {
  const { data, reload } = useLoad(() => api<{ id: string; name: string; pages: number }[]>('/spaces/left'), []);
  if (!data?.length) return null;
  return (
    <section><h2>{t('Private spaces nobody manages')}</h2><p>{t('Everyone who managed these has left. Taking one over lets you open it, and is written down in the activity list.')}</p>
      <div class="rows">{data.map((s) => <div class="row" key={s.id}><Icon i={Lock} /><span class="grow"><strong>{s.name}</strong><small>{count(s.pages, '{0} page', '{0} pages')}</small></span><button type="button" onClick={async () => { await attempt(() => api(`/spaces/${s.id}/adopt`, { method: 'POST' }), t('You manage it now')); reload(); void loadMe(); }}>{t('Take over')}</button></div>)}</div>
    </section>
  );
}

/** Copies in storage that speaks S3. Only for the owner, because the copies hold everything. */
export function AwaySettings() {
  const { data: a, reload } = useLoad(() => api<any>('/admin'), []);
  const [on, setOn] = useState<boolean | null>(null);
  if (!a?.away) return null;
  const s = a.away;
  const now = a.copies.away;
  return (
    <section><h2>{t('Copies in cloud storage')}</h2><p>{t('Sends the daily copy to storage outside this computer. Works with Amazon S3, Cloudflare R2, Backblaze B2, MinIO and others that speak S3.')}</p>
      {s.fixed ? <p class="quiet">{t('This is set where the wiki is started, so it can only be changed there.')}</p> : <Form key={String(s.on)} action={t('Save')} run={async (d) => { await put('away', { on: !!d.on, endpoint: d.endpoint ?? s.endpoint, region: d.region ?? s.region, bucket: d.bucket ?? s.bucket, folder: d.folder ?? s.folder, keyId: d.keyId ?? s.keyId, secret: d.secret ?? '', phrase: d.phrase ?? '', unlock: !!d.unlock, keep: Number(d.keep ?? s.keep) }); toast(t('Saved')); setOn(null); reload(); }}>
        <label class="check"><input type="checkbox" name="on" value="1" checked={on ?? s.on} onChange={(e) => setOn(e.currentTarget.checked)} /><span>{t('Send the copy every day')}</span></label>
        {(on ?? s.on) && <>
          <div class="pair"><Field label={t('Storage address')} name="endpoint" type="url" required defaultValue={s.endpoint} placeholder="https://s3.eu-central-1.amazonaws.com" /><Field label={t('Region')} name="region" defaultValue={s.region} placeholder="eu-central-1" class="short" /></div>
          <div class="pair"><Field label={t('Bucket')} name="bucket" required defaultValue={s.bucket} autocomplete="off" /><Field label={t('Folder in it')} name="folder" defaultValue={s.folder} autocomplete="off" /></div>
          <div class="pair"><Field label={t('Access key ID')} name="keyId" required defaultValue={s.keyId} autocomplete="off" /><Field label={t('Secret access key')} name="secret" type="password" required={!s.secretSet} placeholder={s.secretSet ? '••••••••' : ''} autocomplete="new-password" /></div>
          <Field label={t('Passphrase, if you want one')} name="phrase" type="password" minLength={10} placeholder={s.phraseSet ? '••••••••' : ''} autocomplete="new-password" hint={t('Locks everything before it leaves this computer. Nobody can open the copies without it, not even you, so write it down somewhere safe.')} />
          {s.phraseSet && <Check label={t('Stop locking new copies')} name="unlock" />}
          <Field label={t('Copies to keep')} name="keep" type="number" min={1} max={3650} defaultValue={String(s.keep)} class="tiny" />
        </>}
      </Form>}
      {now && <p class={now.trouble ? 'error' : 'quiet'}>{now.sending ? t('Sending a copy now…') : now.trouble ? t('The last copy was not sent: {0}', now.trouble) : now.at ? t('Last sent {0}.', ago(now.at)) : t('Nothing sent yet.')}</p>}
    </section>
  );
}
