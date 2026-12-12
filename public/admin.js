// Back office
const view = $('#view');
let ROUNDS = [];
let ROUND_ID = null;
const SUPPLIER_STATUS = { pending: 'Not yet ordered', ordered: 'Ordered', not_available: 'Not available', cancelled: 'Cancelled' };
const SOURCES = { '': '—', supplier: 'Supplier', purchased: 'Purchased by us', mixed: 'Supplier + purchased' };
const ACTIONS = ['', 'Allocate in full', 'Share pro-rata across wholesalers', 'Purchase locally to cover shortfall', 'Claim credit from supplier',
  'Back-order to next round', 'Offer substitute product', 'Cancel line & tell wholesalers', 'Hold surplus as stock', 'Offer surplus to wholesalers', 'Return surplus to supplier'];

(async function init() {
  let me; try { me = await loadMe(); } catch { return; }
  if (me.user.role !== 'admin') { location.href = '/portal'; return; }
  $('#brand').textContent = (COMPANY.name || 'Back office') + ' · Back office';
  await loadRounds();
  $('#round-pick').onchange = (e) => { ROUND_ID = Number(e.target.value); localStorage.setItem('round', ROUND_ID); const [tab] = location.hash.slice(1).split('/'); go(tab || 'rounds'); };
  $$('#tabs button').forEach((b) => (b.onclick = () => go(b.dataset.tab)));
  window.addEventListener('hashchange', route);
  route();
})();

