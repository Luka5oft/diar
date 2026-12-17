// Kalendář (měsíc / týden) a opakující se úkoly.
// Všechno kolem kalendáře a formuláře opakování je tady; app.js jen volá initCalendar().
// Opakování samotné řeší databáze (supabase/09_opakovani.sql): další výskyt vznikne po splnění
// předchozího. Kalendář proto ukazuje skutečné úkoly a navíc orientačně (jen ve zobrazení,
// nic se neukládá) další plánované výskyty.

import { passes, catData } from './categories.js';

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const DAYS = ['Po', 'Út', 'St', 'Čt', 'Pá', 'So', 'Ne'];          // ISO 1..7
const UNITS = { day: ['den', 'dny', 'dní'], week: ['týden', 'týdny', 'týdnů'], month: ['měsíc', 'měsíce', 'měsíců'] };
export const fmtMonth = new Intl.DateTimeFormat('cs-CZ', { month: 'long', year: 'numeric' });
export const fmtDayLong = new Intl.DateTimeFormat('cs-CZ', { weekday: 'long', day: 'numeric', month: 'numeric' });
export const fmtShort = new Intl.DateTimeFormat('cs-CZ', { day: 'numeric', month: 'numeric' });
export const fmtTime = new Intl.DateTimeFormat('cs-CZ', { hour: '2-digit', minute: '2-digit' });

const p2 = (n) => String(n).padStart(2, '0');
export const ymd = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
export const startOfDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
export const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
export const isoDow = (d) => (d.getDay() + 6) % 7 + 1;                   // 1 = pondělí
export const mondayOf = (d) => addDays(startOfDay(d), 1 - isoDow(d));
const unitWord = (kind, n) => UNITS[kind][n === 1 ? 0 : n >= 2 && n <= 4 ? 1 : 2];

// Stejné pravidlo jako next_occurrence() v databázi, ale bez „po teď“ – jen pro náhled v kalendáři.
export function projectNext(due, t) {
  const every = Number(t.recur_every) || 1;
  if (t.recur_kind === 'day') return addDays(due, every);
  if (t.recur_kind === 'week') return addDays(due, 7 * every);
  if (t.recur_kind === 'month') {
    const x = new Date(due);
    const dom = x.getDate();
    x.setDate(1); x.setMonth(x.getMonth() + every);
    x.setDate(Math.min(dom, new Date(x.getFullYear(), x.getMonth() + 1, 0).getDate()));
    return x;
  }
  if (t.recur_kind === 'weekdays' && t.recur_days?.length) {
    for (let i = 1; i <= 7; i++) { const x = addDays(due, i); if (t.recur_days.includes(isoDow(x))) return x; }
  }
  return null;
}

// Pruh „Po termínu“ nad kalendářem: počet + po klepnutí seznam zmeškaných otevřených úkolů
// (nejstarší první). Sdílí Bára i Dozor; Dozor dostává už vyfiltrovaná data ze sdílení.
export function overdueHtml(tasks, isOpen, taskItemHtml, readonly) {
  const now = Date.now();
  const late = tasks.filter((t) => t.status === 'open' && t.due_at && new Date(t.due_at) < now)
    .sort((a, b) => new Date(a.due_at) - new Date(b.due_at) || a.priority - b.priority);
  if (!late.length) return '';
  return `<div class="cal-overdue">
    <button type="button" class="od-toggle" data-od aria-expanded="${isOpen}">⚠️ Po termínu: <b>${late.length}</b><span class="od-arrow" aria-hidden="true">${isOpen ? '▴' : '▾'}</span></button>
    ${isOpen ? `<ul class="task-list">${late.map((t) => taskItemHtml(t, { readonly })).join('')}</ul>` : ''}
  </div>`;
}

