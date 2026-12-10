// Push upozornění: zapnutí na zařízení, uložení odběru, zkouška, odhlášení.
import { VAPID_PUBLIC_KEY } from './push-config.js';

let sb = null;
let getUser = () => null;
let busy = false;

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const env = {
  isIOS: /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1),
  isStandalone: () => window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches,
  supported: () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window,
  keyMissing: () => !VAPID_PUBLIC_KEY || VAPID_PUBLIC_KEY.startsWith('DOPLNIT'),
};

function urlBase64ToBytes(b64) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}
const bufToB64 = (buf) => {
  const bytes = new Uint8Array(buf);
  let s = ''; for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

function deviceLabel() {
  const ua = navigator.userAgent;
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad'
    : /Windows/.test(ua) ? 'Windows' : /Macintosh/.test(ua) ? 'Mac' : /Android/.test(ua) ? 'Android' : 'Zařízení';
  const br = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox'
    : /Safari\//.test(ua) ? 'Safari' : '';
  return [os, br].filter(Boolean).join(' · ');
}

async function currentSub() {
  if (!env.supported()) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

function sameKey(sub) {
  const k = sub.options?.applicationServerKey;
  return !k || bufToB64(k) === VAPID_PUBLIC_KEY;
}

async function saveSub(sub) {
  const j = sub.toJSON();
  const { error } = await sb.rpc('register_push', {
    p_endpoint: sub.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth, p_label: deviceLabel(),
  });
  if (error) throw error;
}

async function subscribe() {
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub)) { await sub.unsubscribe(); sub = null; }
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToBytes(VAPID_PUBLIC_KEY),
    });
  }
  await saveSub(sub);
  return sub;
}

// ---- veřejné API --------------------------------------------------------
export function initPush(client, userGetter) { sb = client; getUser = userGetter; }

// Po přihlášení / startu: udrž odběr aktuální (a obnov ho, když ho systém zahodil)
export async function syncPush() {
  try {
    if (!sb || !getUser() || !env.supported() || env.keyMissing()) return;
    if (Notification.permission !== 'granted') return;
    if (env.isIOS && !env.isStandalone()) return;
    await subscribe();
  } catch (e) { console.warn('push sync', e); }
}

// Před odhlášením: toto zařízení nemá dál dostávat upozornění tohoto účtu
export async function pushOnLogout() {
  try {
    const sub = await currentSub();
    if (!sub) return;
    await sb.rpc('unregister_push', { p_endpoint: sub.endpoint });
    await sub.unsubscribe();
  } catch (e) { console.warn('push logout', e); }
}

export async function renderPush(toast = () => {}) {
  const box = $('#push-box');
  if (!box || !getUser()) return;
  const html = (h) => { box.innerHTML = h; };

  if (env.keyMissing()) {
    return html('<p class="muted">Upozornění zatím nejsou nastavena (chybí VAPID klíč v <code>push-config.js</code>).</p>');
  }
  if (env.isIOS && !env.isStandalone()) {
    return html(`
      <div class="warnbox"><b>Na iPhonu upozornění fungují jen z aplikace na ploše.</b></div>
      <ol>
        <li>Otevři tuto stránku v <b>Safari</b> (ne v jiném prohlížeči).</li>
        <li>Klepni na <b>Sdílet</b> (čtverec se šipkou) → <b>Přidat na plochu</b> → Přidat.</li>
        <li>Spusť <b>Diář z plochy</b>, přihlas se a v Nastavení zapni upozornění.</li>
      </ol>
      <p class="muted small">Potřebuješ iOS 16.4 nebo novější. Přihlášení v Safari se do aplikace z plochy nepřenáší.</p>`);
  }
  if (!env.supported()) {
    return html('<p class="muted">Tento prohlížeč upozornění nepodporuje. Zkus aktuální Safari, Chrome nebo Edge.</p>');
  }

  const perm = Notification.permission;
  const sub = await currentSub();
  const on = perm === 'granted' && !!sub;

  let devices = [];
  try {
    const r = await sb.from('push_subscriptions').select('device_label, created_at').order('created_at');
    devices = r.data ?? [];
  } catch { /* offline */ }
  const list = devices.length
    ? `<ul class="devices">${devices.map((d) => `<li>📱 ${esc(d.device_label || 'Zařízení')}</li>`).join('')}</ul>` : '';

  if (perm === 'denied') {
    return html(`
      <div class="warnbox">Upozornění jsou v tomto zařízení zablokovaná.</div>
      <p class="muted small">${env.isIOS
        ? 'iPhone: Nastavení → Oznámení → Diář → Povolit oznámení.'
        : 'V adresním řádku klikni na ikonu zámku → Oznámení → Povolit, a načti stránku znovu.'}</p>${list}`);
  }

  let diagLine = '';
  try {
    const r = await (await caches.open('diar-diag')).match('last-push');
    if (r) {
      const d = await r.json();
      const tm = new Date(d.t).toLocaleString('cs-CZ', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });
      const bd = d.badge === null ? 'číslo nebylo v upozornění' : d.ok ? `číslo na ikoně nastaveno (${d.badge})` : d.api ? `číslo se nepodařilo nastavit ${esc(d.err)}` : 'zařízení číslo v pozadí nepodporuje';
      diagLine = `<p class="muted small">Poslední upozornění: ${tm} · ${bd} · verze ${esc(d.v)}</p>`;
    } else diagLine = '<p class="muted small">Zatím nepřišlo žádné upozornění na tomto zařízení.</p>';
  } catch { /* bez diagnostiky */ }

  html(`
    <p class="push-status">${on ? '<span class="ok">✓ Upozornění jsou na tomto zařízení zapnutá.</span>' : 'Na tomto zařízení zatím nejsou zapnutá.'}</p>
    <div class="row">
      ${on
        ? '<button type="button" id="push-test">Poslat zkoušku</button><button type="button" id="push-off">Vypnout na tomto zařízení</button>'
        : '<button type="button" id="push-on" class="primary">Zapnout upozornění</button>'}
    </div>
    <p class="muted small">Zapni je na každém zařízení zvlášť (iPhone, Mac, práce). Upozornění přijde na všechna zapnutá.</p>
    ${list}${diagLine}`);

  $('#push-on')?.addEventListener('click', async (e) => {
    if (busy) return; busy = true; e.target.disabled = true;
    try {
      const res = await Notification.requestPermission();   // musí být přímo z kliknutí
      if (res === 'granted') { await subscribe(); toast('Upozornění zapnuta'); }
    } catch (err) { console.warn(err); toast('Zapnutí se nepovedlo: ' + (err.message || err)); }
    busy = false; renderPush(toast);
  });
  $('#push-off')?.addEventListener('click', async () => {
    if (busy) return; busy = true;
    await pushOnLogout(); toast('Upozornění vypnuta');
    busy = false; renderPush(toast);
  });
  $('#push-test')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    const { data, error } = await sb.functions.invoke('send-reminders', { body: { test: true } });
    e.target.disabled = false;
    if (error) toast('Zkouška selhala (je funkce nasazená?)');
    else toast(data?.sent ? 'Zkouška odeslána' : 'Žádné zařízení neodpovědělo');
  });
}