async function loadRounds() {
  ROUNDS = await api('/api/admin/rounds');
  const saved = Number(localStorage.getItem('round'));
  if (!ROUNDS.find((r) => r.id === ROUND_ID)) ROUND_ID = ROUNDS.find((r) => r.id === saved)?.id || ROUNDS[0]?.id || null;
  $('#round-pick').innerHTML = ROUNDS.map((r) => `<option value="${r.id}" ${r.id === ROUND_ID ? 'selected' : ''}>${esc(r.name)} (${esc(r.status)})</option>`).join('') || '<option>No rounds yet</option>';
}
const go = (tab) => { const needsRound = ['consolidation', 'orders'].includes(tab); location.hash = needsRound && ROUND_ID ? `${tab}/${ROUND_ID}` : tab; };
function route() {
  let [tab, id] = location.hash.slice(1).split('/');
  tab = tab || 'rounds';
  if (id && Number(id) !== ROUND_ID && ROUNDS.find((r) => r.id === Number(id))) { ROUND_ID = Number(id); $('#round-pick').value = id; }
  $$('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  view.className = ['consolidation', 'orders'].includes(tab) ? 'wide' : '';
  if (['consolidation', 'orders', 'rounds'].includes(tab)) loadRounds().catch(() => {});
  const fn = { rounds: showRounds, consolidation: showConsolidation, orders: showOrders, wholesalers: showWholesalers, settings: showSettings, activity: showActivity }[tab] || showRounds;
  fn().catch(fail);
}
const needRound = () => { if (!ROUND_ID) { view.innerHTML = '<div class="card">Create an order round first.</div>'; return false; } return true; };

// ======================= ROUNDS =======================
async function showRounds() {
  await loadRounds();
  view.innerHTML = `
    <div class="row" style="margin-bottom:1rem"><h1 style="margin:0">Order rounds</h1><span class="spacer"></span><button class="primary" id="new-round">New order round</button></div>
    <p class="muted" style="margin-top:0">Each round is one pre-order (for example "April order arriving end of June"). Open it so wholesalers can order, close it on the due date, then consolidate, receive and invoice.</p>
    <div class="stack">${ROUNDS.map(roundCard).join('') || '<div class="card muted">No rounds yet.</div>'}</div>`;
  $('#new-round').onclick = newRoundDialog;
  $$('[data-round]').forEach((el) => wireRound(el, Number(el.dataset.round)));
}
function roundCard(r) {
  return `<div class="card stack" data-round="${r.id}">
    <div class="row"><h2 style="margin:0">${esc(r.name)}</h2>${badge(r.status)}<span class="spacer"></span>
      <span class="small muted">${int(r.items)} products · ${int(r.signed_orders)} signed orders${r.draft_orders ? ` · <b style="color:var(--warn)">${r.draft_orders} unsigned</b>` : ''}</span></div>
    <div class="form-grid">
      <label class="field">Name<input name="name" value="${esc(r.name)}"></label>
      <label class="field">Status<select name="status">${['draft', 'open', 'closed', 'complete'].map((s) => `<option value="${s}" ${s === r.status ? 'selected' : ''}>${{ draft: 'Draft (hidden from wholesalers)', open: 'Open for orders', closed: 'Closed (consolidating)', complete: 'Complete' }[s]}</option>`).join('')}</select></label>
      <label class="field">Orders due<input type="date" name="due_date" value="${esc(r.due_date || '')}"></label>
      <label class="field">Expected arrival<input type="date" name="expected_arrival" value="${esc(r.expected_arrival || '')}"></label>
      <label class="field">Supplier order ref<input name="supplier_po_ref" value="${esc(r.supplier_po_ref || '')}"></label>
      <label class="field full">Important information shown to wholesalers<textarea name="notes" rows="3">${esc(r.notes || '')}</textarea></label>
    </div>
    <div class="row">
      <button class="primary" data-act="save">Save</button>
      <button data-act="import">Import products from Excel</button>
      <button data-act="prices">Reload prices from Excel</button>
      <a class="btn" href="#consolidation/${r.id}">Consolidated order</a>
      <a class="btn" href="#orders/${r.id}">Orders &amp; invoices</a>
      <span class="spacer"></span>
      <button class="danger small" data-act="delete">Delete</button>
    </div></div>`;
}
function wireRound(el, id) {
  const val = (n) => $(`[name=${n}]`, el).value;
  $('[data-act=save]', el).onclick = async () => {
    try {
      await api('/api/admin/rounds/' + id, { method: 'PUT', body: { name: val('name'), status: val('status'), due_date: val('due_date'), expected_arrival: val('expected_arrival'), supplier_po_ref: val('supplier_po_ref'), notes: val('notes') } });
      toast('Saved'); showRounds();
    } catch (e) { fail(e); }
  };
  $('[data-act=import]', el).onclick = async () => {
    const f = await pickFile('.xlsx'); if (!f) return;
    const replace = confirm('Replace the product list?\n\nOK = replace (products missing from the file are hidden)\nCancel = add/update only');
    try { const r = await api(`/api/admin/rounds/${id}/import${replace ? '?replace=1' : ''}`, { method: 'POST', body: f }); toast(`Imported ${r.imported} products`); if (r.no_price && r.no_price.length) alert(`Prices taken from ${r.price_source || 'nowhere'}.\n\n${r.no_price.length} product(s) have no price in the file:\n` + r.no_price.slice(0, 15).join('\n') + (r.no_price.length > 15 ? `\n…and ${r.no_price.length - 15} more` : '')); showRounds(); }
    catch (e) { fail(e); }
  };
  $('[data-act=prices]', el).onclick = async () => {
    const f = await pickFile('.xlsx'); if (!f) return;
    try {
      const r = await api(`/api/admin/rounds/${id}/prices`, { method: 'POST', body: f });
      const lines = [`Prices taken from ${r.price_source}.`, `${r.updated.length} changed, ${r.unchanged} unchanged.`];
      if (r.draft_lines_updated) lines.push(`${r.draft_lines_updated} lines in unsigned orders now use the new prices.`);
      if (r.signed_orders) lines.push(`${r.signed_orders} signed PO(s) keep the prices they signed for; final invoices use the current price when you confirm the order.`);
      if (r.no_price.length) lines.push(`\nNo price in the file (kept the old price):\n` + r.no_price.slice(0, 15).join('\n') + (r.no_price.length > 15 ? `\n…and ${r.no_price.length - 15} more` : ''));
      if (r.not_in_file.length) lines.push(`\nNot in the file (kept the old price): ${r.not_in_file.length}`);
      if (r.updated.length) lines.push(`\nChanges:\n` + r.updated.slice(0, 15).map((u) => `${u.name}: ${money(u.old)} → ${money(u.new)}`).join('\n') + (r.updated.length > 15 ? `\n…and ${r.updated.length - 15} more` : ''));
      alert(lines.join('\n')); showRounds();
    } catch (e) { fail(e); }
  };
  $('[data-act=delete]', el).onclick = async () => {
    if (!confirm('Delete this order round and its product list?')) return;
    try { await api('/api/admin/rounds/' + id, { method: 'DELETE' }); toast('Deleted'); ROUND_ID = null; showRounds(); } catch (e) { fail(e); }
  };
}
function newRoundDialog() {
  const d = dialog(`<div class="dlg-head"><h2>New order round</h2></div><div class="dlg-body form-grid">
    <label class="field full">Name<input name="name" placeholder="e.g. April 2027 order — arriving end of June"></label>
    <label class="field">Orders due<input type="date" name="due_date"></label>
    <label class="field">Expected arrival<input type="date" name="expected_arrival"></label>
    <label class="field full">Product list<select name="copy_from"><option value="">Empty — I'll import an Excel file</option>${ROUNDS.map((r) => `<option value="${r.id}" ${r.id === ROUNDS[0]?.id ? 'selected' : ''}>Copy from: ${esc(r.name)}</option>`).join('')}</select></label>
    <label class="field full">Important information for wholesalers<textarea name="notes" placeholder="e.g. Suggested pricing — subject to change due to manufacturer increases, exchange rate and tariffs."></textarea></label>
  </div><div class="dlg-foot"><button data-close>Cancel</button><button class="primary" data-ok>Create</button></div>`);
  $('[data-ok]', d).onclick = async () => {
    const v = (n) => $(`[name=${n}]`, d).value;
    try { const r = await api('/api/admin/rounds', { method: 'POST', body: { name: v('name'), due_date: v('due_date'), expected_arrival: v('expected_arrival'), notes: v('notes'), copy_from: v('copy_from') || null } });
      ROUND_ID = r.id; localStorage.setItem('round', r.id); d.close(); toast('Round created (draft). Open it when ready.'); showRounds(); } catch (e) { fail(e); }
  };
}

// ======================= CONSOLIDATION =======================
let CONS = null;
async function showConsolidation() {
  if (!needRound()) return;
  CONS = await api(`/api/admin/rounds/${ROUND_ID}/consolidation`);
  const { round, orders, drafts, rows } = CONS;
  const withQty = rows.filter((r) => r.total_ordered > 0);
  const short = withQty.filter((r) => r.difference != null && r.difference < 0).length;
  const over = withQty.filter((r) => r.difference != null && r.difference > 0).length;
  const notOrdered = withQty.filter((r) => r.supplier_status === 'pending').length;
  const awaiting = withQty.filter((r) => r.supplier_status === 'ordered' && r.qty_received == null).length;
  const unresolved = withQty.filter((r) => r.difference && !r.resolved).length;
  const cases = withQty.reduce((a, r) => a + r.total_ordered, 0);
  const value = withQty.reduce((a, r) => a + r.total_ordered * r.price, 0);
  view.innerHTML = `
    <div class="row" style="margin-bottom:.5rem"><h1 style="margin:0">${esc(round.name)} — consolidated order</h1>${badge(round.status)}</div>
    <p class="muted" style="margin:.2rem 0 1rem">All signed wholesaler orders added together. Work left to right: confirm what's ordered with the supplier, record what was received (from the supplier or bought by you), check the difference and choose an action, then allocate to wholesalers.</p>
    ${round.status === 'open' ? `<div class="notice" style="margin-bottom:.75rem">This round is still open, so wholesalers can still change their orders. Close it on the Order rounds tab before you place the supplier order.</div>` : ''}
    ${drafts.length ? `<div class="notice" style="margin-bottom:.75rem"><b>${drafts.length} order${drafts.length > 1 ? 's are' : ' is'} not signed</b> and not included: ${drafts.map((x) => esc(x.business_name) + ` (${x.cases} cases)`).join(', ')}.</div>` : ''}
    <div class="kpis" style="margin-bottom:1rem">
      <div class="kpi"><div class="label">Signed orders</div><div class="value">${orders.length}</div></div>
      <div class="kpi"><div class="label">Products ordered</div><div class="value">${int(withQty.length)}</div></div>
      <div class="kpi"><div class="label">Cases ordered</div><div class="value">${int(cases)}</div></div>
      <div class="kpi"><div class="label">Value at list price</div><div class="value">${money(value)}</div></div>
      <div class="kpi"><div class="label">Not yet ordered</div><div class="value">${notOrdered}</div></div>
      <div class="kpi"><div class="label">Awaiting delivery</div><div class="value">${awaiting}</div></div>
      <div class="kpi"><div class="label">Short / over</div><div class="value"><span class="diff-neg">${short}</span> / <span class="diff-pos">${over}</span></div></div>
      <div class="kpi"><div class="label">Differences unresolved</div><div class="value">${unresolved}</div></div>
    </div>
    <div class="row" style="margin-bottom:.75rem">
      <input id="q" type="search" placeholder="Search…" style="min-width:200px">
      <select id="flt">
        <option value="ordered">Products with orders</option><option value="all">All products</option>
        <option value="pending">Not yet ordered with supplier</option><option value="awaiting">Awaiting delivery</option>
        <option value="diff">Differences</option><option value="unresolved">Unresolved differences</option><option value="unalloc">Not yet allocated</option>
      </select>
      <span class="spacer"></span>
      <button id="mark-ordered">Mark all as ordered today</button>
      <button id="alloc" class="accent">Allocate received stock</button>
      <button id="x-cons">Excel: consolidated sheet</button>
      <button id="x-sup">Excel: supplier order</button>
    </div>
    <div class="table-wrap" style="max-height:calc(100vh - 220px)">
      <table id="ct"><thead><tr>
        <th>Item #</th><th style="min-width:200px">Item</th><th class="num">Price</th>
        ${orders.map((o) => `<th class="num" title="${esc(o.business_name)}" style="max-width:90px;overflow:hidden;text-overflow:ellipsis">${esc(o.business_name || o.username)}</th>`).join('')}
        <th class="num">Total ordered</th><th class="num">Qty to order</th><th>Supplier status</th><th>Ordered on</th>
        <th class="num">Qty received</th><th>Source</th><th>Received on</th><th class="num">Difference</th><th style="min-width:200px">Suggested action</th>
        <th style="min-width:180px">Action taken</th><th style="min-width:160px">Notes</th><th>Resolved</th><th>Best-before</th><th>Expected arrival</th><th class="num">Allocated</th>
      </tr></thead><tbody></tbody></table>
    </div>`;
  const tbody = $('#ct tbody');
  const render = () => {
    const q = $('#q').value.trim().toLowerCase(), f = $('#flt').value;
    const show = rows.filter((r) => {
      if (q && !(r.sku + ' ' + r.name).toLowerCase().includes(q)) return false;
      const has = r.total_ordered > 0 || r.qty_received != null;
      if (f === 'ordered') return has;
      if (f === 'pending') return r.total_ordered > 0 && r.supplier_status === 'pending';
      if (f === 'awaiting') return r.supplier_status === 'ordered' && r.qty_received == null && r.total_ordered > 0;
      if (f === 'diff') return r.difference != null && r.difference !== 0;
      if (f === 'unresolved') return r.difference != null && r.difference !== 0 && !r.resolved;
      if (f === 'unalloc') return r.total_ordered > 0 && !r.allocated_all;
      return true;
    });
    tbody.innerHTML = show.map(consRow).join('') || `<tr><td colspan="30" class="muted" style="padding:1.5rem">Nothing to show. ${orders.length ? '' : 'No signed orders yet.'}</td></tr>`;
  };
  render();
  $('#q').addEventListener('input', debounce(render, 200));
  $('#flt').onchange = render;
  tbody.addEventListener('change', async (e) => {
    const el = e.target.closest('[data-f]'); if (!el) return;
    const tr = el.closest('tr'); const sku = tr.dataset.sku;
    const val = el.type === 'checkbox' ? el.checked : el.value;
    try {
      const item = await api(`/api/admin/rounds/${ROUND_ID}/items/${encodeURIComponent(sku)}`, { method: 'PUT', body: { [el.dataset.f]: val } });
      const r = rows.find((x) => x.sku === sku); Object.assign(r, item); recompute(r);
      tr.outerHTML = consRow(r);
    } catch (err) { fail(err); }
  });
  tbody.addEventListener('click', (e) => { const b = e.target.closest('[data-alloc]'); if (b) allocationDialog(b.dataset.alloc); });
  $('#mark-ordered').onclick = async () => { if (!confirm('Mark every product with orders (and not yet ordered) as ordered with the supplier today?')) return; try { const r = await api(`/api/admin/rounds/${ROUND_ID}/mark-ordered`, { method: 'POST', body: {} }); toast(`${r.updated} products marked ordered`); showConsolidation(); } catch (e) { fail(e); } };
  $('#alloc').onclick = allocateAll;
  $('#x-cons').onclick = () => download(`/api/admin/rounds/${ROUND_ID}/export/consolidation.xlsx`).catch(fail);
  $('#x-sup').onclick = () => download(`/api/admin/rounds/${ROUND_ID}/export/supplier.xlsx`).catch(fail);
}

function recompute(r) {
  r.qty_to_order_eff = r.qty_to_order ?? r.total_ordered;
  const t = r.total_ordered;
  r.difference = ['not_available', 'cancelled'].includes(r.supplier_status) ? (t ? -t : null) : r.qty_received == null ? null : r.qty_received - t;
  const d = r.difference;
  r.suggested = !t && !r.qty_received ? '' : r.supplier_status === 'not_available' ? 'Not available: cancel line for all wholesalers, offer a substitute, or back-order to next round'
    : r.supplier_status === 'cancelled' ? 'Cancelled: set confirmed qty to 0 and tell wholesalers' : r.supplier_status === 'pending' ? 'Place this on the supplier order'
    : r.qty_received == null ? 'Awaiting delivery' : d === 0 ? 'Received in full: allocate as ordered'
    : d < 0 ? `Short ${-d}: buy locally to cover, claim credit from supplier, or share stock pro-rata` : `Over ${d}: hold as stock, offer to wholesalers, or return to supplier`;
}

function consRow(r) {
  const o = CONS.orders;
  const sel = (f, opts, v) => `<select class="cell" data-f="${f}">${Object.entries(opts).map(([k, t]) => `<option value="${esc(k)}" ${String(v ?? '') === k ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
  const inp = (f, v, type = 'text', cls = '') => `<input class="cell ${cls}" data-f="${f}" type="${type}" value="${esc(v ?? '')}" ${type === 'number' ? 'min="0" step="1"' : ''}>`;
  const d = r.difference;
  const dcls = d == null ? '' : d < 0 ? 'diff-neg' : d > 0 ? 'diff-pos' : 'diff-zero';
  const actOpts = Object.fromEntries(ACTIONS.map((a) => [a, a || '—']));
  if (r.action && !ACTIONS.includes(r.action)) actOpts[r.action] = r.action;
  return `<tr data-sku="${esc(r.sku)}" class="${r.total_ordered ? '' : 'muted'}">
    <td class="small">${esc(r.sku)}</td>
    <td>${esc(r.name)}<div class="small muted">${esc(r.uom)}${r.flag_note ? ' · <span class="badge flag">may be discontinued</span>' : ''}</div></td>
    <td>${inp('price', r.price, 'number', 'n').replace('step="1"', 'step="0.01"')}</td>
    ${o.map((x) => { const p = r.per[x.id]; return `<td class="num">${p ? int(p.qty) + (p.final != null && p.final !== p.qty ? ` <span class="small diff-neg">→${p.final}</span>` : '') : ''}</td>`; }).join('')}
    <td class="num"><b>${r.total_ordered ? int(r.total_ordered) : ''}</b></td>
    <td><input class="cell n" data-f="qty_to_order" type="number" min="0" step="1" value="${r.qty_to_order ?? ''}" placeholder="${r.total_ordered || ''}"></td>
    <td>${sel('supplier_status', SUPPLIER_STATUS, r.supplier_status)}</td>
    <td>${inp('ordered_date', r.ordered_date, 'date')}</td>
    <td>${inp('qty_received', r.qty_received, 'number', 'n')}</td>
    <td>${sel('source', SOURCES, r.source || '')}</td>
    <td>${inp('received_date', r.received_date, 'date')}</td>
    <td class="num ${dcls}">${d == null ? '' : d > 0 ? '+' + d : d}</td>
    <td class="small">${esc(r.suggested)}</td>
    <td>${sel('action', actOpts, r.action || '')}</td>
    <td>${inp('action_notes', r.action_notes)}</td>
    <td style="text-align:center"><input type="checkbox" data-f="resolved" ${r.resolved ? 'checked' : ''}></td>
    <td>${inp('bb_date', r.bb_date, 'date')}</td>
    <td>${inp('expected_arrival', r.expected_arrival, 'date')}</td>
    <td class="num">${r.total_ordered ? `<button class="small" data-alloc="${esc(r.sku)}" title="See and edit each wholesaler's quantity">${r.allocated_all ? int(r.allocated) : r.allocated ? int(r.allocated) + ' (part)' : 'Allocate'}</button>` : ''}</td>
  </tr>`;
}

async function allocateAll() {
  const overwrite = confirm('Allocate received stock to wholesalers.\n\nOK = recalculate every line (overwrites manual changes)\nCancel = only fill lines not yet allocated');
  try { const r = await api(`/api/admin/rounds/${ROUND_ID}/allocate`, { method: 'POST', body: { overwrite } }); toast(`${r.lines} wholesaler lines allocated`); showConsolidation(); } catch (e) { fail(e); }
}

async function allocationDialog(sku) {
  const { item, lines } = await api(`/api/admin/rounds/${ROUND_ID}/items/${encodeURIComponent(sku)}/allocation`);
  const total = lines.reduce((a, l) => a + l.qty, 0);
  const avail = ['not_available', 'cancelled'].includes(item.supplier_status) ? 0 : item.qty_received;
  const d = dialog(`<div class="dlg-head"><div><h2 style="margin:0">${esc(item.name)}</h2><div class="small muted">${esc(item.sku)} · ${esc(item.uom)}</div></div></div>
    <div class="dlg-body stack">
      <div class="row small"><span>Ordered <b>${total}</b></span><span>Available <b>${avail ?? 'not received yet'}</b></span><span>Allocated <b id="al-sum"></b></span><span id="al-warn"></span></div>
      <div class="table-wrap"><table><thead><tr><th>Wholesaler</th><th>Status</th><th class="num">Ordered</th><th class="num">Confirmed qty</th><th>Note shown to wholesaler</th></tr></thead>
      <tbody>${lines.map((l) => `<tr data-oid="${l.order_id}"><td>${esc(l.business_name)}</td><td>${badge(l.status)}</td><td class="num">${l.qty}</td>
        <td class="num"><input class="cell n" type="number" min="0" step="1" data-k="final_qty" value="${l.final_qty ?? ''}" ${l.status !== 'signed' ? 'disabled title="Order already confirmed"' : ''}></td>
        <td><input class="cell" data-k="line_note" value="${esc(l.line_note || '')}" placeholder="optional, e.g. substituted with…" ${l.status !== 'signed' ? 'disabled' : ''}></td></tr>`).join('')}</tbody></table></div>
      <p class="small muted">Leave the note empty to use the standard reason (short supplied / not available).</p>
    </div>
    <div class="dlg-foot"><button id="al-auto">Auto-allocate this item</button><span class="spacer"></span><button data-close>Close</button><button class="primary" id="al-save">Save</button></div>`);
  const sum = () => { const s = $$('[data-k=final_qty]', d).reduce((a, i) => a + (parseInt(i.value, 10) || 0), 0); $('#al-sum', d).textContent = s;
    $('#al-warn', d).innerHTML = avail != null && s > avail ? '<span class="badge bad">More than available</span>' : ''; };
  d.addEventListener('input', sum); sum();
  $('#al-auto', d).onclick = async () => { try { await api(`/api/admin/rounds/${ROUND_ID}/allocate`, { method: 'POST', body: { sku, overwrite: true } }); d.close(); allocationDialog(sku); showConsolidation(); } catch (e) { fail(e); } };
  $('#al-save', d).onclick = async () => {
    try {
      for (const tr of $$('tbody tr', d)) {
        const f = $('[data-k=final_qty]', tr); if (f.disabled) continue;
        await api(`/api/admin/orders/${tr.dataset.oid}/lines/${encodeURIComponent(sku)}`, { method: 'PUT', body: { final_qty: f.value, line_note: $('[data-k=line_note]', tr).value } });
      }
      toast('Allocation saved'); d.close(); showConsolidation();
    } catch (e) { fail(e); }
  };
}

// ======================= ORDERS & INVOICES =======================
async function showOrders() {
  if (!needRound()) return;
  const { round, orders, missing } = await api(`/api/admin/rounds/${ROUND_ID}/orders`);
  const signed = orders.filter((o) => o.status !== 'draft');
  const sum = (k) => signed.reduce((a, o) => a + (Number(o[k]) || 0), 0);
  view.innerHTML = `
    <div class="row" style="margin-bottom:.5rem"><h1 style="margin:0">${esc(round.name)} — wholesaler orders</h1>${badge(round.status)}<span class="spacer"></span>
      <button id="x-inv">Excel: invoice register</button></div>
    <p class="muted" style="margin:.2rem 0 1rem">Each wholesaler's order from signed PO to final confirmation and invoice. Add shipping in the Shipping column — it's added to the invoice.</p>
    <div class="kpis" style="margin-bottom:1rem">
      <div class="kpi"><div class="label">Signed POs</div><div class="value">${signed.length}</div></div>
      <div class="kpi"><div class="label">PO value</div><div class="value">${money(sum('po_total'))}</div></div>
      <div class="kpi"><div class="label">Confirmed</div><div class="value">${orders.filter((o) => ['confirmed', 'invoiced'].includes(o.status)).length}</div></div>
      <div class="kpi"><div class="label">Invoiced total</div><div class="value">${money(orders.filter((o) => o.status === 'invoiced').reduce((a, o) => a + o.invoice_total, 0))}</div></div>
      <div class="kpi"><div class="label">Unpaid invoices</div><div class="value">${orders.filter((o) => o.status === 'invoiced' && !o.paid).length}</div></div>
    </div>
    <div class="table-wrap"><table id="ot"><thead><tr>
      <th>Wholesaler</th><th>Status</th><th>Actions</th><th>PO</th><th class="num">Cases</th><th class="num">PO value</th><th class="num">To allocate</th>
      <th>Delivery date</th><th class="num">Goods (confirmed)</th><th class="num">Shipping</th><th class="num">Tax</th><th class="num">Invoice total</th><th>Invoice</th><th>Paid</th>
    </tr></thead><tbody>
    ${orders.map((o) => `<tr data-id="${o.id}">
      <td><b>${esc(o.business_name)}</b><div class="small muted">${esc(o.username)}</div></td>
      <td>${badge(o.status)}</td>
      <td style="white-space:nowrap">${orderActions(o)}</td>
      <td class="small" style="white-space:nowrap">${esc(o.po_number || '')}${o.signed_at ? `<div class="muted">${fmtDate(o.signed_at)}</div>` : ''}</td>
      <td class="num">${int(o.cases)}</td><td class="num">${money(o.po_total)}</td>
      <td class="num">${o.status === 'signed' ? (o.unallocated ? `<span class="badge flag">${o.unallocated} lines</span>` : '<span class="badge good">Done</span>') : ''}</td>
      <td><input class="cell" type="date" data-f="delivery_date" value="${esc(o.delivery_date || '')}" ${o.status === 'draft' ? 'disabled' : ''}></td>
      <td class="num">${o.status === 'draft' ? '' : money(o.invoice_subtotal)}</td>
      <td><input class="cell n" type="number" min="0" step="0.01" data-f="shipping_cost" value="${o.shipping_cost ? Number(o.shipping_cost).toFixed(2) : ''}" placeholder="0.00" ${o.status === 'draft' ? 'disabled' : ''}></td>
      <td class="num">${o.status === 'draft' ? '' : money(o.tax)}</td>
      <td class="num"><b>${o.status === 'draft' ? '' : money(o.invoice_total)}</b></td>
      <td class="small" style="white-space:nowrap">${o.invoice_number ? `<a href="/doc?order=${o.id}&type=invoice">${esc(o.invoice_number)}</a><div class="muted">due ${fmtDate(o.invoice_due)}</div>` : ''}</td>
      <td style="text-align:center">${o.status === 'invoiced' ? `<input type="checkbox" data-f="paid" ${o.paid ? 'checked' : ''}>` : ''}</td>
    </tr>`).join('') || '<tr><td colspan="14" class="muted" style="padding:1.5rem">No orders yet.</td></tr>'}
    </tbody></table></div>
    ${missing.length ? `<div class="card" style="margin-top:1rem"><h3>No order yet from ${missing.length} wholesaler${missing.length > 1 ? 's' : ''}</h3><p class="small">${missing.map((m) => esc(m.business_name) + (m.email ? ` &lt;${esc(m.email)}&gt;` : '')).join(' · ')}</p></div>` : ''}`;
  $('#x-inv').onclick = () => download(`/api/admin/rounds/${ROUND_ID}/export/invoices.xlsx`).catch(fail);
  const tb = $('#ot tbody');
  tb.addEventListener('change', async (e) => {
    const el = e.target.closest('[data-f]'); if (!el) return;
    const id = el.closest('tr').dataset.id;
    try { await api('/api/admin/orders/' + id, { method: 'PUT', body: { [el.dataset.f]: el.type === 'checkbox' ? el.checked : el.value } }); toast('Saved'); if (el.dataset.f === 'shipping_cost') showOrders(); }
    catch (err) { fail(err); }
  });
  tb.addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-a]'); if (!b) return;
    const id = b.closest('tr').dataset.id;
    const a = b.dataset.a;
    try {
      if (a === 'detail') return orderDialog(id);
      if (a === 'confirm') {
        try { await api(`/api/admin/orders/${id}/confirm`, { method: 'POST', body: {} }); }
        catch (err) { if (err.status !== 409) throw err; if (!confirm(err.message + '.\n\nConfirm anyway? Those lines will be confirmed as 0 (not supplied).')) return; await api(`/api/admin/orders/${id}/confirm`, { method: 'POST', body: { force: true } }); }
        toast('Final order confirmed — the wholesaler can now see it'); showOrders();
      }
      if (a === 'invoice') { if (!confirm('Create the invoice? Check the shipping cost first.')) return; const r = await api(`/api/admin/orders/${id}/invoice`, { method: 'POST', body: {} }); toast('Invoice ' + r.invoice_number + ' created'); showOrders(); }
      if (a === 'xlsx') download(`/api/orders/${id}/export.xlsx`).catch(fail);
    } catch (err) { fail(err); }
  });
}
function orderActions(o) {
  const b = [];
  if (o.line_count) b.push(`<button class="small" data-a="detail">Lines</button>`);
  if (o.status !== 'draft') b.push(`<a class="btn small" href="/doc?order=${o.id}&type=po">PO</a>`);
  if (o.status === 'signed') b.push(`<button class="small primary" data-a="confirm">Confirm final</button>`);
  if (['confirmed', 'invoiced'].includes(o.status)) b.push(`<a class="btn small" href="/doc?order=${o.id}&type=confirmation">Final</a>`);
  if (o.status === 'confirmed') b.push(`<button class="small accent" data-a="invoice">Invoice</button>`);
  if (o.line_count) b.push(`<button class="small" data-a="xlsx" title="Download Excel">⬇</button>`);
  return b.join(' ');
}

