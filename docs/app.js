import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';
import { initShop, renderShop, applySkin } from './shop.js';
import { initCalendar } from './calendar.js';
import { initAccount, renderAccount, checkMustChange } from './account.js';
import { initAdmin, renderAdmin } from './admin.js';
import { decorateSupCal } from './supcal.js';
import { initProjects, decorateSupProjects } from './projects.js';
import { initCategories, catData, catChip, passes, filterActive } from './categories.js';
import { initSubtasks, subsHtml } from './subtasks.js';
import { initPriprava } from './priprava.js';

// Tmavý režim: jen pro roli dozoru; volba je v profiles.theme (platí na všech zařízeních),
// localStorage je jen rychlá cache proti probliknutí při startu (light / dark / auto).
const THEME_KEY = 'diar-theme';
const darkMq = matchMedia('(prefers-color-scheme: dark)');
const themePref = () => state.profile?.theme || localStorage.getItem(THEME_KEY) || 'light';
function applyTheme(enabled) {
  const pref = enabled ? themePref() : 'light';
  const dark = pref === 'dark' || (pref === 'auto' && darkMq.matches);
  if (dark) document.documentElement.dataset.theme = 'dark'; else delete document.documentElement.dataset.theme;
  $('meta[name=theme-color]')?.setAttribute('content', dark ? '#10131a' : '#6d4aff');
}
darkMq.addEventListener('change', () => applyTheme(isSupervisorOnly()));
import { initPush, renderPush, syncPush, pushOnLogout } from './push.js';

const sb = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
});

initPush(sb, () => state.user);

// ---------------------------------------------------------------- pomocné
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const PRIORITY = { 1: 'Vysoká', 2: 'Střední', 3: 'Nízká' };
const OFFSET_PRESETS = [0, 15, 60, 180, 1440, 2880, 10080];
const DEFAULT_OFFSETS = [0];          // jedno upozornění v čase termínu; předběžná si přidá sama
const CACHE_KEY = 'diar-tasks-cache';

const fmtDateTime = new Intl.DateTimeFormat('cs-CZ', { day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const fmtTime = new Intl.DateTimeFormat('cs-CZ', { hour: '2-digit', minute: '2-digit' });

function offsetLabel(min) {
  if (min === 0) return 'v čase termínu';
  if (min % 10080 === 0) return `${min / 10080} týd.`;
  if (min % 1440 === 0) return `${min / 1440} d`;
  if (min % 60 === 0) return `${min / 60} h`;
  return `${min} min`;
}

function dayDiff(date) {
  const a = new Date(); a.setHours(0, 0, 0, 0);
  const b = new Date(date); b.setHours(0, 0, 0, 0);
  return Math.round((b - a) / 86400000);
}

function dueLabel(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const diff = dayDiff(d);
  const noTime = d.getHours() === 23 && d.getMinutes() === 59;      // úkol „na celý den“ (např. písemka z Přípravy)
  if (diff === 0) return noTime ? 'dnes' : `dnes ${fmtTime.format(d)}`;
  if (diff === 1) return noTime ? 'zítra' : `zítra ${fmtTime.format(d)}`;
  return noTime ? new Intl.DateTimeFormat('cs-CZ', { weekday: 'short', day: 'numeric', month: 'numeric' }).format(d) : fmtDateTime.format(d);
}

// ISO → hodnota pro <input type="datetime-local"> v místním čase
function toLocalInput(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
const fromLocalInput = (v) => (v ? new Date(v).toISOString() : null);

// Řazení: podle celého termínu (den i čas), při stejném čase priorita (1 = vysoká první). Zmeškané navrchu (mají nejstarší termín), bez termínu na konec.
function sortTasks(list) {
  return [...list].sort((a, b) =>
    (a.due_at ? 0 : 1) - (b.due_at ? 0 : 1)
    || (a.due_at && b.due_at ? new Date(a.due_at) - new Date(b.due_at) : 0)
    || a.priority - b.priority
    || new Date(a.created_at ?? 0) - new Date(b.created_at ?? 0));
}

let toastTimer;
function toast(msg, ms = 2500) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), ms);
}

