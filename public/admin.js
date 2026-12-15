// Back office
const view = $('#view');
let ROUNDS = [];
let ROUND_ID = null;
let OWNER = false;
const SUPPLIER_STATUS = { pending: 'Not yet ordered', ordered: 'Ordered', not_available: 'Not available', cancelled: 'Cancelled' };
const SOURCES = { '': '—', supplier: 'Supplier', purchased: 'Purchased by us', mixed: 'Supplier + purchased' };
const ACTIONS = ['', 'Allocate in full', 'Share pro-rata across wholesalers', 'Purchase locally to cover shortfall', 'Claim credit from supplier',
  'Back-order to next round', 'Offer substitute product', 'Cancel line & tell wholesalers', 'Hold surplus as stock', 'Offer surplus to wholesalers', 'Return surplus to supplier'];

(async function init() {
  let me; try { me = await loadMe(); } catch { return; }
  if (me.user.role === 'warehouse') { location.href = '/packing'; return; }
  if (!['admin', 'staff'].includes(me.user.role)) { location.href = '/portal'; return; }
  OWNER = me.user.role === 'admin';
  document.body.classList.toggle('staff', !OWNER);
  $('#brand').textContent = (COMPANY.name || 'Back office') + ' · ' + (OWNER ? 'Back office' : 'Staff: ' + (me.user.contact_name || me.user.username));
  if (OWNER) refreshApprovalCount();
  refreshDisputeCount();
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
  if (!OWNER && ['approvals', 'team', 'settings', 'activity'].includes(tab)) tab = 'rounds';
  view.onclick = null;
  const fn = { rounds: showRounds, consolidation: showConsolidation, orders: showOrders, wholesalers: showWholesalers, approvals: showApprovals, disputes: showDisputes, team: showTeam, settings: showSettings, activity: showActivity }[tab] || showRounds;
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
      <button class="primary owner-only" data-act="save">Save</button>
      <button data-act="additem">Add item</button>
      <button data-act="import">Import products from Excel</button>
      <button class="owner-only" data-act="prices">Reload prices from Excel</button>
      <a class="btn" href="#consolidation/${r.id}">Consolidated order</a>
      <a class="btn" href="#orders/${r.id}">Orders &amp; invoices</a>
      <span class="spacer"></span>
      <button class="danger small owner-only" data-act="delete">Delete</button>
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
  $('[data-act=additem]', el).onclick = () => addItemDialog(id);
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
    <div id="req-banner"></div>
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
      <button id="x-rcv" title="Download every ordered item to fill in received quantities, sources, dates and best-before dates in Excel">Excel: receiving sheet</button>
      <button id="up-rcv" class="primary">Upload receiving sheet</button>
      <button id="x-cons">Excel: consolidated sheet</button>
      <button id="x-sup">Excel: supplier order</button>
    </div>
    <div id="bulkbar" class="bulkbar hidden">
      <b id="bulk-n"></b>
      <button class="small" data-bulk="ordered">Mark ordered today</button>
      <button class="small primary" data-bulk="received">Received in full today</button>
      <button class="small" data-bulk="more">Set dates, source or status…</button>
      <button class="small link-btn" data-bulk="none" style="text-decoration:underline">Clear selection</button>
    </div>
    <div class="table-wrap" style="max-height:calc(100vh - 220px)">
      <table id="ct"><thead><tr>
        <th style="width:28px"><input type="checkbox" id="sel-all" title="Select all shown"></th>
        <th>Item #</th><th style="min-width:200px">Item</th><th class="num">Price</th>
        ${orders.map((o) => `<th class="num" title="${esc(o.business_name)}" style="max-width:90px;overflow:hidden;text-overflow:ellipsis">${esc(o.business_name || o.username)}</th>`).join('')}
        <th class="num">Total ordered</th><th class="num">Qty to order</th><th>Supplier status</th><th>Ordered on</th>
        <th class="num">Qty received</th><th>Source</th><th>Received on</th><th class="num">Difference</th><th style="min-width:200px">Suggested action</th>
        <th style="min-width:180px">Action taken</th><th style="min-width:160px">Notes</th><th>Resolved</th><th>Best-before</th><th>Expected arrival</th><th class="num">Allocated</th>
      </tr></thead><tbody></tbody></table>
    </div>`;
  const tbody = $('#ct tbody');
  api(`/api/admin/rounds/${ROUND_ID}/requests`).then((rq) => {
    if (!rq.requests.length) return;
    $('#req-banner').innerHTML = `<div class="notice ${rq.pending ? '' : 'info'}" style="margin-bottom:.75rem"><b>${rq.pending ? `${rq.pending} product request${rq.pending > 1 ? 's' : ''} waiting` : 'Product requests'}</b> — customers asking for items that aren't on the list. <button class="small ${rq.pending ? 'primary' : ''}" id="open-req">Review requests</button></div>`;
    $('#open-req').onclick = () => requestsDialog();
  }).catch(() => {});
  tbody.addEventListener('click', (e) => { const a = e.target.closest('[data-edit-item]'); if (a) { e.preventDefault(); itemDialog(rows.find((r) => r.sku === a.dataset.editItem)); } });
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
    SHOWN = show.map((r) => r.sku);
    tbody.innerHTML = show.map(consRow).join('') || `<tr><td colspan="30" class="muted" style="padding:1.5rem">Nothing to show. ${orders.length ? '' : 'No signed orders yet.'}</td></tr>`;
  };
  render(); updateBulk();
  $('#q').addEventListener('input', debounce(render, 200));
  $('#sel-all').onchange = (e) => { SHOWN.forEach((k) => (e.target.checked ? SELECTED.add(k) : SELECTED.delete(k))); $$('#ct tbody .rowsel').forEach((c) => (c.checked = e.target.checked)); updateBulk(); };
  $('#bulkbar').onclick = (e) => {
    const b = e.target.closest('[data-bulk]'); if (!b) return;
    const skus = [...SELECTED];
    if (b.dataset.bulk === 'none') { SELECTED.clear(); $$('#ct tbody .rowsel').forEach((c) => (c.checked = false)); $('#sel-all').checked = false; return updateBulk(); }
    if (b.dataset.bulk === 'ordered') return bulkUpdate(skus, { ordered_date: isoToday() }, `Mark ${skus.length} item(s) as ordered today?`);
    if (b.dataset.bulk === 'received') return bulkUpdate(skus, { received: 'full', received_date: isoToday() }, `Mark ${skus.length} item(s) as received in full today?\n\nQty received is set to the qty to order. Not-available and cancelled items are skipped. You can then change any that weren't received in full.`);
    bulkDialog(skus);
  };
  $('#x-rcv').onclick = () => download(`/api/admin/rounds/${ROUND_ID}/export/receiving.xlsx`).catch(fail);
  $('#up-rcv').onclick = uploadReceiving;
  $('#flt').onchange = render;
  tbody.addEventListener('change', async (e) => {
    if (e.target.classList.contains('rowsel')) { const k = e.target.closest('tr').dataset.sku; e.target.checked ? SELECTED.add(k) : SELECTED.delete(k); return updateBulk(); }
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

// ---- bulk receiving ----
const SELECTED = new Set();
let SHOWN = [];
const isoToday = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };
function updateBulk() {
  const n = SELECTED.size; const bar = $('#bulkbar'); if (!bar) return;
  bar.classList.toggle('hidden', !n);
  $('#bulk-n').textContent = `${n} selected`;
  $$('#ct tbody tr').forEach((tr) => tr.classList.toggle('selected', SELECTED.has(tr.dataset.sku)));
}
async function bulkUpdate(skus, set, question) {
  if (question && !confirm(question)) return;
  try { const r = await api(`/api/admin/rounds/${ROUND_ID}/items/batch`, { method: 'POST', body: { skus, set } }); toast(`Updated ${r.updated} item${r.updated === 1 ? '' : 's'}`); await showConsolidation(); }
  catch (e) { fail(e); }
}
function bulkDialog(skus) {
  const d = dialog(`<div class="dlg-head"><h2>Update ${skus.length} selected item${skus.length > 1 ? 's' : ''}</h2></div><div class="dlg-body form-grid">
    <p class="small muted full" style="margin:0">Only the fields you fill in are changed. Leave a field blank to keep each item's current value.</p>
    <label class="field">Supplier status<select name="supplier_status"><option value="">No change</option>${Object.entries(SUPPLIER_STATUS).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></label>
    <label class="field">Ordered on<input type="date" name="ordered_date"></label>
    <label class="field">Qty received<select name="received"><option value="">No change</option><option value="full">Received in full (= qty to order)</option><option value="clear">Clear (not received yet)</option></select></label>
    <label class="field">Received from<select name="source"><option value="">No change</option>${Object.entries(SOURCES).filter(([k]) => k).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></label>
    <label class="field">Received on<input type="date" name="received_date"></label>
    <label class="field">Best-before date<input type="date" name="bb_date"></label>
    <label class="field">Expected arrival<input type="date" name="expected_arrival"></label>
    </div><div class="dlg-foot"><button data-close>Cancel</button><button class="primary" data-ok>Update ${skus.length} item${skus.length > 1 ? 's' : ''}</button></div>`, { wide: true });
  $('[data-ok]', d).onclick = async () => {
    const set = Object.fromEntries(['supplier_status', 'ordered_date', 'received', 'source', 'received_date', 'bb_date', 'expected_arrival'].map((n) => [n, $(`[name=${n}]`, d).value]).filter(([, v]) => v));
    if (!Object.keys(set).length) return toast('Fill in at least one field', true);
    d.close(); bulkUpdate(skus, set);
  };
}
async function uploadReceiving() {
  const f = await pickFile('.xlsx'); if (!f) return;
  try {
    const p = await api(`/api/admin/rounds/${ROUND_ID}/import/receiving?preview=1`, { method: 'POST', body: f });
    const list = (arr, max = 12) => `<ul class="flag-list small">${arr.slice(0, max).map((x) => `<li>${esc(x)}</li>`).join('')}${arr.length > max ? `<li>…and ${arr.length - max} more</li>` : ''}</ul>`;
    const d = dialog(`<div class="dlg-head"><h2>Upload receiving sheet</h2></div><div class="dlg-body stack">
      <div><b>${p.changes}</b> item${p.changes === 1 ? '' : 's'} will be updated from this file.</div>
      ${p.errors.length ? `<div class="notice bad"><b>${p.errors.length} cell${p.errors.length > 1 ? 's' : ''} couldn't be read and will be skipped:</b>${list(p.errors)}</div>` : ''}
      ${p.unknown.length ? `<div class="notice"><b>${p.unknown.length} item number${p.unknown.length > 1 ? 's aren’t' : ' isn’t'} on this round</b> and will be skipped: ${esc(p.unknown.slice(0, 15).join(', '))}${p.unknown.length > 15 ? '…' : ''}</div>` : ''}
      </div><div class="dlg-foot"><button data-close>Cancel</button><button class="primary" data-ok ${p.changes ? '' : 'disabled'}>Apply ${p.changes} update${p.changes === 1 ? '' : 's'}</button></div>`, { wide: true });
    $('[data-ok]', d).onclick = async () => {
      try { const r = await api(`/api/admin/rounds/${ROUND_ID}/import/receiving`, { method: 'POST', body: f }); d.close(); toast(`Updated ${r.updated} item${r.updated === 1 ? '' : 's'}`); showConsolidation(); } catch (e) { fail(e); }
    };
  } catch (e) { fail(e); }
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
  return `<tr data-sku="${esc(r.sku)}" class="${r.total_ordered ? '' : 'muted'} ${SELECTED.has(r.sku) ? 'selected' : ''}">
    <td><input type="checkbox" class="rowsel" ${SELECTED.has(r.sku) ? 'checked' : ''}></td>
    <td class="small">${esc(r.sku)}</td>
    <td><a href="#" data-edit-item="${esc(r.sku)}" title="Edit product details">${esc(r.name)}</a><div class="small muted">${esc(r.uom)}${r.category ? ' · ' + esc(r.category) : ''}${r.country ? ' · ' + esc(r.country) : ''}${r.flag_note ? ' · <span class="badge flag">may be discontinued</span>' : ''}</div></td>
    <td>${inp('price', r.price, 'number', 'n').replace('step="1"', 'step="0.01"' + (OWNER ? '' : ' disabled title="Only the owner can change prices"'))}</td>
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
      <button id="edi850">Upload EDI 850</button> <button id="qb" class="owner-only primary">QuickBooks CSV</button> <button id="x-inv" class="owner-only">Excel: invoice register</button></div>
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
      <td><input class="cell n" type="number" min="0" step="0.01" data-f="shipping_cost" value="${o.shipping_cost ? Number(o.shipping_cost).toFixed(2) : ''}" placeholder="0.00" ${o.status === 'draft' || !OWNER ? 'disabled' : ''}></td>
      <td class="num">${o.status === 'draft' ? '' : money(o.tax)}</td>
      <td class="num"><b>${o.status === 'draft' ? '' : money(o.invoice_total)}</b></td>
      <td class="small" style="white-space:nowrap">${o.invoice_number ? `<a href="/doc?order=${o.id}&type=invoice">${esc(o.invoice_number)}</a><div class="muted">due ${fmtDate(o.invoice_due)}</div>` : ''}</td>
      <td style="text-align:center">${o.status === 'invoiced' ? `<input type="checkbox" data-f="paid" ${o.paid ? 'checked' : ''} ${OWNER ? '' : 'disabled'}>` : ''}</td>
    </tr>`).join('') || '<tr><td colspan="14" class="muted" style="padding:1.5rem">No orders yet.</td></tr>'}
    </tbody></table></div>
    ${missing.length ? `<div class="card" style="margin-top:1rem"><h3>No order yet from ${missing.length} wholesaler${missing.length > 1 ? 's' : ''}</h3><p class="small">${missing.map((m) => esc(m.business_name) + (m.email ? ` &lt;${esc(m.email)}&gt;` : '')).join(' · ')}</p></div>` : ''}`;
  $('#x-inv').onclick = () => download(`/api/admin/rounds/${ROUND_ID}/export/invoices.xlsx`).catch(fail);
  $('#edi850').onclick = () => edi850Dialog(round);
  $('#qb') && ($('#qb').onclick = () => quickbooksDialog(round));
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
  if (o.status === 'signed' && OWNER) b.push(`<button class="small primary" data-a="confirm">Confirm final</button>`);
  if (['confirmed', 'invoiced'].includes(o.status)) b.push(`<a class="btn small" href="/doc?order=${o.id}&type=confirmation">Final</a>`);
  if (o.status === 'confirmed' && OWNER) b.push(`<button class="small accent" data-a="invoice">Invoice</button>`);
  if (o.line_count) b.push(`<button class="small" data-a="xlsx" title="Download Excel">⬇</button>`);
  if (o.status !== 'draft') {
    const e = [['855', true], ['856', ['confirmed', 'invoiced'].includes(o.status)], ['810', o.status === 'invoiced']].filter((x) => x[1]).map(([t]) => t);
    b.push(`<span class="small edi-links" title="X12 EDI files">EDI ${e.map((t) => `<a href="/api/orders/${o.id}/edi/${t}">${t}</a>`).join(' ')}</span>`);
  }
  if (o.edi_ref) b.push(`<span class="badge open" title="${esc(o.edi_ref)}">EDI</span>`);
  if (['confirmed', 'invoiced'].includes(o.status)) {
    const ps = { not_started: ['open', 'Not packed'], in_progress: ['pending', 'Packing'], packed: ['approved', 'Packed'] }[o.packing_status || 'not_started'];
    b.push(`<a class="small" href="/packing#order/${o.id}" title="Pick list and packing record">${badge(ps[0], ps[1])}</a>`);
  }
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
  const pend = list.filter((w) => w.verification_status === 'pending').length;
  view.innerHTML = `
    <div class="row" style="margin-bottom:1rem"><h1 style="margin:0">Customers</h1><span class="spacer"></span><button class="primary" id="add">Add customer</button></div>
    <p class="muted" style="margin-top:0">Each customer gets their own login and only sees their own orders. Your team uploads their business license and resale certificate here. On first sign-in the customer confirms their details, lists any other businesses they're involved in and signs the portal terms. They sign in with a password plus a location check against their ZIP code(s), and can only order once ${OWNER ? 'you approve them' : 'the owner approves them'}.</p>
    ${!OWNER ? '<div class="notice info" style="margin-bottom:1rem">Customers you add, and documents or order history you upload, wait for the owner to approve them.</div>' : ''}
    ${OWNER && pend ? `<div class="notice" style="margin-bottom:1rem"><b>${pend} customer${pend > 1 ? 's are' : ' is'} waiting for approval.</b> <a href="#approvals">See Approvals</a></div>` : ''}
    <div class="table-wrap"><table><thead><tr><th>Business</th><th>Username</th><th>Status</th><th>Documents</th><th>Signed terms</th><th>Sign-in area</th><th class="num">Past orders</th><th></th></tr></thead><tbody>
    ${list.map((w) => `<tr data-id="${w.id}"><td><b>${esc(w.business_name)}</b>${w.website ? `<div class="small"><a href="${esc(w.website)}" target="_blank" rel="noopener">${esc(w.website.replace(/^https?:\/\//, ''))}</a></div>` : ''}${w.active ? '' : '<div><span class="badge bad">Login disabled</span></div>'}</td>
      <td><code>${esc(w.username)}</code></td>
      <td>${VERIFY_BADGE(w)}${certWarn(w)}</td>
      <td class="small">${w.doc_kinds >= 2 ? '✓ Both' : `${w.doc_kinds} of 2`}${w.pending_docs ? `<div><span class="badge pending">${w.pending_docs} to approve</span></div>` : ''}</td>
      <td class="small">${w.terms_current ? '✓ Signed' : w.terms_version ? 'Needs to re-sign' : 'Not yet'}</td>
      <td class="small">${w.location_check ? (w.zip_codes ? `${esc(w.zip_codes)}<div class="muted">within ${int(w.location_radius)} mi</div>` : '<span style="color:var(--bad)">No ZIP set</span>') : '<span class="muted">Check off</span>'}</td>
      <td class="num">${int(w.history_orders)}${w.pending_history ? `<div><span class="badge pending">${w.pending_history} to approve</span></div>` : ''}</td>
      <td style="white-space:nowrap"><button class="small ${w.verification_status === 'pending' && OWNER ? 'primary' : ''}" data-a="review">Customer file</button> <button class="small" data-a="history">Order history</button> <button class="small" data-a="edit">Edit</button> <button class="small" data-a="pw">Reset password</button></td></tr>`).join('') || '<tr><td colspan="8" class="muted" style="padding:1.5rem">No customers yet. Add your first one.</td></tr>'}
    </tbody></table></div>`;
  $('#add').onclick = () => wholesalerDialog();
  view.querySelector('tbody').addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-a]'); if (!b) return;
    const w = list.find((x) => x.id === Number(b.closest('tr').dataset.id));
    if (b.dataset.a === 'edit') { try { wholesalerDialog(await api(`/api/admin/wholesalers/${w.id}/profile`)); } catch (err) { fail(err); } }
    if (b.dataset.a === 'review') reviewDialog(w);
    if (b.dataset.a === 'history') historyDialog(w);
    if (b.dataset.a === 'pw') {
      const custom = prompt(`New password for ${w.business_name}.\nLeave blank to generate one (8+ characters if you type your own).`, '');
      if (custom === null) return;
      try { const r = await api(`/api/admin/wholesalers/${w.id}/password`, { method: 'POST', body: { password: custom } }); credentialsDialog(w, w.username, r.password); } catch (err) { fail(err); }
    }
  });
}
const VERIFY_TEXT = { not_submitted: 'Waiting for customer', pending: 'Waiting for approval', approved: 'Approved', rejected: 'Needs changes' };
const VERIFY_BADGE = (w) => badge(w.verification_status || 'not_submitted', VERIFY_TEXT[w.verification_status] || w.verification_status);
const DOC_NAMES = { business_license: 'Business license', resale_certificate: 'Resale certificate' };
const REL_NAMES = { owner: 'Owner', partner: 'Partner', director: 'Director / manager', employee: 'Employee', family: 'Family member runs it', investor: 'Investor', other: 'Other' };
const certWarn = (w) => {
  if (!w.resale_cert_expiry) return '';
  const days = Math.round((new Date(w.resale_cert_expiry + 'T00:00:00') - new Date()) / 864e5);
  if (days < 0) return `<div class="small" style="color:var(--bad)">Certificate expired ${fmtDate(w.resale_cert_expiry)}</div>`;
  if (days < 60) return `<div class="small" style="color:var(--warn)">Certificate expires ${fmtDate(w.resale_cert_expiry)}</div>`;
  return '';
};
async function refreshApprovalCount() {
  try { const a = await api('/api/admin/approvals'); const el = $('#appr-count'); el.textContent = a.count; el.classList.toggle('hidden', !a.count); return a; } catch { return null; }
}