async function orderDialog(id) {
  const d0 = await api(`/api/orders/${id}/doc`);
  const o = d0.order, editable = o.status === 'signed', priceEditable = o.status !== 'invoiced';
  const d = dialog(`<div class="dlg-head"><div><h2 style="margin:0">${esc(d0.wholesaler.business_name)} — ${esc(o.po_number || 'unsigned')}</h2><div class="small muted">${badge(o.status)} ${esc(d0.round.name)}</div></div></div>
    <div class="dlg-body stack">
      ${o.wholesaler_notes ? `<div class="notice info small"><b>Wholesaler notes:</b> ${esc(o.wholesaler_notes)}</div>` : ''}
      <div class="table-wrap"><table><thead><tr><th>Item</th><th class="num">Ordered</th><th class="num">PO price</th><th class="num">Confirmed</th><th class="num">Diff</th><th>Reason / note</th><th>Best-before</th><th class="num">Invoice price</th></tr></thead>
      <tbody>${d0.lines.map((l) => `<tr data-sku="${esc(l.sku)}"><td>${esc(l.name)}<div class="small muted">${esc(l.sku)} · ${esc(l.uom)}</div></td><td class="num">${l.qty}</td><td class="num">${money(l.unit_price)}</td>
        <td><input class="cell n" type="number" min="0" data-k="final_qty" value="${l.final_qty ?? ''}" ${editable ? '' : 'disabled'}></td>
        <td class="num ${l.difference < 0 ? 'diff-neg' : l.difference > 0 ? 'diff-pos' : ''}">${l.difference ?? ''}</td>
        <td><input class="cell" data-k="line_note" value="${esc(l.line_note || '')}" placeholder="${esc(l.reason || '')}" ${editable ? '' : 'disabled'}></td>
        <td class="small">${fmtDate(l.bb_date)}</td>
        <td><input class="cell n" type="number" min="0" step="0.01" data-k="invoice_price" value="${l.invoice_price ?? ''}" placeholder="${l.current_price}" ${priceEditable ? '' : 'disabled'}></td></tr>`).join('')}</tbody></table></div>
      <div class="form-grid">
        <label class="field full">Message on the final order confirmation<textarea data-o="confirmation_notes" ${['signed', 'confirmed'].includes(o.status) ? '' : 'disabled'}>${esc(o.confirmation_notes || '')}</textarea></label>
      </div>
      <p class="small muted">Invoice price is blank = use the round's current price (set in the consolidated sheet). Best-before dates come from the consolidated sheet.</p>
    </div>
    <div class="dlg-foot">
      ${o.status === 'signed' ? '<button class="danger" data-st="draft" title="Clears the signature so they can edit and re-sign">Send back to wholesaler</button>' : ''}
      ${o.status === 'confirmed' ? '<button data-st="signed">Undo confirmation</button>' : ''}
      ${o.status === 'invoiced' ? '<button data-st="confirmed">Re-open invoice</button>' : ''}
      <span class="spacer"></span><button data-close>Close</button><button class="primary" id="od-save">Save</button></div>`, { wide: true });
  $$('[data-st]', d).forEach((b) => (b.onclick = async () => { if (!confirm('Change this order\'s status?')) return; try { await api(`/api/admin/orders/${id}/status`, { method: 'POST', body: { status: b.dataset.st } }); d.close(); showOrders(); } catch (e) { fail(e); } }));
  $('#od-save', d).onclick = async () => {
    try {
      for (const tr of $$('tbody tr', d)) {
        const body = {};
        $$('[data-k]', tr).forEach((i) => { if (!i.disabled) body[i.dataset.k] = i.value; });
        if (Object.keys(body).length) await api(`/api/admin/orders/${id}/lines/${encodeURIComponent(tr.dataset.sku)}`, { method: 'PUT', body });
      }
      const cn = $('[data-o=confirmation_notes]', d); if (!cn.disabled) await api('/api/admin/orders/' + id, { method: 'PUT', body: { confirmation_notes: cn.value } });
      toast('Saved'); d.close(); showOrders();
    } catch (e) { fail(e); }
  };
}

