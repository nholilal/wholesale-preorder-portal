// Wholesaler portal
let ME;
const view = $('#view');

(async function init() {
  let me; try { me = await loadMe(); } catch { return; }
  if (me.location_required) { location.href = '/login'; return; }
  ME = me.user; ME.needs = me.needs || [];
  if (ME.role === 'warehouse') { location.href = '/packing'; return; }
  if (ME.role === 'admin' || ME.role === 'staff') { $('#who').innerHTML = 'Admin preview · <a href="/admin" style="color:#fff">Back office</a>'; }
  else $('#who').textContent = ME.business_name || ME.username;
  $('#brand').textContent = COMPANY.name || 'Pre-Order Portal';
  document.title = (COMPANY.name || 'Pre-Order') + ' — Wholesaler Portal';
  window.addEventListener('hashchange', route);
  route();
})();

function route() {
  const [name, id] = location.hash.slice(1).split('/');
  window.scrollTo(0, 0);
  if (ME.role === 'wholesaler' && ME.needs.length) return showOnboarding(name === 'edit').catch(fail);
  if (name === 'dispute' && id) return showDisputes(id).catch(fail);
  if (name === 'order' && id) return showOrder(id).catch(fail);
  if (name === 'sign' && id) return showSign(id).catch(fail);
  return showHome().catch(fail);
}