// The customer's file: details, declaration, documents, sign-in checks, and the owner's decision
async function reviewDialog(w) {
  let p; try { p = await api(`/api/admin/wholesalers/${w.id}/profile`); } catch (e) { return fail(e); }
  const row = (k, v) => `<div><div class="small muted">${k}</div><div>${v || '<span class="muted">—</span>'}</div></div>`;
  const docBlock = (k) => {
    const all = p.document_history.filter((d) => d.kind === k);
    return `<div class="doc-row"><div class="row"><b style="flex:1">${DOC_NAMES[k]}</b><button class="small" data-up="${k}">${all.length ? 'Upload new' : 'Upload'}</button></div>
      ${all.map((d) => `<div class="row small" style="margin-top:.3rem"><a href="/api/admin/documents/${d.id}" target="_blank" rel="noopener">${esc(d.filename)}</a>
        <span class="muted">${Math.max(1, Math.round(d.size / 1024))} KB · ${fmtDateTime(d.uploaded_at)}</span> ${badge(d.status, { pending: 'Waiting for owner', approved: 'Approved', rejected: 'Rejected' }[d.status])}
        ${OWNER && d.status === 'pending' ? `<button class="small primary" data-doc="${d.id}" data-dv="approve">Approve</button><button class="small danger" data-doc="${d.id}" data-dv="reject">Reject</button>` : ''}</div>`).join('') || '<div class="small" style="color:var(--bad)">Not uploaded yet</div>'}</div>`;
  };
  const aff = p.affiliates_declared_at ? (p.affiliates_none ? 'None (declared ' + fmtDate(p.affiliates_declared_at) + ')' : `<ul class="flag-list">${p.affiliates.map((a) => `<li><b>${esc(a.name)}</b> — ${esc(REL_NAMES[a.relationship] || a.relationship)}${a.business_type ? ', ' + esc(a.business_type) : ''}${a.location ? ', ' + esc(a.location) : ''}${a.website ? ` · <a href="${esc(/^https?:/i.test(a.website) ? a.website : 'https://' + a.website)}" target="_blank" rel="noopener">${esc(a.website)}</a>` : ''}</li>`).join('')}</ul>`) : '<span class="muted">Customer hasn\'t declared yet</span>';
  const checks = p.login_checks.map((c) => `<li>${fmtDateTime(c.at)}: ${c.ok ? '✓ allowed' : '<b style="color:var(--bad)">blocked</b>'}${c.distance_mi != null ? ` · ${c.distance_mi} mi from ${esc(c.nearest || '')}` : ''}${!c.ok ? (c.distance_mi != null ? ' · outside allowed area' : c.reason ? ` · ${esc(c.reason)}` : '') : ''}</li>`).join('');
  const d = dialog(`<div class="dlg-head"><div><h2 style="margin:0">${esc(p.business_name)}</h2><div class="small">${VERIFY_BADGE(p)} ${p.submitted_at ? `<span class="muted">submitted ${fmtDateTime(p.submitted_at)}</span>` : ''} ${p.created_by_name ? `<span class="muted">· added by ${esc(p.created_by_name)}</span>` : ''}</div></div></div>
    <div class="dlg-body stack">
      ${p.flags.length ? `<div class="notice bad"><b>Possible competitor link</b><ul class="flag-list">${p.flags.map((f) => `<li>${esc(f)}</li>`).join('')}</ul></div>` : ''}
      <div class="form-grid">
        ${row('Website', p.website ? `<a href="${esc(p.website)}" target="_blank" rel="noopener">${esc(p.website)}</a>` : '')}
        ${row('Contact', [esc(p.contact_name || ''), esc(p.email || ''), esc(p.phone || '')].filter(Boolean).join('<br>'))}
        <div class="full">${row('About the business', p.business_description ? `<span style="white-space:pre-wrap">${esc(p.business_description)}</span>` : '')}</div>
        <div class="full">${row('Other businesses they\'re involved in', aff)}</div>
        ${row('Address', p.address ? `<span style="white-space:pre-wrap">${esc(p.address)}</span>` : '')}
        ${row('Sign-in area', p.location_check ? (p.areas.length ? p.areas.map((a) => `${esc(a.zip)} ${esc(a.place)}`).join('<br>') + `<div class="small muted">within ${int(p.location_radius)} miles</div>` : '<span style="color:var(--bad)">No ZIP set — they can\'t sign in</span>') : 'Location check off')}
        ${row('Portal terms', p.terms_accepted_at ? `Signed by <b>${esc(p.terms_name)}</b>, ${fmtDateTime(p.terms_accepted_at)}${p.terms_current ? '' : ' <span class="badge pending">old version</span>'}` : 'Not signed yet')}
        ${row('License / certificate numbers', [p.license_number ? 'License ' + esc(p.license_number) : '', p.resale_cert_number ? 'Certificate ' + esc(p.resale_cert_number) : '', esc(p.resale_cert_state || ''), p.resale_cert_expiry ? 'expires ' + fmtDate(p.resale_cert_expiry) : ''].filter(Boolean).join(' · '))}
      </div>
      <div class="card stack" style="background:var(--paper)"><h3 style="margin:0">Documents</h3>
        <p class="small muted" style="margin:0">PDF, JPG or PNG, up to 10 MB.${OWNER ? '' : ' Your uploads wait for the owner to approve them.'}</p>
        ${docBlock('business_license')}${docBlock('resale_certificate')}</div>
      ${checks ? `<div><div class="small muted">Recent sign-in location checks</div><ul class="flag-list small">${checks}</ul></div>` : ''}
      ${OWNER ? `<div class="notice small"><b>Before approving, check:</b> the business name and address match on both documents and the website; the certificate hasn't expired; the resale certificate or seller's permit number is valid on the issuing state's online lookup; and none of their other businesses is a competitor.</div>
      ${p.verification_note ? `<div class="small"><b>Last note:</b> ${esc(p.verification_note)}</div>` : ''}
      <label class="field">Note to the customer (required if you ask for changes)<textarea id="vnote" rows="2" placeholder="e.g. Please tell us more about your connection to Example Foods."></textarea></label>` : ''}
    </div>
    <div class="dlg-foot"><button data-close>Close</button>
      ${OWNER ? (p.verification_status === 'approved' ? '<button class="danger" data-v="reopen" title="They will have to be approved again before ordering">Withdraw approval</button>' : '<button class="danger" data-v="reject">Ask for changes</button><button class="primary" data-v="approve">Approve customer</button>') : ''}</div>`, { wide: true });
  d.addEventListener('click', async (e) => {
    const up = e.target.closest('button[data-up]');
    if (up) {
      const f = await pickFile('.pdf,.jpg,.jpeg,.png'); if (!f) return;
      if (f.size > 10 * 1024 * 1024) return toast('That file is over 10 MB', true);
      try { await api(`/api/admin/wholesalers/${w.id}/documents?kind=${up.dataset.up}&filename=${encodeURIComponent(f.name)}`, { method: 'POST', body: f }); d.close(); toast(OWNER ? 'Uploaded' : 'Uploaded. The owner will approve it.'); reviewDialog(w); refreshList(); } catch (err) { fail(err); }
      return;
    }
    const dv = e.target.closest('button[data-dv]');
    if (dv) { try { await api(`/api/admin/documents/${dv.dataset.doc}/review`, { method: 'POST', body: { decision: dv.dataset.dv } }); d.close(); reviewDialog(w); refreshList(); } catch (err) { fail(err); } return; }
    const b = e.target.closest('button[data-v]'); if (!b) return;
    const decision = b.dataset.v;
    if (decision === 'approve') {
      const warn = [];
      if (!p.documents.business_license || !p.documents.resale_certificate) warn.push('a document is missing');
      if (!p.affiliates_declared_at || !p.terms_current) warn.push('the customer hasn\'t finished their declaration and terms yet (they\'ll be asked before ordering)');
      if (p.flags.length) warn.push('there is a possible competitor link');
      if (warn.length && !confirm('Approve anyway?\n\n- ' + warn.join('\n- '))) return;
    }
    try { await api(`/api/admin/wholesalers/${w.id}/verify`, { method: 'POST', body: { decision, note: $('#vnote', d)?.value || '' } }); d.close(); toast(decision === 'approve' ? 'Approved' : 'Saved'); refreshList(); }
    catch (err) { fail(err); }
  });
}
const refreshList = () => { const [tab] = location.hash.slice(1).split('/'); if (tab === 'approvals') showApprovals(); else showWholesalers(); if (OWNER) refreshApprovalCount(); };