// ======================= WHOLESALERS =======================
async function showWholesalers() {
  const list = await api('/api/admin/wholesalers');
  view.innerHTML = `
    <div class="row" style="margin-bottom:1rem"><h1 style="margin:0">Wholesaler logins</h1><span class="spacer"></span><button class="primary" id="add">Add wholesaler</button></div>
    <p class="muted" style="margin-top:0">Each wholesaler gets their own username and password, and only ever sees their own orders. When they first sign in they upload their business license and resale certificate, and they can't order until you approve them.</p>
    ${pendingCount(list) ? `<div class="notice" style="margin-bottom:1rem"><b>${pendingCount(list)} wholesaler${pendingCount(list) > 1 ? 's are' : ' is'} waiting for approval.</b> Click <b>Review</b> to check their documents.</div>` : ''}
    <div class="table-wrap"><table><thead><tr><th>Business</th><th>Username</th><th>Contact</th><th>Verification</th><th class="num">Past orders</th><th>Login</th><th></th></tr></thead><tbody>
    ${list.map((w) => `<tr data-id="${w.id}"><td><b>${esc(w.business_name)}</b>${w.website ? `<div class="small"><a href="${esc(w.website)}" target="_blank" rel="noopener">${esc(w.website.replace(/^https?:\/\//, ''))}</a></div>` : ''}</td>
      <td><code>${esc(w.username)}</code></td><td class="small">${esc(w.contact_name || '')}<br>${esc(w.email || '')}<br>${esc(w.phone || '')}</td>
      <td>${VERIFY_BADGE(w)}${certWarn(w)}</td>
      <td class="num">${int(w.history_orders)}</td>
      <td>${w.active ? '<span class="badge good">Active</span>' : '<span class="badge bad">Disabled</span>'}</td>
      <td style="white-space:nowrap"><button class="small ${w.verification_status === 'pending' ? 'primary' : ''}" data-a="review">Review</button> <button class="small" data-a="history">Order history</button> <button class="small" data-a="edit">Edit</button> <button class="small" data-a="pw">Reset password</button></td></tr>`).join('') || '<tr><td colspan="7" class="muted" style="padding:1.5rem">No wholesalers yet. Add your first one.</td></tr>'}
    </tbody></table></div>`;
  $('#add').onclick = () => wholesalerDialog();
  view.querySelector('tbody').addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-a]'); if (!b) return;
    const w = list.find((x) => x.id === Number(b.closest('tr').dataset.id));
    if (b.dataset.a === 'edit') wholesalerDialog(w);
    if (b.dataset.a === 'review') reviewDialog(w);
    if (b.dataset.a === 'history') historyDialog(w);
    if (b.dataset.a === 'pw') {
      const custom = prompt(`New password for ${w.business_name}.\nLeave blank to generate one (8+ characters if you type your own).`, '');
      if (custom === null) return;
      try { const r = await api(`/api/admin/wholesalers/${w.id}/password`, { method: 'POST', body: { password: custom } }); credentialsDialog(w, w.username, r.password); } catch (err) { fail(err); }
    }
  });
}
const VERIFY_TEXT = { not_submitted: 'Not submitted', pending: 'Waiting for review', approved: 'Approved', rejected: 'Needs changes' };
const VERIFY_BADGE = (w) => badge(w.verification_status || 'not_submitted', VERIFY_TEXT[w.verification_status] || w.verification_status);
const pendingCount = (list) => list.filter((w) => w.verification_status === 'pending').length;
const certWarn = (w) => {
  if (!w.resale_cert_expiry) return '';
  const days = Math.round((new Date(w.resale_cert_expiry + 'T00:00:00') - new Date()) / 864e5);
  if (days < 0) return `<div class="small" style="color:var(--bad)">Certificate expired ${fmtDate(w.resale_cert_expiry)}</div>`;
  if (days < 60) return `<div class="small" style="color:var(--warn)">Certificate expires ${fmtDate(w.resale_cert_expiry)}</div>`;
  return '';
};

