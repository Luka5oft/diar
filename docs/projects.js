// Projekty a poznámky: připnutý přehled bez termínů navrchu seznamu úkolů.
// Položky jsou v tabulce project_items (supabase/12_projekty.sql), NE v úkolech: odškrtnutí položky
// nikdy nedává kredity ani upozornění. Teprve přiřazení termínu vytvoří běžný úkol (rpc project_item_assign).
// app.js jen volá initProjects(), proj.render() a decorateSupProjects() v pohledu dozoru.

import { colorData, projPasses } from './categories.js';

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDue = new Intl.DateTimeFormat('cs-CZ', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });

const KEY_SEC = 'diar-proj-section';      // '0' = celá sekce sbalená
const KEY_OPEN = 'diar-proj-open';        // rozbalené projekty
const KEY_CLOSED = 'diar-proj-closed';    // sbalené složky uvnitř projektu
const KEY_CACHE = 'diar-proj-cache';
const KEY_SUP = 'diar-proj-sup-open';   // rozbalená sekce projektů v Dozoru (přežije překreslení)
const MAX_DEPTH = 5;

const readSet = (k) => { try { return new Set(JSON.parse(localStorage.getItem(k) || '[]')); } catch { return new Set(); } };
const writeSet = (k, s) => { try { localStorage.setItem(k, JSON.stringify([...s])); } catch { /* plné úložiště */ } };

// ------------------------------------------------------------ strom (čisté funkce)
function buildTree(items) {
  const kids = new Map();
  for (const it of items) {
    const k = it.parent_id || '';
    if (!kids.has(k)) kids.set(k, []);
    kids.get(k).push(it);
  }
  for (const l of kids.values()) l.sort((a, b) => a.sort - b.sort || String(a.created_at || '').localeCompare(String(b.created_at || '')));
  return kids;
}

// Splněnost listu: u položky s přiřazeným úkolem platí stav úkolu (databáze ho drží v sync, tady jistota).
function leafDone(it, taskOf) {
  const t = it.task_id ? taskOf(it.task_id) : null;
  return t ? t.status === 'done' : !!it.done;
}
function stats(it, kids, taskOf) {
  const ch = kids.get(it.id) || [];
  if (!ch.length) return { total: 1, done: leafDone(it, taskOf) ? 1 : 0 };
  let total = 0, done = 0;
  for (const c of ch) { const s = stats(c, kids, taskOf); total += s.total; done += s.done; }
  return { total, done };
}
function leavesToToggle(it, kids, out = []) {
  const ch = kids.get(it.id) || [];
  if (!ch.length) { if (!it.task_id) out.push(it); return out; }
  for (const c of ch) leavesToToggle(c, kids, out);
  return out;
}
const depthOf = (it, byId) => { let d = 1, p = it; while (p.parent_id && byId.get(p.parent_id)) { p = byId.get(p.parent_id); d++; } return d; };

const bar = (s) => `<div class="pj-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${s.total}" aria-valuenow="${s.done}"><i style="width:${s.total ? Math.round((100 * s.done) / s.total) : 0}%"></i></div>`;