async function historyDialog(w) {
  let h; try { h = await api(`/api/admin/wholesalers/${w.id}/history`); } catch (e) { return fail(e); }
  let used = 0;
  const d = dialog(`<div class="dlg-head"><div><h2 style="margin:0">${esc(w.business_name)} — order history</h2><div class="small muted">Used for the "Last order" and "Suggested" columns on their order form. The 4 most recent approved orders drive the suggestion.</div></div></div>
    <div class="dlg-body stack">
      <div id="sugprev"><p class="small muted">Loading suggested order…</p></div>
      <div class="table-wrap"><table><thead><tr><th>Date</th><th>Order</th><th>From</th><th class="num">Lines</th><th class="num">Cases</th><th></th></tr></thead><tbody>
      ${h.map((o) => { const inUse = o.status === 'approved' && used++ < 4; return `<tr><td>${fmtDate(o.date)}</td><td>${esc(o.label)} ${o.status !== 'approved' ? badge(o.status, { pending: 'Waiting for owner', rejected: 'Rejected' }[o.status]) : inUse ? '<span class="badge open">used</span>' : ''}</td>
        <td class="small">${o.source === 'portal' ? 'Ordered here' : 'Uploaded' + (o.by_name ? ' by ' + esc(o.by_name) : '')}</td><td class="num">${int(o.lines)}</td><td class="num">${int(o.cases)}</td>
        <td style="white-space:nowrap">${OWNER && o.status === 'pending' ? `<button class="small primary" data-hv="approve" data-id="${o.id}">Approve</button> <button class="small danger" data-hv="reject" data-id="${o.id}">Reject</button>` : ''}
          ${o.source === 'upload' && (OWNER || o.status !== 'approved') ? ` <button class="small danger" data-del="${o.id}">Remove</button>` : ''}</td></tr>`; }).join('') || '<tr><td colspan="6" class="muted" style="padding:1rem">No past orders yet.</td></tr>'}
      </tbody></table></div>
      <div class="card stack" style="background:var(--paper)">
        <h3 style="margin:0">Upload a previous order</h3>
        <p class="small muted" style="margin:0">An Excel file with an <b>Item Number</b> column and a quantity column (<b>Order</b>, <b>Qty</b> or <b>Cases</b>), such as a filled-in pre-order form. If the file has a <b>Date</b> column (e.g. a sales history export), it's split into one order per date and the date below is ignored.${OWNER ? '' : ' Your upload waits for the owner to approve it.'}</p>
        <div class="form-grid">
          <label class="field">Order date<input type="date" id="hdate"></label>
          <label class="field">Name (optional)<input id="hlabel" placeholder="e.g. October 2026 pre-order"></label>
        </div>
        <div class="row"><button class="primary" id="hup">Choose Excel file…</button></div>
        <div id="hmsg"></div>
      </div>
    </div>
    <div class="dlg-foot"><button class="primary" data-close>Done</button></div>`, { wide: true });
  api(`/api/admin/wholesalers/${w.id}/suggestions`).then((p) => {
    const arrow = (t) => ({ up: '<span class="trend up">▲</span>', down: '<span class="trend down">▼</span>', new: '<span class="trend new">new</span>' }[t] || '');
    const sug = p.lines.filter((l) => l.qty > 0);
    $('#sugprev', d).innerHTML = `<div class="card stack insight" style="background:var(--paper)">
      <h3 style="margin:0">Suggested order ${p.round ? `for ${esc(p.round.name)}` : ''}</h3>
      ${p.blockers.map((b) => `<div class="notice">${esc(b)}</div>`).join('')}
      ${p.history.length ? `<div class="small muted">Based on ${p.history.map((h) => `${esc(h.label)} (${fmtDate(h.date)}, ${h.lines} lines)`).join(' · ')}${p.not_on_form ? ` · ${p.not_on_form} past item(s) aren't on this round's list` : ''}</div>` : ''}
      ${sug.length ? `<div><b>${sug.length}</b> lines · <b>${int(p.total_cases)}</b> cases · about <b>${money(p.value)}</b></div>
        <details><summary class="small">Show the suggested lines</summary><div class="table-wrap" style="max-height:300px;overflow:auto"><table><thead><tr><th>Item</th><th class="num">Last order</th><th class="num">Suggested</th><th class="small">Past orders, newest first</th></tr></thead><tbody>
        ${sug.map((l) => `<tr><td>${esc(l.name)} <span class="small muted">${esc(l.sku)}</span></td><td class="num">${l.last || ''}</td><td class="num"><b>${l.qty}</b> ${arrow(l.trend)}</td><td class="small muted">${l.history.join(', ')}</td></tr>`).join('')}</tbody></table></div></details>` : ''}
      ${p.before_they_see_it.length ? `<div class="small"><b>Before ${esc(w.business_name)} can see this:</b> ${p.before_they_see_it.map(esc).join('; ')}.</div>` : `<div class="small muted">${esc(w.business_name)} sees this on their order form when they sign in, with a button to fill it in.</div>`}
    </div>`;
  }).catch((e) => { $('#sugprev', d).innerHTML = `<div class="notice bad">${esc(e.message)}</div>`; });
  const hmsg = (html, cls = 'bad') => { $('#hmsg', d).innerHTML = html ? `<div class="notice ${cls}">${html}</div>` : ''; };
  $('#hup', d).onclick = async () => {
    hmsg('');
    const date = $('#hdate', d).value;
    if (!date) { hmsg('Enter the <b>order date</b> first. If your file has a Date column, any date is fine: the file\'s dates are used.'); $('#hdate', d).focus(); return; }
    if (date > new Date().toISOString().slice(0, 10)) { hmsg('The order date can\'t be in the future.'); return; }
    const f = await pickFile('.xlsx'); if (!f) return;
    if (!/\.xlsx$/i.test(f.name)) { hmsg('Please choose an Excel <b>.xlsx</b> file. From Google Sheets: File → Download → Microsoft Excel.'); return; }
    const b = $('#hup', d); b.disabled = true; b.textContent = 'Uploading…';
    try {
      const r = await api(`/api/admin/wholesalers/${w.id}/history?date=${encodeURIComponent(date)}&label=${encodeURIComponent($('#hlabel', d).value)}`, { method: 'POST', body: f });
      d.close(); toast(`Added ${r.orders} order${r.orders > 1 ? 's' : ''} (${r.lines} lines)${r.status === 'pending' ? ', waiting for owner approval' : ''}${r.skipped_undated ? ` — ${r.skipped_undated} rows had no date and were skipped` : ''}`);
      historyDialog(w); refreshList();
    } catch (e) { hmsg(esc(e.message)); b.disabled = false; b.textContent = 'Choose Excel file…'; }
  };
  d.addEventListener('click', async (e) => {
    const hv = e.target.closest('button[data-hv]');
    if (hv) { try { await api(`/api/admin/history/${hv.dataset.id}/review`, { method: 'POST', body: { decision: hv.dataset.hv } }); d.close(); historyDialog(w); refreshList(); } catch (err) { fail(err); } return; }
    const b = e.target.closest('button[data-del]'); if (!b) return;
    if (!confirm('Remove this uploaded order from their history?')) return;
    try { await api('/api/admin/history/' + b.dataset.del, { method: 'DELETE' }); d.close(); historyDialog(w); refreshList(); } catch (err) { fail(err); }
  });
}