// ---------------- account set-up: details, affiliated businesses, portal terms ----------------
const REL = { owner: 'Owner', partner: 'Partner', director: 'Director / manager', employee: 'Employee', family: 'Family member runs it', investor: 'Investor', other: 'Other' };
async function showOnboarding(forceEdit = false) {
  const p = await api('/api/my/profile');
  ME.needs = p.needs;
  if (!p.needs.length) { location.hash = ''; return route(); }
  const needDetails = p.needs.includes('details') || (forceEdit && p.verification_status !== 'approved');
  const needTerms = p.needs.includes('terms') || needDetails;
  if (!needDetails && !needTerms) {
    view.innerHTML = `
      <h1>Thanks, we're checking your account</h1>
      <div class="notice info">We've got your details and signed terms. Our team is checking your business documents. You'll be able to see the order form and place orders as soon as you're approved, usually within one business day.</div>
      <div class="card stack" style="margin-top:1rem">${summaryHtml(p)}
        ${p.verification_status !== 'approved' ? '<div class="row"><a class="btn" href="#edit">Change my details</a></div>' : ''}</div>`;
    return;
  }
  const detailsOnlyAff = needDetails && p.verification_status === 'approved' && !!p.website && !!p.business_description;
  const termsOnly = !needDetails;
  view.innerHTML = `
    <h1>${termsOnly ? 'Our portal terms have changed' : 'Set up your wholesale account'}</h1>
    <p class="muted">${termsOnly ? 'Please read and accept the updated terms to continue.' : 'Before you can order, please confirm your business details, tell us about any other businesses you’re involved in, and sign our portal terms. Our team checks your business license and resale certificate separately.'}</p>
    ${p.verification_status === 'rejected' && p.verification_note ? `<div class="notice bad" style="margin-bottom:1rem"><b>Please check the following:</b><div style="white-space:pre-wrap;margin-top:.3rem">${esc(p.verification_note)}</div></div>` : ''}
    <form id="ob" class="stack">
      ${termsOnly ? '' : `
      <div class="card stack" ${detailsOnlyAff ? 'style="display:none"' : ''}>
        <h2>1. Your business</h2>
        <div class="form-grid">
          <label class="field">Business name<input value="${esc(p.business_name || '')}" disabled></label>
          <label class="field">Website *<input name="website" inputmode="url" autocapitalize="none" placeholder="www.yourbusiness.com" value="${esc(p.website || '')}"></label>
          <label class="field full">Short description of your business *
            <textarea name="business_description" rows="3" maxlength="1000" placeholder="e.g. Two African grocery stores in Houston and an online shop selling South African pantry foods, snacks and drinks.">${esc(p.business_description || '')}</textarea>
            <span class="small muted" id="desc-count"></span></label>
          <label class="field">Your name<input name="contact_name" value="${esc(p.contact_name || '')}"></label>
          <label class="field">Email<input name="email" type="email" value="${esc(p.email || '')}"></label>
          <label class="field">Phone<input name="phone" type="tel" value="${esc(p.phone || '')}"></label>
          <label class="field full">Business address<textarea name="address" rows="2">${esc(p.address || '')}</textarea></label>
        </div>
      </div>
      <div class="card stack">
        <h2>2. Other businesses you're involved in</h2>
        <p class="small muted" style="margin:0">List every other business you or your family own, manage, work for or have money in, especially any that import, distribute or sell food or groceries. We ask so we don't supply competitors through linked businesses.</p>
        <div id="affs" class="stack"></div>
        <div class="row"><button type="button" class="small" id="add-aff">+ Add a business</button></div>
        <label class="row" style="flex-wrap:nowrap"><input type="checkbox" name="affiliates_none" ${p.affiliates_none ? 'checked' : ''}> I'm not involved in any other business</label>
      </div>`}
      <div class="card stack">
        <h2>${termsOnly ? 'Portal terms' : '3. Sign our portal terms'}</h2>
        <div class="terms-box">${esc(p.terms.text)}</div>
        <label class="row" style="align-items:flex-start;flex-wrap:nowrap"><input type="checkbox" name="accept" style="margin-top:.2rem"> <span>I have read and accept these terms on behalf of <b>${esc(p.business_name)}</b>, and the information I've given is true.</span></label>
        <label class="field">Type your full name to sign *<input name="sign_name" autocomplete="name" value="${esc(p.contact_name && p.contact_name.includes(' ') ? p.contact_name : '')}"></label>
      </div>
      <div id="ob-err" class="notice bad hidden"></div>
      <div class="row"><button class="primary" id="ob-submit">${termsOnly ? 'Accept and continue' : 'Sign and submit'}</button></div>
    </form>`;
  const form = $('#ob');
  if (!termsOnly) {
    const count = () => { const n = form.business_description.value.trim().length; $('#desc-count').textContent = n < 20 ? `${20 - n} more characters needed` : `${n} / 1000`; };
    form.business_description.addEventListener('input', count); count();
    const addAff = (a = {}) => {
      const div = document.createElement('div'); div.className = 'aff card';
      div.innerHTML = `<div class="form-grid">
        <label class="field">Business name *<input data-f="name" value="${esc(a.name || '')}"></label>
        <label class="field">Your connection<select data-f="relationship">${Object.entries(REL).map(([k, v]) => `<option value="${k}" ${a.relationship === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
        <label class="field">What it does<input data-f="business_type" placeholder="e.g. grocery store, importer, restaurant" value="${esc(a.business_type || '')}"></label>
        <label class="field">Website<input data-f="website" inputmode="url" autocapitalize="none" value="${esc(a.website || '')}"></label>
        <label class="field">City / state<input data-f="location" value="${esc(a.location || '')}"></label>
        <div class="field" style="justify-content:flex-end"><button type="button" class="small danger" data-rm>Remove</button></div></div>`;
      $('[data-rm]', div).onclick = () => div.remove();
      $('#affs').appendChild(div);
      form.affiliates_none.checked = false;
    };
    (p.affiliates || []).forEach(addAff);
    $('#add-aff').onclick = () => addAff();
    form.affiliates_none.addEventListener('change', () => { if (form.affiliates_none.checked && $$('#affs .aff').length && confirm('Remove the businesses you listed?')) $('#affs').innerHTML = ''; });
  }
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#ob-err').classList.add('hidden');
    const body = { terms_only: termsOnly, terms: { accept: form.accept.checked, name: form.sign_name.value, version: p.terms.version } };
    if (!termsOnly) {
      Object.assign(body, Object.fromEntries(['website', 'business_description', 'contact_name', 'email', 'phone', 'address'].map((n) => [n, form[n].value])));
      body.affiliates = $$('#affs .aff').map((d) => Object.fromEntries($$('[data-f]', d).map((i) => [i.dataset.f, i.value])));
      body.affiliates_none = form.affiliates_none.checked;
    }
    try {
      const r = await api('/api/my/onboarding', { method: 'POST', body });
      ME.needs = r.needs; location.hash = '';
      toast(r.needs.length ? 'Thank you. We’ll review your account shortly.' : 'Thank you. You can order now.');
      route();
    } catch (err) { $('#ob-err').textContent = err.message; $('#ob-err').classList.remove('hidden'); $('#ob-err').scrollIntoView({ block: 'center' }); }
  });
}
function summaryHtml(p) {
  const row = (k, v) => (v ? `<div><span class="muted small">${k}</span><div>${v}</div></div>` : '');
  const aff = p.affiliates_none ? 'None' : (p.affiliates || []).map((a) => `${esc(a.name)} <span class="small muted">(${esc(REL[a.relationship] || a.relationship)})</span>`).join('<br>');
  return `<div class="form-grid">
    ${row('Business', esc(p.business_name))}${row('Website', p.website ? `<a href="${esc(p.website)}" target="_blank" rel="noopener">${esc(p.website)}</a>` : '')}
    <div class="full">${row('About the business', `<span style="white-space:pre-wrap">${esc(p.business_description || '')}</span>`)}</div>
    ${row('Other businesses', aff)}
    ${row('Portal terms', p.terms_accepted_at ? `Signed by ${esc(p.terms_name)}, ${fmtDateTime(p.terms_accepted_at)}` : '')}</div>`;
}

// ---------------- report a problem with a delivered order ----------------
const DTYPES = { damaged: 'Damaged', price: 'Price issue', not_received: 'Not received' };
const DSTATUS = { draft: ['open', 'Not sent'], open: ['pending', 'With us'], accepted: ['approved', 'Accepted'], rejected: ['rejected', 'Not accepted'] };
async function showDisputes(orderId) {
  const d = await api(`/api/my/orders/${orderId}/disputes`);
  view.innerHTML = `
    <a href="#" class="small">← Back</a>
    <h1 style="margin:.3rem 0">Report a problem</h1>
    <p class="muted" style="margin-top:0">${esc(d.order.round)} · ${esc(d.order.invoice_number || d.order.po_number || '')}. Pick the item and tell us what's wrong. We check every report against our packing records and pallet photos.</p>
    ${d.disputes.filter((x) => x.status !== 'draft').length ? `<div class="card stack"><h2 style="margin:0">Your reports</h2>
      ${d.disputes.filter((x) => x.status !== 'draft').map((x) => { const [c, t] = DSTATUS[x.status]; return `<div class="dispute-row">
        <div class="row"><b style="flex:1">${esc(x.item ? x.item.name : x.sku)}</b>${badge(c, t)}</div>
        <div class="small">${esc(DTYPES[x.type])} · ${int(x.qty)} case${x.qty === 1 ? '' : 's'}${x.type === 'price' ? ` · expected ${money(x.expected_price)} (invoiced ${money(x.item?.price)})` : ''} · sent ${fmtDateTime(x.submitted_at)}</div>
        ${x.reason ? `<div class="small muted">${esc(x.reason)}</div>` : ''}
        ${x.photos.length ? `<div class="thumbs">${x.photos.map((p) => `<a href="/api/my/disputes/${x.id}/photos/${p.id}" target="_blank" rel="noopener"><img src="/api/my/disputes/${x.id}/photos/${p.id}" alt="Photo"></a>`).join('')}</div>` : ''}
        ${x.status === 'accepted' ? `<div class="small"><b>Accepted${x.credit ? `: credit ${money(x.credit)}` : ''}.</b> ${esc(x.resolution || '')}</div>` : ''}
        ${x.status === 'rejected' ? `<div class="small"><b>Our answer:</b> ${esc(x.resolution || '')}</div>` : ''}
      </div>`; }).join('')}</div>` : ''}
    <form id="dform" class="card stack" style="margin-top:1rem" autocomplete="off">
      <h2 style="margin:0">New report</h2>
      <label class="field">Item *<select name="sku"><option value="">Choose an item…</option>${d.lines.map((l) => `<option value="${esc(l.sku)}" data-qty="${l.delivered}" data-price="${l.price}">${esc(l.name)} (${int(l.delivered)} cs at ${money(l.price)})</option>`).join('')}</select></label>
      <div class="field">What's wrong? *
        <div class="dtype">${Object.entries(DTYPES).map(([k, v]) => `<label><input type="radio" name="type" value="${k}"> ${v}</label>`).join('')}</div></div>
      <div id="dfields"></div>
      <div id="derr" class="notice bad hidden"></div>
      <button class="primary" id="dsend" disabled>Send report</button>
    </form>`;
  const f = $('#dform');
  let photos = [];
  const fields = () => {
    const t = f.type.value; const opt = f.sku.selectedOptions[0]; const max = opt ? Number(opt.dataset.qty) : 0;
    $('#dsend').disabled = !(t && f.sku.value);
    if (!t || !f.sku.value) { $('#dfields').innerHTML = ''; return; }
    const qty = `<label class="field">${t === 'not_received' ? 'Cases not received' : t === 'damaged' ? 'Cases damaged' : 'Cases affected'} *<input name="qty" type="number" min="1" max="${max}" inputmode="numeric" value="${t === 'price' ? max : ''}"></label>`;
    $('#dfields').innerHTML = t === 'damaged' ? `${qty}
        <label class="field">What happened (optional)<input name="reason" maxlength="1000" placeholder="e.g. 2 cases crushed, jars broken"></label>
        <div class="field">Photos of the damage * <span class="small muted">(at least one)</span>
          <div class="thumbs" id="dthumbs"></div><div><button type="button" class="small" id="dphoto">Take or add photos</button></div></div>`
      : t === 'price' ? `${qty}
        <label class="field">Price per case you expected *<input name="expected_price" type="number" step="0.01" min="0" inputmode="decimal" placeholder="Invoiced at ${opt.dataset.price}"></label>
        <label class="field">Why? *<input name="reason" maxlength="1000" placeholder="e.g. quoted $42.00 on the January price list"></label>`
      : `${qty}<p class="small muted" style="margin:0">That's all we need. We'll check our packing records and pallet photos for this item.</p>`;
    photos = [];
    $('#dphoto')?.addEventListener('click', async () => {
      const files = await pickPhotos(); for (const file of files) photos.push(await shrinkPhoto(file));
      $('#dthumbs').innerHTML = photos.map((b) => `<img src="${URL.createObjectURL(b)}" alt="Photo">`).join('');
    });
  };
  f.addEventListener('change', (e) => { if (['type', 'sku'].includes(e.target.name)) fields(); });
  f.addEventListener('submit', async (e) => {
    e.preventDefault(); $('#derr').classList.add('hidden');
    const t = f.type.value;
    if (t === 'damaged' && !photos.length) { $('#derr').textContent = 'Add at least one photo of the damage.'; return $('#derr').classList.remove('hidden'); }
    const btn = $('#dsend'); btn.disabled = true; btn.textContent = 'Sending…';
    let id = null;
    try {
      const r = await api(`/api/my/orders/${orderId}/disputes`, { method: 'POST', body: { sku: f.sku.value, type: t, qty: f.qty?.value, expected_price: f.expected_price?.value, reason: f.reason?.value } });
      id = r.id;
      for (const p of photos) await api(`/api/my/disputes/${id}/photos`, { method: 'POST', body: p });
      await api(`/api/my/disputes/${id}/submit`, { method: 'POST', body: {} });
      toast('Report sent. We’ll get back to you.'); showDisputes(orderId);
    } catch (err) {
      if (id) api(`/api/my/disputes/${id}`, { method: 'DELETE' }).catch(() => {});
      $('#derr').textContent = err.message; $('#derr').classList.remove('hidden'); btn.disabled = false; btn.textContent = 'Send report';
    }
  });
}

// ---------------- home ----------------
async function showHome() {
  const rounds = await api('/api/my/rounds');
  const card = (r) => {
    const st = r.order_status;
    const docs = [];
    if (r.order_id && st && st !== 'draft') docs.push(`<a class="btn small" href="/doc?order=${r.order_id}&type=po">Purchase order</a>`);
    if (['confirmed', 'invoiced'].includes(st)) docs.push(`<a class="btn small" href="/doc?order=${r.order_id}&type=confirmation">Final order &amp; best-before dates</a>`);
    if (st === 'invoiced') docs.push(`<a class="btn small" href="/doc?order=${r.order_id}&type=invoice">Invoice ${esc(r.invoice_number)}</a>`);
    if (['confirmed', 'invoiced'].includes(st)) docs.push(`<a class="btn small" href="#dispute/${r.order_id}">Report a problem</a>`);
    if (r.order_id && st && st !== 'draft') {
      const e = [['855', 'Acknowledgment', true], ['856', 'Ship notice', ['confirmed', 'invoiced'].includes(st)], ['810', 'Invoice', st === 'invoiced']].filter((x) => x[2]);
      docs.push(`<span class="small muted edi-links">EDI: ${e.map(([t, l]) => `<a href="/api/orders/${r.order_id}/edi/${t}" title="X12 ${t} ${l}">${t} ${l}</a>`).join(' · ')}</span>`);
    }
    const canEdit = r.status === 'open' && !['confirmed', 'invoiced'].includes(st);
    let next = '';
    if (canEdit && (!st || st === 'draft')) next = r.cases ? `<div class="notice small">Your order isn't signed yet. Review and sign your PO so it's included.</div>` : '';
    return `<div class="card stack">
      <div class="row"><h2 style="margin:0">${esc(r.name)}</h2><span class="spacer"></span>${badge(r.status)}</div>
      <div class="small muted">
        ${r.due_date ? `Orders due <b>${fmtDate(r.due_date)}</b> · ` : ''}Expected arrival <b>${r.expected_arrival ? fmtDate(r.expected_arrival) : 'to be confirmed'}</b>
      </div>
      <div class="row small">${st ? badge(st) : '<span class="badge">No order yet</span>'} ${r.cases ? `<span>${int(r.cases)} cases</span>` : ''} ${r.po_number ? `<span class="muted">${esc(r.po_number)}</span>` : ''}</div>
      ${next}
      <div class="row">
        ${canEdit ? `<a class="btn primary" href="#order/${r.id}">${r.cases ? 'Continue order' : 'Start order'}</a>` : `<a class="btn" href="#order/${r.id}">View order</a>`}
        ${docs.join('')}
      </div>
    </div>`;
  };
  view.innerHTML = `
    ${COMPANY.notice ? `<div class="notice info" style="margin-bottom:1rem">${esc(COMPANY.notice)}</div>` : ''}
    <h1>Your pre-orders</h1>
    <p class="muted">Fill in your order online, sign your purchase order, and follow it through to delivery and invoice.</p>
    ${rounds.length ? `<div class="grid">${rounds.map(card).join('')}</div>` : `<div class="card muted">There's no order round open right now. We'll let you know when the next one opens.</div>`}`;
}

// ---------------- order form ----------------
let ORD = null;
async function showOrder(roundId) {
  const d = await api('/api/my/rounds/' + roundId);
  ORD = { ...d, pending: {}, roundId };
  const { round, items, previous, editable, order } = d;
  const sug = d.suggestions || {};
  const sugLines = Object.entries(sug).filter(([, v]) => v.qty > 0);
  const sugCases = sugLines.reduce((a, [, v]) => a + v.qty, 0);
  const priceOf = Object.fromEntries(items.map((i) => [i.sku, i.price]));
  const sugValue = sugLines.reduce((a, [k, v]) => a + v.qty * (priceOf[k] || 0), 0);
  const hasHist = (d.history || []).length > 0;
  const cats = [...new Set(items.map((i) => i.category).filter(Boolean))].sort();
  const ctrys = [...new Set(items.map((i) => i.country).filter(Boolean))].sort();
  const st = order?.status || 'draft';
  view.innerHTML = `
    <div class="row" style="margin-bottom:.5rem"><a href="#">← All orders</a></div>
    <div class="row"><h1 style="margin:0">${esc(round.name)}</h1>${badge(st)}</div>
    <p class="muted" style="margin:.25rem 0 1rem">
      ${round.due_date ? `Orders due <b>${fmtDate(round.due_date)}</b> · ` : ''}Expected arrival <b>${round.expected_arrival ? fmtDate(round.expected_arrival) : 'to be confirmed'}</b>
      ${order?.po_number ? ` · ${esc(order.po_number)}` : ''}
    </p>
    ${round.notes ? `<div class="notice" style="margin-bottom:1rem;white-space:pre-wrap">${esc(round.notes)}</div>` : ''}
    ${!editable ? `<div class="notice info" style="margin-bottom:1rem">This order is locked${round.status === 'open' ? '' : ' because the order round has closed'}. ${['confirmed', 'invoiced'].includes(st) ? `<a href="/doc?order=${order.id}&type=confirmation">See your final order and best-before dates</a>.` : 'Contact us if you need to make a change.'}</div>` : ''}
    ${st === 'signed' && editable ? `<div class="notice good" style="margin-bottom:1rem">Your PO is signed. You can still change quantities until the due date, but you'll need to sign again.</div>` : ''}
    <div class="sticky-summary">
      <div class="row">
        <div class="kpis" style="flex:1;grid-template-columns:repeat(auto-fit,minmax(120px,1fr))">
          <div class="kpi"><div class="label">Lines</div><div class="value" id="s-lines">0</div></div>
          <div class="kpi"><div class="label">Cases</div><div class="value" id="s-cases">0</div></div>
          <div class="kpi"><div class="label">Units</div><div class="value" id="s-units">0</div></div>
          <div class="kpi"><div class="label">Estimated value</div><div class="value" id="s-value">0</div></div>
        </div>
        <div class="stack" style="min-width:200px">
          ${editable ? `<button class="primary" id="go-sign" style="justify-content:center">Review &amp; sign PO →</button>` : ''}
          <span class="small muted" id="save-state">${editable ? 'Changes save automatically' : ''}</span>
        </div>
      </div>
    </div>
    ${hasHist ? `<div class="card insight" style="margin-bottom:1rem">
      <div class="row" style="align-items:flex-start">
        <div style="flex:1;min-width:240px">
          <h3 style="margin:0 0 .25rem">Your suggested order</h3>
          <div class="small muted">Based on your last ${d.history.length === 1 ? 'order' : d.history.length + ' orders'}: ${d.history.map((h) => `${esc(h.label)}${h.date ? ' (' + fmtDate(h.date) + ')' : ''}`).join(' · ')}.
          Recent orders count most; items you've stopped ordering drop off.</div>
          <div style="margin-top:.4rem"><b>${int(sugLines.length)}</b> lines · <b>${int(sugCases)}</b> cases · about <b>${money(sugValue)}</b></div>
          ${d.not_on_form ? `<div class="small muted" style="margin-top:.25rem">${int(d.not_on_form)} item${d.not_on_form > 1 ? 's' : ''} you usually order ${d.not_on_form > 1 ? 'are' : 'is'} not on this order form.</div>` : ''}
        </div>
        ${editable && sugLines.length ? `<div class="stack"><button class="primary" id="fill-sug">Fill in suggested quantities</button>
          ${previous.name ? `<button class="small" id="copy-prev">Copy last order instead</button>` : ''}</div>` : ''}
      </div>
      <div class="small muted" style="margin-top:.5rem"><span class="trend up">▲</span> ordering more lately · <span class="trend down">▼</span> ordering less · <span class="trend new">new</span> first ordered last time. Tap a suggestion to see the past quantities.</div>
    </div>` : ''}
    <div class="row" style="margin-bottom:.75rem">
      <input id="q" type="search" placeholder="Search item name or number…" style="flex:1;min-width:220px">
      <label class="row small"><input type="checkbox" id="only-mine"> Only items on my order</label>
      ${hasHist ? `<label class="row small"><input type="checkbox" id="only-usual"> Only items I usually order</label>` : ''}
      <label class="row small"><input type="checkbox" id="hide-flag"> Hide possibly discontinued</label>
      ${cats.length ? `<select id="f-cat" class="small"><option value="">All categories</option>${cats.map((c) => `<option>${esc(c)}</option>`).join('')}</select>` : ''}
      ${ctrys.length ? `<select id="f-ctry" class="small"><option value="">All countries</option>${ctrys.map((c) => `<option>${esc(c)}</option>`).join('')}</select>` : ''}
      ${editable ? `<button class="small" id="import">Upload filled Excel form</button> <button class="small" id="import-edi">Upload EDI 850</button>` : ''}
      <button class="small link-btn" id="edi-help" type="button" style="text-decoration:underline">EDI help</button>
      ${previous.name && editable && !hasHist ? `<button class="small" id="copy-prev">Copy last order (${esc(previous.name)})</button>` : ''}
    </div>
    <div class="table-wrap">
      <table id="tbl">
        <thead><tr>
          <th>Item #</th><th>Item</th><th class="hide-sm">Unit of measure</th><th class="num">Price / case</th>
          ${previous.name ? `<th class="num" title="${esc(previous.name)}${previous.date ? ' · ' + fmtDate(previous.date) : ''}">Last order<div class="small muted" style="font-weight:400">${previous.date ? fmtDate(previous.date) : ''}</div></th>` : ''}
          ${hasHist ? '<th class="num">Suggested</th>' : ''}
          <th class="num">Cases</th><th class="num hide-sm">Units</th><th class="num">Line total</th><th class="hide-sm">Expected arrival</th>
        </tr></thead>
        <tbody>${items.map((it) => rowHtml(it, d.lines[it.sku] || 0, previous, editable, hasHist ? sug : null)).join('')}</tbody>
      </table>
    </div>
    <div class="card stack" style="margin-top:1rem" id="req-card">
      <div><h2 style="margin:0">Can't find a product?</h2>
      <p class="small muted" style="margin:.2rem 0 0">Tell us what you're looking for and how many cases. We'll try to source it, confirm the product, case size and price, and add it to your order.</p></div>
      <div id="req-list">${requestsHtml(d.requests || [], editable)}</div>
      ${editable ? `<form id="req-form" class="form-grid" autocomplete="off">
        <label class="field full">Product (brand, name, size) *<input name="description" maxlength="200" placeholder="e.g. Mrs Balls Chutney Original 470g"></label>
        <label class="field">Units per case (if you know)<input name="pack" maxlength="40" placeholder="e.g. 12"></label>
        <label class="field">Cases wanted *<input name="qty" type="number" min="1" step="1" inputmode="numeric"></label>
        <label class="field full">Notes (optional)<input name="note" maxlength="300" placeholder="e.g. barcode, link, or the supplier you buy it from now"></label>
        <div class="full"><button class="primary small">Add request</button></div>
      </form>` : ''}
    </div>
    <div class="card" style="margin-top:1rem">
      <div class="form-grid">
        <label class="field">Your order reference (optional)<input id="cref" value="${esc(order?.customer_ref || '')}" ${editable ? '' : 'disabled'}></label>
        <label class="field full">Notes for us (optional)<textarea id="cnotes" ${editable ? '' : 'disabled'}>${esc(order?.wholesaler_notes || '')}</textarea></label>
      </div>
    </div>`;
  const tbody = $('#tbl tbody');
  $('#req-form')?.addEventListener('submit', async (e) => {
    e.preventDefault(); const f = e.target;
    try {
      const r = await api(`/api/my/rounds/${round.id}/requests`, { method: 'POST', body: { description: f.description.value, pack: f.pack.value, qty: f.qty.value, note: f.note.value } });
      toast(r.unsigned ? 'Request added. Your PO needs signing again.' : 'Request added. We\u2019ll confirm it soon.');
      showOrder(round.id);
    } catch (err) { fail(err); }
  });
  $('#req-list').addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-rmreq]'); if (!b) return;
    if (!confirm('Remove this request?')) return;
    try { await api('/api/my/requests/' + b.dataset.rmreq, { method: 'DELETE' }); showOrder(round.id); } catch (err) { fail(err); }
  });
  tbody.addEventListener('input', (e) => { if (e.target.matches('input.qty')) onQty(e.target); });
  tbody.addEventListener('click', (e) => {
    const sb = e.target.closest('[data-why]');
    if (sb) { toast(sb.dataset.why); return; }
    const b = e.target.closest('button[data-step]'); if (!b) return;
    const inp = b.parentElement.querySelector('input.qty');
    inp.value = Math.max(0, (parseInt(inp.value, 10) || 0) + Number(b.dataset.step)); onQty(inp);
  });
  const filter = () => {
    const q = $('#q').value.trim().toLowerCase(), mine = $('#only-mine').checked, hide = $('#hide-flag').checked, usual = $('#only-usual')?.checked;
    const fc = $('#f-cat')?.value || '', fk = $('#f-ctry')?.value || '';
    for (const tr of tbody.rows) {
      const qty = parseInt(tr.querySelector('input.qty')?.value || tr.dataset.qty, 10) || 0;
      const show = (!q || tr.dataset.search.includes(q)) && (!mine || qty > 0) && (!hide || !tr.dataset.flag) && (!usual || tr.dataset.usual || qty > 0)
        && (!fc || tr.dataset.cat === fc) && (!fk || tr.dataset.ctry === fk);
      tr.classList.toggle('hidden', !show);
    }
  };
  $('#q').addEventListener('input', debounce(filter, 150));
  $('#only-mine').onchange = filter; $('#hide-flag').onchange = filter;
  if ($('#only-usual')) $('#only-usual').onchange = filter;
  if ($('#f-cat')) $('#f-cat').onchange = filter;
  if ($('#f-ctry')) $('#f-ctry').onchange = filter;
  $('#fill-sug')?.addEventListener('click', () => {
    const filled = [...tbody.rows].filter((tr) => (parseInt(tr.dataset.qty, 10) || 0) > 0).length;
    const replace = filled ? confirm(`You've already entered ${filled} line${filled > 1 ? 's' : ''}.\n\nOK = replace everything with the suggested order\nCancel = only fill the empty lines`) : true;
    let n = 0;
    for (const tr of tbody.rows) {
      const inp = tr.querySelector('input.qty'); if (!inp) continue;
      const s = sug[tr.dataset.sku]?.qty || 0; const cur = parseInt(inp.value, 10) || 0;
      const v = replace ? s : (cur || s);
      if (v !== cur) { inp.value = v || ''; onQty(inp); n++; }
    }
    if ($('#only-usual')) { $('#only-usual').checked = true; filter(); }
    toast(n ? `Filled in ${n} line${n > 1 ? 's' : ''}. Check them and adjust before you sign.` : 'Nothing to change');
  });
  if (!editable) { $('#only-mine').checked = true; filter(); }
  $('#go-sign')?.addEventListener('click', async () => { await flush(); location.hash = 'sign/' + roundId; });
  $('#import')?.addEventListener('click', importExcel);
  $('#import-edi')?.addEventListener('click', importEdi);
  $('#edi-help')?.addEventListener('click', ediHelp);
  $('#copy-prev')?.addEventListener('click', () => {
    if (!confirm('Fill in the quantities from your last order? This replaces what you have entered now.')) return;
    for (const tr of tbody.rows) { const inp = tr.querySelector('input.qty'); const v = previous.qty[tr.dataset.sku] || 0; if (Number(inp.value || 0) !== v) { inp.value = v || ''; onQty(inp); } }
  });
  const saveDetails = debounce(() => api(`/api/my/rounds/${roundId}/details`, { method: 'PUT', body: { customer_ref: $('#cref').value, wholesaler_notes: $('#cnotes').value } }).then(() => setSave('All changes saved')).catch(fail), 600);
  $('#cref').addEventListener('input', saveDetails); $('#cnotes').addEventListener('input', saveDetails);
  totals();
}

function rowHtml(it, qty, previous, editable, sug) {
  const pack = parseInt(it.pack, 10) || 1;
  const prev = previous.qty[it.sku];
  const sg = sug ? sug[it.sku] : null;
  const arrow = sg ? ({ up: '<span class="trend up">▲</span>', down: '<span class="trend down">▼</span>', new: '<span class="trend new">new</span>' }[sg.trend] || '') : '';
  const why = sg ? `Past ${sg.orders} order${sg.orders > 1 ? 's' : ''}, newest first: ${sg.history.join(', ')} cases. Suggested ${sg.qty || 'none'}.` : '';
  return `<tr data-sku="${esc(it.sku)}" data-price="${it.price}" data-pack="${pack}" data-qty="${qty}" data-flag="${it.flag_note ? 1 : ''}"
      data-search="${esc((it.sku + ' ' + it.name + ' ' + (it.category || '') + ' ' + (it.country || '')).toLowerCase())}" data-usual="${sg && (sg.qty || prev) ? 1 : ''}" data-cat="${esc(it.category || '')}" data-ctry="${esc(it.country || '')}" class="${qty ? 'has-qty' : ''}">
    <td class="small muted">${esc(it.sku)}</td>
    <td>${esc(it.name)}${it.flag_note ? `<div><span class="badge flag" title="${esc(it.flag_note)}">May not be in final loading</span></div>` : ''}</td>
    <td class="small hide-sm">${esc(it.uom)}</td>
    <td class="num">${money(it.price)}</td>
    ${previous.name ? `<td class="num muted">${prev ? int(prev) : ''}</td>` : ''}
    ${sug ? `<td class="num sug">${sg ? `<button type="button" class="link-btn" data-why="${esc(why)}" title="${esc(why)}">${sg.qty ? int(sg.qty) : '–'} ${arrow}</button>` : ''}</td>` : ''}
    <td class="num" style="white-space:nowrap">${editable
      ? `<button class="small hide-sm" data-step="-1" tabindex="-1" aria-label="One less">−</button> <input class="qty" type="number" inputmode="numeric" min="0" step="1" value="${qty || ''}" aria-label="Cases of ${esc(it.name)}"> <button class="small hide-sm" data-step="1" tabindex="-1" aria-label="One more">+</button>`
      : (qty ? int(qty) : '')}</td>
    <td class="num units hide-sm">${qty ? int(qty * pack) : ''}</td>
    <td class="num total">${qty ? money(qty * it.price) : ''}</td>
    <td class="small hide-sm">${fmtDate(it.expected_arrival)}</td>
  </tr>`;
}

function onQty(inp) {
  const tr = inp.closest('tr');
  let q = Math.max(0, parseInt(inp.value, 10) || 0);
  tr.dataset.qty = q;
  tr.classList.toggle('has-qty', q > 0);
  $('.units', tr).textContent = q ? int(q * Number(tr.dataset.pack)) : '';
  $('.total', tr).textContent = q ? money(q * Number(tr.dataset.price)) : '';
  ORD.pending[tr.dataset.sku] = q;
  setSave('Saving…');
  totals(); queueSave();
}

function totals() {
  let lines = 0, cases = 0, units = 0, value = 0;
  for (const tr of $$('#tbl tbody tr')) {
    const q = parseInt(tr.dataset.qty, 10) || 0; if (!q) continue;
    lines++; cases += q; units += q * Number(tr.dataset.pack); value += q * Number(tr.dataset.price);
  }
  $('#s-lines').textContent = int(lines); $('#s-cases').textContent = int(cases); $('#s-units').textContent = int(units); $('#s-value').textContent = money(value);
}
const setSave = (t) => { const el = $('#save-state'); if (el) el.textContent = t; };

let saving = Promise.resolve();
async function flush() {
  await saving;
  const lines = ORD.pending; if (!Object.keys(lines).length) return;
  ORD.pending = {};
  saving = api(`/api/my/rounds/${ORD.roundId}/lines`, { method: 'PUT', body: { lines } })
    .then((r) => { setSave('All changes saved'); if (r.unsigned) { toast('You changed a signed order — please review and sign again.'); } })
    .catch((e) => { ORD.pending = { ...lines, ...ORD.pending }; setSave('Not saved — check your connection'); fail(e); });
  return saving;
}
const queueSave = debounce(flush, 700);
window.addEventListener('beforeunload', (e) => { if (ORD && Object.keys(ORD.pending).length) { flush(); e.preventDefault(); e.returnValue = ''; } });

async function importExcel() {
  const f = await pickFile('.xlsx'); if (!f) return;
  try {
    const r = await api(`/api/my/rounds/${ORD.roundId}/import`, { method: 'POST', body: f });
    if (!r.count) return toast('No quantities found in the ORDER column of that file', true);
    let n = 0;
    for (const tr of $$('#tbl tbody tr')) { const v = r.lines[tr.dataset.sku]; if (v) { const inp = tr.querySelector('input.qty'); inp.value = v; onQty(inp); n++; } }
    toast(`Filled in ${n} items from your spreadsheet`);
  } catch (e) { fail(e); }
}

function requestsHtml(list, editable) {
  if (!list.length) return '';
  const st = { pending: '<span class="badge pending">Waiting for us</span>', confirmed: '<span class="badge approved">Added to your order</span>', declined: '<span class="badge rejected">Not available</span>' };
  return `<div class="table-wrap"><table><thead><tr><th>You asked for</th><th class="num">Cases</th><th>Status</th><th></th></tr></thead><tbody>
    ${list.map((r) => `<tr><td>${esc(r.description)}${r.pack ? ` <span class="small muted">· ${esc(r.pack)} per case</span>` : ''}${r.note ? `<div class="small muted">${esc(r.note)}</div>` : ''}
      ${r.status === 'confirmed' ? `<div class="small">→ Item ${esc(r.sku)} on your order</div>` : ''}${r.reply ? `<div class="small"><b>Our note:</b> ${esc(r.reply)}</div>` : ''}</td>
      <td class="num">${int(r.qty)}</td><td>${st[r.status] || esc(r.status)}</td>
      <td>${editable && r.status === 'pending' ? `<button class="small danger" type="button" data-rmreq="${r.id}">Remove</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`;
}
async function importEdi() {
  const f = await pickFile('.edi,.x12,.txt,.850,text/plain'); if (!f) return;
  try {
    const r = await api(`/api/my/rounds/${ORD.roundId}/edi850`, { method: 'POST', body: f });
    let n = 0;
    for (const tr of $$('#tbl tbody tr')) {
      const inp = tr.querySelector('input.qty'); if (!inp) continue;
      const v = r.lines[tr.dataset.sku] || 0; const cur = parseInt(inp.value, 10) || 0;
      if (v !== cur) { inp.value = v || ''; onQty(inp); }
      if (v) n++;
    }
    const ref = $('#cref'); if (ref) ref.value = r.po_number;
    $('#only-mine') && ($('#only-mine').checked = true, $('#only-mine').dispatchEvent(new Event('change')));
    dialog(`<div class="dlg-head"><h2>EDI purchase order ${esc(r.po_number)} loaded</h2></div><div class="dlg-body stack">
      ${r.test ? '<div class="notice">This file is marked as a TEST interchange.</div>' : ''}
      <div><b>${n}</b> item${n === 1 ? '' : 's'} filled in on your order form${r.requested_delivery ? `, requested delivery ${fmtDate(r.requested_delivery)}` : ''}. Items not in the file were cleared.</div>
      ${r.unmatched.length ? `<div class="notice bad"><b>${r.unmatched.length} line${r.unmatched.length > 1 ? 's' : ''} didn't match our item numbers</b> and were left out:<ul class="flag-list small">${r.unmatched.map((u) => `<li>Line ${esc(u.line)}: ${esc(u.ids || 'no item number')}${u.description ? ' — ' + esc(u.description) : ''} (${esc(u.qty)} ${esc(u.uom)})</li>`).join('')}</ul><div class="small">Send our item number in PO1 with qualifier VN, or add these items by hand.</div></div>` : ''}
      ${r.warnings.length ? `<div class="notice small"><ul class="flag-list">${r.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>` : ''}
      <div class="small muted">Check the quantities, then review and sign your PO as usual. Once signed you can download our EDI 855 acknowledgment.</div>
    </div><div class="dlg-foot"><button class="primary" data-close>OK</button></div>`);
  } catch (e) { fail(e); }
}
async function ediHelp() {
  let i; try { i = await api('/api/my/edi'); } catch (e) { return fail(e); }
  dialog(`<div class="dlg-head"><h2>Ordering by EDI</h2></div><div class="dlg-body stack small">
    <p style="margin:0">You can send your order as an ANSI X12 <b>850</b> purchase order (version 004010) and upload it here. We send back standard EDI files you can load into your system.</p>
    <table><tbody>
      <tr><td class="muted">Our EDI ID (receiver)</td><td><code>${esc(i.our_qualifier)} / ${esc(i.our_id)}</code></td></tr>
      <tr><td class="muted">Your EDI ID (sender)</td><td><code>${esc(i.your_qualifier)} / ${esc(i.your_id)}</code>${i.registered ? '' : ' <span class="muted">(tell us if you use a different one)</span>'}</td></tr>
    </tbody></table>
    <div><b>What we read in your 850</b><ul class="flag-list">
      <li><b>BEG03</b>: your PO number (shown on our documents)</li>
      <li><b>PO1</b>: quantity and unit. Use <b>CA</b> for cases; eaches (EA) are converted to cases and rounded up</li>
      <li>Our item number in PO1 with qualifier <b>VN</b> (vendor item number). We also accept VP, SK, BP or IN with our item number</li>
      <li>Prices in the 850 are ignored. Our prices for the order round apply</li>
      <li>One purchase order per file</li></ul></div>
    <div><b>What we send back</b><ul class="flag-list">
      <li><b>855</b> acknowledgment: once your PO is signed. After we confirm the final order it shows accepted, changed or rejected quantities and arrival dates</li>
      <li><b>856</b> ship notice: once the final order is confirmed, with shipped cases and best-before dates (DTM 036)</li>
      <li><b>810</b> invoice: once invoiced, including shipping (SAC D240) and tax</li></ul>
      Download them from your home page next to each order.</div>
    <div class="notice">An EDI order still needs your signature on the PO here, as with any order.</div>
  </div><div class="dlg-foot"><a class="btn" href="/api/my/rounds/${ORD.roundId}/edi/sample-850">Download a sample 850</a><button class="primary" data-close>Close</button></div>`);
}

// ---------------- review & sign ----------------
async function showSign(roundId) {
  const r = await api('/api/my/rounds/' + roundId);
  if (!r.order) { location.hash = 'order/' + roundId; return toast('Add items to your order first', true); }
  const d = await api(`/api/orders/${r.order.id}/doc`);
  if (!d.lines.length) { location.hash = 'order/' + roundId; return toast('Add items to your order first', true); }
  if (!r.editable) { location.href = `/doc?order=${r.order.id}&type=po`; return; }
  view.innerHTML = `
    <div class="row" style="margin-bottom:.5rem"><a href="#order/${roundId}">← Back to order form</a></div>
    <h1>Review &amp; sign your purchase order</h1>
    <p class="muted">${esc(d.round.name)} · Expected arrival <b>${d.round.expected_arrival ? fmtDate(d.round.expected_arrival) : 'to be confirmed'}</b></p>
    <div class="kpis" style="margin-bottom:1rem">
      <div class="kpi"><div class="label">Lines</div><div class="value">${d.lines.length}</div></div>
      <div class="kpi"><div class="label">Cases</div><div class="value">${int(d.totals.cases)}</div></div>
      <div class="kpi"><div class="label">Units</div><div class="value">${int(d.totals.units)}</div></div>
      <div class="kpi"><div class="label">Estimated value</div><div class="value">${money(d.totals.po_total)}</div></div>
    </div>
    <div class="table-wrap" style="max-height:340px;margin-bottom:1rem">
      <table><thead><tr><th>Item #</th><th>Item</th><th class="hide-sm">Unit of measure</th><th class="num">Cases</th><th class="num">Units</th><th class="num">Price</th><th class="num">Total</th><th class="hide-sm">Expected arrival</th></tr></thead>
      <tbody>${d.lines.map((l) => `<tr><td class="small muted">${esc(l.sku)}</td><td>${esc(l.name)}${l.flag_note ? ' <span class="badge flag">May not be in final loading</span>' : ''}</td><td class="small hide-sm">${esc(l.uom)}</td>
        <td class="num">${int(l.qty)}</td><td class="num">${int(l.units)}</td><td class="num">${money(l.unit_price)}</td><td class="num">${money(l.line_total)}</td><td class="small hide-sm">${fmtDate(l.expected_arrival)}</td></tr>`).join('')}</tbody>
      <tfoot><tr><td></td><td>Total</td><td class="hide-sm"></td><td class="num">${int(d.totals.cases)}</td><td class="num">${int(d.totals.units)}</td><td></td><td class="num">${money(d.totals.po_total)}</td><td class="hide-sm"></td></tr></tfoot></table>
    </div>
    <div class="card stack">
      <h2>Terms and conditions</h2>
      <div class="terms">${esc(d.terms)}</div>
      <label class="row"><input type="checkbox" id="accept"> <span>I have read and accept the terms and conditions, and I am authorised to sign for <b>${esc(d.wholesaler.business_name || '')}</b>.</span></label>
      <div class="form-grid">
        <label class="field">Full name<input id="sname" autocomplete="name" value="${esc(d.wholesaler.contact_name || '')}"></label>
        <label class="field">Position (optional)<input id="stitle"></label>
      </div>
      <div>
        <div class="small muted" style="margin-bottom:.3rem">Sign in the box below with your finger or mouse</div>
        <canvas class="sigpad" id="pad"></canvas>
        <button class="small" id="clear" style="margin-top:.4rem">Clear signature</button>
      </div>
      <div class="row"><button class="primary" id="sign">Sign purchase order</button><span class="muted small">Prices are estimates and may change — see clause 2.</span></div>
    </div>`;
  const pad = sigPad($('#pad'));
  $('#clear').onclick = pad.clear;
  $('#sign').onclick = async () => {
    if (!$('#accept').checked) return toast('Please tick the box to accept the terms', true);
    if (pad.empty()) return toast('Please draw your signature', true);
    try {
      $('#sign').disabled = true;
      const res = await api(`/api/my/rounds/${roundId}/sign`, { method: 'POST', body: { accept: true, name: $('#sname').value, title: $('#stitle').value, signature: pad.data() } });
      toast('Purchase order ' + res.po_number + ' signed');
      location.href = `/doc?order=${res.order_id}&type=po&signed=1`;
    } catch (e) { $('#sign').disabled = false; fail(e); }
  };
}

function sigPad(canvas) {
  const ratio = Math.max(window.devicePixelRatio || 1, 1);
  const size = () => { const r = canvas.getBoundingClientRect(); canvas.width = r.width * ratio; canvas.height = r.height * ratio; const c = canvas.getContext('2d'); c.scale(ratio, ratio); c.lineWidth = 2.2; c.lineCap = 'round'; c.lineJoin = 'round'; c.strokeStyle = '#1d2420'; c.fillStyle = '#1d2420'; };
  size();
  const ctx = canvas.getContext('2d');
  let drawing = false, dirty = false, last;
  const pos = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  canvas.addEventListener('pointerdown', (e) => { drawing = true; last = pos(e); canvas.setPointerCapture(e.pointerId); ctx.beginPath(); ctx.arc(last.x, last.y, 1, 0, Math.PI * 2); ctx.fill(); dirty = true; });
  canvas.addEventListener('pointermove', (e) => { if (!drawing) return; const p = pos(e); ctx.beginPath(); ctx.moveTo(last.x, last.y); ctx.lineTo(p.x, p.y); ctx.stroke(); last = p; dirty = true; });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach((t) => canvas.addEventListener(t, () => (drawing = false)));
  return { clear: () => { ctx.clearRect(0, 0, canvas.width, canvas.height); dirty = false; }, empty: () => !dirty, data: () => canvas.toDataURL('image/png') };
}
