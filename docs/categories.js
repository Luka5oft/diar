// Kategorie a štítky úkolů (barvy, filtr, sdílení s dozorem po kategoriích).
// Databáze: supabase/13_kategorie.sql (task_categories, task_labels, tasks.category_id / label_id).
// Barva se ukládá jako klíč c1–c10; odstín podle skinu / tmavého režimu řeší categories.css.
// Čisté pomocné funkce (catData, catChip, passes, splitSubs…) používají i app.js, calendar.js,
// supcal.js, projects.js a subtasks.js, proto jsou exportované a berou data z modulu.

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const PALETTE = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8', 'c9', 'c10'];
const COLOR_NAMES = ['růžová', 'oranžová', 'zlatá', 'zelená', 'modrozelená', 'modrá', 'indigová', 'fialová', 'hnědá', 'břidlicová'];
const LEVEL = { none: 'nic', status: 'jen termíny a stav', full: 'všechno' };
const RANK = { none: 0, status: 1, full: 2 };
const KEY_FILTER = 'diar-cat-filter';
const KEY_CACHE = 'diar-cats-cache';

const S = { cats: [], labels: [], filter: { c: null, l: null }, uid: null };
try { const f = JSON.parse(localStorage.getItem(KEY_FILTER) || 'null'); if (f) S.filter = { c: f.c || null, l: f.l || null }; } catch { /* nic */ }

// ------------------------------------------------------------ čisté funkce
// Rychlé zadání podúkolů: „Zbývá: opravit; zapsat; poslat“ i bez „Zbývá:“, oddělovač ; nebo nový řádek.
export function splitSubs(text) {
  return String(text ?? '').replace(/^\s*zbývá\s*:\s*/i, '')
    .split(/[;\n]+/).map((x) => x.trim().replace(/\.$/, '').trim()).filter(Boolean).map((x) => x.slice(0, 200));
}

// Informace o kategorii úkolu: vlastní úkol (category_id) nebo řádek z pohledu dozoru (cat_*).
export function catInfo(t) {
  if (t.cat_color !== undefined) return t.cat_color ? { color: t.cat_color, name: t.cat_name, label: t.label_name } : null;
  if (!t.category_id) return null;
  const c = S.cats.find((x) => x.id === t.category_id);
  if (!c) return null;
  const l = t.label_id ? S.labels.find((x) => x.id === t.label_id) : null;
  return { color: c.color, name: c.name, label: l?.name };
}
export const catData = (t) => { const c = catInfo(t); return c ? ` data-cat="${esc(c.color)}"` : ''; };
export const colorData = (color) => (color ? ` data-cat="${esc(color)}"` : '');
export function catChip(t) {
  const c = catInfo(t);
  if (!c) return '';
  return `<span class="cat-chip" data-cat="${esc(c.color)}"><i aria-hidden="true"></i>${esc(c.name)}${c.label ? ` · ${esc(c.label)}` : ''}</span>`;
}
export const filterActive = () => !!S.filter.c;
export function passes(t) {
  const f = S.filter;
  if (!f.c) return true;
  if (f.c === 'none') return !t.category_id;
  if (t.category_id !== f.c) return false;
  return !f.l || t.label_id === f.l;
}
export const projPasses = (root) => {
  const f = S.filter;
  if (!f.c) return true;
  if (f.l) return false;                                  // projekty štítky nemají
  return f.c === 'none' ? !root.category_id : root.category_id === f.c;
};