function wholesalerDialog(w) {
  const isNew = !w; w = w || { active: 1, location_check: 1, location_radius: '' };
  const f = (n, label, extra = '', type = 'text', ph = '') => `<label class="field ${extra}">${label}<input name="${n}" type="${type}" placeholder="${esc(ph)}" value="${esc(w[n] ?? '')}"></label>`;
  const d = dialog(`<div class="dlg-head"><h2>${isNew ? 'Add customer' : 'Edit ' + esc(w.business_name)}</h2></div>
    <div class="dlg-body stack">
      <div class="form-grid">
        ${f('business_name', 'Business name *')}
        ${isNew ? `<label class="field">Username *<input name="username" autocapitalize="none" placeholder="e.g. capetowndeli"></label>
        <label class="field">Password<input name="password" placeholder="Leave blank to generate"></label>` : ''}
        ${f('contact_name', 'Contact name')}${f('email', 'Email', '', 'email')}${f('phone', 'Phone', '', 'tel')}${f('account_code', 'Account code')}
        ${f('website', 'Website', '', 'text', 'www.theirbusiness.com')}
        <label class="field full">Address<textarea name="address" rows="2">${esc(w.address || '')}</textarea></label>
        <label class="field full">About the business<textarea name="business_description" rows="2" placeholder="The customer can also fill this in when they first sign in">${esc(w.business_description || '')}</textarea></label>
      </div>
      <div class="card stack" style="background:var(--paper)"><h3 style="margin:0">Sign-in location</h3>
        <p class="small muted" style="margin:0">After their password, the customer's phone or browser shares its location. It must be within this distance of one of their ZIP codes. Add every ZIP they trade from, separated by commas.</p>
        <div class="form-grid">
          ${f('zip_codes', 'ZIP code(s) *', '', 'text', 'e.g. 77002, 77057')}
          ${f('location_radius', 'Allowed distance (miles)', '', 'number', String(COMPANY.default_location_radius || 50))}
          ${OWNER ? `<label class="row full"><input type="checkbox" name="location_check" ${w.location_check ? 'checked' : ''}> Check location at sign-in (untick only for exceptions)</label>` : ''}
        </div></div>
      <div class="card stack" style="background:var(--paper)"><h3 style="margin:0">License &amp; resale certificate</h3>
        <p class="small muted" style="margin:0">Upload the documents from <b>Customer file</b> after saving.</p>
        <div class="form-grid">
          ${f('license_number', 'Business license number')}${f('resale_cert_number', 'Resale certificate / seller\'s permit number')}
          ${f('resale_cert_state', 'Issuing state', '', 'text', 'e.g. TX')}${f('resale_cert_expiry', 'Certificate expiry', '', 'date')}
        </div></div>
      <div class="card stack" style="background:var(--paper)"><h3 style="margin:0">EDI (optional)</h3>
        <p class="small muted" style="margin:0">If they order by EDI, enter the interchange ID they send from (ISA06). Their 850 files are then matched to them automatically and checked against it.</p>
        <div class="form-grid">${f('edi_id', 'Their EDI ID', '', 'text', 'e.g. 1234567890 or HOUSTONMART')}${f('edi_qualifier', 'ID qualifier', '', 'text', 'ZZ')}</div></div>
      ${!isNew && OWNER ? `<label class="row"><input type="checkbox" name="active" ${w.active ? 'checked' : ''}> Login active (untick to block sign-in)</label>` : ''}
    </div><div class="dlg-foot"><button data-close>Cancel</button><button class="primary" data-ok>${isNew ? 'Create login' : 'Save'}</button></div>`, { wide: true });
  $('[data-ok]', d).onclick = async () => {
    const v = (n) => $(`[name=${n}]`, d)?.value ?? '';
    const body = Object.fromEntries(['business_name', 'contact_name', 'email', 'phone', 'account_code', 'address', 'website', 'business_description', 'zip_codes', 'location_radius', 'license_number', 'resale_cert_number', 'resale_cert_state', 'resale_cert_expiry'].map((n) => [n, v(n)]));
    if (OWNER) body.location_check = $('[name=location_check]', d).checked;
    try {
      if (isNew) {
        const r = await api('/api/admin/wholesalers', { method: 'POST', body: { ...body, username: v('username'), password: v('password') } });
        if (v('edi_id')) await api('/api/admin/wholesalers/' + r.id, { method: 'PUT', body: { edi_id: v('edi_id'), edi_qualifier: v('edi_qualifier') } }).catch(fail);
        d.close(); credentialsDialog(body, r.username, r.password);
      } else { if (OWNER) body.active = $('[name=active]', d).checked; body.edi_id = v('edi_id'); body.edi_qualifier = v('edi_qualifier'); await api('/api/admin/wholesalers/' + w.id, { method: 'PUT', body }); d.close(); toast('Saved'); }
      refreshList();
    } catch (e) { fail(e); }
  };
}