async function reviewDialog(w) {
  let p; try { p = await api(`/api/admin/wholesalers/${w.id}/profile`); } catch (e) { return fail(e); }
  const row = (k, v) => `<div><div class="small muted">${k}</div><div>${v || '<span class="muted">—</span>'}</div></div>`;
  const doc = (k, label) => { const d = p.documents[k]; return row(label, d ? `<a href="/api/admin/documents/${d.id}" target="_blank" rel="noopener">${esc(d.filename)}</a> <span class="small muted">· ${Math.round(d.size / 1024)} KB · ${fmtDateTime(d.uploaded_at)}</span>` : '<span style="color:var(--bad)">Not uploaded</span>'); };
  const d = dialog(`<div class="dlg-head"><div><h2 style="margin:0">${esc(p.business_name)}</h2><div class="small">${VERIFY_BADGE(p)} ${p.submitted_at ? `<span class="muted">submitted ${fmtDateTime(p.submitted_at)}</span>` : ''}</div></div></div>
    <div class="dlg-body stack">
      <div class="form-grid">
        ${row('Website', p.website ? `<a href="${esc(p.website)}" target="_blank" rel="noopener">${esc(p.website)}</a>` : '')}
        ${row('Contact', [esc(p.contact_name || ''), esc(p.email || ''), esc(p.phone || '')].filter(Boolean).join('<br>'))}
        <div class="full">${row('About the business', p.business_description ? `<span style="white-space:pre-wrap">${esc(p.business_description)}</span>` : '')}</div>
        <div class="full">${row('Address', p.address ? `<span style="white-space:pre-wrap">${esc(p.address)}</span>` : '')}</div>
        ${doc('business_license', 'Business license')}${row('License number', esc(p.license_number || ''))}
        ${doc('resale_certificate', 'Resale certificate')}${row('Certificate number / state / expiry', [esc(p.resale_cert_number || ''), esc(p.resale_cert_state || ''), p.resale_cert_expiry ? fmtDate(p.resale_cert_expiry) : ''].filter(Boolean).join(' · '))}
      </div>
      <div class="notice small"><b>Before approving, check:</b> the business name and address match on both documents and the website; the certificate hasn't expired; and the resale certificate or seller's permit number is valid on the issuing state's online lookup (most state tax departments have one).</div>
      ${p.verification_note ? `<div class="small"><b>Last note:</b> ${esc(p.verification_note)}</div>` : ''}
      <label class="field">Note to the wholesaler (required if you ask for changes)<textarea id="vnote" rows="2" placeholder="e.g. The resale certificate has expired. Please upload the current one."></textarea></label>
    </div>
    <div class="dlg-foot"><button data-close>Close</button>
      ${p.verification_status === 'approved' ? '<button class="danger" data-v="reopen" title="They will have to submit documents again before ordering">Ask for new documents</button>' : '<button class="danger" data-v="reject">Ask for changes</button>'}
      ${p.verification_status !== 'approved' ? '<button class="primary" data-v="approve">Approve</button>' : ''}</div>`, { wide: true });
  d.addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-v]'); if (!b) return;
    const decision = b.dataset.v;
    if (decision === 'approve' && (!p.documents.business_license || !p.documents.resale_certificate) && !confirm('Some documents are missing. Approve anyway?')) return;
    try { await api(`/api/admin/wholesalers/${w.id}/verify`, { method: 'POST', body: { decision, note: $('#vnote', d).value } }); d.close(); toast(decision === 'approve' ? 'Approved — they can order now' : 'Sent back to the wholesaler'); showWholesalers(); }
    catch (err) { fail(err); }
  });
}