function errText(error) {
  const m = error?.message ?? String(error);
  if (/Invalid login credentials/i.test(m)) return 'Špatný e-mail nebo heslo.';
  if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return 'Není připojení k internetu.';
  return m;
}

// ---------------------------------------------------------------- stav
const state = {
  user: null,
  profile: null,
  tasks: [],
  supervisions: [],
  credits: 0,
  reward: null,        // { remaining, daily_cap, ... } – kolik kreditů ještě dnes může získat
  view: 'tasks',
  showDone: false,
  editing: null,       // úkol v dialogu (null = nový)
  formOffsets: [],
  formTimes: [],
};

// Akce z upozornění (Odložit / Hotovo / otevřít) – počká na přihlášení a načtená data.
let pending = null;
{
  const q = new URLSearchParams(location.search);
  if (q.get('t')) {
    pending = { action: q.get('a') || 'open', task: q.get('t'), min: Number(q.get('m')) || null };
    history.replaceState(null, '', location.pathname);
  }
}

// ---------------------------------------------------------------- přepínání pohledů
function showView(name) {
  state.view = name;
  for (const v of $$('.view')) v.hidden = v.id !== `view-${name}`;
  for (const b of $$('#tabbar button')) b.classList.toggle('active', b.dataset.view === name);
  if (name === 'supervise') renderSupervise();
  if (name === 'admin') renderAdmin();
  if (name === 'settings') renderSettings();
  if (name === 'shop') renderShop();
  if (name === 'calendar') cal.render();
  if (name === 'priprava') prep.render();
  if (name === 'projects') proj.render();
}

// Dozor bez vlastních úkolů: je dozorem a nikdo nesleduje jeho.
function isSupervisorOnly() {
  const uid = state.user?.id;
  return !!uid && state.supervisions.some((s) => s.supervisor_id === uid)
    && !state.supervisions.some((s) => s.owner_id === uid);
}

function showLoggedOut() {
  state.user = null;
  state.supervisions = [];
  applyTheme(false);
  $('#tabbar').hidden = true;
  $('#credits').hidden = true;
  applySkin(null);
  for (const v of $$('.view')) v.hidden = v.id !== 'view-login';
}

// ---------------------------------------------------------------- načtení dat
async function loadAll() {
  const uid = state.user.id;
  const [tasks, sups, credits, profile, reward] = await Promise.all([
    sb.from('tasks').select('*').eq('owner_id', uid),
    sb.from('supervisions').select(
      'owner_id, supervisor_id, share_level,' +
      'owner:profiles!supervisions_owner_id_fkey(display_name),' +
      'supervisor:profiles!supervisions_supervisor_id_fkey(display_name)'),
    sb.rpc('my_credits'),
    sb.from('profiles').select('*').eq('id', uid).single(),
    sb.rpc('my_reward_status'),      // chyba (např. SQL 07 ještě nespuštěné) nevadí
    cats.load(), subs.load(),        // kategorie, štítky, podúkoly (chyba, např. SQL 13 chybí, nevadí)
  ]);
  const err = tasks.error || sups.error || credits.error || profile.error;
  if (err) throw err;

  state.tasks = tasks.data;
  state.supervisions = sups.data;
  state.credits = credits.data ?? 0;
  state.profile = profile.data;
  state.reward = reward.error ? null : (Array.isArray(reward.data) ? reward.data[0] : reward.data) ?? null;
  localStorage.setItem(CACHE_KEY, JSON.stringify({ uid, tasks: state.tasks }));
  $('#offline-note').hidden = true;
}

