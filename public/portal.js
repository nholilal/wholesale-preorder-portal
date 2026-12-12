// Wholesaler portal
let ME;
const view = $('#view');

(async function init() {
  try { ME = (await loadMe()).user; } catch { return; }
  if (ME.role === 'admin') { $('#who').innerHTML = 'Admin preview · <a href="/admin" style="color:#fff">Back office</a>'; }
  else $('#who').textContent = ME.business_name || ME.username;
  $('#brand').textContent = COMPANY.name || 'Pre-Order Portal';
  document.title = (COMPANY.name || 'Pre-Order') + ' — Wholesaler Portal';
  window.addEventListener('hashchange', route);
  route();
})();

function route() {
  const [name, id] = location.hash.slice(1).split('/');
  window.scrollTo(0, 0);
  if (name === 'order' && id) return showOrder(id).catch(fail);
  if (name === 'sign' && id) return showSign(id).catch(fail);
  return showHome().catch(fail);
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
    <div class="row" style="margin-bottom:.75rem">
      <input id="q" type="search" placeholder="Search item name or number…" style="flex:1;min-width:220px">
      <label class="row small"><input type="checkbox" id="only-mine"> Only items on my order</label>
      <label class="row small"><input type="checkbox" id="hide-flag"> Hide possibly discontinued</label>
      ${editable ? `<button class="small" id="import">Upload filled Excel form</button>` : ''}
      ${previous.name && editable ? `<button class="small" id="copy-prev">Copy last order (${esc(previous.name)})</button>` : ''}
    </div>
    <div class="table-wrap">
      <table id="tbl">
        <thead><tr>
          <th>Item #</th><th>Item</th><th class="hide-sm">Unit of measure</th><th class="num">Price / case</th>
          ${previous.name ? `<th class="num hide-sm" title="${esc(previous.name)}">Last order</th>` : ''}
          <th class="num">Cases</th><th class="num">Units</th><th class="num">Line total</th><th class="hide-sm">Expected arrival</th>
        </tr></thead>
        <tbody>${items.map((it) => rowHtml(it, d.lines[it.sku] || 0, previous, editable)).join('')}</tbody>
      </table>
    </div>
    <div class="card" style="margin-top:1rem">
      <div class="form-grid">
        <label class="field">Your order reference (optional)<input id="cref" value="${esc(order?.customer_ref || '')}" ${editable ? '' : 'disabled'}></label>
        <label class="field full">Notes for us (optional)<textarea id="cnotes" ${editable ? '' : 'disabled'}>${esc(order?.wholesaler_notes || '')}</textarea></label>
      </div>
    </div>`;
  const tbody = $('#tbl tbody');
  tbody.addEventListener('input', (e) => { if (e.target.matches('input.qty')) onQty(e.target); });
  tbody.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-step]'); if (!b) return;
    const inp = b.parentElement.querySelector('input.qty');
    inp.value = Math.max(0, (parseInt(inp.value, 10) || 0) + Number(b.dataset.step)); onQty(inp);
  });
  const filter = () => {
    const q = $('#q').value.trim().toLowerCase(), mine = $('#only-mine').checked, hide = $('#hide-flag').checked;
    for (const tr of tbody.rows) {
      const qty = parseInt(tr.querySelector('input.qty')?.value || tr.dataset.qty, 10) || 0;
      const show = (!q || tr.dataset.search.includes(q)) && (!mine || qty > 0) && (!hide || !tr.dataset.flag);
      tr.classList.toggle('hidden', !show);
    }
  };
  $('#q').addEventListener('input', debounce(filter, 150));
  $('#only-mine').onchange = filter; $('#hide-flag').onchange = filter;
  if (!editable) { $('#only-mine').checked = true; filter(); }
  $('#go-sign')?.addEventListener('click', async () => { await flush(); location.hash = 'sign/' + roundId; });
  $('#import')?.addEventListener('click', importExcel);
  $('#copy-prev')?.addEventListener('click', () => {
    if (!confirm('Fill in the quantities from your last order? This replaces what you have entered now.')) return;
    for (const tr of tbody.rows) { const inp = tr.querySelector('input.qty'); const v = previous.qty[tr.dataset.sku] || 0; if (Number(inp.value || 0) !== v) { inp.value = v || ''; onQty(inp); } }
  });
  const saveDetails = debounce(() => api(`/api/my/rounds/${roundId}/details`, { method: 'PUT', body: { customer_ref: $('#cref').value, wholesaler_notes: $('#cnotes').value } }).then(() => setSave('All changes saved')).catch(fail), 600);
  $('#cref').addEventListener('input', saveDetails); $('#cnotes').addEventListener('input', saveDetails);
  totals();
}

function rowHtml(it, qty, previous, editable) {
  const pack = parseInt(it.pack, 10) || 1;
  const prev = previous.qty[it.sku];
  return `<tr data-sku="${esc(it.sku)}" data-price="${it.price}" data-pack="${pack}" data-qty="${qty}" data-flag="${it.flag_note ? 1 : ''}"
      data-search="${esc((it.sku + ' ' + it.name).toLowerCase())}" class="${qty ? 'has-qty' : ''}">
    <td class="small muted">${esc(it.sku)}</td>
    <td>${esc(it.name)}${it.flag_note ? `<div><span class="badge flag" title="${esc(it.flag_note)}">May not be in final loading</span></div>` : ''}</td>
    <td class="small hide-sm">${esc(it.uom)}</td>
    <td class="num">${money(it.price)}</td>
    ${previous.name ? `<td class="num muted hide-sm">${prev ? int(prev) : ''}</td>` : ''}
    <td class="num" style="white-space:nowrap">${editable
      ? `<button class="small hide-sm" data-step="-1" tabindex="-1" aria-label="One less">−</button> <input class="qty" type="number" inputmode="numeric" min="0" step="1" value="${qty || ''}" aria-label="Cases of ${esc(it.name)}"> <button class="small hide-sm" data-step="1" tabindex="-1" aria-label="One more">+</button>`
      : (qty ? int(qty) : '')}</td>
    <td class="num units">${qty ? int(qty * pack) : ''}</td>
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