export function initCalendar({ sb, state, toast, errText, refresh, taskItemHtml, openTaskDialog, toggleDone }) {
  let marks = null;   // { get(den) → poznámka|null, load() } z Přípravy; jen označení písemek, nic dalšího
  const cal = { od: false, mode: 'month', cursor: startOfDay(new Date()), selected: ymd(new Date()) };

  // Změna dne při otevřené aplikaci (návrat do popředí): vybraný den i kurzor zpět na dnešek.
  let calDay = ymd(new Date());
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    const now = ymd(new Date());
    if (now === calDay) return;
    calDay = now;
    cal.cursor = startOfDay(new Date()); cal.selected = now;
    if (typeof render === 'function') render();
  });

  // ------------------------------------------------------------ vložení do stránky
  const css = document.createElement('link');
  css.rel = 'stylesheet'; css.href = 'calendar.css';
  document.head.append(css);

  $('#tab-tasks').insertAdjacentHTML('afterend', '<button data-view="calendar" id="tab-calendar">📅<span>Kalendář</span></button>');
  $('#view-tasks').insertAdjacentHTML('afterend', `
    <main id="view-calendar" class="view" hidden>
      <div class="cal-bar">
        <button type="button" id="cal-prev" aria-label="Předchozí">‹</button>
        <h2 id="cal-title"></h2>
        <button type="button" id="cal-next" aria-label="Další">›</button>
      </div>
      <div class="cal-bar2">
        <div class="seg" role="group" aria-label="Zobrazení">
          <button type="button" data-mode="month">Měsíc</button>
          <button type="button" data-mode="week">Týden</button>
        </div>
        <button type="button" id="cal-today">Dnes</button>
      </div>
      <div id="cal-overdue"></div>
      <div id="cal-body"></div>
    </main>`);

  $('#task-form fieldset').insertAdjacentHTML('beforebegin', `
    <fieldset id="recur-box">
      <legend>🔁 Opakování</legend>
      <select id="recur-kind" aria-label="Opakování">
        <option value="">Neopakovat</option>
        <option value="day">Po dnech (např. každý den)</option>
        <option value="weekdays">Vybrané dny v týdnu</option>
        <option value="week">Po týdnech</option>
        <option value="month">Po měsících</option>
      </select>
      <div id="recur-more" hidden>
        <div class="row" id="recur-every-row">
          <label class="inline">Interval <input type="number" id="recur-every" min="1" max="365" value="1" class="narrow"></label>
          <span id="recur-unit"></span>
        </div>
        <div class="chips" id="recur-days">${DAYS.map((n, i) => `<button type="button" class="chip" data-d="${i + 1}">${n}</button>`).join('')}</div>
        <label>Opakovat do (nepovinné) <input type="date" id="recur-until"></label>
        <p class="muted small">Další výskyt se objeví, až tenhle splníš. Kredity ⭐ jsou jen za výskyt, jehož termín je dnes nebo už byl.</p>
      </div>
    </fieldset>`);

  // ------------------------------------------------------------ formulář opakování
  let formDays = [];
  function syncRecurUi() {
    const kind = $('#recur-kind').value;
    $('#recur-more').hidden = !kind;
    $('#recur-every-row').hidden = !kind || kind === 'weekdays';
    $('#recur-days').hidden = kind !== 'weekdays';
    if (kind && kind !== 'weekdays') $('#recur-unit').textContent = unitWord(kind, Number($('#recur-every').value) || 1);
    $$('#recur-days .chip').forEach((c) => c.classList.toggle('on', formDays.includes(Number(c.dataset.d))));
  }
  $('#recur-kind').addEventListener('change', syncRecurUi);
  $('#recur-every').addEventListener('input', syncRecurUi);
  $('#recur-days').addEventListener('click', (e) => {
    const c = e.target.closest('.chip');
    if (!c) return;
    const d = Number(c.dataset.d);
    formDays = formDays.includes(d) ? formDays.filter((x) => x !== d) : [...formDays, d].sort();
    syncRecurUi();
  });

  function fillRecurrence(task) {
    $('#recur-kind').value = task?.recur_kind ?? '';
    $('#recur-every').value = String(task?.recur_every ?? 1);
    $('#recur-until').value = task?.recur_until ?? '';
    formDays = [...(task?.recur_days ?? [])];
    $('#delete-choice')?.remove();
    syncRecurUi();
  }

  // Vrací { fields } k uložení, nebo { error }. Když opakování nepoužíváš, do dotazu se nic nepřidá
  // (aplikace tak funguje i dřív, než spustíš SQL 09).
  function readRecurrence(form, editing) {
    const kind = $('#recur-kind').value;
    if (!kind) return { fields: editing?.recur_kind ? { recur_kind: null, recur_until: null } : {} };
    if (!form.due_at.value) return { error: 'Opakování potřebuje termín.' };
    if (kind === 'weekdays' && !formDays.length) return { error: 'Vyber aspoň jeden den v týdnu.' };
    return {
      fields: {
        recur_kind: kind,
        recur_every: kind === 'weekdays' ? 1 : Math.min(365, Math.max(1, Number($('#recur-every').value) || 1)),
        recur_days: kind === 'weekdays' ? formDays : [],
        recur_until: $('#recur-until').value || null,
      },
    };
  }

  // Smazání výskytu opakování: jen tento / celá řada.
  function askDelete(task) {
    $('#delete-choice')?.remove();
    $('#delete-task').hidden = true;
    $('#task-dialog .actions').insertAdjacentHTML('beforebegin', `
      <div id="delete-choice" class="delete-choice">
        <p><b>Tohle je opakující se úkol.</b></p>
        <button type="button" data-scope="one">Jen tento (další výskyt zůstane)</button>
        <button type="button" data-scope="series" class="danger">Celou řadu (smazat všechny nesplněné)</button>
        <button type="button" data-scope="back" class="link">Zpět</button>
      </div>`);
    $('#delete-choice').scrollIntoView({ block: 'nearest' });
    $('#delete-choice').addEventListener('click', async (e) => {
      const b = e.target.closest('button[data-scope]');
      if (!b) return;
      if (b.dataset.scope === 'back') { $('#delete-choice').remove(); $('#delete-task').hidden = false; return; }
      const { error } = await sb.rpc('delete_occurrence', { p_id: task.id, p_scope: b.dataset.scope });
      if (error) { toast(errText(error)); return; }
      $('#task-dialog').close();
      toast(b.dataset.scope === 'one' ? 'Výskyt smazán' : 'Řada smazána');
      await refresh();
    });
  }

  // Po splnění: kdy je další výskyt (pro hlášku „Splněno!“)
  function nextInfo(task) {
    if (!task?.recur_kind) return '';
    const nx = state.tasks.find((x) => x.series_id === task.series_id && x.status === 'open' && x.due_at);
    return nx ? ` Další: ${fmtShort.format(new Date(nx.due_at))} ${fmtTime.format(new Date(nx.due_at))}` : ' Opakování skončilo.';
  }

  // ------------------------------------------------------------ data kalendáře
  // Mapa den → položky. Skutečné úkoly + orientační plánované výskyty (jen nesplněné řady).
  function itemsByDay(rangeStart, rangeEnd) {
    const map = new Map();
    const put = (d, it) => { const k = ymd(d); if (!map.has(k)) map.set(k, []); map.get(k).push(it); };
    for (const t of state.tasks) {
      if (!t.due_at || !passes(t)) continue;
      const d = new Date(t.due_at);
      if (d >= rangeStart && d < rangeEnd) put(d, { t, projected: false });
    }
    for (const t of state.tasks) {
      if (t.status !== 'open' || !t.recur_kind || !t.due_at || !passes(t)) continue;
      let d = new Date(t.due_at);
      const until = t.recur_until ? new Date(`${t.recur_until}T23:59:59`) : null;
      for (let i = 0; i < 400; i++) {
        d = projectNext(d, t);
        if (!d || d >= rangeEnd || (until && d > until)) break;
        if (d >= rangeStart) put(d, { t, projected: true, at: d });
      }
    }
    for (const list of map.values()) {
      list.sort((a, b) => new Date(a.at ?? a.t.due_at) - new Date(b.at ?? b.t.due_at) || a.t.priority - b.t.priority);
    }
    return map;
  }

  // ------------------------------------------------------------ vykreslení
  function dotsHtml(list) {
    const shown = list.slice(0, 4);
    return shown.map(({ t, projected }) =>
      `<i class="dot ${projected ? 'dp' : t.status === 'done' ? 'dn' : `d${t.priority}`}"${catData(t)}></i>`).join('')
      + (list.length > 4 ? `<span class="more">+${list.length - 4}</span>` : '');
  }

  function dayPanelHtml(key, list) {
    const d = new Date(`${key}T12:00:00`);
    const rows = list.map((it) => it.projected
      ? `<li class="task planned p${it.t.priority}"><span class="check" aria-hidden="true">🔁</span>
           <div class="body"><div class="title">${esc(it.t.title)}</div>
           <div class="meta"><span>plánováno ${fmtTime.format(it.at)}</span></div></div></li>`
      : taskItemHtml(it.t)).join('');
    return `
      <section class="cal-day" data-day="${key}">
        <div class="cal-day-head">
          <h3>${esc(fmtDayLong.format(d))}${marks?.get(key) != null ? ` <span class="cal-exam-tag">✎ písemka${marks.get(key) ? `: ${esc(marks.get(key))}` : ''}</span>` : ''}</h3>
          <button type="button" class="cal-add" data-day="${key}">+ Přidat</button>
        </div>
        <ul class="task-list">${rows || '<li class="empty">Nic naplánovaného.</li>'}</ul>
      </section>`;
  }

  function renderMonth(box) {
    const first = new Date(cal.cursor.getFullYear(), cal.cursor.getMonth(), 1);
    const gridStart = mondayOf(first);
    const rows = Math.ceil((isoDow(first) - 1 + new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()) / 7);
    const gridEnd = addDays(gridStart, rows * 7);
    const map = itemsByDay(gridStart, gridEnd);
    const todayKey = ymd(new Date());
    $('#cal-title').textContent = fmtMonth.format(first);
    let cells = '';
    for (let i = 0; i < rows * 7; i++) {
      const d = addDays(gridStart, i);
      const k = ymd(d);
      const list = map.get(k) ?? [];
      const cls = ['cal-cell', d.getMonth() !== first.getMonth() && 'other', k === todayKey && 'today', k === cal.selected && 'sel'].filter(Boolean).join(' ');
      cells += `<button type="button" class="${cls}" data-day="${k}" aria-label="${d.getDate()}. ${d.getMonth() + 1}., úkolů: ${list.length}">
        <span class="n">${d.getDate()}</span><span class="dots">${dotsHtml(list)}</span>${marks?.get(k) != null ? '<span class="cal-exam" title="Písemka">✎</span>' : ''}</button>`;
    }
    box.innerHTML = `
      <div class="cal-grid cal-head">${DAYS.map((n) => `<span>${n}</span>`).join('')}</div>
      <div class="cal-grid">${cells}</div>
      ${dayPanelHtml(cal.selected, map.get(cal.selected) ?? itemsByDay(new Date(`${cal.selected}T00:00:00`), new Date(`${cal.selected}T23:59:59`)).get(cal.selected) ?? [])}`;
  }

  function renderWeek(box) {
    const start = mondayOf(cal.cursor);
    const end = addDays(start, 7);
    const map = itemsByDay(start, end);
    const last = addDays(start, 6);
    $('#cal-title').textContent = `${fmtShort.format(start)} – ${fmtShort.format(last)} ${last.getFullYear()}`;
    box.innerHTML = Array.from({ length: 7 }, (_, i) => {
      const k = ymd(addDays(start, i));
      return `<div class="${k === ymd(new Date()) ? 'week-today' : ''}">${dayPanelHtml(k, map.get(k) ?? [])}</div>`;
    }).join('');
  }

  function render() {
    $$('.seg button').forEach((b) => b.classList.toggle('on', b.dataset.mode === cal.mode));
    const box = $('#cal-body');
    if (cal.mode === 'month') renderMonth(box); else renderWeek(box);
    $('#cal-overdue').innerHTML = overdueHtml(state.tasks.filter(passes), cal.od, taskItemHtml, false);
    if (marks && !cal.marksLoaded) {      // značky písemek se načtou jednou na pozadí a pak se kalendář překreslí
      cal.marksLoaded = true;
      marks.load().then((ok) => { if (ok) render(); else cal.marksLoaded = false; });
    }
  }

  // ------------------------------------------------------------ události
  function move(dir) {
    const c = cal.cursor;
    cal.cursor = cal.mode === 'month' ? new Date(c.getFullYear(), c.getMonth() + dir, 1) : addDays(c, 7 * dir);
    if (cal.mode === 'month') cal.selected = ymd(cal.cursor);
    render();
  }
  $('#cal-prev').addEventListener('click', () => move(-1));
  $('#cal-next').addEventListener('click', () => move(1));
  $('#cal-today').addEventListener('click', () => { cal.cursor = startOfDay(new Date()); cal.selected = ymd(new Date()); render(); });
  $('.seg').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-mode]');
    if (!b) return;
    cal.mode = b.dataset.mode;
    cal.cursor = new Date(`${cal.selected}T12:00:00`);
    render();
  });

  function onTaskClick(e) {
    const li = e.target.closest('li.task:not(.planned)');
    if (!li) return;
    if (e.target.closest('.check')) toggleDone(li.dataset.id);
    else if (e.target.closest('.body')) openTaskDialog(state.tasks.find((t) => t.id === li.dataset.id));
  }
  function onTaskKey(e) {
    if (e.key !== 'Enter') return;
    const li = e.target.closest('li.task:not(.planned)');
    if (li && e.target.closest('.body')) openTaskDialog(state.tasks.find((t) => t.id === li.dataset.id));
  }
  $('#cal-overdue').addEventListener('click', (e) => {
    if (e.target.closest('[data-od]')) { cal.od = !cal.od; render(); return; }
    onTaskClick(e);
  });
  $('#cal-overdue').addEventListener('keydown', onTaskKey);
  $('#cal-body').addEventListener('click', (e) => {
    const cell = e.target.closest('.cal-cell');
    if (cell) { cal.selected = cell.dataset.day; render(); return; }

    const add = e.target.closest('.cal-add');
    if (add) {
      const d = new Date(`${add.dataset.day}T09:00:00`);
      if (ymd(d) === ymd(new Date()) && d < new Date()) { d.setTime(Date.now() + 3600000); d.setMinutes(0, 0, 0); }
      openTaskDialog(null, { due_at: d.toISOString() });
      return;
    }
    onTaskClick(e);
  });
  $('#cal-body').addEventListener('keydown', onTaskKey);

  syncRecurUi();
  const setMarks = (m) => { marks = m; };
  return { render, setMarks, fillRecurrence, readRecurrence, askDelete, nextInfo };
}