// ======================= DISPUTES =======================
const D_TYPE = { damaged: 'Damaged', price: 'Price issue', not_received: 'Not received' };
async function refreshDisputeCount() {
  try { const a = await api('/api/admin/disputes?status=open'); const el = $('#disp-count'); el.textContent = a.counts.open || 0; el.classList.toggle('hidden', !a.counts.open); return a; } catch { return null; }
}
async function showDisputes(status = 'open') {
  const a = await api('/api/admin/disputes?status=' + status);
  const c = a.counts;
  const pk = (x) => {
    const p = x.packing;
    const row = (label, qty, at, by, extra) => (at ? `<li><b>${label} ${int(qty)}</b> at <b>${fmtTime(at)}</b> by ${esc(by || '')}${extra || ''}</li>` : `<li class="muted">${label}: not recorded</li>`);
    return `<ul class="flag-list small">
      ${row('Picked', p.picked_qty, p.picked_at, p.picked_by, p.pick_note ? ' · ' + esc(p.pick_note) : '')}
      ${row('Packed', p.packed_qty, p.packed_at, p.packed_by, (p.pallet ? ' · pallet ' + esc(p.pallet) : '') + (p.pack_note ? ' · ' + esc(p.pack_note) : ''))}
      ${p.extras.map((e) => `<li>Extra ${int(e.qty)} from ${esc(e.source)} at ${fmtTime(e.at)}${e.note ? ' · ' + esc(e.note) : ''}</li>`).join('')}
      <li>Order ${p.order_status === 'packed' ? `marked packed at <b>${fmtTime(p.order_packed_at)}</b> by ${esc(p.order_packed_by || '')}, ${int(p.pallet_count)} pallet(s)` : 'not marked as packed'}</li></ul>
      ${p.pallet_photos.length ? `<div class="thumbs">${p.pallet_photos.map((ph) => `<a href="/api/pack/photos/${ph.id}" target="_blank" rel="noopener" title="${esc(ph.caption || '')} ${fmtTime(ph.at)}"><img src="/api/pack/photos/${ph.id}" alt="Pallet photo"></a>`).join('')}</div><div class="small muted">Pallet photos taken ${p.pallet_photos.map((ph) => fmtTime(ph.at)).join(', ')}</div>` : '<div class="small muted">No pallet photos.</div>'}`;
  };
  view.innerHTML = `
    <h1>Disputes</h1>
    <p class="muted" style="margin-top:0">Customers report damaged, price or not-received lines on confirmed orders. Each report shows the line's picked and packed times to the second and the pallet photos, so you can check camera footage. ${OWNER ? 'Accept with a credit, or reject with a note the customer sees.' : 'The owner accepts or rejects them.'}</p>
    <div class="row" style="margin-bottom:1rem">${['open', 'accepted', 'rejected'].map((s) => `<a class="btn small ${s === status ? 'primary' : ''}" href="#disputes" data-st="${s}">${{ open: 'Open', accepted: 'Accepted', rejected: 'Rejected' }[s]} (${c[s] || 0})</a>`).join('')}</div>
    <div class="stack">${a.disputes.map((x) => `<div class="card stack dispute" data-id="${x.id}">
      <div class="row" style="align-items:flex-start"><div style="flex:1"><b>${esc(x.customer)}</b> · ${esc(x.item ? x.item.name : x.sku)} <span class="small muted">${esc(x.sku)}</span>
        <div class="small muted">${esc(x.order.invoice_number || x.order.po_number || '')} · ${esc(x.order.round)} · reported ${fmtTime(x.submitted_at)}</div></div>
        <span class="badge ${x.type === 'damaged' ? 'rejected' : x.type === 'price' ? 'pending' : 'open'}">${esc(D_TYPE[x.type])}</span></div>
      <div class="form-grid">
        <div><div class="small muted">Customer says</div>
          <div><b>${int(x.qty)}</b> case${x.qty === 1 ? '' : 's'} ${x.type === 'not_received' ? 'not received' : x.type === 'damaged' ? 'damaged' : 'affected'} of ${int(x.item?.delivered)} delivered${x.type === 'price' ? `<br>Expected <b>${money(x.expected_price)}</b> a case, invoiced ${money(x.item?.price)}` : ''}</div>
          ${x.reason ? `<div class="small">"${esc(x.reason)}"</div>` : ''}
          ${x.photos.length ? `<div class="thumbs">${x.photos.map((p) => `<a href="/api/admin/dispute-photos/${p.id}" target="_blank" rel="noopener"><img src="/api/admin/dispute-photos/${p.id}" alt="Customer photo"></a>`).join('')}</div>` : ''}</div>
        <div><div class="small muted">Our packing record</div>${pk(x)}</div>
      </div>
      ${x.status === 'open' ? (OWNER ? `<div class="form-grid">
          <label class="field">Credit if accepted<input data-f="credit" type="number" step="0.01" min="0" value="${x.suggested_credit.toFixed(2)}"><span class="small muted">Suggested: ${x.type === 'price' ? 'price difference × cases' : 'cases × invoiced price'}</span></label>
          <label class="field">Note to the customer (required if rejecting)<input data-f="note" placeholder="e.g. Packed and photographed on pallet 1 at 10:42:17 AM"></label></div>
        <div class="row"><button class="primary small" data-res="accept">Accept and credit</button><button class="danger small" data-res="reject">Reject</button></div>` : '<div class="small muted">Waiting for the owner to decide.</div>')
        : `<div class="small"><b>${x.status === 'accepted' ? `Accepted${x.credit ? ', credit ' + money(x.credit) : ''}` : 'Rejected'}</b> by ${esc(x.resolved_by_name || '')} ${fmtTime(x.resolved_at)}${x.resolution ? ' · ' + esc(x.resolution) : ''}</div>`}
    </div>`).join('') || `<p class="muted">No ${status} disputes.</p>`}</div>`;
  view.onclick = async (e) => {
    const t = e.target.closest('[data-st]'); if (t) { e.preventDefault(); return showDisputes(t.dataset.st); }
    const b = e.target.closest('[data-res]'); if (!b) return;
    const card = b.closest('.dispute'); const credit = $('[data-f=credit]', card).value, note = $('[data-f=note]', card).value;
    if (b.dataset.res === 'reject' && !note.trim()) return toast('Add a note telling the customer why', true);
    if (b.dataset.res === 'accept' && !confirm(`Accept and record a credit of ${money(credit)}?`)) return;
    try { await api(`/api/admin/disputes/${card.dataset.id}/resolve`, { method: 'POST', body: { decision: b.dataset.res, credit, note } }); toast('Saved'); refreshDisputeCount(); showDisputes(status); } catch (err) { fail(err); }
  };
}

