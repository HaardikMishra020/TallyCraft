// The window's page. It only shows the app's state and passes button presses on; the connecting happens in the app itself.
const $ = (id) => document.getElementById(id);
const api = window.connector;

const STATES = {
  connecting: ['Connecting…', 'Reaching your site.', 'idle'],
  connected: ['Connected', 'Your site can reach Tally on this computer. Keep this app running; it can stay in the background.', 'good'],
  unreachable: ['Cannot reach the site', 'Check your internet. It keeps trying by itself.', 'bad'],
  refused: ['The site refused this computer', '', 'bad'],
  stopped: ['Stopped', 'The site shows your computer as offline.', 'idle'],
  off: ['Not paired', '', 'idle'],
};
const RESULTS = { ok: ['Done', 'good'], refused: ['Blocked', 'bad'], 'not sent': ['Not sent', 'warn'], 'no reply': ['No reply from Tally', 'warn'] };

let busy = false;
let portDirty = false; // the port box holds an unsaved number
let checking = false;
let tallyNote = null; // the result of Check Tally, until the next request changes the picture
let repairing = false; // paired, but pairing again with a new key
let last = null;

function render(v) {
  last = v;
  if (document.activeElement !== $('port') && !portDirty) $('port').value = String(v.tallyPort);
  $('port-save').hidden = !portDirty;
  $('guide-port').textContent = String(v.tallyPort);
  if (!checking) {
    $('tally').textContent = tallyNote ?? {
      unknown: 'Tally: not asked yet. Press Check Tally to try the port.',
      answering: `Tally: answering on port ${v.tallyPort}.`,
      'not answering': `Tally: not answering on port ${v.tallyPort}. Open Tally with a company, and check its port (see the guide below).`,
    }[v.tally];
    $('tally').dataset.tone = v.tally === 'not answering' ? 'warn' : v.tally === 'answering' ? 'good' : '';
  }
  if (!v.paired) repairing = false;
  $('pair').hidden = v.paired && !repairing;
  $('linked').hidden = !v.paired || repairing;
  $('cancel-repair').hidden = !repairing;
  // The Tally block sits under the pairing form, or between the site and the recent requests once paired.
  const setup = $('tally-setup');
  if (v.paired && !repairing) { if (setup.nextElementSibling !== $('recent')) $('linked').insertBefore(setup, $('recent')); }
  else if (setup.parentElement !== $('pair')) $('pair').append(setup);
  $('footer').textContent = `Version ${v.version} · catalogue ${v.stamp}${v.tallyPort !== 9000 ? ` · Tally port ${v.tallyPort}` : ''}`;
  if (!v.paired) return;

  const [title, text, tone] = STATES[v.state] ?? STATES.off;
  $('state').dataset.tone = v.state === 'connected' && v.tally === 'not answering' ? 'warn' : tone;
  $('state-title').textContent = title;
  $('state-detail').textContent = v.state === 'refused' ? v.detail
    : v.state === 'connected' && v.tally === 'not answering' ? 'Connected to your site, but Tally on this computer is not answering.'
    : v.state === 'unreachable' && v.detail ? `${text} ${v.detail}.` : text;
  $('refused-actions').hidden = v.state !== 'refused';

  $('site').textContent = new URL(v.site).host;

  const list = $('activity');
  list.replaceChildren(...v.activity.map((a) => {
    const li = document.createElement('li');
    const time = document.createElement('time');
    time.textContent = new Date(a.at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
    const what = document.createElement('span');
    what.textContent = a.times > 1 ? `${a.what} ×${a.times}` : a.what;
    const [label, t] = RESULTS[a.result] ?? [a.result, ''];
    const result = document.createElement('span');
    result.className = 'result';
    result.dataset.tone = t;
    result.textContent = label;
    li.append(time, what, result);
    return li;
  }));
  $('no-activity').hidden = v.activity.length > 0;
  $('autostart').checked = v.startWithWindows;
}

$('paste').addEventListener('click', async () => {
  const key = await api.paste().catch(() => '');
  $('pair-error').hidden = !!key;
  if (key) { $('key').value = key; $('pair-button').focus(); }
  else $('pair-error').textContent = 'The clipboard has no pairing key. Press Copy on the site first.';
});

$('pair-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (busy) return;
  busy = true;
  const button = $('pair-button');
  button.disabled = true; button.textContent = 'Pairing…';
  $('pair-error').hidden = true;
  const r = await api.pair($('key').value);
  busy = false;
  button.disabled = false; button.textContent = 'Pair';
  if (r.error) { $('pair-error').textContent = r.error; $('pair-error').hidden = false; return; }
  $('key').value = '';
  repairing = false;
  if (last) render(last);
});

$('repair').addEventListener('click', () => { repairing = true; $('pair-error').hidden = true; render(last); $('key').focus(); });
$('cancel-repair').addEventListener('click', () => { repairing = false; render(last); });
$('retry').addEventListener('click', () => void api.reconnect());
$('site').addEventListener('click', () => void api.openSite());
$('autostart').addEventListener('change', (e) => void api.startWithWindows(e.target.checked));
$('unpair').addEventListener('click', async () => {
  if (!confirm('Unpair this computer? The site cannot reach Tally here until you pair again with a new key from its Settings.')) return;
  await api.unpair();
});

// Tally port
$('port').addEventListener('input', () => {
  $('port').value = $('port').value.replace(/\D/g, '');
  portDirty = $('port').value !== String(last?.tallyPort ?? '');
  $('port-save').hidden = !portDirty;
  $('port-error').hidden = true;
});
$('port-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!portDirty) return;
  const r = await api.setPort(Number($('port').value));
  if (r.error) { $('port-error').textContent = r.error; $('port-error').hidden = false; return; }
  portDirty = false; tallyNote = null;
  $('port').blur();
  render(await api.view());
});
$('check').addEventListener('click', async () => {
  if (portDirty) { $('port-error').textContent = 'Save the new port first.'; $('port-error').hidden = false; return; }
  checking = true;
  $('check').disabled = true;
  $('tally').textContent = `Asking Tally on port ${last.tallyPort}…`;
  $('tally').dataset.tone = '';
  const r = await api.checkTally();
  checking = false;
  $('check').disabled = false;
  tallyNote = 'companies' in r
    ? (r.companies ? `Tally answered on port ${last.tallyPort}, with ${r.companies} ${r.companies === 1 ? 'company' : 'companies'} open.` : `Tally answered on port ${last.tallyPort}, but no company is open. Open one in Tally.`)
    : `Nothing answered on port ${last.tallyPort}. ${r.problem} See the guide below.`;
  render(await api.view());
  $('tally').dataset.tone = 'companies' in r && r.companies ? 'good' : 'warn';
  setTimeout(() => { tallyNote = null; }, 15000);
});

// Site address
$('site-edit').addEventListener('click', () => {
  $('site-input').value = last.site;
  $('site-view').hidden = true; $('site-form').hidden = false; $('site-error').hidden = true;
  $('site-input').focus(); $('site-input').select();
});
$('site-cancel').addEventListener('click', () => { $('site-form').hidden = true; $('site-view').hidden = false; });
$('site-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const r = await api.setSite($('site-input').value);
  if (r.error) { $('site-error').textContent = r.error; $('site-error').hidden = false; return; }
  $('site-form').hidden = true; $('site-view').hidden = false;
});

// Guide
$('guide-open').addEventListener('click', () => $('guide').showModal());

api.onView(render);
api.view().then(render);