async function historyDialog(w) {
  let h; try { h = await api(`/api/admin/wholesalers/${w.id}/history`); } catch (e) { return fail(e); }
  const d = dialog(`<div class="dlg-head"><div><h2 style="margin:0">${esc(w.business_name)} — order history</h2><div class="small muted">Used for the "Last order" and "Suggested" columns on their order form. The 4 most recent orders drive the suggestion.</div></div></div>
    <div class="dlg-body stack">
      <div class="table-wrap"><table><thead><tr><th>Date</th><th>Order</th><th>From</th><th class="num">Lines</th><th class="num">Cases</th><th></th></tr></thead><tbody>
      ${h.map((o, i) => `<tr><td>${fmtDate(o.date)}</td><td>${esc(o.label)}${i < 4 ? ' <span class="badge open">used</span>' : ''}</td><td class="small">${o.source === 'portal' ? 'Ordered here' : 'Uploaded'}</td><td class="num">${int(o.lines)}</td><td class="num">${int(o.cases)}</td>
        <td>${o.source === 'upload' ? `<button class="small danger" data-del="${o.id}">Remove</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="6" class="muted" style="padding:1rem">No past orders yet.</td></tr>'}
      </tbody></table></div>
      <div class="card stack" style="background:var(--paper)">
        <h3 style="margin:0">Upload a previous order</h3>
        <p class="small muted" style="margin:0">An Excel file with an <b>Item Number</b> column and a quantity column (<b>Order</b>, <b>Qty</b> or <b>Cases</b>), such as a filled-in pre-order form. If the file has a <b>Date</b> column (e.g. a sales history export), it's split into one order per date and the date below is ignored.</p>
        <div class="form-grid">
          <label class="field">Order date<input type="date" id="hdate"></label>
          <label class="field">Name (optional)<input id="hlabel" placeholder="e.g. October 2026 pre-order"></label>
        </div>
        <div class="row"><button class="primary" id="hup">Choose Excel file…</button></div>
      </div>
    </div>
    <div class="dlg-foot"><button class="primary" data-close>Done</button></div>`, { wide: true });
  $('#hup', d).onclick = async () => {
    const f = await pickFile('.xlsx'); if (!f) return;
    try {
      const r = await api(`/api/admin/wholesalers/${w.id}/history?date=${encodeURIComponent($('#hdate', d).value)}&label=${encodeURIComponent($('#hlabel', d).value)}`, { method: 'POST', body: f });
      d.close(); toast(`Added ${r.orders} order${r.orders > 1 ? 's' : ''} (${r.lines} lines)${r.skipped_undated ? ` — ${r.skipped_undated} rows had no date and were skipped` : ''}`);
      historyDialog(w); showWholesalers();
    } catch (e) { fail(e); }
  };
  d.addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-del]'); if (!b) return;
    if (!confirm('Remove this uploaded order from their history?')) return;
    try { await api('/api/admin/history/' + b.dataset.del, { method: 'DELETE' }); d.close(); historyDialog(w); showWholesalers(); } catch (err) { fail(err); }
  });
}