// ======================= APPROVALS (owner) =======================
async function showApprovals() {
  const a = await refreshApprovalCount() || await api('/api/admin/approvals');
  const pending = a.customers.filter((c) => c.verification_status === 'pending');
  const waiting = a.customers.filter((c) => c.verification_status !== 'pending');
  view.innerHTML = `
    <h1>Approvals</h1>
    <p class="muted" style="margin-top:0">Everything waiting for you: new customers, and documents or order history your team uploaded.</p>
    <div class="card stack"><h2>Customers to approve (${pending.length})</h2>
      ${pending.length ? `<div class="table-wrap"><table><thead><tr><th>Business</th><th>Added by</th><th>Submitted</th><th>Documents</th><th></th></tr></thead><tbody>
        ${pending.map((c) => `<tr><td><b>${esc(c.business_name)}</b> <code class="small">${esc(c.username)}</code></td><td class="small">${esc(c.created_by_name || '')}</td><td class="small">${fmtDateTime(c.submitted_at)}</td><td class="small">${c.doc_kinds} of 2</td>
          <td><button class="small primary" data-rev="${c.id}">Review</button></td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">None right now.</p>'}
      ${waiting.length ? `<details><summary class="small">${waiting.length} customer${waiting.length > 1 ? 's haven’t' : ' hasn’t'} finished set-up yet</summary><ul class="flag-list small">${waiting.map((c) => `<li>${esc(c.business_name)}${c.created_by_name ? ' · added by ' + esc(c.created_by_name) : ''} · ${c.doc_kinds} of 2 documents <button class="small" data-rev="${c.id}">Open</button></li>`).join('')}</ul></details>` : ''}
    </div>
    <div class="card stack"><h2>Documents uploaded by staff (${a.documents.length})</h2>
      ${a.documents.length ? `<div class="table-wrap"><table><thead><tr><th>Customer</th><th>Document</th><th>Uploaded by</th><th></th></tr></thead><tbody>
        ${a.documents.map((d) => `<tr><td>${esc(d.business_name)}</td><td><a href="/api/admin/documents/${d.id}" target="_blank" rel="noopener">${esc(DOC_NAMES[d.kind])}: ${esc(d.filename)}</a></td><td class="small">${esc(d.by_name || '')}<br>${fmtDateTime(d.uploaded_at)}</td>
          <td style="white-space:nowrap"><button class="small primary" data-doc="${d.id}" data-dv="approve">Approve</button> <button class="small danger" data-doc="${d.id}" data-dv="reject">Reject</button></td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">None right now.</p>'}
    </div>
    <div class="card stack"><h2>Order history uploaded by staff (${a.history.length})</h2>
      ${a.history.length ? `<div class="table-wrap"><table><thead><tr><th>Customer</th><th>Order</th><th class="num">Lines</th><th class="num">Cases</th><th>Uploaded by</th><th></th></tr></thead><tbody>
        ${a.history.map((h) => `<tr><td>${esc(h.business_name)}</td><td>${esc(h.label)} <span class="small muted">${fmtDate(h.order_date)}</span></td><td class="num">${int(h.lines)}</td><td class="num">${int(h.cases)}</td><td class="small">${esc(h.by_name || '')}</td>
          <td style="white-space:nowrap"><button class="small primary" data-hv="approve" data-id="${h.id}">Approve</button> <button class="small danger" data-hv="reject" data-id="${h.id}">Reject</button></td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">None right now.</p>'}
    </div>`;
  view.onclick = async (e) => {
    const r = e.target.closest('button[data-rev]');
    if (r) return reviewDialog(a.customers.find((c) => c.id === Number(r.dataset.rev)));
    const dv = e.target.closest('button[data-dv]');
    if (dv) { try { await api(`/api/admin/documents/${dv.dataset.doc}/review`, { method: 'POST', body: { decision: dv.dataset.dv } }); toast('Done'); showApprovals(); } catch (err) { fail(err); } return; }
    const hv = e.target.closest('button[data-hv]');
    if (hv) { try { await api(`/api/admin/history/${hv.dataset.id}/review`, { method: 'POST', body: { decision: hv.dataset.hv } }); toast('Done'); showApprovals(); } catch (err) { fail(err); } }
  };
}

// ======================= TEAM (owner) =======================
async function showTeam() {
  const list = await api('/api/admin/staff');
  view.onclick = null;
  view.innerHTML = `
    <div class="row" style="margin-bottom:1rem"><h1 style="margin:0">Team</h1><span class="spacer"></span><button class="primary" id="add-staff">Add team member</button></div>
    <p class="muted" style="margin-top:0"><b>Warehouse</b> logins only see the Packing screen: pick lists for confirmed orders, confirming what's packed, extra items and pallet photos. <b>Staff</b> logins get the back office as described next.</p>
    <p class="muted" style="margin-top:0">Staff members get their own login to the back office. They can add customers, upload customer documents and order history, add items and import product lists, and work on the consolidated order and receiving. New customers and uploads they add wait for your approval. They can't approve customers, change prices, settings or terms, confirm final orders or issue invoices.</p>
    <div class="table-wrap"><table><thead><tr><th>Name</th><th>Role</th><th>Username</th><th>Email / phone</th><th>Status</th><th></th></tr></thead><tbody>
    ${list.map((u) => `<tr data-id="${u.id}"><td><b>${esc(u.contact_name)}</b></td><td>${u.role === 'warehouse' ? 'Warehouse (packing only)' : 'Staff'}</td><td><code>${esc(u.username)}</code></td><td class="small">${esc(u.email || '')}<br>${esc(u.phone || '')}</td>
      <td>${u.active ? '<span class="badge good">Active</span>' : '<span class="badge bad">Disabled</span>'}</td>
      <td style="white-space:nowrap"><button class="small" data-a="toggle">${u.active ? 'Disable' : 'Enable'}</button> <button class="small" data-a="pw">Reset password</button></td></tr>`).join('') || '<tr><td colspan="6" class="muted" style="padding:1.5rem">No team members yet.</td></tr>'}
    </tbody></table></div>`;
  $('#add-staff').onclick = () => {
    const d = dialog(`<div class="dlg-head"><h2>Add team member</h2></div><div class="dlg-body form-grid">
      <label class="field full">Role<select name="role"><option value="staff">Staff: back office (customers, uploads, products, receiving)</option><option value="warehouse">Warehouse: packing only</option></select></label>
      <label class="field">Name *<input name="contact_name"></label><label class="field">Username *<input name="username" autocapitalize="none"></label>
      <label class="field">Email<input name="email" type="email"></label><label class="field">Phone<input name="phone" type="tel"></label>
      <label class="field">Password<input name="password" placeholder="Leave blank to generate"></label></div>
      <div class="dlg-foot"><button data-close>Cancel</button><button class="primary" data-ok>Create login</button></div>`);
    $('[data-ok]', d).onclick = async () => {
      const v = (n) => $(`[name=${n}]`, d).value;
      try { const r = await api('/api/admin/staff', { method: 'POST', body: { role: v('role'), contact_name: v('contact_name'), username: v('username'), email: v('email'), phone: v('phone'), password: v('password') } }); d.close(); staffCredentials(v('contact_name'), r.username, r.password, r.role); showTeam(); } catch (e) { fail(e); }
    };
  };
  view.querySelector('tbody').addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-a]'); if (!b) return;
    const u = list.find((x) => x.id === Number(b.closest('tr').dataset.id));
    try {
      if (b.dataset.a === 'toggle') { await api('/api/admin/staff/' + u.id, { method: 'PUT', body: { ...u, active: !u.active } }); showTeam(); }
      if (b.dataset.a === 'pw') { const c = prompt(`New password for ${u.contact_name}. Leave blank to generate one.`, ''); if (c === null) return; const r = await api(`/api/admin/staff/${u.id}/password`, { method: 'POST', body: { password: c } }); staffCredentials(u.contact_name, u.username, r.password); }
    } catch (err) { fail(err); }
  });
}
function staffCredentials(name, username, password, role) {
  const msg = `Hi ${name},\n\nYour ${role === 'warehouse' ? 'warehouse login for packing orders' : 'staff login for the ' + COMPANY.name + ' pre-order back office'}:\n\nWebsite: ${location.origin}/login\nUsername: ${username}\nPassword: ${password}\n\nPlease change your password after you first sign in.`;
  const d = dialog(`<div class="dlg-head"><h2>Login details for ${esc(name)}</h2></div><div class="dlg-body stack"><div class="notice">This password is shown only once. Copy it now.</div><div class="copybox">${esc(msg)}</div></div>
    <div class="dlg-foot"><button id="copy">Copy message</button><button class="primary" data-close>Done</button></div>`);
  $('#copy', d).onclick = () => navigator.clipboard.writeText(msg).then(() => toast('Copied')).catch(() => toast('Select the text and copy it', true));
}

// QuickBooks Online invoice import file
async function quickbooksDialog(round) {
  let st; try { st = await api('/api/admin/quickbooks/status'); } catch (e) { return fail(e); }
  const d = dialog(`<div class="dlg-head"><h2>Send invoices to QuickBooks Online</h2></div><div class="dlg-body stack">
    <div class="notice ${st.waiting ? 'info' : ''}"><b>${st.waiting} invoice${st.waiting === 1 ? '' : 's'}</b> not yet sent to QuickBooks${st.last_export ? ` · last download ${fmtDateTime(st.last_export)}` : ''}.</div>
    <ol class="small" style="margin:0;padding-left:1.2rem;line-height:1.6">
      <li>Click <b>Download new invoices</b>. You get a CSV of every issued invoice not sent before (up to 100 at a time; download again for more).</li>
      <li>In QuickBooks Online: <b>Settings ⚙ → Import data → Invoices</b>, then upload the file.</li>
      <li>Tick <b>Add new customers</b> and <b>Add new products/services</b> the first time, so new wholesalers and items are created.</li>
      <li>The columns match automatically. Click through and import. Shipping comes in as a "${esc(COMPANY.qb_shipping_item || 'Shipping')}" line.</li>
    </ol>
    <p class="small muted" style="margin:0">Invoice numbers are your app numbers (e.g. INV-1001). If QuickBooks renumbers them, turn on <b>Custom transaction numbers</b> under Account and settings → Sales. Invoices dated in the future can't be imported.</p>
    <details class="small"><summary>Download again</summary><p>Already imported and need the file again? This doesn't change what's marked as sent.</p>
      <a class="btn small" href="/api/admin/quickbooks/invoices.csv?all=1&round=${round.id}">All invoices for ${esc(round.name)}</a></details>
  </div><div class="dlg-foot"><button data-close>Close</button><button class="primary" id="qbdl" ${st.waiting ? '' : 'disabled'}>Download new invoices</button></div>`);
  $('#qbdl', d).onclick = async () => {
    try {
      const r = await fetch('/api/admin/quickbooks/invoices.csv', { credentials: 'same-origin', headers: { 'X-Requested-With': 'portal' } });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Download failed');
      const n = r.headers.get('X-Invoices'), left = Number(r.headers.get('X-Remaining') || 0);
      const blob = await r.blob(); const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = `quickbooks-invoices-${new Date().toISOString().slice(0, 10)}.csv`; document.body.appendChild(a); a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
      d.close(); toast(`Downloaded ${n} invoice${n === '1' ? '' : 's'}${left ? ` — ${left} more: download again` : ''}`);
    } catch (e) { fail(e); }
  };
}

// load a customer's EDI 850 into this round
async function edi850Dialog(round) {
  let ws; try { ws = await api('/api/admin/wholesalers'); } catch (e) { return fail(e); }
  const d = dialog(`<div class="dlg-head"><h2>Upload an EDI 850 purchase order</h2></div><div class="dlg-body stack">
    <p class="small muted" style="margin:0">Loads an X12 850 (004010) into <b>${esc(round.name)}</b> as the customer's order, replacing any unsigned lines. The customer then reviews and signs the PO in the portal. Lines are matched on our item number (PO1 qualifier VN).</p>
    <label class="field">Customer<select id="ecust"><option value="">Match by the EDI ID in the file</option>${ws.map((w) => `<option value="${w.id}">${esc(w.business_name)}</option>`).join('')}</select></label>
    <div id="eres"></div></div>
    <div class="dlg-foot"><button data-close>Close</button><button class="primary" id="epick">Choose EDI file…</button></div>`, { wide: true });
  $('#epick', d).onclick = async () => {
    const f = await pickFile('.edi,.x12,.txt,.850,text/plain'); if (!f) return;
    try {
      const r = await api(`/api/admin/edi/850?round=${round.id}&customer=${$('#ecust', d).value}`, { method: 'POST', body: f });
      $('#eres', d).innerHTML = `<div class="notice good"><b>PO ${esc(r.po_number)} loaded for ${esc(r.customer)}</b>: ${Object.keys(r.lines).length} items, ${Object.values(r.lines).reduce((a, b) => a + b, 0)} cases.${r.was_signed ? ' Their earlier signature was cleared, so they need to sign again.' : ' They need to sign the PO in the portal.'}</div>
        ${r.unmatched.length ? `<div class="notice bad small"><b>${r.unmatched.length} line(s) not on the product list:</b><ul class="flag-list">${r.unmatched.map((u) => `<li>Line ${esc(u.line)}: ${esc(u.ids)} ${u.description ? '— ' + esc(u.description) : ''} (${esc(u.qty)} ${esc(u.uom)})</li>`).join('')}</ul></div>` : ''}
        ${r.warnings.length ? `<div class="notice small"><ul class="flag-list">${r.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>` : ''}`;
      showOrders();
    } catch (e) { $('#eres', d).innerHTML = `<div class="notice bad">${esc(e.message)}</div>`; }
  };
}

// product details (name, case size, category, country; price for the owner)
function itemDialog(it) {
  if (!it) return;
  const f = (n, label, type = 'text', ph = '') => `<label class="field">${label}<input name="${n}" type="${type}" placeholder="${esc(ph)}" value="${esc(it[n] ?? '')}" ${n === 'price' && !OWNER ? 'disabled' : ''} ${type === 'number' ? 'step="0.01" min="0"' : ''}></label>`;
  const d = dialog(`<div class="dlg-head"><h2>${esc(it.sku)} · ${esc(it.name)}</h2></div><div class="dlg-body form-grid">
    ${f('name', 'Product name')}${f('pack', 'Units per case', 'text', 'e.g. 12')}${f('uom', 'Unit of measure', 'text', 'e.g. CASE OF 12 x 450g')}
    ${f('price', 'Price per case' + (OWNER ? '' : ' (owner only)'), 'number')}
    ${f('category', 'Category', 'text', 'e.g. Sauces & condiments')}${f('country', 'Country of origin', 'text', 'e.g. South Africa')}
    <p class="small muted full" style="margin:0">Category and country are stored for every product and let customers filter the order form. You can also fill them in bulk: add <b>Category</b> and <b>Country</b> columns to your Excel form and use <b>Import products</b>.</p>
    </div><div class="dlg-foot"><button data-close>Cancel</button><button class="primary" data-ok>Save</button></div>`, { wide: true });
  $('[data-ok]', d).onclick = async () => {
    const body = {}; for (const n of ['name', 'pack', 'uom', 'category', 'country']) body[n] = $(`[name=${n}]`, d).value;
    if (OWNER && $('[name=price]', d).value !== String(it.price)) body.price = $('[name=price]', d).value;
    if (!body.name.trim()) return toast('Name is required', true);
    try { await api(`/api/admin/rounds/${ROUND_ID}/items/${encodeURIComponent(it.sku)}`, { method: 'PUT', body }); d.close(); toast('Saved'); showConsolidation(); } catch (e) { fail(e); }
  };
}

// customers' product requests for the selected round
async function requestsDialog() {
  let rq; try { rq = await api(`/api/admin/rounds/${ROUND_ID}/requests`); } catch (e) { return fail(e); }
  const items = (CONS && CONS.rows) || [];
  const stLabel = { pending: 'Waiting', confirmed: 'Confirmed', declined: 'Declined' };
  const d = dialog(`<div class="dlg-head"><div><h2 style="margin:0">Product requests</h2><div class="small muted">Confirm a request to add the product to this round's list (for everyone) and the cases to that customer's order. Or match it to an item you already have, or decline it with a note.</div></div></div>
    <div class="dlg-body stack">
      <datalist id="dl-cat">${rq.categories.map((c) => `<option value="${esc(c)}">`).join('')}</datalist>
      <datalist id="dl-ctry">${rq.countries.map((c) => `<option value="${esc(c)}">`).join('')}</datalist>
      <datalist id="dl-items">${items.map((i) => `<option value="${esc(i.sku)}">${esc(i.name)}</option>`).join('')}</datalist>
      ${rq.requests.map((r) => `<div class="card stack req" data-id="${r.id}" style="background:var(--paper)">
        <div class="row" style="align-items:flex-start"><div style="flex:1"><b>${esc(r.description)}</b> · ${int(r.qty)} case${r.qty > 1 ? 's' : ''}${r.pack ? ` · ${esc(r.pack)} per case` : ''}
          <div class="small muted">${esc(r.business_name)} · ${fmtDateTime(r.created_at)}${r.note ? ' · ' + esc(r.note) : ''}</div></div>
          ${badge(r.status === 'pending' ? 'pending' : r.status === 'confirmed' ? 'approved' : 'rejected', stLabel[r.status])}</div>
        ${r.status !== 'pending' ? `<div class="small">${r.status === 'confirmed' ? `Added as item <b>${esc(r.sku)}</b> × ${int(r.qty)}` : 'Declined'}${r.reply ? ' — ' + esc(r.reply) : ''}${r.resolved_by_name ? ` · by ${esc(r.resolved_by_name)}` : ''}</div>` : `
        <div class="form-grid">
          <label class="field">Product code (item number) *<input data-f="sku" list="dl-items" placeholder="New code, or pick an existing item"></label>
          <label class="field">Correct product name<input data-f="name" value="${esc(r.description)}"></label>
          <label class="field">Units per case<input data-f="pack" value="${esc((r.pack || '').replace(/[^0-9]/g, ''))}"></label>
          <label class="field">Unit of measure<input data-f="uom" placeholder="e.g. CASE OF 12 x 470g"></label>
          <label class="field">Cases for this customer *<input data-f="qty" type="number" min="0" step="1" value="${r.qty}"></label>
          <label class="field">Price per case${OWNER ? '' : ' (owner sets this)'}<input data-f="price" type="number" step="0.01" min="0" ${OWNER ? '' : 'disabled'}></label>
          <label class="field">Category<input data-f="category" list="dl-cat"></label>
          <label class="field">Country of origin<input data-f="country" list="dl-ctry"></label>
          <label class="field full">Note to the customer (optional when confirming, required when declining)<input data-f="reply"></label>
        </div>
        <div class="small muted" data-match></div>
        <div class="row"><button class="primary small" data-act="confirm">Confirm and add to order</button><button class="danger small" data-act="decline">Decline</button></div>`}
      </div>`).join('') || '<p class="muted">No requests for this round yet.</p>'}
    </div><div class="dlg-foot"><button class="primary" data-close>Done</button></div>`, { wide: true });
  d.addEventListener('input', (e) => {
    if (!e.target.matches('[data-f=sku]')) return;
    const card = e.target.closest('.req'); const it = items.find((i) => i.sku === e.target.value.trim());
    $('[data-match]', card).innerHTML = it ? `Matches <b>${esc(it.name)}</b> already on the list (${money(it.price)} a case). Confirming adds the cases to the customer's order; name, case size and price stay as they are.` : '';
  });
  d.addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-act]'); if (!b) return;
    const card = b.closest('.req'); const v = Object.fromEntries($$('[data-f]', card).map((i) => [i.dataset.f, i.value]));
    try {
      if (b.dataset.act === 'decline') {
        if (!v.reply.trim()) return toast('Add a note telling the customer why', true);
        await api(`/api/admin/requests/${card.dataset.id}/decline`, { method: 'POST', body: { reply: v.reply } });
        toast('Declined');
      } else {
        const r = await api(`/api/admin/requests/${card.dataset.id}/confirm`, { method: 'POST', body: v });
        toast(r.added ? `Added ${r.sku} to the list and the order${r.needs_price ? ' — set its price' : ''}` : `Added ${r.sku} to the order`);
      }
      d.close(); requestsDialog(); showConsolidation();
    } catch (err) { fail(err); }
  });
}

// add a single product to a round
function addItemDialog(roundId) {
  const d = dialog(`<div class="dlg-head"><h2>Add item to the list</h2></div><div class="dlg-body form-grid">
    <label class="field">Item number *<input name="sku"></label><label class="field">Item name *<input name="name"></label>
    <label class="field">Units per case<input name="pack" inputmode="numeric" placeholder="e.g. 12"></label><label class="field">Unit of measure<input name="uom" placeholder="e.g. CASE OF 12 x 450g"></label>
    <label class="field">Price per case<input name="price" type="number" step="0.01" min="0"></label>
    <label class="field">Category<input name="category" placeholder="e.g. Sauces & condiments"></label><label class="field">Country of origin<input name="country" placeholder="e.g. South Africa"></label>
    <label class="field">Note for customers (optional)<input name="note" placeholder="e.g. May not be in final loading"></label></div>
    <div class="dlg-foot"><button data-close>Cancel</button><button class="primary" data-ok>Add item</button></div>`);
  $('[data-ok]', d).onclick = async () => {
    const body = Object.fromEntries(['sku', 'name', 'pack', 'uom', 'price', 'note', 'category', 'country'].map((n) => [n, $(`[name=${n}]`, d).value]));
    try { await api(`/api/admin/rounds/${roundId}/items`, { method: 'POST', body }); d.close(); toast(`Added ${body.name}`); showRounds(); } catch (e) { fail(e); }
  };
}

function credentialsDialog(w, username, password) {
  const msg = `Hi ${w.contact_name || w.business_name},\n\nYour pre-order portal login for ${COMPANY.name}:\n\nWebsite: ${location.origin}/login\nUsername: ${username}\nPassword: ${password}\n\nWhen you first sign in, your phone or browser will ask to share your location (please allow it). You'll then confirm your business details, tell us about any other businesses you're involved in and sign our portal terms. Once we've approved your account you can fill in your order online, sign your purchase order, and see your final order, best-before dates and invoice there. Please change your password after you first sign in.`;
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
      <div class="card"><h2>Portal access terms</h2>
        <p class="small muted">Every customer signs these (typed name) before they can use the portal. If you change them, customers are asked to sign again at their next visit. <code>{company}</code> is filled in automatically. Have these reviewed by your lawyer before use.</p>
        <textarea name="portal_terms" rows="16" style="font-size:.88rem">${esc(s.portal_terms)}</textarea>
      </div>
      <div class="card"><h2>Competitors &amp; sign-in area</h2><div class="form-grid">
        <label class="field full">Competitor businesses (one per line: name or website)
          <textarea name="competitors" rows="5" placeholder="e.g. Example Imports LLC&#10;exampleimports.com">${esc(s.competitors)}</textarea>
          <span class="small muted">A customer whose business or affiliated businesses match one of these, or another customer, is flagged when you review them.</span></label>
        ${f('default_location_radius', 'Default sign-in distance from the customer\'s ZIP (miles)', 'number')}
      </div></div>
      <div class="card"><h2>EDI</h2>
        <p class="small muted">Customers can send X12 850 purchase orders (004010) and download 855 acknowledgments, 856 ship notices and 810 invoices. Files are exchanged through the portal, so no EDI provider is needed. Give customers your EDI ID so their system addresses files to you.</p>
        <div class="form-grid">
          ${f('edi_id', 'Your EDI ID (ISA sender/receiver, up to 15 characters)')}${f('edi_qualifier', 'ID qualifier (ZZ = mutually defined, 01 = DUNS, 12 = phone)')}
          <label class="field">Mode<select name="edi_test"><option value="0" ${s.edi_test !== '1' ? 'selected' : ''}>Production (P)</option><option value="1" ${s.edi_test === '1' ? 'selected' : ''}>Test (T)</option></select></label>
          ${f('next_edi_control', 'Next interchange control number', 'number')}
        </div></div>
      <div class="card"><h2>QuickBooks Online</h2><div class="form-grid">
        <label class="field">Product/Service name on QuickBooks invoices<select name="qb_item_name">
          <option value="name" ${s.qb_item_name !== 'sku' && s.qb_item_name !== 'sku_name' ? 'selected' : ''}>Item name (e.g. All Gold Apricot Smooth 450g)</option>
          <option value="sku" ${s.qb_item_name === 'sku' ? 'selected' : ''}>Item number (e.g. 113675)</option>
          <option value="sku_name" ${s.qb_item_name === 'sku_name' ? 'selected' : ''}>Number and name (e.g. 113675 All Gold Apricot…)</option></select>
          <span class="small muted">Match how products are named in your QuickBooks, so imports don't create duplicates.</span></label>
        ${f('qb_shipping_item', 'QuickBooks product/service for shipping')}
      </div></div>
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
