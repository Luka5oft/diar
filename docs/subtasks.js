// Podúkoly u běžného úkolu (s termínem). Tabulka task_subtasks (supabase/13_kategorie.sql).
// Odškrtnutí podúkolu NEDÁVÁ kredity (databáze k nim nemá žádný trigger). Když jsou všechny
// odškrtnuté, jen se nabídne tlačítko „dokončit úkol“; úkol se sám nedokončí.
// Sekce Projekty (bez termínu, tabulka project_items) je něco jiného.
import { esc, splitSubs } from './categories.js';

const $ = (sel, el = document) => el.querySelector(sel);
const KEY_OPEN = 'diar-subs-open';
const KEY_CACHE = 'diar-subs-cache';
const MAX = 30;
// Termín podúkolu je jen den (bez času), např. „po 14. 12.“. Prošlý termín u nehotového podúkolu je jen zvýrazněný, bez hlášení.
const fmtDue = new Intl.DateTimeFormat('cs-CZ', { weekday: 'short', day: 'numeric', month: 'numeric' });
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export function dueHtml(s) {
  if (!s.due_day) return '';
  const late = !s.done && s.due_day < todayStr();
  return `<span class="sub-due${late ? ' late' : ''}">${esc(fmtDue.format(new Date(`${s.due_day}T12:00:00`)))}</span>`;
}

const S = { map: new Map(), uid: null, open: new Set() };
try { S.open = new Set(JSON.parse(localStorage.getItem(KEY_OPEN) || '[]')); } catch { /* nic */ }
const saveOpen = () => { try { localStorage.setItem(KEY_OPEN, JSON.stringify([...S.open].slice(-200))); } catch { /* nic */ } };

// Řádek „Zbývá: a; b; c“ v poznámce (stejné pravidlo jako rpc task_note_to_subtasks).
export function extractZbyva(note) {
  const lines = String(note ?? '').replace(/\r/g, '').split('\n');
  let state = 0, take = ''; const keep = [];
  for (const ln of lines) {
    if (state === 0 && /^\s*zbývá\s*:/i.test(ln)) { state = 1; take = ln.replace(/^\s*zbývá\s*:\s*/i, ''); }
    else if (state === 1 && ln.trim() !== '') take += `\n${ln}`;
    else { if (state === 1) state = 2; keep.push(ln); }
  }
  if (state === 0) return null;
  const items = splitSubs(take);
  return items.length ? { items, rest: keep.join('\n').trim() } : null;
}
export const hasZbyva = (note) => /^\s*zbývá\s*:/im.test(String(note ?? ''));

// ------------------------------------------------------------ vykreslení u úkolu (seznam, kalendář, dozor)
export function subsHtml(t, { readonly = false } = {}) {
  let items, total, done;
  const sup = t.subs_total !== undefined;                           // řádek z pohledu dozoru
  if (sup) { total = t.subs_total; done = t.subs_done; items = t.subs; }
  else { items = S.map.get(t.id) || []; total = items.length; done = items.filter((x) => x.done).length; }

  if (!total) {
    if (!sup && !readonly && t.status === 'open' && hasZbyva(t.note)) {
      return `<div class="subs conv"><button type="button" class="subs-convert" data-task="${t.id}">✂ Převést „Zbývá:“ z poznámky na podúkoly</button></div>`;
    }
    return '';
  }
  const open = !!items && S.open.has(t.id);
  const pct = Math.round((100 * done) / total);
  const head = items
    ? `<button type="button" class="subs-toggle" data-task="${t.id}" aria-expanded="${open}"><span class="chev" aria-hidden="true">▸</span> Podúkoly ${done}/${total}</button>`
    : `<span class="subs-toggle ro">Podúkoly ${done}/${total}</span>`;
  const rows = (items || []).map((s) => (sup || readonly
    ? `<li class="sub-row ro${s.done ? ' on' : ''}"><span class="sub-box" aria-hidden="true">${s.done ? '✓' : ''}</span><span class="sub-t">${esc(s.title)}</span>${dueHtml(s)}</li>`
    : `<li class="sub-row${s.done ? ' on' : ''}"><button type="button" class="sub-btn" data-sub="${s.id}" role="checkbox" aria-checked="${s.done}"><span class="sub-box" aria-hidden="true">${s.done ? '✓' : ''}</span><span class="sub-t">${esc(s.title)}</span>${dueHtml(s)}</button></li>`)).join('');
  const finish = !sup && !readonly && t.status === 'open' && done === total
    ? `<button type="button" class="subs-finish primary" data-task="${t.id}">✓ Všechno odškrtnuto – dokončit úkol</button>` : '';
  return `<div class="subs${open ? ' open' : ''}" data-task="${t.id}">
    ${head}<div class="subs-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${done}"><i style="width:${pct}%"></i></div>
    ${rows ? `<ul class="subs-list">${rows}</ul>` : ''}${finish}</div>`;
}