// Relace zrušená na serveru (např. reset hesla dozorem): čistě zpět na přihlášení.
async function sessionIsDead() {
  try {
    const { data, error } = await sb.auth.getUser();      // dotaz na server
    if (data?.user) return false;
    if (error && !(error.status === 401 || error.status === 403 || /session|jwt|token|not found/i.test(error.message || ''))) return false;  // spíš offline
  } catch { return false; }
  localStorage.removeItem(CACHE_KEY);
  await sb.auth.signOut({ scope: 'local' }).catch(() => {});
  showLoggedOut();
  return true;
}

async function refresh() {
  if (!state.user) return;
  try {
    await loadAll();
  } catch (e) {
    if (await sessionIsDead()) return;
    const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
    if (cached?.uid === state.user.id) state.tasks = cached.tasks;
    $('#offline-note').hidden = false;
    console.warn(e);
  }
  renderAll();
}

// ---------------------------------------------------------------- vykreslení
function renderAll() {
  $('#credits').hidden = false;
  $('b', $('#credits')).textContent = state.credits;
  const supervising = state.supervisions.some((s) => s.supervisor_id === state.user.id);
  $('#tab-supervise').hidden = !supervising;
  $('#tab-admin').hidden = !supervising;
  const sup = isSupervisorOnly();
  $('#tab-tasks').hidden = sup;
  $('#tab-calendar').hidden = sup;
  $('#tab-priprava').hidden = sup;
  $('#tab-projects').hidden = sup;
  $('#tab-shop').hidden = sup;
  $('#credits').hidden = sup;
  $('#theme-section').hidden = !sup;
  if (sup && state.profile?.theme) localStorage.setItem(THEME_KEY, state.profile.theme);
  applyTheme(sup);
  applySkin(sup ? null : state.profile?.skin);
  if (sup && (state.view === 'tasks' || state.view === 'shop' || state.view === 'calendar' || state.view === 'priprava' || state.view === 'projects')) { showView('supervise'); return; }
  renderTasks();
  proj.render();
  if (state.view === 'calendar') cal.render();
  if (state.view === 'shop') renderShop();
  if (state.view === 'supervise') renderSupervise();
  if (state.view === 'settings') renderSettings();
}

function taskItemHtml(t, { readonly = false } = {}) {
  const now = Date.now();
  const overdue = t.status === 'open' && t.due_at && new Date(t.due_at) < now;
  const reminders = t.remind_enabled && ((t.due_at && t.remind_offsets?.length) || t.remind_times?.length);
  const title = t.title == null ? '<i class="muted">skrytý úkol</i>' : esc(t.title);
  return `
    <li class="task p${t.priority}${overdue ? ' overdue' : ''}${t.status === 'done' ? ' is-done' : ''}" data-id="${t.id}"${catData(t)}>
      ${readonly
        ? `<span class="check" aria-hidden="true">${t.status === 'done' ? '✓' : ''}</span>`
        : `<button class="check" type="button" aria-label="${t.status === 'done' ? 'Vrátit mezi nesplněné' : 'Označit jako splněné'}">${t.status === 'done' ? '✓' : ''}</button>`}
      <div class="body"${readonly ? '' : ' role="button" tabindex="0"'}>
        <div class="title">${title}</div>
        <div class="meta">
          <span class="badge p${t.priority}">${PRIORITY[t.priority]}</span>
          ${catChip(t)}
          ${t.due_at ? `<span class="due">${overdue ? '⚠️ po termínu · ' : ''}${dueLabel(t.due_at)}</span>` : ''}
          ${reminders ? '<span title="Upozornění nastaveno">🔔</span>' : ''}
          ${t.recur_kind ? '<span title="Opakuje se">🔁</span>' : ''}
          ${t.status === 'done' && t.done_at ? `<span class="muted">splněno ${fmtDateTime.format(new Date(t.done_at))}</span>` : ''}
        </div>
        ${t.note ? `<div class="note-text">${esc(t.note)}</div>` : ''}
        ${subsHtml(t, { readonly })}
      </div>
    </li>`;
}

