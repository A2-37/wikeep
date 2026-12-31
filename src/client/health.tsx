import { CircleAlert, CircleCheck, Lightbulb, TriangleAlert } from 'lucide';
import { type Me, ago, api, attempt, count, exact, size, t, tx, useLoad } from './lib.ts';
import { link } from './shell.tsx';
import { Icon } from './ui.tsx';

interface Check { id: string; state: 'ok' | 'tip' | 'warn' | 'bad'; n?: number; m?: number; at?: number; text?: string }
const MARK = { ok: CircleCheck, tip: Lightbulb, warn: TriangleAlert, bad: CircleAlert };
const ORDER = ['bad', 'warn', 'tip', 'ok'];

/** What each check means, and what to do about it. */
function say(c: Check, latest: { url: string } | null): [title: string, more?: any] {
  const wiki = (text: string) => <a {...link('/settings/wiki')}>{text}</a>;
  const from = c.at ? t('It is from {0}.', ago(c.at)) : '';
  switch (c.id) {
    case 'saving': return c.state === 'ok' ? [t('Changes are stored')] : [t('Changes cannot be stored'), <>{t('Nothing is lost while Wikeep keeps running, so do not stop it.')}{' '}{c.text}</>];
    case 'disk': { const left = t('{0} of {1} is free.', size(c.n!), size(c.m!)); return c.state === 'ok' ? [t('There is room on the disk'), left] : c.state === 'warn' ? [t('The disk is filling up'), left] : [t('The disk is almost full'), <>{left}{' '}{t('Once it is full, changes and copies cannot be stored.')}</>]; }
    case 'copies': return c.state === 'ok' ? [t('A copy is made every day'), c.at ? <>{t('The newest one:')}{' '}{ago(c.at)}</> : t('The first one follows soon.')] : c.state === 'bad' ? [t('The last copy failed'), c.text] : c.text === 'old' ? [t('The newest copy is old'), from] : [t('No daily copies are made'), tx('A mistake or a broken disk could cost you the wiki. {0}', wiki(t('Switch them on')))];
    case 'away': return c.state === 'ok' ? [t('Copies go to your cloud storage'), c.at ? <>{t('The newest one:')}{' '}{ago(c.at)}</> : t('The first one follows soon.')] : c.state === 'bad' ? [t('The last copy did not reach your cloud storage'), c.text] : c.state === 'warn' ? [t('The newest copy in your cloud storage is old'), from] : [t('Copies are only on this computer'), tx('If its disk breaks, they are gone too. {0}', wiki(t('Send them to cloud storage')))];
    case 'https': return c.state === 'ok' ? [t('The connection is encrypted')] : [t('The connection is not encrypted'), t('Passwords and pages can be read along the way. Put Wikeep behind something that adds HTTPS, such as Caddy.')];
    case 'proxy': return [t('Something in front of Wikeep passes requests on, but Wikeep was not told to trust it'), t('So everyone looks like the same visitor, and shares one limit for wrong passwords. Start Wikeep with --behind-proxy.')];
    case 'mail': return c.state === 'ok' ? [t('Email is set up')] : c.state === 'warn' ? [t('The last email could not be sent'), c.text] : [t('Email is not set up'), t('People cannot set a new password by themselves, and hear about notices only here.')];
    case 'hooks': return [t('Some chat connections do not work'), c.text];
    case 'search': return c.state === 'ok' ? [t('Search knows every page')] : [t('Search is catching up'), count(c.n!, '{0} page to go', '{0} pages to go')];
    case 'twostep': return [t('Some admins sign in with only a password'), t('{0} of {1}. Ask them to turn on two-step sign-in, or make it a rule for everyone.', String(c.n), String(c.m))];
    case 'log': return [count(c.n!, '{0} problem in the last day', '{0} problems in the last day'), t('You find them below, and in full in the log.')];
    case 'update': return [t('Wikeep {0} is out', c.text!), latest && <a href={latest.url} target="_blank" rel="noopener">{t('See what is new')}</a>];
    default: return [c.id, c.text];
  }
}

export function HealthSettings({ me }: { me: Me }) {
  const { data: h, error, reload } = useLoad(() => api<any>('/admin/health'), []);
  if (error) return <p class="error">{error.message}</p>;
  if (!h) return null;
  const checks = (h.checks as Check[]).slice().sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state));
  const open = checks.filter((c) => c.state === 'bad' || c.state === 'warn').length;
  const f = h.facts;
  return (
    <>
      <section><h2>{open ? count(open, '{0} thing needs a look', '{0} things need a look') : t('Everything works')}</h2>
        <ul class="checks">{checks.map((c) => { const [title, more] = say(c, h.updates.latest); return <li key={c.id} class={c.state}><Icon i={MARK[c.state]} size={18} /><span><strong>{title}</strong>{more && <small>{more}</small>}</span></li>; })}</ul></section>
      {h.problems.length > 0 && <section><h2>{t('Latest problems')}</h2><div class="table"><table><thead><tr><th>{t('When')}</th><th>{t('What')}</th></tr></thead><tbody>{h.problems.map((p: any, n: number) => <tr key={n}><td title={exact(p.at)}>{ago(p.at)}</td><td>{p.text}</td></tr>)}</tbody></table></div></section>}
      <section><h2>{t('Details')}</h2><dl class="facts small">
        {([[t('Version'), f.version], [t('Running since'), ago(f.started)], [t('Database'), size(f.sizes.db)], [t('Files'), size(f.sizes.files)], [t('Memory in use'), size(f.memory)], [t('Pages open now'), String(f.pages)], [t('Longest wait'), t('{0} ms', Math.round(f.delay))], ['Node.js', f.node], [t('System'), f.system]] as [string, string][]).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
      </dl><p class="quiet">{tx('Everything is kept in {0}', <code>{f.data}</code>)}</p></section>
      {me.user.role === 'owner' && <section><h2>{t('New versions')}</h2><label class="check"><input type="checkbox" checked={h.updates.on} onChange={async (e) => { await attempt(() => api('/admin/updates', { method: 'PUT', body: { on: e.currentTarget.checked } }), t('Saved')); reload(); }} /><span>{t('Say here when there is a new version of Wikeep')}<small>{t('Asks GitHub once a day. Nothing about your wiki is sent along.')}</small></span></label></section>}
    </>
  );
}
