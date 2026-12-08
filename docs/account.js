// Změna hesla (uživatel). Reset hesla dozorem je v admin.js. Vše si staví samo, do app.js stačí pár volání.
const MIN_LEN = 8;
let ctx;
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDT = new Intl.DateTimeFormat('cs-CZ', { dateStyle: 'medium', timeStyle: 'short' });

function authError(e) {
  const m = String(e?.message || e || '');
  if (/same password|different from the old/i.test(m)) return 'Nové heslo musí být jiné než staré.';
  if (/weak|at least|characters/i.test(m)) return `Heslo je moc slabé (aspoň ${MIN_LEN} znaků).`;
  if (/Invalid login|invalid_credentials/i.test(m)) return 'Staré heslo není správné.';
  if (/rate limit|too many/i.test(m)) return 'Moc pokusů, zkus to za chvíli.';
  if (/network|fetch/i.test(m)) return 'Nejsi online.';
  return ctx.errText(e);
}

function validateNew(pw, pw2) {
  if (pw.length < MIN_LEN) return `Nové heslo musí mít aspoň ${MIN_LEN} znaků.`;
  if (pw !== pw2) return 'Hesla se neshodují.';
  return '';
}

// ---- společná logika změny hesla (po změně zůstává přihlášený, příznak se zruší)
async function changePassword(newPw, oldPw) {
  if (oldPw !== null) {
    const { error } = await ctx.sb.auth.signInWithPassword({ email: ctx.state.user.email, password: oldPw });
    if (error) throw error;
  }
  const { error } = await ctx.sb.auth.updateUser({ password: newPw, data: { must_change_password: false } });
  if (error) throw error;
}

function pwFields(withOld) {
  return `
    ${withOld ? '<label>Staré heslo <input type="password" name="old" autocomplete="current-password" required></label>' : ''}
    <label>Nové heslo (aspoň ${MIN_LEN} znaků) <input type="password" name="pw" autocomplete="new-password" minlength="${MIN_LEN}" required></label>
    <label>Nové heslo znovu <input type="password" name="pw2" autocomplete="new-password" minlength="${MIN_LEN}" required></label>
    <p class="error" data-err hidden></p>`;
}

async function submitPw(form, withOld) {
  const err = $('[data-err]', form);
  err.hidden = true;
  const msg = validateNew(form.pw.value, form.pw2.value);
  if (msg) { err.textContent = msg; err.hidden = false; return false; }
  const btn = $('button[type=submit]', form); btn.disabled = true;
  try {
    await changePassword(form.pw.value, withOld ? form.old.value : null);
    form.reset();
    return true;
  } catch (e) {
    err.textContent = authError(e); err.hidden = false;
    return false;
  } finally { btn.disabled = false; }
}

// ---- Nastavení: karta „Heslo“
function ensureCard() {
  if ($('#account-section')) return;
  const sec = document.createElement('section');
  sec.className = 'card'; sec.id = 'account-section';
  sec.innerHTML = `<h2>Heslo</h2>
    <form id="pw-form">${pwFields(true)}<button type="submit" class="primary">Změnit heslo</button></form>
    <div id="pw-log" class="muted small pw-log"></div>`;
  const anchor = $('#view-settings .card');           // za kartu Profil
  anchor.after(sec);
  $('#pw-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (await submitPw(e.target, true)) ctx.toast('Heslo změněno ✓');
  });
}

export async function renderAccount() {
  ensureCard();
  const { data } = await ctx.sb.from('password_resets')
    .select('created_at, owner_id').eq('owner_id', ctx.state.user.id)
    .order('created_at', { ascending: false }).limit(3);
  $('#pw-log').innerHTML = data?.length
    ? 'Dozor ti resetoval heslo: ' + data.map((r) => fmtDT.format(new Date(r.created_at))).join(', ')
    : '';
}

// ---- vynucená změna po resetu
export async function checkMustChange() {
  const { data } = await ctx.sb.auth.getUser();
  if (!data?.user?.user_metadata?.must_change_password) return;
  let dlg = $('#force-pw-dialog');
  if (!dlg) {
    dlg = document.createElement('dialog'); dlg.id = 'force-pw-dialog';
    dlg.innerHTML = `<form id="force-pw-form">
      <h2>Nastav si nové heslo</h2>
      <p class="muted small">Heslo ti dozor resetoval na dočasné. Vyber si vlastní, než budeš pokračovat.</p>
      ${pwFields(false)}
      <div class="row actions"><button type="button" id="force-logout">Odhlásit</button><span class="grow"></span>
      <button type="submit" class="primary">Uložit heslo</button></div></form>`;
    document.body.append(dlg);
    dlg.addEventListener('cancel', (e) => e.preventDefault());   // Esc nezavře
    $('#force-logout', dlg).addEventListener('click', () => { dlg.close(); ctx.sb.auth.signOut(); });
    $('#force-pw-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (await submitPw(e.target, false)) { dlg.close(); ctx.toast('Heslo změněno ✓'); }
    });
  }
  if (!dlg.open) dlg.showModal();
}

export function initAccount(c) { ctx = c; }