// Záloha k push: klidný pruh nahoře a číslo na ikoně aplikace (bez hluku).
function renderOverdue() {
  const late = sortTasks(state.tasks.filter((t) => t.status === 'open' && t.due_at && new Date(t.due_at) < new Date()));
  const el = $('#overdue-note');
  if (el) {
    el.hidden = !late.length;
    if (late.length) {
      const shown = late.slice(0, 3).map((t) => esc(t.title)).join(' · ');
      el.innerHTML = `Po termínu: <b>${late.length}</b> – ${shown}${late.length > 3 ? ' · a další' : ''}`;
    }
  }
  try {
    if (isSupervisorOnly() || !late.length) navigator.clearAppBadge?.();
    else navigator.setAppBadge?.(late.length);
  } catch { /* nepodporováno */ }
}

function renderTasks() {
  cats.renderFilter();
  const open = sortTasks(state.tasks.filter((t) => t.status === 'open' && passes(t)));
  const done = state.tasks.filter((t) => t.status === 'done' && passes(t))
    .sort((a, b) => new Date(b.done_at) - new Date(a.done_at));
  $('#task-list').innerHTML = open.map((t) => taskItemHtml(t)).join('');
  $('#task-empty').hidden = open.length > 0;
  $('#task-empty').textContent = filterActive() && state.tasks.some((t) => t.status === 'open') ? 'V tomhle filtru nic otevřeného není.' : 'Žádné otevřené úkoly 🎉';
  $('#done-list').innerHTML = done.map((t) => taskItemHtml(t)).join('');
  renderOverdue();
  $('#done-list').hidden = !state.showDone;
  $('#toggle-done').textContent = state.showDone ? 'Skrýt splněné' : `Zobrazit splněné (${done.length})`;
}

async function renderSupervise() {
  const box = $('#supervise-content');
  const mine = state.supervisions.filter((s) => s.supervisor_id === state.user.id);
  if (!mine.length) { box.innerHTML = '<p class="empty">Nikoho nesleduješ.</p>'; return; }

  box.innerHTML = '<p class="muted">Načítám…</p>';
  const byOwner = new Map();
  const parts = await Promise.all(mine.map(async (s) => {
    const name = esc(s.owner?.display_name || 'Uživatel');
    if (s.share_level === 'none') {
      return `<section class="card" data-owner="${s.owner_id}"><h2>${name}</h2><p class="muted">${name} sdílení vypnula, kalendář není k dispozici.</p></section>`;
    }
    const { data, error } = await sb.rpc('supervised_tasks', { p_owner: s.owner_id });
    if (error) return `<section class="card" data-owner="${s.owner_id}"><h2>${name}</h2><p class="error">${esc(errText(error))}</p></section>`;
    const open = sortTasks(data.filter((t) => t.status === 'open'));
    const overdue = open.filter((t) => t.due_at && new Date(t.due_at) < Date.now()).length;
    const doneCount = data.length - open.length;
    byOwner.set(s.owner_id, data);
    return `
      <section class="card" data-owner="${s.owner_id}">
        <h2>${name}</h2>
        <p class="muted">${s.share_level === 'full' ? 'Sdílí vše.' : 'Sdílí jen termíny a stav (bez textu úkolů).'}${data.some((t) => t.share_level !== s.share_level) ? ' Některé kategorie jsou sdílené méně nebo vůbec (skryté úkoly se nezobrazují).' : ''}
          Otevřené: <b>${open.length}</b>, po termínu: <b class="${overdue ? 'warn' : ''}">${overdue}</b>, splněné: ${doneCount}</p>
        <ul class="task-list">${open.map((t) => taskItemHtml(t, { readonly: true })).join('') || '<li class="empty">Nic otevřeného.</li>'}</ul>
      </section>`;
  }));
  box.innerHTML = parts.join('');
  decorateSupCal(box, byOwner, taskItemHtml);
  decorateSupProjects(sb, box, mine).catch((e) => console.warn(e));
}