function wholesalerDialog(w) {
  const isNew = !w; w = w || { active: 1 };
  const f = (n, label, extra = '') => `<label class="field ${extra}">${label}<input name="${n}" value="${esc(w[n] || '')}"></label>`;
  const d = dialog(`<div class="dlg-head"><h2>${isNew ? 'Add wholesaler' : 'Edit ' + esc(w.business_name)}</h2></div>
    <div class="dlg-body form-grid">
      ${f('business_name', 'Business name *')}
      ${isNew ? `<label class="field">Username *<input name="username" autocapitalize="none" placeholder="e.g. capetowndeli"></label>
      <label class="field">Password<input name="password" placeholder="Leave blank to generate"></label>` : ''}
      ${f('contact_name', 'Contact name')}${f('email', 'Email')}${f('phone', 'Phone')}${f('account_code', 'Account code')}
      <label class="field full">Address<textarea name="address" rows="3">${esc(w.address || '')}</textarea></label>
      ${isNew ? '' : `<label class="row"><input type="checkbox" name="active" ${w.active ? 'checked' : ''}> Active (untick to block sign-in)</label>`}
    </div><div class="dlg-foot"><button data-close>Cancel</button><button class="primary" data-ok>${isNew ? 'Create login' : 'Save'}</button></div>`);
  $('[data-ok]', d).onclick = async () => {
    const v = (n) => $(`[name=${n}]`, d)?.value ?? '';
    const body = { business_name: v('business_name'), contact_name: v('contact_name'), email: v('email'), phone: v('phone'), account_code: v('account_code'), address: v('address') };
    try {
      if (isNew) { const r = await api('/api/admin/wholesalers', { method: 'POST', body: { ...body, username: v('username'), password: v('password') } }); d.close(); credentialsDialog(body, r.username, r.password); }
      else { await api('/api/admin/wholesalers/' + w.id, { method: 'PUT', body: { ...body, active: $('[name=active]', d).checked } }); d.close(); toast('Saved'); }
      showWholesalers();
    } catch (e) { fail(e); }
  };
}
function credentialsDialog(w, username, password) {
  const msg = `Hi ${w.contact_name || w.business_name},\n\nYour pre-order portal login for ${COMPANY.name}:\n\nWebsite: ${location.origin}/login\nUsername: ${username}\nPassword: ${password}\n\nWhen you first sign in, please add your website and a short description of your business, and upload your business license and resale certificate. Once we've approved them you can fill in your order online, sign your purchase order, and see your final order, best-before dates and invoice there. Please change your password after you first sign in.`;
  const d = dialog(`<div class="dlg-head"><h2>Login details for ${esc(w.business_name)}</h2></div>
    <div class="dlg-body stack"><div class="notice">This password is shown only once. Copy it now — you can always reset it later.</div>
    <div class="copybox" id="cb">${esc(msg)}</div></div>
    <div class="dlg-foot"><button id="copy">Copy message</button><button class="primary" data-close>Done</button></div>`);
  $('#copy', d).onclick = () => navigator.clipboard.writeText(msg).then(() => toast('Copied')).catch(() => toast('Select the text and copy it', true));
}