// ------------------------------------------------------------ inicializace
export function initSubtasks({ sb, state, toast, errText, refresh, rerender, toggleDone, cats }) {
  const tf = $('#task-form');
  let form = [];                     // řádky editoru: { id?, title, done }
  let orig = new Map();              // id → původní {title, done, sort}
  let removed = [];

  $('#cat-fields').insertAdjacentHTML('afterend', `
    <div id="sub-box" class="sub-box-wrap">
      <label for="sub-input">Podúkoly <span class="muted small">(odděl středníkem, např. „Zbývá: opravit; zapsat; poslat“)</span></label>
      <div class="row">
        <input id="sub-input" class="grow" maxlength="2000" placeholder="opravit; zapsat; poslat" autocomplete="off">
        <button type="button" id="sub-add">Přidat</button>
      </div>
      <ul id="sub-edit-list" class="sub-edit-list"></ul>
      <button type="button" id="sub-from-note" class="link" hidden>✂ Převést „Zbývá:“ z poznámky na podúkoly</button>
      <p id="sub-msg" class="muted small" hidden></p>
    </div>`);

  // ---- data
  async function load() {
    if (!state.user) return;
    if (S.uid !== state.user.id) {
      S.uid = state.user.id; S.map = new Map();
      try {
        const c = JSON.parse(localStorage.getItem(KEY_CACHE) || 'null');
        if (c?.uid === S.uid) for (const r of c.rows) put(r);
      } catch { /* nic */ }
    }
    const rows = [];
    for (let from = 0; from < 3000; from += 1000) {
      const { data, error } = await sb.from('task_subtasks').select('id,task_id,title,done,sort,due_day').order('sort').range(from, from + 999);
      if (error) { console.warn('podúkoly', error); return; }          // SQL 13 chybí nebo offline: zůstane cache
      rows.push(...data);
      if (data.length < 1000) break;
    }
    S.map = new Map();
    for (const r of rows) put(r);
    try { localStorage.setItem(KEY_CACHE, JSON.stringify({ uid: S.uid, rows })); } catch { /* nic */ }
  }
  function put(r) { if (!S.map.has(r.task_id)) S.map.set(r.task_id, []); S.map.get(r.task_id).push(r); }

  // ---- klepání v seznamu (zachycení před obslužnými funkcemi seznamu, ať se úkol neotevře)
  const stop = (e) => { e.stopPropagation(); };
  document.addEventListener('click', async (e) => {
    const box = e.target.closest('.subs');
    if (!box) return;
    stop(e);
    const tog = e.target.closest('.subs-toggle[data-task]');
    if (tog) {
      const id = tog.dataset.task;
      const wrap = tog.closest('.subs');
      const open = !wrap.classList.contains('open');
      wrap.classList.toggle('open', open);
      tog.setAttribute('aria-expanded', String(open));
      if (open) S.open.add(id); else S.open.delete(id);
      saveOpen();
      return;
    }
    const btn = e.target.closest('.sub-btn');
    if (btn) { await toggleSub(btn.dataset.sub); return; }
    const fin = e.target.closest('.subs-finish');
    if (fin) { await toggleDone(fin.dataset.task); return; }
    const conv = e.target.closest('.subs-convert');
    if (conv) {
      const { data, error } = await sb.rpc('task_note_to_subtasks', { p_task: conv.dataset.task });
      if (error) { toast(errText(error)); return; }
      S.open.add(conv.dataset.task); saveOpen();
      await refresh();
      toast(`Vytvořeno podúkolů: ${data}`);
    }
  }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.closest('.subs')) stop(e); }, true);

  async function toggleSub(id) {
    let sub, taskId;
    for (const [tid, list] of S.map) { const f = list.find((x) => x.id === id); if (f) { sub = f; taskId = tid; break; } }
    if (!sub) return;
    sub.done = !sub.done;
    rerender();
    const { error } = await sb.from('task_subtasks').update({ done: sub.done }).eq('id', id);
    if (error) { sub.done = !sub.done; rerender(); toast(errText(error)); return; }
    try { localStorage.setItem(KEY_CACHE, JSON.stringify({ uid: S.uid, rows: [...S.map.values()].flat() })); } catch { /* nic */ }
    const list = S.map.get(taskId);
    const t = state.tasks.find((x) => x.id === taskId);
    if (sub.done && t?.status === 'open' && list.every((x) => x.done)) {
      toast('Všechny podúkoly jsou odškrtnuté. Úkol můžeš dokončit tlačítkem pod nimi.', 5000);
    }
  }

  // ---- editor v dialogu úkolu
  const msg = (text) => { const m = $('#sub-msg'); m.textContent = text || ''; m.hidden = !text; };
  function renderEditor() {
    $('#sub-edit-list').innerHTML = form.map((s, i) => `
      <li data-i="${i}">
        <button type="button" class="sub-box-btn${s.done ? ' on' : ''}" data-act="chk" role="checkbox" aria-checked="${s.done}" aria-label="Hotovo">${s.done ? '✓' : ''}</button>
        <input class="sub-title" value="${esc(s.title)}" maxlength="200" aria-label="Podúkol ${i + 1}">
        <input type="date" class="sub-day" value="${s.due_day || ''}" aria-label="Termín podúkolu ${i + 1} (nepovinný)" title="Termín (nepovinný)">
        <button type="button" data-act="up" aria-label="Výš"${i === 0 ? ' disabled' : ''}>↑</button>
        <button type="button" data-act="down" aria-label="Níž"${i === form.length - 1 ? ' disabled' : ''}>↓</button>
        <button type="button" data-act="rm" aria-label="Odebrat">✕</button>
      </li>`).join('');
    $('#sub-from-note').hidden = !(tf.note.value && extractZbyva(tf.note.value));
  }
  function addTitles(titles, { dedupe = false } = {}) {
    let added = 0;
    for (const t of titles) {
      if (form.length >= MAX) { msg(`Nejvýš ${MAX} podúkolů u jednoho úkolu.`); break; }
      if (dedupe && form.some((x) => x.title.toLowerCase() === t.toLowerCase())) continue;
      form.push({ title: t, done: false, due_day: null }); added++;
    }
    return added;
  }
  function fillDialog(task) {
    form = (task ? (S.map.get(task.id) || []) : []).map((s) => ({ id: s.id, title: s.title, done: s.done, due_day: s.due_day || null }));
    orig = new Map((task ? (S.map.get(task.id) || []) : []).map((s, i) => [s.id, { title: s.title, done: s.done, sort: i + 1, due_day: s.due_day || null }]));
    removed = [];
    $('#sub-input').value = '';
    msg('');
    renderEditor();
  }
  function addFromInput() {
    const parts = splitSubs($('#sub-input').value);
    if (!parts.length) return;
    msg('');
    addTitles(parts);
    $('#sub-input').value = '';
    renderEditor();
  }
  $('#sub-add').addEventListener('click', addFromInput);
  $('#sub-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addFromInput(); } });
  $('#sub-edit-list').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
  $('#sub-edit-list').addEventListener('input', (e) => {
    const li = e.target.closest('li[data-i]');
    if (li && e.target.classList.contains('sub-title')) form[Number(li.dataset.i)].title = e.target.value;
    if (li && e.target.classList.contains('sub-day')) form[Number(li.dataset.i)].due_day = e.target.value || null;
  });
  $('#sub-edit-list').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-act]'); const li = e.target.closest('li[data-i]');
    if (!b || !li) return;
    const i = Number(li.dataset.i);
    if (b.dataset.act === 'chk') form[i].done = !form[i].done;
    else if (b.dataset.act === 'rm') { if (form[i].id) removed.push(form[i].id); form.splice(i, 1); msg(''); }
    else if (b.dataset.act === 'up' && i > 0) [form[i - 1], form[i]] = [form[i], form[i - 1]];
    else if (b.dataset.act === 'down' && i < form.length - 1) [form[i + 1], form[i]] = [form[i], form[i + 1]];
    renderEditor();
  });
  tf.note.addEventListener('input', () => { $('#sub-from-note').hidden = !(tf.note.value && extractZbyva(tf.note.value)); });
  $('#sub-from-note').addEventListener('click', () => {
    const r = extractZbyva(tf.note.value);
    if (!r) return;
    const n = addTitles(r.items);
    tf.note.value = r.rest;
    msg(`Z poznámky přesunuto podúkolů: ${n}. Uloží se s úkolem.`);
    renderEditor();
  });

  // výběr štítku → podúkoly ze šablony (jen přidá chybějící, nic nepřepisuje)
  tf.label_id.addEventListener('change', () => {
    const l = cats.labelOf(tf.label_id.value);
    if (!l?.template?.length) return;
    const n = addTitles(l.template, { dedupe: true });
    msg(n ? `Ze štítku „${l.name}“ přidáno podúkolů: ${n}. Můžeš je tady upravit.` : `Podúkoly ze štítku „${l.name}“ už tu jsou.`);
    renderEditor();
  });

  // Po uložení úkolu: rozdíl proti původnímu stavu (smazat / upravit / přidat).
  async function afterSave(taskId) {
    const pendingText = splitSubs($('#sub-input').value);
    if (pendingText.length) { addTitles(pendingText); $('#sub-input').value = ''; }
    form = form.map((s) => ({ ...s, title: s.title.trim() })).filter((s) => s.title);
    try {
      if (removed.length) {
        const { error } = await sb.from('task_subtasks').delete().in('id', removed);
        if (error) throw error;
      }
      const jobs = [];
      const fresh = [];
      form.forEach((s, i) => {
        const sort = i + 1;
        if (!s.id) { fresh.push({ task_id: taskId, title: s.title.slice(0, 200), done: s.done, sort, due_day: s.due_day || null }); return; }
        const o = orig.get(s.id);
        if (!o || o.title !== s.title || o.done !== s.done || o.sort !== sort || (o.due_day || null) !== (s.due_day || null)) {
          jobs.push(sb.from('task_subtasks').update({ title: s.title.slice(0, 200), done: s.done, sort, due_day: s.due_day || null }).eq('id', s.id));
        }
      });
      if (fresh.length) jobs.push(sb.from('task_subtasks').insert(fresh));
      const res = await Promise.all(jobs);
      const err = res.find((r) => r.error);
      if (err) throw err.error;
    } catch (e) {
      toast(`Úkol je uložený, ale podúkoly ne: ${errText(e)}`, 6000);
    }
  }

  return { load, fillDialog, afterSave };
}