function renderSettings() {
  const f = $('#profile-form');
  f.display_name.value = state.profile?.display_name ?? '';
  $('#profile-email').textContent = state.user.email;

  const mine = state.supervisions.filter((s) => s.owner_id === state.user.id);
  $('#share-section').hidden = !mine.length;
  $('#share-list').innerHTML = mine.map((s) => {
    const name = esc(s.supervisor?.display_name || 'Dozor');
    const opt = (val, label, desc) => `
      <label class="radio">
        <input type="radio" name="share-${s.supervisor_id}" value="${val}" data-sup="${s.supervisor_id}"${s.share_level === val ? ' checked' : ''}>
        <span><b>${label}</b><br><span class="muted small">${desc}</span></span>
      </label>`;
    return `<p>Co může vidět <b>${name}</b>:</p>
      ${opt('none', 'Nic', 'Úkoly jsou jen moje.')}
      ${opt('status', 'Jen termíny a stav', 'Vidí, kolik mám úkolů, kdy a jestli jsou splněné, ale ne o co jde.')}
      ${opt('full', 'Všechno', 'Vidí i názvy a poznámky. Upravovat nemůže.')}`;
  }).join('');
  const th = $('#theme-form');
  if (th) th.theme.value = themePref();
  const pf = $('#notif-prefs');
  pf.quiet.checked = !!state.profile?.quiet_push;
  pf.digest.checked = state.profile?.overdue_digest !== false;
  pf.snooze.value = String(state.profile?.snooze_min ?? 10);
  pf.stale.checked = state.profile?.stale_digest !== false;
  pf.mwd.value = (state.profile?.morning_weekday || '07:00').slice(0, 5);
  pf.mwe.value = (state.profile?.morning_weekend || '10:00').slice(0, 5);
  renderPush(toast);
  cats.renderSettings();
  renderAccount();
}

// ---------------------------------------------------------------- odložení úkolu
function fmtSnooze(min) { return min % 60 === 0 ? `${min / 60} h` : `${min} min`; }

async function snoozeTask(id, minutes) {
  const t = state.tasks.find((x) => x.id === id);
  if (!t) return;
  const at = new Date(Date.now() + minutes * 60000);
  at.setSeconds(0, 0);
  const times = [...(t.remind_times ?? []).filter((x) => new Date(x) > Date.now()), at.toISOString()].slice(-10);
  const { error } = await sb.from('tasks').update({ remind_enabled: true, remind_times: times }).eq('id', id);
  if (error) { toast(errText(error)); return; }
  toast(`Odloženo na ${fmtTime.format(at)}`);
  await refresh();
}

function openSnooze(t) {
  const d = $('#snooze-dialog');
  d.dataset.id = t.id;
  $('#snooze-title').textContent = t.title;
  const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1); tomorrow.setHours(9, 0, 0, 0);
  const opts = [10, 30, 60, 180].map((m) => ({ m, label: fmtSnooze(m) }));
  opts.push({ m: Math.round((tomorrow - Date.now()) / 60000), label: 'zítra v 9:00' });
  $('#snooze-opts').innerHTML = opts.map((o) => `<button type="button" class="chip" data-min="${o.m}">${o.label}</button>`).join('');
  if (!d.open) d.showModal();
}

async function runPending() {
  if (!pending || !state.user) return;
  const { action, task, min } = pending;
  pending = null;
  const t = state.tasks.find((x) => x.id === task);
  if (!t || t.status !== 'open') { toast('Tenhle úkol už je vyřešený'); return; }
  if (action === 'done') await toggleDone(task);
  else if (action === 'snooze') await snoozeTask(task, min || state.profile?.snooze_min || 10);
  else openSnooze(t);
}

// ---------------------------------------------------------------- dialog úkolu
function renderReminderEditor() {
  const all = [...new Set([...OFFSET_PRESETS, ...state.formOffsets])].sort((a, b) => a - b);
  $('#offset-chips').innerHTML = all.map((m) => `
    <button type="button" class="chip${state.formOffsets.includes(m) ? ' on' : ''}" data-min="${m}">${offsetLabel(m)}</button>`).join('');
  $('#time-list').innerHTML = state.formTimes.map((iso, i) => `
    <li>${fmtDateTime.format(new Date(iso))} <button type="button" class="link" data-i="${i}">odebrat</button></li>`).join('');
  $('#remind-box').classList.toggle('disabled', !$('#task-form').remind_enabled.checked);
}