// ------------------------------------------------------------ hlavní část
export function initCategories({ sb, state, toast, errText, refresh, repaint }) {
  const css = document.createElement('link');
  css.rel = 'stylesheet'; css.href = 'categories.css';
  document.head.append(css);

  const mySups = () => state.supervisions.filter((s) => s.owner_id === state.user?.id);
  const lvlMin = (a, b) => (RANK[a] <= RANK[b] ? a : b);
  const labelsOf = (catId) => S.labels.filter((l) => l.category_id === catId);
  const ctx = { cat: null, label: null, catForLabel: null, afterSave: null };

  // ---- vložení do stránky
  $('#share-section').insertAdjacentHTML('afterend', '<section class="card" id="cat-section" hidden></section>');
  document.body.insertAdjacentHTML('beforeend', `
    <dialog id="cat-dialog">
      <form id="cat-form" method="dialog">
        <h2 id="cat-dialog-title">Nová kategorie</h2>
        <label>Název <input name="name" maxlength="30" required placeholder="Domov, Práce, Kroužky…"></label>
        <fieldset class="pal"><legend>Barva</legend>
          <div class="pal-row">${PALETTE.map((c, i) => `<label class="sw" data-cat="${c}" title="${COLOR_NAMES[i]}"><input type="radio" name="color" value="${c}" aria-label="${COLOR_NAMES[i]}"><span aria-hidden="true">✓</span></label>`).join('')}</div>
        </fieldset>
        <fieldset id="cat-share-box">
          <legend>Co z téhle kategorie uvidí dozor</legend>
          <label class="radio"><input type="radio" name="share" value="none"><span><b>Nic</b><br><span class="muted small">Úkoly v kategorii jsou jen moje, dozor o nich neví.</span></span></label>
          <label class="radio"><input type="radio" name="share" value="status"><span><b>Jen termíny a stav</b><br><span class="muted small">Vidí termín, prioritu, splněno a kolik podúkolů je hotových. Ne názvy, poznámky, název kategorie ani štítku.</span></span></label>
          <label class="radio"><input type="radio" name="share" value="full"><span><b>Všechno</b><br><span class="muted small">Včetně názvů, podúkolů, kategorie a štítku. Upravovat nemůže.</span></span></label>
          <p class="cat-seen" id="cat-seen" aria-live="polite"></p>
        </fieldset>
        <div id="cat-labels-box">
          <h3>Štítky <span class="muted small">(např. písemka) a jejich podúkoly</span></h3>
          <ul id="cat-label-list" class="cat-label-list"></ul>
          <button type="button" id="cat-label-new">+ Nový štítek</button>
        </div>
        <p class="muted small" id="cat-newhint">Štítky půjde přidat po uložení kategorie.</p>
        <p id="cat-error" class="error" hidden></p>
        <div class="row actions">
          <button type="button" id="cat-delete" class="danger" hidden>Smazat</button>
          <span class="grow"></span>
          <button type="button" id="cat-cancel">Zavřít</button>
          <button type="submit" class="primary">Uložit</button>
        </div>
      </form>
    </dialog>
    <dialog id="label-dialog">
      <form id="label-form" method="dialog">
        <h2 id="label-dialog-title">Nový štítek</h2>
        <p class="muted small" id="label-cat"></p>
        <label>Název štítku <input name="name" maxlength="30" required placeholder="písemka"></label>
        <label>Výchozí podúkoly <span class="muted small">(odděl středníkem: opravit; zapsat; poslat)</span>
          <textarea name="template" rows="3" placeholder="naučit se; napsat taháky; sbalit si věci"></textarea>
        </label>
        <p class="muted small">Při výběru štítku u úkolu se podúkoly přidají samy a u úkolu půjdou upravit. Pozdější změna šablony už vytvořené úkoly nezmění. Šablonu dozor nikdy nevidí.</p>
        <p id="label-error" class="error" hidden></p>
        <div class="row actions">
          <button type="button" id="label-delete" class="danger" hidden>Smazat</button>
          <span class="grow"></span>
          <button type="button" id="label-cancel">Zavřít</button>
          <button type="submit" class="primary">Uložit</button>
        </div>
      </form>
    </dialog>`);

  // pole v dialogu úkolu
  $('#task-form .row').insertAdjacentHTML('beforebegin', `
    <div id="cat-fields">
      <div class="row">
        <label class="grow">Kategorie
          <select name="category_id"></select>
        </label>
        <label class="grow" id="label-field" hidden>Štítek
          <select name="label_id"></select>
        </label>
        <button type="button" id="cat-new" class="cat-new" aria-label="Nová kategorie">＋ Nová</button>
      </div>
      <p class="muted small cat-hint" id="cat-hint"></p>
    </div>`);

  const tf = $('#task-form');
  const cf = $('#cat-form');
  const lf = $('#label-form');

  // ------------------------------------------------------------ data
  function writeCache() {
    try { localStorage.setItem(KEY_CACHE, JSON.stringify({ uid: S.uid, cats: S.cats, labels: S.labels })); } catch { /* nic */ }
  }
  async function load() {
    if (!state.user) return;
    if (S.uid !== state.user.id) {
      S.uid = state.user.id; S.cats = []; S.labels = [];
      try { const c = JSON.parse(localStorage.getItem(KEY_CACHE) || 'null'); if (c?.uid === S.uid) { S.cats = c.cats; S.labels = c.labels; } } catch { /* nic */ }
    }
    const [c, l] = await Promise.all([
      sb.from('task_categories').select('id,name,color,share_level,sort,created_at').order('sort'),
      sb.from('task_labels').select('id,category_id,name,template,sort').order('sort'),
    ]);
    if (c.error || l.error) { console.warn('kategorie', c.error || l.error); return; }   // SQL 13 chybí nebo offline
    S.cats = c.data; S.labels = l.data;
    if (S.filter.c && S.filter.c !== 'none' && !S.cats.some((x) => x.id === S.filter.c)) setFilter(null, null, false);
    if (S.filter.l && !S.labels.some((x) => x.id === S.filter.l)) S.filter.l = null;
    writeCache();
  }

  // ------------------------------------------------------------ filtr
  function setFilter(c, l, save = true) {
    S.filter = { c: c || null, l: l || null };
    if (save) try { localStorage.setItem(KEY_FILTER, JSON.stringify(S.filter)); } catch { /* nic */ }
  }
  function filterHtml() {
    if (!S.cats.length) return '';
    const f = S.filter;
    const chip = (attrs, on, inner) => `<button type="button" class="chip${on ? ' on' : ''}" ${attrs} aria-pressed="${on}">${inner}</button>`;
    const row1 = chip('data-c=""', !f.c, 'Vše')
      + S.cats.map((c) => chip(`data-c="${c.id}" data-cat="${c.color}"`, f.c === c.id, `<i aria-hidden="true"></i>${esc(c.name)}`)).join('')
      + chip('data-c="none"', f.c === 'none', 'Bez kategorie');
    const ls = f.c && f.c !== 'none' ? labelsOf(f.c) : [];
    const row2 = ls.length
      ? `<div class="cat-filter sub">${chip('data-l=""', !f.l, 'Celá kategorie')}${ls.map((l) => chip(`data-l="${l.id}"`, f.l === l.id, esc(l.name))).join('')}</div>` : '';
    return `<div class="cat-filter" role="group" aria-label="Filtr podle kategorie">${row1}</div>${row2}`;
  }
  function renderFilter() {
    const html = filterHtml();
    for (const sel of ['#view-tasks', '#view-calendar']) {
      const view = $(sel);
      if (!view) continue;
      let box = $(':scope > .cat-filter-wrap', view);
      if (!box) { box = document.createElement('div'); box.className = 'cat-filter-wrap'; view.prepend(box); }
      box.innerHTML = html;
      box.hidden = !html;
    }
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest('.cat-filter-wrap button.chip');
    if (!b) return;
    if (b.dataset.l !== undefined) setFilter(S.filter.c, b.dataset.l);
    else setFilter(b.dataset.c, null);
    renderFilter();
    repaint();
  });

  // ------------------------------------------------------------ text „co uvidí dozor“
  function seenText(catLevel) {
    const sups = mySups();
    if (!sups.length) return '';
    return sups.map((s) => {
      const eff = catLevel == null ? s.share_level : lvlMin(s.share_level, catLevel);
      const capped = catLevel != null && RANK[catLevel] > RANK[s.share_level];
      return `${s.supervisor?.display_name || 'Dozor'} uvidí: ${LEVEL[eff]}${capped ? ` (kategorie by dovolila víc, ale celkové sdílení v Nastavení je omezuje)` : ''}`;
    }).join('. ') + '.';
  }

  // ------------------------------------------------------------ dialog úkolu
  function fillLabelSelect(catId, labelId) {
    const ls = catId ? labelsOf(catId) : [];
    $('#label-field').hidden = !ls.length;
    tf.label_id.innerHTML = '<option value="">Bez štítku</option>' + ls.map((l) => `<option value="${l.id}">${esc(l.name)}</option>`).join('');
    tf.label_id.value = ls.some((l) => l.id === labelId) ? labelId : '';
  }
  function updateHint() {
    const c = S.cats.find((x) => x.id === tf.category_id.value);
    $('#cat-hint').textContent = seenText(c ? c.share_level : null).replace(/^/, c ? 'Kategorie „' + c.name + '“ – ' : 'Bez kategorie – ');
    $('#cat-hint').hidden = !mySups().length;
  }
  function fillDialog(task, presetCat = null) {
    tf.category_id.innerHTML = '<option value="">Bez kategorie</option>' + S.cats.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
    const cid = task?.category_id && S.cats.some((c) => c.id === task.category_id) ? task.category_id : (presetCat || '');
    tf.category_id.value = cid;
    fillLabelSelect(cid, task?.label_id);
    updateHint();
  }
  function readDialog() {
    const category_id = tf.category_id.value || null;
    return { category_id, label_id: category_id ? (tf.label_id.value || null) : null };
  }
  tf.category_id.addEventListener('change', () => { fillLabelSelect(tf.category_id.value, null); updateHint(); });
  $('#cat-new').addEventListener('click', () => openCat(null, true));

  // ------------------------------------------------------------ nastavení: seznam kategorií
  function renderSettings() {
    const sec = $('#cat-section');
    sec.hidden = !!$('#tab-tasks').hidden;
    if (sec.hidden) return;
    const sups = mySups();
    sec.innerHTML = `
      <h2>Kategorie a štítky</h2>
      <p class="muted small">Kategorie (Domov, Práce, Kroužky…) obarví úkoly. Štítek patří do kategorie (např. písemka) a umí přidat výchozí podúkoly.</p>
      <ul class="cat-list">
        ${S.cats.map((c) => `
          <li><button type="button" class="cat-row" data-id="${c.id}" data-cat="${c.color}">
            <i class="cat-dot" aria-hidden="true"></i>
            <span class="cat-name">${esc(c.name)}${labelsOf(c.id).length ? ` <span class="muted small">· ${labelsOf(c.id).length} štítků</span>` : ''}</span>
            ${sups.length ? `<span class="muted small cat-lvl">dozor: ${LEVEL[c.share_level]}</span>` : ''}
            <span aria-hidden="true">›</span>
          </button></li>`).join('') || '<li class="muted small">Zatím žádné kategorie.</li>'}
      </ul>
      <button type="button" id="cat-add">+ Nová kategorie</button>
      ${sups.length ? '<p class="muted small cat-note">Celkové sdílení výš je strop: kategorie ho může jen zpřísnit. Nová kategorie je pro dozor skrytá („nic“), dokud ji nepovolíš. Úkoly bez kategorie se řídí celkovým sdílením.</p>' : ''}`;
  }
  document.addEventListener('click', (e) => {
    const row = e.target.closest('#cat-section .cat-row');
    if (row) { openCat(S.cats.find((c) => c.id === row.dataset.id)); return; }
    if (e.target.closest('#cat-add')) openCat(null);
  });

  // ------------------------------------------------------------ dialog kategorie
  const showCatErr = (m) => { $('#cat-error').textContent = m; $('#cat-error').hidden = false; };
  function seenInDialog() {
    $('#cat-seen').textContent = seenText(cf.share.value || 'none');
    $('#cat-seen').hidden = !mySups().length;
  }
  function renderLabelList() {
    const c = ctx.cat;
    $('#cat-labels-box').hidden = !c;
    $('#cat-newhint').hidden = !!c;
    if (!c) return;
    $('#cat-label-list').innerHTML = labelsOf(c.id).map((l) => `
      <li><button type="button" class="cat-label-row" data-id="${l.id}">
        <b>${esc(l.name)}</b>
        <span class="muted small">${l.template?.length ? esc(l.template.join('; ')) : 'bez podúkolů'}</span>
      </button></li>`).join('') || '<li class="muted small">Zatím žádný štítek.</li>';
  }
  function openCat(cat, fromTask = false) {
    ctx.cat = cat; ctx.fromTask = fromTask;
    cf.reset();
    $('#cat-dialog-title').textContent = cat ? 'Upravit kategorii' : 'Nová kategorie';
    cf.name.value = cat?.name ?? '';
    cf.color.value = cat?.color ?? PALETTE[S.cats.length % PALETTE.length];
    cf.share.value = cat?.share_level ?? 'none';
    $('#cat-share-box').hidden = !mySups().length;
    $('#cat-delete').hidden = !cat;
    $('#cat-delete').textContent = 'Smazat';
    $('#cat-error').hidden = true;
    renderLabelList();
    seenInDialog();
    $('#cat-dialog').showModal();
    if (!cat) cf.name.focus();
  }
  cf.addEventListener('change', (e) => { if (e.target.name === 'share') seenInDialog(); });
  $('#cat-cancel').addEventListener('click', () => $('#cat-dialog').close());

  cf.addEventListener('submit', async (e) => {
    e.preventDefault();
    const row = { name: cf.name.value.trim(), color: cf.color.value || 'c1' };
    if (!row.name) return;
    if (mySups().length) row.share_level = cf.share.value || 'none';
    const q = ctx.cat
      ? sb.from('task_categories').update(row).eq('id', ctx.cat.id).select('id').single()
      : sb.from('task_categories').insert(row).select('id').single();
    const { data, error } = await q;
    if (error) { showCatErr(/duplicate|unique/i.test(error.message) ? 'Kategorie s tímhle názvem už máš.' : errText(error)); return; }
    $('#cat-dialog').close();
    await load();
    afterChange(data.id);
    toast(ctx.cat ? 'Kategorie uložena' : 'Kategorie vytvořena – štítky přidáš klepnutím na ni v Nastavení', 4000);
  });

  $('#cat-delete').addEventListener('click', async () => {
    const c = ctx.cat; if (!c) return;
    const btn = $('#cat-delete');
    if (btn.dataset.confirm !== '1') {
      const n = state.tasks.filter((t) => t.category_id === c.id).length;
      btn.dataset.confirm = '1';
      btn.textContent = n ? `Smazat? ${n} úkolů zůstane bez kategorie` : 'Opravdu smazat?';
      setTimeout(() => { btn.dataset.confirm = ''; btn.textContent = 'Smazat'; }, 4000);
      return;
    }
    btn.dataset.confirm = '';
    const { error } = await sb.from('task_categories').delete().eq('id', c.id);
    if (error) { showCatErr(errText(error)); btn.textContent = 'Smazat'; return; }
    $('#cat-dialog').close();
    if (S.filter.c === c.id) setFilter(null, null);
    await refresh();
    toast('Kategorie smazána');
  });

  // ------------------------------------------------------------ dialog štítku
  const showLabelErr = (m) => { $('#label-error').textContent = m; $('#label-error').hidden = false; };
  function openLabel(label) {
    ctx.label = label;
    lf.reset();
    $('#label-dialog-title').textContent = label ? 'Upravit štítek' : 'Nový štítek';
    $('#label-cat').textContent = `Kategorie: ${ctx.cat.name}`;
    lf.name.value = label?.name ?? '';
    lf.template.value = (label?.template ?? []).join('; ');
    $('#label-delete').hidden = !label;
    $('#label-delete').textContent = 'Smazat';
    $('#label-error').hidden = true;
    $('#label-dialog').showModal();
    if (!label) lf.name.focus();
  }
  $('#cat-label-new').addEventListener('click', () => openLabel(null));
  $('#cat-label-list').addEventListener('click', (e) => {
    const b = e.target.closest('.cat-label-row');
    if (b) openLabel(S.labels.find((l) => l.id === b.dataset.id));
  });
  $('#label-cancel').addEventListener('click', () => $('#label-dialog').close());
  lf.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = lf.name.value.trim();
    if (!name) return;
    const template = splitSubs(lf.template.value);
    if (template.length > 30) { showLabelErr('Nejvýš 30 podúkolů ve štítku.'); return; }
    const q = ctx.label
      ? sb.from('task_labels').update({ name, template }).eq('id', ctx.label.id)
      : sb.from('task_labels').insert({ category_id: ctx.cat.id, name, template });
    const { error } = await q;
    if (error) { showLabelErr(/duplicate|unique/i.test(error.message) ? 'Štítek s tímhle názvem v kategorii už je.' : errText(error)); return; }
    $('#label-dialog').close();
    await load();
    renderLabelList();
    afterChange();
  });
  $('#label-delete').addEventListener('click', async () => {
    const l = ctx.label; if (!l) return;
    const btn = $('#label-delete');
    if (btn.dataset.confirm !== '1') {
      btn.dataset.confirm = '1'; btn.textContent = 'Opravdu smazat?';
      setTimeout(() => { btn.dataset.confirm = ''; btn.textContent = 'Smazat'; }, 3000);
      return;
    }
    btn.dataset.confirm = '';
    const { error } = await sb.from('task_labels').delete().eq('id', l.id);
    if (error) { showLabelErr(errText(error)); return; }
    if (S.filter.l === l.id) S.filter.l = null;
    $('#label-dialog').close();
    await refresh();
    renderLabelList();
  });

  // Po změně kategorií / štítků: překreslit, co je vidět.
  function afterChange(selectCat = null) {
    renderSettings();
    renderFilter();
    if ($('#task-dialog').open) {
      const keep = selectCat || tf.category_id.value;
      const lbl = tf.label_id.value;
      fillDialog({ category_id: keep, label_id: lbl });
    }
    repaint();
  }

  // ------------------------------------------------------------ projekty: kategorie kořene
  function projFill(form, item) {
    if (!$('#proj-cat-field')) {
      form.querySelector('label')?.insertAdjacentHTML('afterend', '<label id="proj-cat-field" hidden>Kategorie <select name="category_id"></select></label>');
    }
    const wrap = $('#proj-cat-field');
    wrap.hidden = !!item?.parent_id || !S.cats.length;
    form.category_id.innerHTML = '<option value="">Bez kategorie</option>' + S.cats.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
    form.category_id.value = item?.category_id && S.cats.some((c) => c.id === item.category_id) ? item.category_id : '';
  }
  const projRead = (form) => (form.category_id.value || null);

  return {
    load, renderSettings, renderFilter, fillDialog, readDialog, projFill, projRead,
    colorOf: (id) => S.cats.find((c) => c.id === id)?.color || null,
    labelOf: (id) => S.labels.find((l) => l.id === id) || null,
    hasCats: () => S.cats.length > 0,
  };
}
