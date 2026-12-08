// Záložka Admin: uživatelé, které smí přihlášený dozor spravovat + reset hesla.
let ctx;
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDT = new Intl.DateTimeFormat('cs-CZ', { dateStyle: 'medium', timeStyle: 'short' });

export async function renderAdmin() {
  const box = $('#admin-content');
  box.innerHTML = '<p class="muted">Načítám…</p>';
  const { data, error } = await ctx.sb.rpc('admin_list_users');
  if (error) {
    box.innerHTML = `<p class="error">${esc(/admin_list_users/.test(error.message) ? 'Chybí SQL 11_admin.sql.' : ctx.errText(error))}</p>`;
    return;
  }
  if (!data?.length) { box.innerHTML = '<p class="empty">Nikoho nespravuješ.</p>'; return; }
  box.innerHTML = data.map((u, i) => `
    <section class="card">
      <h2>${esc(u.display_name || 'Bez jména')}</h2>
      <p class="muted">${esc(u.email)}<br>Poslední přihlášení: ${u.last_sign_in_at ? fmtDT.format(new Date(u.last_sign_in_at)) : 'nikdy'}</p>
      <button type="button" class="reset-btn danger" data-i="${i}">Resetovat heslo</button>
    </section>`).join('');
  box.onclick = (e) => {
    const b = e.target.closest('.reset-btn');
    if (b) openReset(data[Number(b.dataset.i)]);
  };
}

function openReset(u) {
  const name = u.display_name || u.email || 'uživatel';
  let dlg = $('#reset-dialog');
  if (!dlg) { dlg = document.createElement('dialog'); dlg.id = 'reset-dialog'; document.body.append(dlg); }
  dlg.innerHTML = `<h2>Resetovat heslo: ${esc(name)}</h2>
    <div id="reset-body">
      <p>Nastaví se nové dočasné heslo a ${esc(name)} se odhlásí na všech zařízeních (ta přestanou dostávat upozornění, dokud se znovu nepřihlásí). Při přihlášení si musí zvolit vlastní heslo. Dočasné heslo se zobrazí jen jednou.</p>
      <p class="error" id="reset-err" hidden></p>
      <div class="row actions"><button type="button" id="reset-close">Zrušit</button><span class="grow"></span>
      <button type="button" id="reset-go" class="danger">Resetovat</button></div>
    </div>`;
  dlg.showModal();
  $('#reset-close', dlg).addEventListener('click', () => dlg.close());
  $('#reset-go', dlg).addEventListener('click', async (e) => {
    e.target.disabled = true;
    const { data, error } = await ctx.sb.functions.invoke('admin-reset-password', { body: { owner_id: u.owner_id } });
    if (error || !data?.password) {
      let m = 'Reset se nepovedl.';
      try { m = (await error.context.json()).error || m; } catch { /* ponechat */ }
      const el = $('#reset-err', dlg); el.textContent = m; el.hidden = false; e.target.disabled = false;
      return;
    }
    $('#reset-body', dlg).innerHTML = `
      <p>Nové dočasné heslo pro ${esc(name)}. Předej ho a po zavření už ho neuvidíš:</p>
      <code class="pw-box">${esc(data.password)}</code>
      ${data.signed_out === false ? '<p class="error">Heslo je změněné, ale odhlášení z ostatních zařízení se nepodařilo (zkontroluj 11_admin.sql).</p>' : ''}
      <div class="row actions"><button type="button" id="reset-copy">Kopírovat</button><span class="grow"></span>
      <button type="button" id="reset-done" class="primary">Hotovo</button></div>`;
    $('#reset-copy', dlg).addEventListener('click', () =>
      navigator.clipboard?.writeText(data.password).then(() => ctx.toast('Zkopírováno')).catch(() => ctx.toast('Zkopíruj ručně')));
    $('#reset-done', dlg).addEventListener('click', () => dlg.close());
  });
}

export function initAdmin(c) { ctx = c; }
