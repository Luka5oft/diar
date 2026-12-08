// Obchod se skiny. Všechna logika kolem kreditů a skinů je tady;
// app.js jen volá initShop / renderShop / applySkin.
const SKIN_KEY = 'diar-skin';
const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let ctx = null;                 // { sb, state, toast, errText, refresh }
let items = [];                 // katalog
let owned = new Set();          // id zakoupených položek

// Skin se zapamatuje i lokálně, aby se po startu neblikl výchozí vzhled.
export function applySkin(key) {
  const k = key && /^[a-z0-9_-]{1,30}$/.test(key) ? key : null;
  if (k) document.documentElement.dataset.skin = k;
  else delete document.documentElement.dataset.skin;
  if (k) localStorage.setItem(SKIN_KEY, k); else localStorage.removeItem(SKIN_KEY);
}
applySkin(localStorage.getItem(SKIN_KEY));

// Série splněných úkolů ve dnech v řadě (dnes se nezapočítává, pokud ještě nic není splněno).
export function streakDays(tasks) {
  const day = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x.getTime(); };
  const days = new Set(tasks.filter((t) => t.status === 'done' && t.done_at).map((t) => day(t.done_at)));
  let cur = day(Date.now());
  if (!days.has(cur)) cur -= 86400000;     // dnešek ještě může přijít
  let n = 0;
  while (days.has(cur)) { n++; const d = new Date(cur); d.setDate(d.getDate() - 1); cur = d.getTime(); }
  return n;
}

const tasksWord = (n) => `${n} ${n === 1 ? 'úkol' : n < 5 ? 'úkoly' : 'úkolů'}`;

export function initShop(c) {
  ctx = c;
  $('#shop-content').addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    b.disabled = true;
    const id = Number(b.dataset.id);
    if (b.dataset.act === 'buy') {
      const { error } = await ctx.sb.rpc('buy_item', { p_item: id });
      if (error) { ctx.toast(ctx.errText(error)); }
      else {
        const { error: e2 } = await ctx.sb.rpc('set_active_skin', { p_item: id });   // koupený skin rovnou nasadit
        ctx.toast(e2 ? 'Koupeno 🎉' : 'Koupeno a nasazeno 🎉');
      }
    } else {
      const { error } = await ctx.sb.rpc('set_active_skin', { p_item: b.dataset.act === 'use' ? id : null });
      if (error) ctx.toast(ctx.errText(error));
    }
    await ctx.refresh();            // přenačte kredity i profil → applySkin → renderShop
  });
}

export async function renderShop() {
  const box = $('#shop-content');
  if (!ctx) return;
  const { sb, state } = ctx;
  const [it, pu] = await Promise.all([
    sb.from('shop_items').select('id, name, kind, price, data').eq('kind', 'skin').order('price'),
    sb.from('purchases').select('item_id'),
  ]);
  if (it.error || pu.error) {
    box.innerHTML = `<p class="error">${esc(ctx.errText(it.error || pu.error))}</p>`;
    return;
  }
  items = it.data;
  owned = new Set(pu.data.map((p) => p.item_id));
  const active = state.profile?.skin ?? null;
  const streak = streakDays(state.tasks);
  const rw = state.reward;

  const card = (i) => {
    const key = i.data?.key ?? '';
    const have = owned.has(i.id);
    const isActive = have && key === active;
    const can = state.credits >= i.price;
    let action;
    if (isActive) action = '<button type="button" disabled>✓ Používáš</button>';
    else if (have) action = `<button type="button" class="primary" data-act="use" data-id="${i.id}">Použít</button>`;
    else if (can) action = `<button type="button" class="primary" data-act="buy" data-id="${i.id}">Koupit za ${i.price} ⭐</button>`;
    else action = `<button type="button" disabled>${i.price} ⭐</button><div class="need">chybí ${i.price - state.credits} ⭐ (${tasksWord(Math.ceil((i.price - state.credits) / 10))})</div>`;
    return `<div class="shop-item${isActive ? ' active' : ''}">
      <div class="skin-preview" data-skin="${esc(key)}" aria-hidden="true"><div class="bar"></div><div class="line">Úkol</div><div class="line b">Hotovo</div></div>
      <h3>${esc(i.name)}</h3><div class="desc">${esc(i.data?.desc)}</div>${action}</div>`;
  };

  const defActive = !active;
  const def = `<div class="shop-item${defActive ? ' active' : ''}">
    <div class="skin-preview" aria-hidden="true"><div class="bar"></div><div class="line">Úkol</div><div class="line b">Hotovo</div></div>
    <h3>Výchozí</h3><div class="desc">Základní světlý vzhled.</div>
    ${defActive ? '<button type="button" disabled>✓ Používáš</button>' : '<button type="button" class="primary" data-act="default" data-id="0">Použít</button>'}</div>`;

  box.innerHTML = `
    <div class="shop-head"><h2>Obchod</h2><div class="shop-balance">⭐ ${state.credits}</div></div>
    <p class="muted shop-streak">Za splněný úkol +10 ⭐${rw ? (rw.remaining > 0 ? `, dnes jich můžeš získat ještě <b>${rw.remaining}</b> ⭐` : ', dnešní limit už máš vybraný, zítra se zase počítá') : ''}. ${streak ? `🔥 Série: <b>${streak}</b> ${streak === 1 ? 'den' : streak < 5 ? 'dny' : 'dní'} v řadě.` : 'Splň dnes úkol a začni sérii 🔥'}</p>
    <div class="shop-grid">${def}${items.map(card).join('')}</div>`;
}
