// Záložka Příprava: týdenní rozvrh (řádky = hodiny, sloupce = Po–Pá) a témata hodin pro každý týden.
// Data jsou v prep_rows / prep_slots / prep_topics (supabase/15_priprava.sql), vidí je jen vlastník (RLS),
// dozor k nim nemá přístup. Nemá žádný vliv na úkoly, kredity ani upozornění.
// app.js jen volá initPriprava() a prep.render() při přepnutí na záložku.

import { DAYS, ymd, startOfDay, addDays, isoDow, mondayOf } from './calendar.js';

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const NDAYS = 5;
const DEFAULT_ROWS = ['1', '2', '3', '4', '5', '6', '7–8'];
const HISTORY_WEEKS = 12;      // tolik týdnů zpět se načítá kvůli návrhům a „jako minulý týden“
const FUTURE_WEEKS = 8;

const fmtDM = (d) => `${d.getDate()}. ${d.getMonth() + 1}.`;
function weekTitle(mon) {
  const fri = addDays(mon, NDAYS - 1);
  return mon.getMonth() === fri.getMonth()
    ? `${mon.getDate()}. – ${fmtDM(fri)} ${fri.getFullYear()}`
    : `${fmtDM(mon)} – ${fmtDM(fri)} ${fri.getFullYear()}`;
}
function defaultWeek() {
  const t = startOfDay(new Date());
  return mondayOf(isoDow(t) > NDAYS ? addDays(t, 8 - isoDow(t)) : t);   // o víkendu rovnou příští týden
}