// ------------------------------------------------------------ vlastní projekty (Bára)
export function initProjects({ sb, state, toast, errText, refresh, openTaskDialog, cats }) {
  let items = [];
  let loadedFor = null;
  const open = readSet(KEY_OPEN);
  const closed = readSet(KEY_CLOSED);
  const ctx = { item: null };                        // položka v dialogu (null = nový projekt)

  const css = document.createElement('link');
  css.rel = 'stylesheet'; css.href = 'projects.css';
  document.head.append(css);

  (document.querySelector('#tab-priprava') || document.querySelector('#tab-calendar') || document.querySelector('#tab-tasks'))
    .insertAdjacentHTML('afterend', '<button data-view="projects" id="tab-projects">📌<span>Projekty</span></button>');
  (document.querySelector('#view-priprava') || document.querySelector('#view-calendar') || document.querySelector('#view-tasks'))
    .insertAdjacentHTML('afterend', '<main id="view-projects" class="view" hidden><section id="proj-sec" class="card proj" hidden></section></main>');
  document.body.insertAdjacentHTML('beforeend', `
    <dialog id="proj-dialog">
      <form id="proj-form" method="dialog">
        <h2 id="proj-dialog-title">Nový projekt</h2>
        <label>Název <input name="title" maxlength="200" required></label>
        <label>Poznámka <textarea name="note" rows="2" maxlength="2000"></textarea></label>
        <label id="proj-kids-label">Podúkoly <span class="muted small">(každý na nový řádek)</span>
          <textarea name="kids" rows="3" placeholder="teorie&#10;sbírka&#10;web"></textarea>
        </label>
        <button type="button" id="proj-kids-add" hidden>Přidat podúkoly</button>
        <fieldset id="proj-assign" hidden>
          <legend>📅 Přiřadit termín</legend>
          <p class="muted small" id="proj-assign-info">Z položky vznikne běžný úkol v seznamu a v kalendáři (s upozorněním v čase termínu).</p>
          <div class="row" id="proj-assign-form">
            <input type="datetime-local" name="due" class="grow" aria-label="Termín">
            <select name="prio" aria-label="Priorita"><option value="1">Vysoká</option><option value="2" selected>Střední</option><option value="3">Nízká</option></select>
            <button type="button" id="proj-assign-btn" class="primary">Přiřadit</button>
          </div>
          <div class="row" id="proj-assigned" hidden>
            <span class="grow" id="proj-assigned-text"></span>
            <button type="button" id="proj-open-task">Otevřít úkol</button>
            <button type="button" id="proj-unassign">Zrušit termín</button>
          </div>
        </fieldset>
        <p id="proj-error" class="error" hidden></p>
        <div class="row actions">
          <button type="button" id="proj-delete" class="danger" hidden>Smazat</button>
          <button type="button" id="proj-up" aria-label="Posunout výš" hidden>↑</button>
          <button type="button" id="proj-down" aria-label="Posunout níž" hidden>↓</button>
          <span class="grow"></span>
          <button type="button" id="proj-cancel">Zavřít</button>
          <button type="submit" class="primary">Uložit</button>
        </div>
      </form>
    </dialog>`);

  const sec = $('#proj-sec');
  const dlg = $('#proj-dialog');
  const form = $('#proj-form');
  const taskOf = (id) => state.tasks.find((t) => t.id === id);

  // ------------------------------------------------------------ data
  async function load() {
    if (!state.user) return false;
    if (loadedFor !== state.user.id) {
      loadedFor = state.user.id; items = [];
      try { const c = JSON.parse(localStorage.getItem(KEY_CACHE) || 'null'); if (c?.uid === state.user.id) items = c.items; } catch { /* nic */ }
    }
    const { data, error } = await sb.from('project_items')
      .select('id,parent_id,title,note,done,sort,task_id,created_at,category_id').order('sort');
    if (error) { console.warn('projekty', error); return false; }     // offline: zůstane cache
    items = data;
    try { localStorage.setItem(KEY_CACHE, JSON.stringify({ uid: state.user.id, items })); } catch { /* nic */ }
    return true;
  }

  async function render() { await load(); paint(); }

  // ------------------------------------------------------------ vykreslení
  function nodeHtml(it, kids, depth) {
    const ch = kids.get(it.id) || [];
    const folder = ch.length > 0;
    const s = stats(it, kids, taskOf);
    const done = s.total > 0 && s.done === s.total;
    const part = folder && s.done > 0 && !done;
    const t = it.task_id ? taskOf(it.task_id) : null;
    const isClosed = closed.has(it.id);
    const chip = it.task_id
      ? `<button type="button" class="pn-due" data-act="task" title="Otevřít úkol">📅 ${t?.due_at ? esc(fmtDue.format(new Date(t.due_at))) : 'úkol'}</button>`
      : (!folder && !done ? '<button type="button" class="pn-cal" data-act="assign" aria-label="Přiřadit termín" title="Přiřadit termín">📅</button>' : '');
    return `
      <li class="pn${done ? ' is-done' : ''}" data-id="${it.id}">
        <div class="pn-row">
          ${folder
            ? `<button type="button" class="pn-fold" data-act="fold" aria-label="${isClosed ? 'Rozbalit' : 'Sbalit'}">${isClosed ? '▸' : '▾'}</button>`
            : '<span class="pn-fold"></span>'}
          <button type="button" class="pn-check${part ? ' part' : ''}" data-act="chk" aria-label="${done ? 'Vrátit mezi nesplněné' : 'Označit jako hotové'}">${done ? '✓' : part ? '–' : ''}</button>
          <span class="pn-title" data-act="edit" role="button" tabindex="0">${esc(it.title)}${it.note ? ' <span class="pn-hasnote" title="Má poznámku">📝</span>' : ''}</span>
          ${folder ? `<span class="pn-count">${s.done}/${s.total}</span>` : ''}
          ${chip}
        </div>
        ${folder && !isClosed ? `<ul class="pn-list">${ch.map((c) => nodeHtml(c, kids, depth + 1)).join('')}</ul>` : ''}
      </li>`;
  }

  function projectHtml(root, kids) {
    const s = stats(root, kids, taskOf);
    const done = s.total > 0 && s.done === s.total;
    const isOpen = open.has(root.id);
    const ch = kids.get(root.id) || [];
    return `
      <div class="pj${done ? ' is-done' : ''}" data-id="${root.id}"${colorData(cats?.colorOf(root.category_id))}>
        <div class="pj-top">
          ${ch.length ? '' : `<button type="button" class="pn-check" data-act="chk" aria-label="${done ? 'Vrátit mezi nesplněné' : 'Označit jako hotové'}">${done ? '✓' : ''}</button>`}
          <button type="button" class="pj-toggle" data-act="toggle" aria-expanded="${isOpen}">
            <span class="chev">${isOpen ? '▾' : '▸'}</span>
            <span class="pj-title">${esc(root.title)}</span>
            <span class="pj-count">${ch.length ? `${s.done}/${s.total}` : (done ? '✓' : '')}</span>
          </button>
          <button type="button" class="pj-edit" data-act="edit" aria-label="Upravit projekt">✎</button>
        </div>
        ${ch.length ? bar(s) : ''}
        ${isOpen ? `
          <div class="pj-body">
            ${root.note ? `<p class="pj-note">${esc(root.note)}</p>` : ''}
            ${ch.length ? `<ul class="pn-list top">${ch.map((c) => nodeHtml(c, kids, 2)).join('')}</ul>` : '<p class="muted small">Zatím bez podúkolů – klepni na ✎ a rozkouskuj to.</p>'}
            <form class="pj-quick" data-act="quick"><input name="q" maxlength="200" placeholder="Přidat položku…" aria-label="Přidat položku"><button type="submit">+</button></form>
          </div>` : ''}
      </div>`;
  }

  function paint() {
    if (!state.user) { sec.hidden = true; return; }
    const kids = buildTree(items);
    const roots = (kids.get('') || []).filter(projPasses);
    const orderRoots = [...roots].sort((a, b) => {
      const da = stats(a, kids, taskOf), db = stats(b, kids, taskOf);
      return (da.done === da.total ? 1 : 0) - (db.done === db.total ? 1 : 0);
    });
    let total = 0, done = 0;
    for (const r of roots) { const s = stats(r, kids, taskOf); total += s.total; done += s.done; }
    const collapsed = false;                       // v samostatné záložce se nesbaluje
    const loose = state.tasks.filter((t) => t.status === 'open' && !t.due_at && !t.recur_kind);

    sec.hidden = false;
    sec.classList.toggle('collapsed', collapsed);
    sec.innerHTML = `
      <button type="button" class="proj-head" data-act="section" aria-expanded="${!collapsed}">
        <span>📌 Projekty a poznámky</span>
        <span class="proj-sum">${roots.length ? `${done}/${total}` : ''}</span>
        <span class="chev">${collapsed ? '▸' : '▾'}</span>
      </button>
      ${collapsed ? '' : `
        <div class="proj-body">
          ${orderRoots.map((r) => projectHtml(r, kids)).join('') || '<p class="empty">Tady si schovej, co musíš ještě udělat, ale zatím bez termínu.</p>'}
          <button type="button" class="link" data-act="new">+ Nový projekt nebo poznámka</button>
          ${loose.length ? `
            <details class="pj-conv"><summary>Úkoly bez termínu (${loose.length}) – přesunout do projektů?</summary>
              <p class="muted small">Úkol se smaže a vznikne z něj projekt. Poznámka ve tvaru „Zbývá: a; b; c“ se rozdělí na podúkoly.</p>
              <ul class="conv-list">${loose.map((t) => `<li data-task="${t.id}"><span>${esc(t.title)}</span><button type="button" data-act="conv">→ projekt</button></li>`).join('')}</ul>
            </details>` : ''}
        </div>`}`;
  }

  // ------------------------------------------------------------ operace
  const byId = () => new Map(items.map((i) => [i.id, i]));
  const siblings = (parentId) => (buildTree(items).get(parentId || '') || []);
  const nextSort = (parentId) => siblings(parentId).reduce((m, s) => Math.max(m, s.sort), 0) + 1;

  async function insertKids(parentId, titles) {
    const base = nextSort(parentId);
    const rows = titles.map((t, i) => ({ parent_id: parentId, title: t.slice(0, 200), sort: base + i }));
    return sb.from('project_items').insert(rows);
  }
  const lines = (txt) => String(txt || '').split('\n').map((s) => s.trim()).filter(Boolean);

  async function toggleItem(id) {
    const it = byId().get(id);
    if (!it) return;
    const kids = buildTree(items);
    if (it.task_id && !(kids.get(id) || []).length) { toast('Má termín – splníš ho v seznamu Úkoly (tam se počítají i kredity).', 4000); return; }
    const leaves = leavesToToggle(it, kids);
    if (!leaves.length) { toast('Podúkoly mají termín – splň je v seznamu Úkoly.', 4000); return; }
    const s = stats(it, kids, taskOf);
    const target = !(s.total > 0 && s.done === s.total);
    const ids = leaves.filter((l) => leafDone(l, taskOf) !== target).map((l) => l.id);
    if (!ids.length) return;
    const { error } = await sb.from('project_items').update({ done: target }).in('id', ids);
    if (error) { toast(errText(error)); return; }
    await render();
  }

  async function move(dir) {
    const it = ctx.item; if (!it) return;
    const sib = siblings(it.parent_id);
    const i = sib.findIndex((s) => s.id === it.id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= sib.length) return;
    // přečíslování celé skupiny sourozenců, ať nevznikají shodná čísla
    const order = sib.map((s) => s.id);
    [order[i], order[j]] = [order[j], order[i]];
    const res = await Promise.all(order.map((id, n) => sb.from('project_items').update({ sort: n + 1 }).eq('id', id)));
    const err = res.find((r) => r.error);
    if (err) { toast(errText(err.error)); return; }
    await load(); paint(); fillDialog();
  }

  // ------------------------------------------------------------ dialog
  const toLocal = (d) => { const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };

  function fillDialog() {
    const it = ctx.item;
    const map = byId();
    const kids = buildTree(items);
    const hasKids = it && (kids.get(it.id) || []).length > 0;
    $('#proj-dialog-title').textContent = it ? (it.parent_id ? 'Upravit položku' : 'Upravit projekt') : 'Nový projekt nebo poznámka';
    $('#proj-delete').hidden = !it;
    const sib = it ? siblings(it.parent_id) : [];
    const idx = sib.findIndex((s) => s.id === it?.id);
    $('#proj-up').hidden = !it || idx <= 0;
    $('#proj-down').hidden = !it || idx < 0 || idx >= sib.length - 1;
    const canKids = !it || (!it.task_id && depthOf(it, map) < MAX_DEPTH);
    $('#proj-kids-label').hidden = !!it && !canKids;
    $('#proj-kids-add').hidden = !it || !canKids;
    $('#proj-kids-label').firstChild.textContent = it ? 'Přidat podúkoly ' : 'Podúkoly ';
    const canAssign = it && !hasKids && !it.done && !leafDone(it, taskOf);
    const t = it?.task_id ? taskOf(it.task_id) : null;
    $('#proj-assign').hidden = !(it && !hasKids && (canAssign || it.task_id));
    $('#proj-assign-form').hidden = !!it?.task_id;
    $('#proj-assigned').hidden = !it?.task_id;
    if (it?.task_id) {
      $('#proj-assigned-text').textContent = t?.due_at ? `Úkol s termínem ${fmtDue.format(new Date(t.due_at))}${t.status === 'done' ? ' (splněn)' : ''}` : 'Úkol s termínem';
      $('#proj-unassign').hidden = t?.status === 'done';
      $('#proj-open-task').hidden = !t;
    }
  }

  function openDialog(item = null, { focusDate = false } = {}) {
    ctx.item = item;
    form.reset();
    form.title.value = item?.title ?? '';
    form.note.value = item?.note ?? '';
    cats?.projFill(form, item);
    $('#proj-error').hidden = true;
    fillDialog();
    dlg.showModal();
    if (focusDate) form.due.focus(); else if (!item) form.title.focus();
  }
  const showErr = (msg) => { $('#proj-error').textContent = msg; $('#proj-error').hidden = false; };

  async function save(e) {
    e.preventDefault();
    const title = form.title.value.trim();
    if (!title) return;
    const it = ctx.item;
    if (it) {
      const { error } = await sb.from('project_items').update({ title, note: form.note.value.trim(), ...(it.parent_id ? {} : { category_id: cats?.projRead(form) ?? null }) }).eq('id', it.id);
      if (error) { showErr(errText(error)); return; }
    } else {
      const { data, error } = await sb.from('project_items')
        .insert({ title, note: form.note.value.trim(), sort: nextSort(null), category_id: cats?.projRead(form) ?? null }).select('id').single();
      if (error) { showErr(errText(error)); return; }
      const kidTitles = lines(form.kids.value);
      if (kidTitles.length) {
        const r = await insertKids(data.id, kidTitles);
        if (r.error) { showErr(errText(r.error)); await render(); return; }
      }
      open.add(data.id); writeSet(KEY_OPEN, open);
    }
    dlg.close();
    await render();
  }

  async function addKids() {
    const it = ctx.item; if (!it) return;
    const titles = lines(form.kids.value);
    if (!titles.length) return;
    const r = await insertKids(it.id, titles);
    if (r.error) { showErr(errText(r.error)); return; }
    open.add(it.id); writeSet(KEY_OPEN, open);
    form.kids.value = '';
    dlg.close();
    await render();
    toast(`Přidáno: ${titles.length}`);
  }

  async function assign() {
    const it = ctx.item; if (!it) return;
    if (!form.due.value) { showErr('Vyber termín.'); return; }
    const { error } = await sb.rpc('project_item_assign', {
      p_item: it.id, p_due: new Date(form.due.value).toISOString(), p_priority: Number(form.prio.value),
    });
    if (error) { showErr(errText(error)); return; }
    dlg.close();
    await refresh();                         // načte i nový úkol
    toast('Z položky je úkol s termínem 📅');
  }

  async function unassign() {
    const it = ctx.item; if (!it) return;
    const { error } = await sb.rpc('project_item_unassign', { p_item: it.id });
    if (error) { showErr(errText(error)); return; }
    dlg.close();
    await refresh();
    toast('Termín zrušen, položka zůstala v projektu');
  }

  async function del() {
    const it = ctx.item; if (!it) return;
    const btn = $('#proj-delete');
    if (btn.dataset.confirm !== '1') {
      btn.dataset.confirm = '1';
      const n = (function count(x) { return 1 + (buildTree(items).get(x.id) || []).reduce((a, c) => a + count(c), 0); })(it);
      btn.textContent = n > 1 ? `Smazat i ${n - 1} podpoložek?` : 'Opravdu smazat?';
      setTimeout(() => { btn.dataset.confirm = ''; btn.textContent = 'Smazat'; }, 3500);
      return;
    }
    btn.dataset.confirm = ''; btn.textContent = 'Smazat';
    const { error } = await sb.from('project_items').delete().eq('id', it.id);
    if (error) { showErr(errText(error)); return; }
    dlg.close();
    await render();
  }

  async function convert(taskId) {
    const { error } = await sb.rpc('task_to_project', { p_task: taskId });
    if (error) { toast(errText(error)); return; }
    await refresh();
    toast('Úkol je teď projekt 📌');
  }

  // ------------------------------------------------------------ události
  sec.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act]');
    if (!el || !sec.contains(el)) return;
    const act = el.dataset.act;
    const row = el.closest('[data-id]');
    const id = row?.dataset.id;
    const it = id ? byId().get(id) : null;
    if (act === 'section') { localStorage.setItem(KEY_SEC, localStorage.getItem(KEY_SEC) === '0' ? '1' : '0'); paint(); }
    else if (act === 'toggle' && id) { if (open.has(id)) open.delete(id); else open.add(id); writeSet(KEY_OPEN, open); paint(); }
    else if (act === 'fold' && id) { if (closed.has(id)) closed.delete(id); else closed.add(id); writeSet(KEY_CLOSED, closed); paint(); }
    else if (act === 'chk' && id) toggleItem(id);
    else if (act === 'edit' && it) openDialog(it);
    else if (act === 'assign' && it) openDialog(it, { focusDate: true });
    else if (act === 'task' && it) { const t = taskOf(it.task_id); if (t) openTaskDialog(t); else openDialog(it); }
    else if (act === 'new') openDialog(null);
    else if (act === 'conv') convert(el.closest('[data-task]').dataset.task);
  });
  sec.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('.pn-title')) { e.preventDefault(); e.target.click(); }
  });
  sec.addEventListener('submit', async (e) => {
    const f = e.target.closest('form.pj-quick');
    if (!f) return;
    e.preventDefault();
    const id = f.closest('[data-id]').dataset.id;
    const title = f.q.value.trim();
    if (!title) return;
    const r = await insertKids(id, [title]);
    if (r.error) { toast(errText(r.error)); return; }
    f.q.value = '';
    await render();
    $(`.pj[data-id="${id}"] .pj-quick input`, sec)?.focus();
  });

  form.addEventListener('submit', save);
  $('#proj-cancel').addEventListener('click', () => dlg.close());
  $('#proj-kids-add').addEventListener('click', addKids);
  $('#proj-assign-btn').addEventListener('click', assign);
  $('#proj-unassign').addEventListener('click', unassign);
  $('#proj-open-task').addEventListener('click', () => {
    const t = ctx.item?.task_id ? taskOf(ctx.item.task_id) : null;
    dlg.close();
    if (t) openTaskDialog(t);
  });
  $('#proj-delete').addEventListener('click', del);
  $('#proj-up').addEventListener('click', () => move(-1));
  $('#proj-down').addEventListener('click', () => move(1));

  return { render, paint };
}

