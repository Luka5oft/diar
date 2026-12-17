// Kalendář (měsíc / týden) v pohledu dozoru – jen k prohlížení.
// Data jsou z rpc supervised_tasks, takže se řídí sdílením: u 'status' bez názvů a poznámek.
import { catData } from './categories.js';
import { overdueHtml, projectNext, DAYS, fmtMonth, fmtDayLong, fmtShort, fmtTime, ymd, startOfDay, addDays, isoDow, mondayOf } from './calendar.js';

// Zvolený režim a pozice kalendáře se pamatují (paměť + localStorage), aby je překreslení
// Dozoru (obnova dat, návrat do aplikace) nevrátilo na Seznam.
const KEY = 'diar-supcal';
const mem = (() => { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; } })();
function loadState(owner) {
  let m = mem[owner];
  // Nový den → vybraný den i kurzor zpět na dnešek (režim Seznam/Měsíc/Týden se zachová).
  if (m && m.day !== ymd(new Date())) m = { mode: m.mode };
  const ok = (v) => (v && !Number.isNaN(new Date(`${v}T00:00:00`).getTime()));
  return {
    mode: ['list', 'month', 'week'].includes(m?.mode) ? m.mode : 'list',
    cursor: ok(m?.cursor) ? startOfDay(new Date(`${m.cursor}T00:00:00`)) : startOfDay(new Date()),
    selected: ok(m?.selected) ? m.selected : ymd(new Date()),
  };
}
function saveState(owner, st) {
  mem[owner] = { mode: st.mode, cursor: ymd(st.cursor), selected: st.selected, day: ymd(new Date()) };
  try { localStorage.setItem(KEY, JSON.stringify(mem)); } catch { /* nic */ }
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function itemsByDay(tasks, from, to) {
  const map = new Map();
  const put = (d, it) => { const k = ymd(d); if (!map.has(k)) map.set(k, []); map.get(k).push(it); };
  for (const t of tasks) {
    if (!t.due_at) continue;
    const d = new Date(t.due_at);
    if (d >= from && d < to) put(d, { t, at: d, projected: false });
  }
  for (const t of tasks) {
    if (t.status !== 'open' || !t.recur_kind || !t.due_at) continue;
    let d = new Date(t.due_at);
    const until = t.recur_until ? new Date(`${t.recur_until}T23:59:59`) : null;
    for (let i = 0; i < 400; i++) {
      d = projectNext(d, t);
      if (!d || d >= to || (until && d > until)) break;
      if (d >= from) put(d, { t, at: d, projected: true });
    }
  }
  for (const l of map.values()) l.sort((a, b) => a.at - b.at || a.t.priority - b.t.priority);
  return map;
}

export function decorateSupCal(box, byOwner, taskItemHtml) {
  for (const [owner, tasks] of byOwner) {
    const card = box.querySelector(`section.card[data-owner="${owner}"]`);
    const list = card?.querySelector('ul.task-list');
    if (!list) continue;
    const st = loadState(owner);

    const seg = document.createElement('div');
    seg.className = 'seg'; seg.style.margin = '.4rem 0';
    seg.innerHTML = '<button type="button" data-m="list">Seznam</button><button type="button" data-m="month">Měsíc</button><button type="button" data-m="week">Týden</button>';
    const cal = document.createElement('div');
    cal.className = 'sup-cal'; cal.hidden = true;
    list.before(seg); list.after(cal);

    const dayHtml = (key, items) => {
      const rows = items.map((it) => it.projected
        ? `<li class="task planned p${it.t.priority}"><span class="check" aria-hidden="true">🔁</span><div class="body"><div class="title">${it.t.title == null ? '<i class="muted">úkol</i>' : esc(it.t.title)}</div><div class="meta"><span>plánováno ${fmtTime.format(it.at)}</span></div></div></li>`
        : taskItemHtml(it.t, { readonly: true })).join('');
      return `<section class="cal-day"><div class="cal-day-head"><h3>${esc(fmtDayLong.format(new Date(`${key}T12:00:00`)))}</h3></div>
        <ul class="task-list">${rows || '<li class="empty">Nic naplánovaného.</li>'}</ul></section>`;
    };

    const render = () => {
      saveState(owner, st);
      seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.m === st.mode));
      list.hidden = st.mode !== 'list';
      cal.hidden = st.mode === 'list';
      if (st.mode === 'list') return;
      let title, body;
      if (st.mode === 'month') {
        const first = new Date(st.cursor.getFullYear(), st.cursor.getMonth(), 1);
        const gs = mondayOf(first);
        const rows = Math.ceil((isoDow(first) - 1 + new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()) / 7);
        const map = itemsByDay(tasks, gs, addDays(gs, rows * 7));
        title = fmtMonth.format(first);
        let cells = '';
        for (let i = 0; i < rows * 7; i++) {
          const d = addDays(gs, i), k = ymd(d), l = map.get(k) ?? [];
          const cls = ['cal-cell', d.getMonth() !== first.getMonth() && 'other', k === ymd(new Date()) && 'today', k === st.selected && 'sel'].filter(Boolean).join(' ');
          const dots = l.slice(0, 4).map(({ t, projected }) => `<i class="dot ${projected ? 'dp' : t.status === 'done' ? 'dn' : `d${t.priority}`}"${catData(t)}></i>`).join('') + (l.length > 4 ? `<span class="more">+${l.length - 4}</span>` : '');
          cells += `<button type="button" class="${cls}" data-day="${k}"><span class="n">${d.getDate()}</span><span class="dots">${dots}</span></button>`;
        }
        const sel = new Date(`${st.selected}T00:00:00`);
        const selItems = itemsByDay(tasks, sel, addDays(sel, 1)).get(st.selected) ?? [];
        body = `<div class="cal-grid cal-head">${DAYS.map((n) => `<span>${n}</span>`).join('')}</div><div class="cal-grid">${cells}</div>${dayHtml(st.selected, selItems)}`;
      } else {
        const start = mondayOf(st.cursor), last = addDays(start, 6);
        const map = itemsByDay(tasks, start, addDays(start, 7));
        title = `${fmtShort.format(start)} – ${fmtShort.format(last)} ${last.getFullYear()}`;
        body = Array.from({ length: 7 }, (_, i) => { const k = ymd(addDays(start, i)); return dayHtml(k, map.get(k) ?? []); }).join('');
      }
      cal.innerHTML = `<div class="cal-bar"><button type="button" data-n="-1" aria-label="Předchozí">‹</button><h2>${esc(title)}</h2><button type="button" data-n="1" aria-label="Další">›</button></div>
        <div class="cal-bar2"><span class="muted small">Jen náhled</span><button type="button" data-n="0">Dnes</button></div>${overdueHtml(tasks, !!st.od, taskItemHtml, true)}${body}`;
    };

    seg.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-m]'); if (!b) return;
      st.mode = b.dataset.m; render();
    });
    cal.addEventListener('click', (e) => {
      const cell = e.target.closest('.cal-cell');
      if (cell) { st.selected = cell.dataset.day; render(); return; }
      if (e.target.closest('[data-od]')) { st.od = !st.od; render(); return; }
      const n = e.target.closest('button[data-n]'); if (!n) return;
      const dir = Number(n.dataset.n), c = st.cursor;
      if (dir === 0) { st.cursor = startOfDay(new Date()); st.selected = ymd(new Date()); }
      else if (st.mode === 'month') { st.cursor = new Date(c.getFullYear(), c.getMonth() + dir, 1); st.selected = ymd(st.cursor); }
      else st.cursor = addDays(c, 7 * dir);
      render();
    });
    render();
  }
}