function openTaskDialog(task = null, preset = null) {
  state.editing = task;
  const f = $('#task-form');
  f.reset();
  $('#task-dialog-title').textContent = task ? 'Upravit úkol' : 'Nový úkol';
  f.title.value = task?.title ?? '';
  f.note.value = task?.note ?? '';
  f.due_at.value = toLocalInput(task?.due_at ?? preset?.due_at);
  f.priority.value = String(task?.priority ?? 2);
  f.remind_enabled.checked = task?.remind_enabled ?? true;
  state.formOffsets = [...(task?.remind_offsets ?? DEFAULT_OFFSETS)];
  state.formTimes = [...(task?.remind_times ?? [])];
  $('#delete-task').hidden = !task;
  $('#task-error').hidden = true;
  cal.fillRecurrence(task);
  cats.fillDialog(task);
  subs.fillDialog(task);
  renderReminderEditor();
  $('#task-dialog').showModal();
  if (!task) f.title.focus();
}

async function saveTask(e) {
  e.preventDefault();
  const f = $('#task-form');
  const row = {
    title: f.title.value.trim(),
    note: f.note.value.trim(),
    due_at: fromLocalInput(f.due_at.value),
    priority: Number(f.priority.value),
    remind_enabled: f.remind_enabled.checked,
    remind_offsets: state.formOffsets,
    remind_times: state.formTimes,
  };
  if (!row.title) return;
  const rec = cal.readRecurrence(f, state.editing);
  if (rec.error) { $('#task-error').textContent = rec.error; $('#task-error').hidden = false; return; }
  Object.assign(row, rec.fields, cats.readDialog());
  if (!state.editing) row.id = crypto.randomUUID();      // id známe předem kvůli podúkolům
  const q = state.editing
    ? sb.from('tasks').update(row).eq('id', state.editing.id)
    : sb.from('tasks').insert(row);
  const { error } = await q;
  if (error) {
    $('#task-error').textContent = errText(error);
    $('#task-error').hidden = false;
    return;
  }
  await subs.afterSave(state.editing ? state.editing.id : row.id);
  $('#task-dialog').close();
  await refresh();
}

async function deleteTask() {
  if (!state.editing) return;
  if (state.editing.recur_kind && state.editing.status === 'open') { cal.askDelete(state.editing); return; }
  // potvrzení přímo v tlačítku (bez systémového dialogu)
  const btn = $('#delete-task');
  if (btn.dataset.confirm !== '1') {
    btn.dataset.confirm = '1';
    btn.textContent = 'Opravdu smazat?';
    setTimeout(() => { btn.dataset.confirm = ''; btn.textContent = 'Smazat'; }, 3000);
    return;
  }
  btn.dataset.confirm = '';
  btn.textContent = 'Smazat';
  const { error } = await sb.from('tasks').delete().eq('id', state.editing.id);
  if (error) { toast(errText(error)); return; }
  $('#task-dialog').close();
  await refresh();
}

async function toggleDone(id) {
  const t = state.tasks.find((x) => x.id === id);
  if (!t) return;
  const status = t.status === 'done' ? 'open' : 'done';
  const before = state.credits;
  const { error } = await sb.from('tasks').update({ status }).eq('id', id);
  if (error) { toast(errText(error)); return; }
  await refresh();
  if (status !== 'done') return;
  const next = cal.nextInfo(t);       // u opakování: kdy je další výskyt
  if (state.credits > before) { toast(`Splněno! +${state.credits - before} ⭐${next}`, next ? 5000 : 2500); return; }
  const { data: rw } = await sb.from('task_rewards').select('outcome').eq('task_id', id).maybeSingle();
  if (rw?.outcome === 'too_fast') toast(`Splněno ✓ Za úkol splněný hned po vytvoření se kredity nepřidávají.${next}`, 6000);
  else if (rw?.outcome === 'too_early') toast(`Splněno ✓ Kredity jsou jen za opakování, jehož termín už nastal.${next}`, 6000);
  else if (rw?.outcome === 'daily_cap') toast(`Splněno ✓ Dnešní kredity už máš všechny. Zítra se zase počítají.${next}`, 6000);
  else toast(`Splněno ✓${next}`, next ? 5000 : 2500);
}