// ------------------------------------------------------------ pohled dozoru (jen čtení)
// Data z rpc supervised_projects: 'status' = jen projekty bez názvů a počty splněno/celkem,
// 'full' = celý strom (stejná hranice jako u úkolů). 'none' nevrací nic a nevykreslí se nic.
export async function decorateSupProjects(sb, box, supervisions) {
  for (const s of supervisions) {
    if (s.share_level === 'none') continue;
    const card = box.querySelector(`section.card[data-owner="${s.owner_id}"]`);
    if (!card) continue;
    const { data, error } = await sb.rpc('supervised_projects', { p_owner: s.owner_id });
    if (error || !data?.length) continue;
    // Úroveň je u každého projektu zvlášť (kategorie projektu může sdílení zpřísnit); skryté projekty server nevrací.
    const kids = buildTree(data);
    const ro = (it) => {
      const ch = kids.get(it.id) || [];
      const st = stats(it, kids, () => null);
      const done = st.total > 0 && st.done === st.total;
      return `<li class="pn${done ? ' is-done' : ''}"><div class="pn-row"><span class="pn-fold"></span>
        <span class="pn-check${!done && ch.length && st.done ? ' part' : ''}" aria-hidden="true">${done ? '✓' : (ch.length && st.done ? '–' : '')}</span>
        <span class="pn-title">${esc(it.title)}</span>${ch.length ? `<span class="pn-count">${st.done}/${st.total}</span>` : ''}
        ${it.due_at ? `<span class="pn-due">📅 ${esc(fmtDue.format(new Date(it.due_at)))}</span>` : ''}</div>
        ${ch.length ? `<ul class="pn-list">${ch.map(ro).join('')}</ul>` : ''}</li>`;
    };
    let n = 0;
    const html = (kids.get('') || []).map((r) => {
      if (r.share_level === 'full') {
        const st = stats(r, kids, () => null);
        return `<details class="pj ro"${colorData(r.cat_color)}><summary><span class="pj-title">${esc(r.title)}</span>${r.cat_name ? ` <span class="cat-chip" data-cat="${esc(r.cat_color)}"><i aria-hidden="true"></i>${esc(r.cat_name)}</span>` : ''}<span class="pj-count">${st.done}/${st.total}</span></summary>${bar(st)}<ul class="pn-list top">${(kids.get(r.id) || []).map(ro).join('') || ''}</ul></details>`;
      }
      n += 1;
      const st = { total: r.leaves_total || 0, done: r.leaves_done || 0 };
      return `<div class="pj ro"><div class="pj-top"><span class="pj-title">Projekt ${n}</span><span class="pj-count">${st.done}/${st.total}</span></div>${bar(st)}</div>`;
    }).join('');
    const roots = data.filter((r) => !r.parent_id).length;
    const wasOpen = readSet(KEY_SUP);
    card.insertAdjacentHTML('beforeend', `<details class="sup-proj"${wasOpen.has(`${s.owner_id}`) ? ' open' : ''} data-sup="${s.owner_id}"><summary>📌 Projekty a poznámky (${roots})</summary>${html}</details>`);
    card.querySelector('details.sup-proj').addEventListener('toggle', (e) => {
      const set = readSet(KEY_SUP);
      if (e.target.open) set.add(s.owner_id); else set.delete(s.owner_id);
      writeSet(KEY_SUP, set);
    });
  }
}