// ======================= SETTINGS =======================
async function showSettings() {
  const s = await api('/api/admin/settings');
  const f = (k, label, type = 'text', extra = '') => `<label class="field ${extra}">${label}<input name="${k}" type="${type}" value="${esc(s[k] || '')}" ${type === 'number' ? 'step="any"' : ''}></label>`;
  view.innerHTML = `
    <h1>Settings &amp; terms</h1>
    <form id="sf" class="stack">
      <div class="card"><h2>Company (shown on POs, confirmations and invoices)</h2><div class="form-grid">
        ${f('company_name', 'Company name')}${f('company_email', 'Email')}${f('company_phone', 'Phone')}${f('company_tax_id', 'Tax / registration number')}
        <label class="field full">Address<textarea name="company_address" rows="3">${esc(s.company_address)}</textarea></label>
      </div></div>
      <div class="card"><h2>Money &amp; numbering</h2><div class="form-grid">
        ${f('currency', 'Currency code (USD, ZAR, GBP…)')}${f('tax_rate', 'Tax rate %', 'number')}${f('tax_label', 'Tax label')}${f('payment_days', 'Payment due (days)', 'number')}
        ${f('po_prefix', 'PO prefix')}${f('next_po', 'Next PO number', 'number')}${f('invoice_prefix', 'Invoice prefix')}${f('next_invoice', 'Next invoice number', 'number')}
        <label class="field full">Payment instructions (bank details) on invoices<textarea name="payment_instructions" rows="4">${esc(s.payment_instructions)}</textarea></label>
      </div></div>
      <div class="card"><h2>Terms and conditions on the PO</h2>
        <p class="small muted">Wholesalers accept these when they sign. Each signed PO keeps a copy of the terms as they were at signing. <code>{company}</code> and <code>{payment_days}</code> are filled in automatically. Have these reviewed by your lawyer before use.</p>
        <textarea name="terms" rows="18" style="font-size:.88rem">${esc(s.terms)}</textarea>
      </div>
      <div class="card"><h2>Portal message</h2><p class="small muted">Shown at the top of every wholesaler's home page (optional).</p><textarea name="portal_notice" rows="2">${esc(s.portal_notice)}</textarea></div>
      <div><button class="primary">Save settings</button></div>
    </form>`;
  $('#sf').onsubmit = async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target).entries());
    try { await api('/api/admin/settings', { method: 'PUT', body }); await loadMe(); toast('Settings saved'); } catch (err) { fail(err); }
  };
}

// ======================= ACTIVITY =======================
async function showActivity() {
  const rows = await api('/api/admin/activity');
  view.innerHTML = `<h1>Activity</h1><div class="table-wrap"><table><thead><tr><th>When</th><th>Wholesaler</th><th>What happened</th></tr></thead><tbody>
    ${rows.map((r) => `<tr><td class="small" style="white-space:nowrap">${fmtDateTime(r.at)}</td><td>${esc(r.business_name || '')}</td><td>${esc(r.message)}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">Nothing yet.</td></tr>'}
  </tbody></table></div>`;
}