// ---------------------------------------------------------------- události
function bindEvents() {
  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    $('#login-error').hidden = true;
    const { error } = await sb.auth.signInWithPassword({ email: f.email.value.trim(), password: f.password.value });
    if (error) {
      $('#login-error').textContent = errText(error);
      $('#login-error').hidden = false;
    }
  });

  $('#logout').addEventListener('click', async () => {
    await pushOnLogout();
    localStorage.removeItem(CACHE_KEY);
    for (const k of Object.keys(localStorage)) if (k.startsWith('diar-prep-cache-') || k.startsWith('diar-prep-exams-')) localStorage.removeItem(k);
    await sb.auth.signOut();
  });

  $('#tabbar').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-view]');
    if (b) showView(b.dataset.view);
  });

  $('#add-task').addEventListener('click', () => openTaskDialog());
  $('#toggle-done').addEventListener('click', () => { state.showDone = !state.showDone; renderTasks(); });

  for (const list of ['#task-list', '#done-list']) {
    $(list).addEventListener('click', (e) => {
      const li = e.target.closest('li.task');
      if (!li) return;
      if (e.target.closest('.check')) toggleDone(li.dataset.id);
      else if (e.target.closest('.body')) openTaskDialog(state.tasks.find((t) => t.id === li.dataset.id));
    });
    $(list).addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const li = e.target.closest('li.task');
      if (li && e.target.closest('.body')) openTaskDialog(state.tasks.find((t) => t.id === li.dataset.id));
    });
  }

  $('#task-form').addEventListener('submit', saveTask);
  $('#cancel-task').addEventListener('click', () => $('#task-dialog').close());
  $('#delete-task').addEventListener('click', deleteTask);
  $('#task-form').remind_enabled.addEventListener('change', renderReminderEditor);

  $('#offset-chips').addEventListener('click', (e) => {
    const c = e.target.closest('.chip');
    if (!c) return;
    const m = Number(c.dataset.min);
    state.formOffsets = state.formOffsets.includes(m)
      ? state.formOffsets.filter((x) => x !== m)
      : [...state.formOffsets, m].slice(-10);
    renderReminderEditor();
  });
  $('#add-offset').addEventListener('click', () => {
    const v = Number($('#custom-offset-value').value);
    if (!v || v < 1) return;
    const m = v * Number($('#custom-offset-unit').value);
    if (!state.formOffsets.includes(m) && state.formOffsets.length < 10) state.formOffsets.push(m);
    $('#custom-offset-value').value = '';
    renderReminderEditor();
  });
  $('#add-time').addEventListener('click', () => {
    const iso = fromLocalInput($('#custom-time').value);
    if (!iso || state.formTimes.length >= 10) return;
    if (!state.formTimes.includes(iso)) state.formTimes.push(iso);
    state.formTimes.sort();
    $('#custom-time').value = '';
    renderReminderEditor();
  });
  $('#time-list').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-i]');
    if (!b) return;
    state.formTimes.splice(Number(b.dataset.i), 1);
    renderReminderEditor();
  });

  $('#profile-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const display_name = e.target.display_name.value.trim();
    const { error } = await sb.from('profiles').update({ display_name }).eq('id', state.user.id);
    if (error) { toast(errText(error)); return; }
    toast('Uloženo');
    await refresh();
  });

  $('#share-list').addEventListener('change', async (e) => {
    const r = e.target.closest('input[type=radio]');
    if (!r) return;
    const { error } = await sb.from('supervisions')
      .update({ share_level: r.value })
      .eq('owner_id', state.user.id)
      .eq('supervisor_id', r.dataset.sup);
    toast(error ? errText(error) : 'Sdílení změněno');
    await refresh();
  });

  $('#theme-form').addEventListener('change', async (e) => {
    const v = e.target.value;
    localStorage.setItem(THEME_KEY, v);
    if (state.profile) state.profile.theme = v;
    applyTheme(isSupervisorOnly());
    const { error } = await sb.from('profiles').update({ theme: v }).eq('id', state.user.id);
    toast(error ? errText(error) : 'Vzhled uložen pro všechna zařízení');
  });

  $('#notif-prefs').addEventListener('change', async (e) => {
    const f = e.currentTarget;
    const { error } = await sb.from('profiles')
      .update({ quiet_push: f.quiet.checked, snooze_min: Number(f.snooze.value), overdue_digest: f.digest.checked,
        stale_digest: f.stale.checked,
        morning_weekday: f.mwd.value, morning_weekend: f.mwe.value })
      .eq('id', state.user.id);
    toast(error ? errText(error) : 'Uloženo');
    await refresh();
  });

  $('#snooze-opts').addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-min]');
    if (!b) return;
    const id = $('#snooze-dialog').dataset.id;
    $('#snooze-dialog').close();
    await snoozeTask(id, Number(b.dataset.min));
  });
  $('#snooze-done').addEventListener('click', async () => {
    const id = $('#snooze-dialog').dataset.id;
    $('#snooze-dialog').close();
    await toggleDone(id);
  });
  $('#snooze-close').addEventListener('click', () => $('#snooze-dialog').close());

  // zpráva ze service workeru (klepnutí na upozornění / tlačítka Odložit, Hotovo)
  navigator.serviceWorker?.addEventListener('message', (e) => {
    const m = e.data;
    if (m?.type !== 'notif-action' || !m.task) return;
    pending = { action: m.action, task: m.task, min: m.min };
    runPending();
  });

  // obnovit data při návratu do aplikace (jiné zařízení mohlo něco změnit)
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); else if (state.user) renderOverdue(); });
  window.addEventListener('online', refresh);
  setInterval(() => { if (!document.hidden && state.user) renderOverdue(); }, 60000);
}