export function initPriprava({ sb, state, toast, errText, refresh, cats }) {
  const S = {
    uid: null, rows: [], slots: [], topics: new Map(),   // topics: `${slotId}|${week}` → { id, topic }
    sxTask: new Map(),  // `${slotId}|${week}` → id úkolu založeného z písemky
    tpl: [], tplLoaded: false, lblCats: [], lblList: [], lblSel: null, lblNew: false,   // šablona podúkolů písemky
    sx: new Map(),      // `${slotId}|${week}` → poznámka (písemka na konkrétní hodině)
    exams: new Map(),   // 'YYYY-MM-DD' → poznámka (den označený jako písemka)
    week: defaultWeek(), day: Math.min(isoDow(new Date()), NDAYS), mode: 'week', offline: false, loaded: false,
  };
  const key = (slotId, wk) => `${slotId}|${wk}`;
  const slotAt = (rowId, dow) => S.slots.find((s) => s.row_id === rowId && s.dow === dow);
  const wk = (d = S.week) => ymd(d);
  const cacheKey = () => `diar-prep-cache-${S.uid}`;

  // ------------------------------------------------------------ vložení do stránky
  const css = document.createElement('link');
  css.rel = 'stylesheet'; css.href = 'priprava.css';
  document.head.append(css);

  const after = $('#tab-calendar') || $('#tab-tasks');
  after.insertAdjacentHTML('afterend', '<button data-view="priprava" id="tab-priprava">📚<span>Příprava</span></button>');
  $('#view-calendar').insertAdjacentHTML('afterend', `
    <main id="view-priprava" class="view prep" hidden>
      <div id="prep-note" class="note" hidden></div>
      <div class="cal-bar">
        <button type="button" id="prep-prev" aria-label="Předchozí týden">‹</button>
        <h2 id="prep-title"></h2>
        <button type="button" id="prep-next" aria-label="Další týden">›</button>
      </div>
      <div class="cal-bar2">
        <div class="seg" role="group" aria-label="Režim">
          <button type="button" data-mode="week">Témata</button>
          <button type="button" data-mode="edit">Rozvrh</button>
          <button type="button" data-mode="exams">Písemky</button>
        </div>
        <button type="button" id="prep-today">Tento týden</button>
      </div>
      <div id="prep-body"></div>
    </main>`);
  document.body.insertAdjacentHTML('beforeend', `
    <dialog id="prep-topic-dialog">
      <form id="prep-topic-form" method="dialog">
        <h2 id="prep-topic-title"></h2>
        <p class="muted small" id="prep-topic-sub"></p>
        <label>Téma hodiny <textarea name="topic" rows="3" maxlength="500"></textarea></label>
        <div class="chips" id="prep-sugg"></div>
        <label class="prep-examcheck"><input type="checkbox" name="exam"> ✎ Písemka v této hodině</label>
        <div id="prep-examinfo" class="muted small" hidden><span id="prep-examinfo-t"></span> <button type="button" id="prep-examlabel" class="link" hidden></button></div>
        <label id="prep-examnote-wrap" hidden>Čeho se týká (nepovinné, jinak se vezme téma) <input name="examnote" maxlength="100" autocomplete="off" placeholder="např. zlomky"></label>
        <p id="prep-topic-error" class="error" hidden></p>
        <div class="row actions">
          <button type="button" id="prep-topic-del" class="danger" hidden>Smazat</button>
          <span class="grow"></span>
          <button type="button" id="prep-topic-cancel">Zrušit</button>
          <button type="submit" class="primary">Uložit</button>
        </div>
        <button type="button" id="prep-topic-next" class="link">Uložit i na příští týden</button>
      </form>
    </dialog>
    <dialog id="prep-exam-dialog">
      <form id="prep-exam-form" method="dialog">
        <h2 id="prep-exam-title"></h2>
        <label>Poznámka (nepovinná) <input name="note" maxlength="100" placeholder="např. M8A, zlomky" autocomplete="off"></label>
        <p id="prep-exam-error" class="error" hidden></p>
        <div class="row actions">
          <button type="button" id="prep-exam-del" class="danger" hidden>Odznačit</button>
          <span class="grow"></span>
          <button type="button" id="prep-exam-cancel">Zrušit</button>
          <button type="submit" class="primary">Označit</button>
        </div>
      </form>
    </dialog>
    <dialog id="prep-slot-dialog">
      <form id="prep-slot-form" method="dialog">
        <h2 id="prep-slot-title"></h2>
        <label>Třída / předmět <input name="label" maxlength="60" placeholder="např. M8A" autocomplete="off"></label>
        <div class="chips" id="prep-labels"></div>
        <p id="prep-slot-error" class="error" hidden></p>
        <div class="row actions">
          <button type="button" id="prep-slot-del" class="danger" hidden>Volná hodina</button>
          <span class="grow"></span>
          <button type="button" id="prep-slot-cancel">Zrušit</button>
          <button type="submit" class="primary">Uložit</button>
        </div>
      </form>
    </dialog>`);

  // ------------------------------------------------------------ načtení dat
  async function load() {
    S.uid = state.user.id;
    const from = wk(addDays(S.week, -7 * HISTORY_WEEKS));
    const to = wk(addDays(S.week, 7 * FUTURE_WEEKS));
    const exP = loadExams();
    const [r, s, t] = await Promise.all([
      sb.from('prep_rows').select('id,label,sort').order('sort').order('created_at'),
      sb.from('prep_slots').select('id,row_id,dow,label'),
      sb.from('prep_topics').select('id,slot_id,week,topic').gte('week', from).lte('week', to).limit(5000),
    ]);
    await exP;
    const err = r.error || s.error || t.error;
    if (err) {
      S.offline = true;
      if (!S.loaded) {
        try {
          const c = JSON.parse(localStorage.getItem(cacheKey()) || 'null');
          if (c) { S.rows = c.rows; S.slots = c.slots; S.topics = new Map(c.topics); S.loaded = true; }
        } catch { /* bez cache */ }
      }
      return;
    }
    S.offline = false; S.loaded = true;
    S.rows = r.data; S.slots = s.data;
    S.topics = new Map(t.data.map((x) => [key(x.slot_id, x.week), { id: x.id, topic: x.topic }]));
    saveCache();
  }
  async function loadExams() {
    S.uid = state.user.id;
    Promise.all([sb.from('prep_exam_settings').select('label_id').maybeSingle(), sb.from('task_labels').select('id,category_id,name').order('sort')])
      .then(([st, ls]) => { if (!st.error) S.lblSel = st.data?.label_id || null; if (!ls.error) S.lblList = ls.data || []; });
    const [r, x, sl] = await Promise.all([
      sb.from('prep_exams').select('day,note').limit(2000),
      sb.from('prep_slot_exams').select('slot_id,week,note,task_id').limit(5000),
      S.loaded ? Promise.resolve({ data: S.slots }) : sb.from('prep_slots').select('id,row_id,dow,label'),
    ]);
    if (r.error || x.error || sl.error) {
      if (!S.exams.size && !S.sx.size) {
        try { const c = JSON.parse(localStorage.getItem(examKey()) || '{}'); S.exams = new Map(c.d || []); S.sx = new Map(c.s || []); S.mslots = c.l || []; } catch { /* bez cache */ }
      }
      return false;
    }
    S.exams = new Map(r.data.map((e) => [e.day, e.note]));
    S.sx = new Map(x.data.map((e) => [key(e.slot_id, e.week), e.note]));
    S.sxTask = new Map(x.data.filter((e) => e.task_id).map((e) => [key(e.slot_id, e.week), e.task_id]));
    S.mslots = sl.data;
    saveExamCache();
    return true;
  }
  function saveExamCache() {
    try { localStorage.setItem(examKey(), JSON.stringify({ d: [...S.exams], s: [...S.sx], l: S.mslots || S.slots })); } catch { /* plné úložiště */ }
  }
  const examKey = () => `diar-prep-exams-${S.uid}`;
  function saveCache() {
    try { localStorage.setItem(cacheKey(), JSON.stringify({ rows: S.rows, slots: S.slots, topics: [...S.topics] })); } catch { /* plné úložiště */ }
  }
  async function reload(extra) {
    await load();
    paint();
    if (extra) extra();
  }

  // ------------------------------------------------------------ vykreslení
  const rowsSorted = () => [...S.rows].sort((a, b) => a.sort - b.sort);
  const isCurrentWeek = () => wk() === wk(mondayOf(new Date()));
  const todayDow = () => (isCurrentWeek() ? Math.min(isoDow(new Date()), 9) : 0);

  function cellHtml(row, dow) {
    const slot = slotAt(row.id, dow);
    const edit = S.mode === 'edit';
    const attrs = `data-row="${row.id}" data-dow="${dow}"`;
    if (!slot) {
      return edit ? `<button type="button" class="prep-cell free" ${attrs} aria-label="Přidat hodinu">＋</button>` : '<span class="prep-free" aria-hidden="true"></span>';
    }
    if (edit) return `<button type="button" class="prep-cell" ${attrs}><b>${esc(slot.label)}</b></button>`;
    const tp = S.topics.get(key(slot.id, wk()))?.topic;
    const ex = S.sx.get(key(slot.id, wk()));
    const tag = ex == null ? '' : `<em class="prep-exam">✎ písemka${ex ? `: ${esc(ex)}` : ''}</em>`;
    return `<button type="button" class="prep-cell${tp ? '' : ' no-topic'}${ex == null ? '' : ' has-exam'}" ${attrs}><b>${esc(slot.label)}</b>${tag}${tp ? `<span>${esc(tp)}</span>` : '<span class="plus">＋ téma</span>'}</button>`;
  }

  function tableHtml() {
    const td = todayDow();
    const head = Array.from({ length: NDAYS }, (_, i) => {
      const k = ymd(addDays(S.week, i));
      const ex = S.exams.has(k);
      return `<th scope="col" class="${td === i + 1 ? 'today' : ''}${ex ? ' exam' : ''}"><button type="button" class="prep-dayhead" ${ex ? `data-exam="${k}"` : 'disabled'} aria-label="${ex ? 'Písemka, upravit' : DAYS[i]}">${DAYS[i]} <small>${fmtDM(addDays(S.week, i))}</small>${ex ? `<span class="prep-exam">✎ písemka${S.exams.get(k) ? `: ${esc(S.exams.get(k))}` : ''}</span>` : ''}</button></th>`;
    }).join('');
    const body = rowsSorted().map((r) => `<tr><th scope="row">${esc(r.label)}</th>${
      Array.from({ length: NDAYS }, (_, i) => `<td class="${td === i + 1 ? 'today' : ''}">${cellHtml(r, i + 1)}</td>`).join('')}</tr>`).join('');
    return `<table class="prep-table"><thead><tr><td></td>${head}</tr></thead><tbody>${body}</tbody></table>`;
  }

  function dayHtml() {
    const td = todayDow();
    const chips = Array.from({ length: NDAYS }, (_, i) => `<button type="button" class="chip${S.day === i + 1 ? ' on' : ''}${td === i + 1 ? ' today' : ''}" data-day="${i + 1}">${DAYS[i]} <small>${fmtDM(addDays(S.week, i))}</small></button>`).join('');
    const rows = rowsSorted().filter((r) => S.mode === 'edit' || slotAt(r.id, S.day));
    const list = rows.map((r) => `<li><span class="prep-hour">${esc(r.label)}</span><div class="prep-cellwrap">${cellHtml(r, S.day)}</div></li>`).join('');
    const k = ymd(addDays(S.week, S.day - 1));
    const ex = S.exams.has(k);
    const exBtn = ex ? `<button type="button" class="prep-examline on" data-exam="${k}">✎ Písemka${S.exams.get(k) ? `: ${esc(S.exams.get(k))}` : ''}</button>` : '';
    return `<div class="prep-daybar chips">${chips}</div>${exBtn}
      <ul class="prep-daylist">${list || '<li class="empty">V tento den není žádná hodina.</li>'}</ul>`;
  }

  function rowsEditorHtml() {
    const rows = rowsSorted();
    const items = rows.map((r, i) => `<li data-id="${r.id}">
      <input class="prep-rowlabel" value="${esc(r.label)}" maxlength="30" aria-label="Název řádku">
      <button type="button" data-act="up" aria-label="Výš"${i === 0 ? ' disabled' : ''}>↑</button>
      <button type="button" data-act="down" aria-label="Níž"${i === rows.length - 1 ? ' disabled' : ''}>↓</button>
      <button type="button" data-act="del" class="danger" aria-label="Smazat řádek">✕</button></li>`).join('');
    return `<section class="card prep-rows"><h3>Řádky rozvrhu</h3>
      <p class="muted small">Řádek je hodina (1, 2, …) nebo blok (7–8 pro kroužky). Klepnutím na buňku v tabulce nastavíš třídu nebo předmět.</p>
      <ul class="prep-rowlist">${items}</ul>
      <div class="row"><button type="button" id="prep-addrow">＋ Přidat řádek</button>
      ${rows.length ? '' : '<button type="button" id="prep-defrows" class="primary">Doplnit 1–6 a 7–8</button>'}</div></section>`;
  }

  function tplHtml() {
    const items = S.tpl.map((r, i) => `<li data-id="${r.id}">
      <input class="prep-tpllabel" value="${esc(r.title)}" maxlength="200" aria-label="Krok">
      <select class="prep-tplwhen" aria-label="Kdy">
        <option value="assign"${r.when_kind === 'assign' ? ' selected' : ''}>v den zadání</option>
        <option value="exam"${r.when_kind === 'exam' ? ' selected' : ''}>v den písemky</option></select>
      <button type="button" data-tact="up" aria-label="Výš"${i === 0 ? ' disabled' : ''}>↑</button>
      <button type="button" data-tact="down" aria-label="Níž"${i === S.tpl.length - 1 ? ' disabled' : ''}>↓</button>
      <button type="button" data-tact="del" class="danger" aria-label="Smazat">✕</button></li>`).join('');
    const optg = S.lblCats.map((c) => {
      const ls = S.lblList.filter((l) => l.category_id === c.id);
      return ls.length ? `<optgroup label="${esc(c.name)}">${ls.map((l) => `<option value="${l.id}"${S.lblSel === l.id ? ' selected' : ''}>${esc(l.name)}</option>`).join('')}</optgroup>` : '';
    }).join('');
    const lbl = S.tplLoaded ? `<section class="card prep-rows"><h3>Štítek písemek</h3>
      <p class="muted small">Tento štítek dostanou všechny nově založené úkoly z písemek (a s ním i jeho kategorie). Už založené úkoly se nemění.</p>
      <div class="row"><select id="prep-lbl" class="grow" aria-label="Štítek písemek"><option value="">Bez štítku</option>${optg}</select>
      <button type="button" id="prep-lbl-newbtn">＋ Nový štítek</button></div>
      ${S.lblNew ? (S.lblCats.length ? `<div class="row prep-lblnew"><input id="prep-lbl-name" class="grow" maxlength="30" placeholder="název, např. Písemka" autocomplete="off">
        <select id="prep-lbl-cat" aria-label="Kategorie">${S.lblCats.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select>
        <button type="button" id="prep-lbl-create" class="primary">Vytvořit</button></div>`
        : '<p class="muted small">Štítek patří do kategorie. Nejdřív vytvoř kategorii v Nastavení.</p>') : ''}</section>` : '';
    return `${lbl}<section class="card prep-rows"><h3>✎ Písemky: co k nim patří</h3>
      <p class="muted small">Když v hodině označíš písemku, založí se úkol „Písemka třída – téma“ s termínem v den písemky. Každý krok je podúkol a u každého si vybereš termín: „v den zadání“ (dnes, když písemku zadáváš) nebo „v den písemky“. Změna tady se týká jen písemek, které označíš potom; už založené úkoly se nemění.</p>
      ${S.tplLoaded ? `<ul class="prep-rowlist">${items || '<li class="muted">Šablona je prázdná, úkol vznikne bez podúkolů.</li>'}</ul>
      <div class="row"><input id="prep-tpl-new" class="grow" maxlength="200" placeholder="nový podúkol" autocomplete="off"><button type="button" id="prep-tpl-add">＋ Přidat</button></div>` : '<p class="muted">Načítám…</p>'}</section>`;
  }
  async function loadTpl() {
    await sb.rpc('prep_exam_template_seed');
    const [cs, ls, st] = await Promise.all([
      sb.from('task_categories').select('id,name').order('sort'),
      sb.from('task_labels').select('id,category_id,name').order('sort'),
      sb.from('prep_exam_settings').select('label_id').maybeSingle(),
    ]);
    S.lblCats = cs.data || []; S.lblList = ls.data || []; S.lblSel = st.data?.label_id || null;
    if (S.lblSel && !S.lblList.some((l) => l.id === S.lblSel)) S.lblSel = null;
    const r = await sb.from('prep_exam_template').select('id,title,sort,when_kind').order('sort').order('created_at');
    if (r.error) { S.offline = true; toast('Šablonu se nepodařilo načíst.'); return; }
    S.tpl = r.data; S.tplLoaded = true;
  }

  function paint() {
    if (!state.user) return;
    $$('#view-priprava .seg button').forEach((b) => b.classList.toggle('on', b.dataset.mode === S.mode));
    $('#prep-title').textContent = weekTitle(S.week);
    $('#prep-today').hidden = wk() === wk(defaultWeek());
    const note = $('#prep-note');
    note.hidden = !S.offline;
    note.textContent = 'Nejde se připojit – zobrazuji poslední uložený stav, změny teď nejdou uložit.';
    const body = $('#prep-body');
    $('#view-priprava').classList.toggle('tpl-mode', S.mode === 'exams');
    if (S.mode === 'exams') { body.innerHTML = tplHtml(); return; }
    if (!S.loaded) { body.innerHTML = '<p class="muted">Načítám…</p>'; return; }
    let html = '';
    if (!S.rows.length && S.mode === 'week') {
      html = `<div class="card"><p>Rozvrh zatím není nastavený.</p><button type="button" class="primary" id="prep-setup">Nastavit rozvrh</button></div>`;
    } else if (S.rows.length) {
      html = `<div class="prep-wide">${tableHtml()}</div><div class="prep-narrow">${dayHtml()}</div>`;
      if (S.mode === 'week') {
        html += `<div class="prep-tools"><button type="button" id="prep-copy-prev">↺ Převzít z minulého týdne</button><button type="button" id="prep-copy-next">Kopírovat do příštího týdne</button></div>
          <p class="muted small">Kopírování vyplní jen prázdná témata, nic nepřepisuje.</p>`;
      }
    }
    if (S.mode === 'edit') html += rowsEditorHtml();
    body.innerHTML = html;
  }

  // ------------------------------------------------------------ zápis
  const guard = () => { if (S.offline) { toast('Teď nejde uložit – není připojení.'); return false; } return true; };
  async function run(promise) {
    const res = await promise;
    if (res.error) { toast(errText(res.error)); return null; }
    return res;
  }

  async function saveTopic(slot, week, text) {
    const k = key(slot.id, week);
    const old = S.topics.get(k);
    text = text.trim();
    if (!text) {
      if (old) { if (!await run(sb.from('prep_topics').delete().eq('id', old.id))) return false; S.topics.delete(k); }
    } else {
      const r = await run(sb.from('prep_topics').upsert({ slot_id: slot.id, week, topic: text }, { onConflict: 'slot_id,week' }).select('id,topic').single());
      if (!r) return false;
      S.topics.set(k, { id: r.data.id, topic: r.data.topic });
    }
    saveCache();
    return true;
  }

  async function saveSlotExam(slot, week, on, note, topic) {
    const k = key(slot.id, week);
    note = note.trim();
    if (!on) {
      if (!S.sx.has(k)) return true;
      const tid = S.sxTask.get(k);
      const task = tid && state.tasks?.find((t) => t.id === tid);
      if (task && confirm(`Písemka je odznačená. Smazat i úkol „${task.title}“?\n\nOK = úkol smazat, Zrušit = úkol v Úkolech nechat.`)) {
        if (!await run(sb.from('tasks').delete().eq('id', tid))) return false;
        refresh?.();
      }
      if (!await run(sb.from('prep_slot_exams').delete().eq('slot_id', slot.id).eq('week', week))) return false;
      S.sx.delete(k); S.sxTask.delete(k);
    } else if (S.sx.get(k) !== note || !S.sxTask.has(k)) {
      const had = S.sxTask.has(k);
      const r = await run(sb.rpc('save_slot_exam', { p_slot: slot.id, p_week: week, p_note: note, p_subject: note || topic.trim() }));
      if (!r) return false;
      S.sx.set(k, note);
      if (r.data) {
        S.sxTask.set(k, r.data);
        if (!had) { toast('Písemka je i v Úkolech, i s podúkoly.'); refresh?.(); }
      }
    }
    saveExamCache();
    return true;
  }

  async function copyWeek(fromD, toD) {
    if (!guard()) return;
    const rows = [];
    for (const s of S.slots) {
      const src = S.topics.get(key(s.id, wk(fromD)));
      if (src && !S.topics.get(key(s.id, wk(toD)))) rows.push({ slot_id: s.id, week: wk(toD), topic: src.topic });
    }
    if (!rows.length) { toast('Není co kopírovat – prázdná témata nemají odkud převzít.'); return; }
    const r = await run(sb.from('prep_topics').upsert(rows, { onConflict: 'slot_id,week' }).select('id,slot_id,week,topic'));
    if (!r) return;
    for (const x of r.data) S.topics.set(key(x.slot_id, x.week), { id: x.id, topic: x.topic });
    saveCache(); paint();
    toast(`Zkopírováno ${rows.length} ${rows.length === 1 ? 'téma' : rows.length < 5 ? 'témata' : 'témat'}.`);
  }

  // ------------------------------------------------------------ dialog tématu
  const ctx = { slot: null, dow: 0, row: null };
  function openTopic(slot, row, dow) {
    ctx.slot = slot; ctx.row = row; ctx.dow = dow;
    const d = addDays(S.week, dow - 1);
    $('#prep-topic-title').textContent = slot.label;
    $('#prep-topic-sub').textContent = `${DAYS[dow - 1]} ${fmtDM(d)} · hodina ${row.label}`;
    const cur = S.topics.get(key(slot.id, wk()));
    const f = $('#prep-topic-form');
    f.topic.value = cur?.topic || '';
    const ex = S.sx.get(key(slot.id, wk()));
    f.exam.checked = ex != null; f.examnote.value = ex || '';
    $('#prep-examnote-wrap').hidden = ex == null;
    examInfo();
    $('#prep-topic-del').hidden = !cur;
    $('#prep-topic-error').hidden = true;

    // návrhy: minulý týden stejná hodina + poslední různá témata téže třídy
    const prev = S.topics.get(key(slot.id, wk(addDays(S.week, -7))))?.topic;
    const sameLabel = new Set(S.slots.filter((s) => s.label === slot.label).map((s) => s.id));
    const seen = new Set(prev ? [prev] : []);
    const recent = [...S.topics.entries()]
      .map(([k, v]) => { const [sid, w] = k.split('|'); return { sid, w, topic: v.topic }; })
      .filter((x) => sameLabel.has(x.sid) && x.w < wk() && !seen.has(x.topic) && seen.add(x.topic))
      .sort((a, b) => b.w.localeCompare(a.w)).slice(0, 5);
    const chips = [];
    if (prev) chips.push(`<button type="button" class="chip" data-t="${esc(prev)}">↺ minulý týden: ${esc(prev)}</button>`);
    for (const x of recent) chips.push(`<button type="button" class="chip" data-t="${esc(x.topic)}">${esc(x.topic)}</button>`);
    $('#prep-sugg').innerHTML = chips.join('');
    $('#prep-topic-dialog').showModal();
    f.topic.focus();
  }

  // ------------------------------------------------------------ dialog písemky
  let examDay = null;
  function openExam(k) {
    examDay = k;
    const d = new Date(`${k}T12:00:00`);
    $('#prep-exam-title').textContent = `Písemka · ${DAYS[isoDow(d) - 1]} ${fmtDM(d)}`;
    $('#prep-exam-form').note.value = S.exams.get(k) || '';
    $('#prep-exam-del').hidden = !S.exams.has(k);
    $('#prep-exam-form button.primary').textContent = S.exams.has(k) ? 'Uložit' : 'Označit';
    $('#prep-exam-error').hidden = true;
    $('#prep-exam-dialog').showModal();
    $('#prep-exam-form').note.focus();
  }
  function examDone(ok) {
    if (ok) { saveExamCache(); $('#prep-exam-dialog').close(); paint(); }
    else { $('#prep-exam-error').textContent = 'Uložení se nepodařilo.'; $('#prep-exam-error').hidden = false; }
  }
  $('#prep-exam-cancel').addEventListener('click', () => $('#prep-exam-dialog').close());
  $('#prep-exam-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const note = $('#prep-exam-form').note.value.trim();
    const r = await run(sb.from('prep_exams').upsert({ day: examDay, note }, { onConflict: 'owner_id,day' }));
    if (r) S.exams.set(examDay, note);
    examDone(!!r);
  });
  $('#prep-exam-del').addEventListener('click', async () => {
    const r = await run(sb.from('prep_exams').delete().eq('day', examDay));
    if (r) S.exams.delete(examDay);
    examDone(!!r);
  });

  // ------------------------------------------------------------ dialog buňky rozvrhu
  const sctx = { row: null, dow: 0, slot: null };
  function openSlot(row, dow) {
    sctx.row = row; sctx.dow = dow; sctx.slot = slotAt(row.id, dow);
    $('#prep-slot-title').textContent = `${DAYS[dow - 1]} · hodina ${row.label}`;
    $('#prep-slot-form').label.value = sctx.slot?.label || '';
    $('#prep-slot-del').hidden = !sctx.slot;
    $('#prep-slot-error').hidden = true;
    const labels = [...new Set(S.slots.map((s) => s.label))].sort((a, b) => a.localeCompare(b, 'cs'));
    $('#prep-labels').innerHTML = labels.map((l) => `<button type="button" class="chip" data-l="${esc(l)}">${esc(l)}</button>`).join('');
    $('#prep-slot-dialog').showModal();
    $('#prep-slot-form').label.focus();
  }
  async function removeSlot() {
    const s = sctx.slot;
    if (!s) return;
    const n = [...S.topics.keys()].filter((k) => k.startsWith(`${s.id}|`)).length;
    if (n && !confirm(`Hodina má ${n} zapsaných témat. Při zrušení hodiny se smažou. Pokračovat?`)) return;
    if (!await run(sb.from('prep_slots').delete().eq('id', s.id))) return;
    S.slots = S.slots.filter((x) => x.id !== s.id);
    for (const k of [...S.topics.keys()]) if (k.startsWith(`${s.id}|`)) S.topics.delete(k);
    for (const k of [...S.sx.keys()]) if (k.startsWith(`${s.id}|`)) S.sx.delete(k);
    saveCache(); saveExamCache();
  }

  // ------------------------------------------------------------ řádky rozvrhu
  async function addRows(labels) {
    const base = S.rows.reduce((m, r) => Math.max(m, r.sort), 0);
    const r = await run(sb.from('prep_rows').insert(labels.map((label, i) => ({ label, sort: base + i + 1 }))).select('id,label,sort'));
    if (!r) return;
    S.rows.push(...r.data); saveCache(); paint();
  }
  async function moveRow(id, dir) {
    const rows = rowsSorted();
    const i = rows.findIndex((r) => r.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= rows.length) return;
    [rows[i], rows[j]] = [rows[j], rows[i]];
    const changed = [];
    rows.forEach((r, n) => { if (r.sort !== n + 1) { r.sort = n + 1; changed.push(r); } });
    const res = await Promise.all(changed.map((r) => sb.from('prep_rows').update({ sort: r.sort }).eq('id', r.id)));
    if (res.some((x) => x.error)) { toast('Pořadí se nepodařilo uložit.'); await reload(); return; }
    saveCache(); paint();
  }
  async function deleteRow(id) {
    const row = S.rows.find((r) => r.id === id);
    const slotIds = S.slots.filter((s) => s.row_id === id).map((s) => s.id);
    if (slotIds.length && !confirm(`Řádek „${row.label}“ má ${slotIds.length} hodin v rozvrhu. Smažou se i s tématy. Pokračovat?`)) return;
    if (!await run(sb.from('prep_rows').delete().eq('id', id))) return;
    S.rows = S.rows.filter((r) => r.id !== id);
    S.slots = S.slots.filter((s) => s.row_id !== id);
    for (const k of [...S.topics.keys()]) if (slotIds.some((sid) => k.startsWith(`${sid}|`))) S.topics.delete(k);
    saveCache(); paint();
  }

  // ------------------------------------------------------------ události
  const go = (n) => { S.week = addDays(S.week, 7 * n); reload(); };
  $('#prep-prev').addEventListener('click', () => go(-1));
  $('#prep-next').addEventListener('click', () => go(1));
  $('#prep-today').addEventListener('click', () => { S.week = defaultWeek(); reload(); });
  $('#view-priprava .seg').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-mode]');
    if (b) {
      S.mode = b.dataset.mode; paint();
      if (S.mode === 'exams' && !S.tplLoaded) loadTpl().then(paint);
    }
  });

  $('#prep-body').addEventListener('click', async (e) => {
    const t = e.target;
    if (t.closest('#prep-lbl-newbtn')) { S.lblNew = !S.lblNew; paint(); $('#prep-lbl-name')?.focus(); return; }
    if (t.closest('#prep-lbl-create')) { if (guard()) await createLabel(); return; }
    if (t.closest('#prep-tpl-add')) { if (guard()) await tplAdd(); return; }
    const ta = t.closest('[data-tact]');
    if (ta) {
      if (!guard()) return;
      const id = ta.closest('li').dataset.id;
      if (ta.dataset.tact === 'del') await tplDelete(id); else await tplMove(id, ta.dataset.tact === 'up' ? -1 : 1);
      return;
    }
    const exb = t.closest('[data-exam]');
    if (exb) { if (guard()) openExam(exb.dataset.exam); return; }
    const day = t.closest('[data-day]');
    if (day) { S.day = Number(day.dataset.day); paint(); return; }
    if (t.closest('#prep-setup')) { S.mode = 'edit'; paint(); return; }
    if (t.closest('#prep-defrows')) { if (guard()) await addRows(DEFAULT_ROWS); return; }
    if (t.closest('#prep-addrow')) { if (guard()) await addRows([String(S.rows.length + 1)]); return; }
    if (t.closest('#prep-copy-prev')) { await copyWeek(addDays(S.week, -7), S.week); return; }
    if (t.closest('#prep-copy-next')) { await copyWeek(S.week, addDays(S.week, 7)); return; }
    const act = t.closest('[data-act]');
    if (act) {
      if (!guard()) return;
      const id = act.closest('li').dataset.id;
      if (act.dataset.act === 'up') await moveRow(id, -1);
      else if (act.dataset.act === 'down') await moveRow(id, 1);
      else await deleteRow(id);
      return;
    }
    const cell = t.closest('.prep-cell');
    if (!cell) return;
    const row = S.rows.find((r) => r.id === cell.dataset.row);
    const dow = Number(cell.dataset.dow);
    if (S.mode === 'edit') { if (guard()) openSlot(row, dow); return; }
    const slot = slotAt(row.id, dow);
    if (slot && guard()) openTopic(slot, row, dow);
  });

  // ------------------------------------------------------------ šablona podúkolů písemky
  async function tplAdd() {
    const inp = $('#prep-tpl-new');
    const title = inp.value.trim();
    if (!title) return;
    const base = S.tpl.reduce((m, r) => Math.max(m, r.sort), 0);
    const r = await run(sb.from('prep_exam_template').insert({ title, sort: base + 1, when_kind: 'exam' }).select('id,title,sort,when_kind').single());
    if (!r) return;
    S.tpl.push(r.data); paint(); $('#prep-tpl-new')?.focus();
  }
  async function tplDelete(id) {
    if (!await run(sb.from('prep_exam_template').delete().eq('id', id))) return;
    S.tpl = S.tpl.filter((r) => r.id !== id); paint();
  }
  async function tplMove(id, dir) {
    const i = S.tpl.findIndex((r) => r.id === id), j = i + dir;
    if (i < 0 || j < 0 || j >= S.tpl.length) return;
    [S.tpl[i], S.tpl[j]] = [S.tpl[j], S.tpl[i]];
    const changed = [];
    S.tpl.forEach((r, n) => { if (r.sort !== n + 1) { r.sort = n + 1; changed.push(r); } });
    const res = await Promise.all(changed.map((r) => sb.from('prep_exam_template').update({ sort: r.sort }).eq('id', r.id)));
    if (res.some((x) => x.error)) { toast('Pořadí se nepodařilo uložit.'); await loadTpl(); }
    paint();
  }
  async function createLabel() {
    const name = $('#prep-lbl-name').value.trim();
    if (!name) return;
    const r = await run(sb.from('task_labels').insert({ category_id: $('#prep-lbl-cat').value, name }).select('id,category_id,name').single());
    if (!r) return;
    const s = await sb.rpc('prep_exam_set_label', { p_label: r.data.id });
    if (s.error) { toast(errText(s.error)); return; }
    S.lblList.push(r.data); S.lblSel = r.data.id; S.lblNew = false;
    cats?.load?.();
    paint(); toast(`Štítek „${name}“ vytvořen a nastaven pro písemky.`);
  }
  $('#prep-body').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.id === 'prep-tpl-new') { e.preventDefault(); if (guard()) tplAdd(); } });

  // přejmenování řádku (po opuštění pole)
  $('#prep-body').addEventListener('change', async (e) => {
    if (e.target.id === 'prep-lbl') {
      if (!guard()) { e.target.value = S.lblSel || ''; return; }
      const v = e.target.value || null;
      const r = await sb.rpc('prep_exam_set_label', { p_label: v });
      if (r.error) { toast(errText(r.error)); e.target.value = S.lblSel || ''; return; }
      S.lblSel = v; toast(v ? 'Štítek písemek nastaven.' : 'Písemky budou bez štítku.');
      return;
    }
    const sel = e.target.closest('.prep-tplwhen');
    if (sel) {
      const row = S.tpl.find((r) => r.id === sel.closest('li').dataset.id);
      if (!guard() || !await run(sb.from('prep_exam_template').update({ when_kind: sel.value }).eq('id', row.id))) { sel.value = row.when_kind; return; }
      row.when_kind = sel.value; return;
    }
    const tin = e.target.closest('.prep-tpllabel');
    if (tin) {
      const row = S.tpl.find((r) => r.id === tin.closest('li').dataset.id);
      const v = tin.value.trim();
      if (!v || !guard()) { tin.value = row.title; return; }
      if (!await run(sb.from('prep_exam_template').update({ title: v }).eq('id', row.id))) { tin.value = row.title; return; }
      row.title = v; return;
    }
    const inp = e.target.closest('.prep-rowlabel');
    if (!inp) return;
    const id = inp.closest('li').dataset.id;
    const row = S.rows.find((r) => r.id === id);
    const v = inp.value.trim();
    if (!v || !guard()) { inp.value = row.label; return; }
    if (!await run(sb.from('prep_rows').update({ label: v }).eq('id', id))) { inp.value = row.label; return; }
    row.label = v; saveCache();
  });

  // dialog tématu
  $('#prep-sugg').addEventListener('click', (e) => {
    const c = e.target.closest('.chip');
    if (c) { $('#prep-topic-form').topic.value = c.dataset.t; $('#prep-topic-form').topic.focus(); }
  });
  // Řádek pod zaškrtávátkem: co se s písemkou stane / jaký štítek má úkol
  function examInfo() {
    const f = $('#prep-topic-form'), box = $('#prep-examinfo'), btn = $('#prep-examlabel');
    btn.hidden = true;
    box.hidden = !f.exam.checked;
    if (!f.exam.checked) return;
    const lbl = S.lblSel ? (S.lblList.find((l) => l.id === S.lblSel)?.name || cats?.labelOf?.(S.lblSel)?.name) : null;
    const tid = S.sxTask.get(key(ctx.slot.id, wk()));
    const task = tid && state.tasks?.find((t) => t.id === tid);
    const lblTxt = lbl ? `štítek „${lbl}“` : 'štítek není nastavený (Písemky → Štítek písemek)';
    if (task) {
      $('#prep-examinfo-t').textContent = `Úkol „${task.title}“ už je v Úkolech, ${task.label_id ? 'má štítek.' : 'bez štítku.'}`;
      if (!task.label_id && S.lblSel) { btn.textContent = `Dát mu štítek „${lbl}“`; btn.hidden = false; }
    } else {
      $('#prep-examinfo-t').textContent = `Po uložení se založí úkol s podúkoly, ${lblTxt}.`;
    }
  }
  $('#prep-examlabel').addEventListener('click', async () => {
    const tid = S.sxTask.get(key(ctx.slot.id, wk()));
    if (!tid || !S.lblSel || !guard()) return;
    if (!await run(sb.from('tasks').update({ label_id: S.lblSel }).eq('id', tid))) return;
    await refresh?.();
    toast('Úkol má štítek.');
    examInfo();
  });
  $('#prep-topic-form').exam.addEventListener('change', (e) => { examInfo(); $('#prep-examnote-wrap').hidden = !e.target.checked; if (e.target.checked) $('#prep-topic-form').examnote.focus(); });
  $('#prep-topic-cancel').addEventListener('click', () => $('#prep-topic-dialog').close());
  async function submitTopic(alsoNext) {
    const text = $('#prep-topic-form').topic.value;
    if (!await saveTopic(ctx.slot, wk(), text) || !await saveSlotExam(ctx.slot, wk(), $('#prep-topic-form').exam.checked, $('#prep-topic-form').examnote.value, $('#prep-topic-form').topic.value)) { $('#prep-topic-error').textContent = 'Uložení se nepodařilo.'; $('#prep-topic-error').hidden = false; return; }
    if (alsoNext && text.trim()) {
      const nxt = wk(addDays(S.week, 7));
      if (!S.topics.get(key(ctx.slot.id, nxt)) || confirm('Na příští týden už je téma zapsané. Přepsat?')) await saveTopic(ctx.slot, nxt, text);
    }
    $('#prep-topic-dialog').close();
    paint();
  }
  $('#prep-topic-form').addEventListener('submit', (e) => { e.preventDefault(); submitTopic(false); });
  $('#prep-topic-next').addEventListener('click', () => submitTopic(true));
  $('#prep-topic-del').addEventListener('click', async () => {
    if (await saveTopic(ctx.slot, wk(), '')) { $('#prep-topic-dialog').close(); paint(); }
  });

  // dialog buňky rozvrhu
  $('#prep-labels').addEventListener('click', (e) => {
    const c = e.target.closest('.chip');
    if (c) $('#prep-slot-form').label.value = c.dataset.l;
  });
  $('#prep-slot-cancel').addEventListener('click', () => $('#prep-slot-dialog').close());
  $('#prep-slot-del').addEventListener('click', async () => { await removeSlot(); $('#prep-slot-dialog').close(); paint(); });
  $('#prep-slot-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = $('#prep-slot-form').label.value.trim();
    if (!v) { await removeSlot(); $('#prep-slot-dialog').close(); paint(); return; }
    let r;
    if (sctx.slot) {
      r = await run(sb.from('prep_slots').update({ label: v }).eq('id', sctx.slot.id).select('id,row_id,dow,label').single());
      if (r) S.slots = S.slots.map((s) => (s.id === sctx.slot.id ? r.data : s));
    } else {
      r = await run(sb.from('prep_slots').insert({ row_id: sctx.row.id, dow: sctx.dow, label: v }).select('id,row_id,dow,label').single());
      if (r) S.slots.push(r.data);
    }
    if (!r) { $('#prep-slot-error').textContent = 'Uložení se nepodařilo.'; $('#prep-slot-error').hidden = false; return; }
    saveCache();
    $('#prep-slot-dialog').close();
    paint();
  });

  // ------------------------------------------------------------ rozhraní pro app.js
  return {
    async render() {
      if (!state.user) return;
      if (S.uid !== state.user.id) { S.uid = state.user.id; S.rows = []; S.slots = []; S.topics = new Map(); S.exams = new Map(); S.sx = new Map(); S.sxTask = new Map(); S.tpl = []; S.tplLoaded = false; S.mslots = null; S.loaded = false; }
      paint();
      if (S.mode === 'exams' && !S.tplLoaded) loadTpl().then(paint);
      await load();
      paint();
    },
    // značky písemek pro Kalendář (jen čtení; data jsou soukromá, stejně jako Příprava)
    marks: {
      get(k) {
        const parts = [];
        if (S.exams.has(k)) parts.push(S.exams.get(k));
        const slots = S.mslots || S.slots;
        for (const [kk, note] of S.sx) {
          const [sid, w] = kk.split('|');
          const sl = slots.find((x) => x.id === sid);
          if (sl && ymd(addDays(new Date(`${w}T12:00:00`), sl.dow - 1)) === k) parts.push(note ? `${sl.label} (${note})` : sl.label);
        }
        return parts.length ? parts.filter(Boolean).join(', ') : null;
      },
      async load() { if (!state.user) return false; return loadExams(); },
    },
    reset() { S.exams = new Map(); S.sx = new Map(); S.sxTask = new Map(); S.tpl = []; S.tplLoaded = false; S.lblSel = null; S.lblNew = false; S.mslots = null; S.uid = null; S.rows = []; S.slots = []; S.topics = new Map(); S.loaded = false; },
  };
}