// ---------------------------------------------------------------- start
async function onSession(session) {
  if (!session) { showLoggedOut(); return; }
  if (state.user?.id === session.user.id) return;   // jen obnova tokenu
  state.user = session.user;
  $('#tabbar').hidden = false;
  showView('tasks');
  await refresh();
  syncPush();
  checkMustChange();
  runPending();
}

bindEvents();
initShop({ sb, state, toast, errText, refresh });
initAccount({ sb, state, toast, errText });
initAdmin({ sb, state, toast, errText });
const repaint = () => { renderTasks(); proj.paint(); if (state.view === 'calendar') cal.render(); };
const rerenderLists = () => { renderTasks(); if (state.view === 'calendar') cal.render(); };
const cats = initCategories({ sb, state, toast, errText, refresh, repaint });
const subs = initSubtasks({ sb, state, toast, errText, refresh, rerender: rerenderLists, toggleDone, cats });
const cal = initCalendar({ sb, state, toast, errText, refresh, taskItemHtml, openTaskDialog, toggleDone });
const prep = initPriprava({ sb, state, toast, errText, refresh, cats });
cal.setMarks(prep.marks);
const proj = initProjects({ sb, state, toast, errText, refresh, openTaskDialog, cats });
$('#credits').addEventListener('click', () => showView('shop'));
sb.auth.onAuthStateChange((_event, session) => {
  // nevolat Supabase přímo v callbacku (doporučení supabase-js)
  setTimeout(() => onSession(session), 0);
});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').then((reg) => reg.update()).catch((e) => console.warn('SW', e));
}
