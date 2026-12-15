// Packing: pick list per confirmed order, confirm each line (timestamped), extras, pallet photos, finish.
const view = $('#view');
let ME = null;
let LAST_PALLET = '1';
const fmtTime = (d) => { if (!d) return ''; const x = new Date(d); return isNaN(x) ? d : x.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' }); };
const PACK_STATUS = { not_started: ['open', 'Not started'], in_progress: ['pending', 'In progress'], packed: ['approved', 'Packed'] };
const SOURCES = { 'warehouse stock': 'Warehouse stock', supplier: 'Supplier', substitute: 'Substitute for a short item', other: 'Other (say where in the note)' };

(async function init() {
  let me; try { me = await loadMe(); } catch { return; }
  if (me.location_required) { location.href = '/login'; return; }
  ME = me.user;
  if (!['admin', 'staff', 'warehouse'].includes(ME.role)) { location.href = '/portal'; return; }
  $('#brand').textContent = (COMPANY.name ? COMPANY.name + ' · ' : '') + 'Packing';
  $('#who').textContent = ME.contact_name || ME.username;
  if (ME.role !== 'warehouse') $('#to-admin').classList.remove('hidden');
  window.addEventListener('hashchange', route);
  route();
})();

function route() {
  const [name, id] = location.hash.slice(1).split('/');
  window.scrollTo(0, 0);
  (name === 'order' && id ? showPack(id) : showList(name === 'packed')).catch(fail);
}

// ---------------- list of orders to pack ----------------
async function showList(packed) {
  const list = await api('/api/pack/orders');
  const todo = list.filter((o) => o.packing_status !== 'packed');
  const done = list.filter((o) => o.packing_status === 'packed');
  const show = packed ? done : todo;
  view.innerHTML = `
    <h1>Orders to pack</h1>
    <div class="row" style="margin-bottom:1rem"><a class="btn small ${packed ? '' : 'primary'}" href="#">To pack (${todo.length})</a><a class="btn small ${packed ? 'primary' : ''}" href="#packed">Packed, last 30 days (${done.length})</a></div>
    ${show.length ? `<div class="stack">${show.map((o) => {
      const [cls, txt] = PACK_STATUS[o.packing_status] || ['open', o.packing_status];
      return `<a class="card pack-card" href="#order/${o.id}">
        <div class="row"><b style="flex:1">${esc(o.business_name)}</b>${badge(cls, txt)}</div>
        <div class="small muted">${esc(o.po_number || 'Order ' + o.id)} · ${esc(o.round_name)}${o.delivery_date ? ' · deliver ' + fmtDate(o.delivery_date) : ''}</div>
        <div class="small">${int(o.lines)} lines · ${int(o.cases)} cases${o.packing_status === 'packed' ? ` · ${int(o.pallet_count)} pallet${o.pallet_count === 1 ? '' : 's'} · packed ${fmtTime(o.packed_at)}` : ` · picked ${int(o.picked)}/${int(o.lines)} · packed ${int(o.confirmed)}/${int(o.lines)}`}</div>
        ${o.packing_status !== 'packed' && o.lines ? `<div class="bar two"><span class="pick" style="width:${Math.round((o.picked / o.lines) * 100)}%"></span></div><div class="bar"><span style="width:${Math.round((o.confirmed / o.lines) * 100)}%"></span></div>` : ''}
      </a>`; }).join('')}</div>` : `<p class="muted">${packed ? 'Nothing packed in the last 30 days.' : 'No confirmed orders waiting to be packed.'}</p>`}`;
}

// ---------------- one order ----------------
async function showPack(id) {
  const d = await api(`/api/pack/orders/${id}`);
  const o = d.order, c = d.customer, p = d.progress;
  const locked = o.packing_status === 'packed';
  const [cls, txt] = PACK_STATUS[o.packing_status] || ['open', o.packing_status];
  view.innerHTML = `
    <div class="no-print"><a href="#" class="small">← All orders</a></div>
    <div class="row" style="margin:.4rem 0"><h1 style="margin:0;flex:1">${esc(c.name)}</h1>${badge(cls, txt)}</div>
    <div class="small muted">${esc(o.po_number || 'Order ' + o.id)}${o.customer_ref ? ' · their PO ' + esc(o.customer_ref) : ''} · ${esc(o.round_name)}${o.delivery_date ? ' · deliver ' + fmtDate(o.delivery_date) : ''}</div>
    ${c.address ? `<div class="small" style="white-space:pre-wrap;margin-top:.2rem">${esc(c.address)}${c.phone ? ' · ' + esc(c.phone) : ''}</div>` : ''}
    <div class="card pack-progress" style="margin:1rem 0">
      <div class="row"><b style="flex:1">1. Picked: ${int(p.picked)} of ${int(p.lines)} lines</b><span class="small">${int(p.picked_cases)} of ${int(p.cases)} cases</span></div>
      <div class="bar two"><span class="pick" style="width:${p.lines ? Math.round((p.picked / p.lines) * 100) : 0}%"></span></div>
      ${p.picked_at ? `<div class="small muted">All picked by ${fmtTime(p.picked_at)}</div>` : ''}
      <div class="row" style="margin-top:.5rem"><b style="flex:1">2. Packed: ${int(p.confirmed)} of ${int(p.lines)} lines</b><span class="small">${int(p.packed_cases)} of ${int(p.cases)} cases</span></div>
      <div class="bar"><span style="width:${p.lines ? Math.round((p.confirmed / p.lines) * 100) : 0}%"></span></div>
      ${p.differences ? `<div class="small" style="color:var(--bad);margin-top:.3rem">${p.differences} line${p.differences > 1 ? 's' : ''} picked or packed differently from the order</div>` : ''}
      <div class="row no-print" style="margin-top:.5rem"><button class="small" onclick="window.print()">Print pick list</button>
        ${locked ? '' : '<label class="row small"><input type="checkbox" id="hide-done"> Hide packed lines</label>'}</div>
    </div>
    ${locked ? `<div class="notice good" style="margin-bottom:1rem"><b>Packed</b> by ${esc(o.packed_by_name || '')} at ${fmtTime(o.packed_at)} · ${int(o.pallet_count)} pallet${o.pallet_count === 1 ? '' : 's'}${o.pack_note ? `<div>${esc(o.pack_note)}</div>` : ''}
      ${ME.role !== 'warehouse' ? '<div style="margin-top:.4rem"><button class="small" id="reopen">Reopen packing</button></div>' : ''}</div>` : ''}

    <h2>Pick list</h2>
    <div class="stack" id="lines">${d.lines.map((l) => lineHtml(l, locked)).join('') || '<p class="muted">Nothing to pick on this order.</p>'}</div>
    ${d.not_shipping.length ? `<p class="small muted">Not in this shipment (confirmed 0): ${d.not_shipping.map((x) => esc(x.name)).join(', ')}</p>` : ''}

    <h2 style="margin-top:1.5rem">Extra items</h2>
    <p class="small muted" style="margin-top:0">Anything packed that isn't on the pick list, e.g. from warehouse stock or a substitute. Say where it came from.</p>
    <div class="stack" id="extras">${d.extras.map((e) => `<div class="card pack-line done"><div class="row"><b style="flex:1">${esc(e.description)}${e.sku ? ` <span class="small muted">${esc(e.sku)}</span>` : ''}</b><b>${int(e.qty)} cs</b></div>
      <div class="small">From ${esc(SOURCES[e.source] || e.source)}${e.note ? ' · ' + esc(e.note) : ''}${e.pallet ? ' · pallet ' + esc(e.pallet) : ''}</div>
      <div class="small muted">${fmtTime(e.at)} · ${esc(e.by_name || '')}</div>
      ${locked ? '' : `<div class="no-print"><button class="small danger" data-rmextra="${e.id}">Remove</button></div>`}</div>`).join('')}</div>
    ${locked ? '' : `<form id="extra-form" class="card form-grid no-print" autocomplete="off" style="margin-top:.5rem">
      <label class="field full">Item (name, or leave blank and enter the item number)<input name="description" placeholder="e.g. Mrs Balls Chutney 470g"></label>
      <label class="field">Item number (optional)<input name="sku" inputmode="numeric"></label>
      <label class="field">Cases<input name="qty" type="number" min="1" inputmode="numeric"></label>
      <label class="field">Came from<select name="source">${Object.entries(SOURCES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
      <label class="field">Pallet<input name="pallet" value="${esc(LAST_PALLET)}" inputmode="numeric"></label>
      <label class="field full">Note<input name="note" placeholder="e.g. replacing 2 short cases of item 113675"></label>
      <div class="full"><button class="primary small">Add extra item</button></div></form>`}

    <h2 style="margin-top:1.5rem">Pallet photos</h2>
    <p class="small muted" style="margin-top:0">Photograph every pallet, wrapped and labelled, before it leaves. At least one photo is needed to finish.</p>
    <div class="photo-grid" id="photos">${d.photos.map((ph) => `<figure><a href="/api/pack/photos/${ph.id}" target="_blank" rel="noopener"><img src="/api/pack/photos/${ph.id}" alt="Pallet photo" loading="lazy"></a>
      <figcaption class="small">${ph.caption ? esc(ph.caption) + '<br>' : ''}${fmtTime(ph.at)}<br>${esc(ph.by_name || '')}${locked ? '' : ` <button class="small link-btn" data-rmphoto="${ph.id}" style="color:var(--bad)">Remove</button>`}</figcaption></figure>`).join('') || '<p class="small muted">No photos yet.</p>'}</div>
    ${locked ? '' : `<div class="row no-print" style="margin-top:.5rem"><input id="ph-cap" placeholder="Caption, e.g. Pallet 1 of 2" style="flex:1;min-width:160px"><button class="primary" id="add-photo">Take or add photo</button></div>`}

    ${locked ? '' : `<div class="card stack no-print" style="margin-top:1.5rem">
      <h2 style="margin:0">Finish</h2>
      <div class="form-grid"><label class="field">Number of pallets *<input id="pallets" type="number" min="1" max="99" inputmode="numeric" value="${esc(String(Math.max(1, ...d.lines.map((l) => parseInt(l.pallet, 10) || 1), ...d.extras.map((e) => parseInt(e.pallet, 10) || 1))))}"></label>
        <label class="field full">Note (optional)<input id="pack-note" placeholder="e.g. Pallet 2 is mixed; fragile items on top"></label></div>
      <div id="finish-msg"></div>
      <button class="primary" id="finish" style="justify-content:center">Mark as packed</button></div>`}

    <details style="margin-top:1.5rem"><summary class="small">Timeline (${d.events.length} entries, to the second)</summary>
      <ul class="small timeline">${d.events.map((e) => `<li><b>${fmtTime(e.at)}</b> · ${esc(e.by_name || '')} · ${esc(EVENT_TEXT[e.kind] || e.kind)}${e.sku ? ' ' + esc(e.sku) : ''}${e.qty != null ? ' · ' + int(e.qty) : ''}${e.detail ? ' · ' + esc(e.detail) : ''}</li>`).join('')}</ul></details>`;

  // line actions
  $('#lines').addEventListener('click', async (e) => {
    const card = e.target.closest('.pack-line'); if (!card) return;
    const sku = card.dataset.sku;
    const url = `/api/pack/orders/${id}/lines/${encodeURIComponent(sku)}`;
    const reload = async () => { const y = window.scrollY; await showPack(id); window.scrollTo(0, y); };
    const undo = e.target.closest('[data-undo]');
    if (undo) {
      const what = undo.dataset.undo;
      if (!confirm(`Undo the ${what} confirmation? The timeline keeps a record.`)) return;
      try { await api(what === 'picked' ? url + '/pick' : url, { method: 'POST', body: { undo: true } }); reload(); } catch (err) { fail(err); }
      return;
    }
    const step = e.target.closest('[data-step-confirm]'); if (!step) return;
    const isPick = step.dataset.stepConfirm === 'pick';
    const qty = $(`[name=${isPick ? 'picked' : 'packed'}]`, card).value, note = $('[name=note]', card)?.value || '';
    const expect = isPick ? card.dataset.final : card.dataset.picked;
    if (qty !== expect && !note.trim()) { $('.diff-note', card).classList.remove('hidden'); $('[name=note]', card).focus(); return toast(`${isPick ? 'Picked differs from the order' : 'Packed differs from what was picked'}: add a note saying why`, true); }
    try {
      const pallet = isPick ? undefined : $('[name=pallet]', card).value;
      const r = await api(isPick ? url + '/pick' : url, { method: 'POST', body: isPick ? { picked_qty: qty, note } : { packed_qty: qty, pallet, note } });
      if (!isPick) LAST_PALLET = pallet || LAST_PALLET;
      toast(`${isPick ? 'Picked' : 'Packed'} at ${fmtTime(r.at)}`);
      reload();
    } catch (err) { fail(err); }
  });
  $('#lines').addEventListener('input', (e) => {
    const card = e.target.closest('.pack-line'); if (!card || !['picked', 'packed'].includes(e.target.name)) return;
    const expect = e.target.name === 'picked' ? card.dataset.final : card.dataset.picked;
    $('.diff-note', card)?.classList.toggle('hidden', e.target.value === expect);
  });
  $('#hide-done')?.addEventListener('change', (e) => { $$('#lines .pack-line.done').forEach((x) => x.classList.toggle('hidden', e.target.checked)); });
  $('#reopen')?.addEventListener('click', async () => {
    const reason = prompt('Why reopen? (kept in the timeline)', ''); if (reason === null) return;
    try { await api(`/api/pack/orders/${id}/reopen`, { method: 'POST', body: { reason } }); showPack(id); } catch (err) { fail(err); }
  });
  // extras
  $('#extra-form')?.addEventListener('submit', async (e) => {
    e.preventDefault(); const f = e.target;
    try {
      await api(`/api/pack/orders/${id}/extras`, { method: 'POST', body: { description: f.description.value, sku: f.sku.value, qty: f.qty.value, source: f.source.value, note: f.note.value, pallet: f.pallet.value } });
      LAST_PALLET = f.pallet.value || LAST_PALLET; toast('Extra item added'); showPack(id);
    } catch (err) { fail(err); }
  });
  $('#extras').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-rmextra]'); if (!b || !confirm('Remove this extra item?')) return;
    try { await api('/api/pack/extras/' + b.dataset.rmextra, { method: 'DELETE' }); showPack(id); } catch (err) { fail(err); }
  });
  // photos
  $('#add-photo')?.addEventListener('click', async () => {
    const files = await pickPhotos(); if (!files.length) return;
    const btn = $('#add-photo'); btn.disabled = true;
    try {
      for (let i = 0; i < files.length; i++) {
        btn.textContent = `Uploading ${i + 1} of ${files.length}…`;
        const blob = await shrinkPhoto(files[i]);
        await api(`/api/pack/orders/${id}/photos?caption=${encodeURIComponent($('#ph-cap').value)}`, { method: 'POST', body: blob });
      }
      toast(files.length > 1 ? `${files.length} photos added` : 'Photo added'); showPack(id);
    } catch (err) { fail(err); btn.disabled = false; btn.textContent = 'Take or add photo'; }
  });
  $('#photos').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-rmphoto]'); if (!b) return;
    e.preventDefault(); if (!confirm('Remove this photo?')) return;
    try { await api('/api/pack/photos/' + b.dataset.rmphoto, { method: 'DELETE' }); showPack(id); } catch (err) { fail(err); }
  });
  // finish
  $('#finish')?.addEventListener('click', async () => {
    $('#finish-msg').innerHTML = '';
    try {
      await api(`/api/pack/orders/${id}/complete`, { method: 'POST', body: { pallets: $('#pallets').value, note: $('#pack-note').value } });
      toast('Marked as packed'); showPack(id);
    } catch (err) { $('#finish-msg').innerHTML = `<div class="notice bad">${esc(err.message)}</div>`; }
  });
}
const EVENT_TEXT = { started: 'Started', line_picked: 'Picked', pick_undone: 'Undid picked for', line_packed: 'Packed', line_confirmed: 'Packed', line_undone: 'Undid confirmation of', extra_added: 'Added extra', extra_removed: 'Removed extra', photo_added: 'Added photo', photo_removed: 'Removed photo', packed: 'Marked as packed, pallets', reopened: 'Reopened' };

function lineHtml(l, locked) {
  const picked = l.picked_qty != null, packed = l.packed_qty != null;
  const pickDiff = picked && l.picked_qty !== l.final_qty;
  const packDiff = packed && l.packed_qty !== l.picked_qty;
  const stamp = (ok, label, qty, at, by, extra, note) => `<div class="small stage-done">${ok ? '<b style="color:var(--good)">' : '<b style="color:var(--bad)">'}✓ ${label} ${int(qty)}</b>${extra || ''} · ${fmtTime(at)} · ${esc(by || '')}${note ? `<div>${esc(note)}</div>` : ''}</div>`;
  let body = '';
  if (picked) body += stamp(!pickDiff, 'Picked', l.picked_qty, l.picked_at, l.picked_by_name, '', l.pick_note);
  if (packed) body += stamp(!packDiff && !pickDiff, 'Packed', l.packed_qty, l.packed_at, l.packed_by_name, l.pallet ? ' · pallet ' + esc(l.pallet) : '', l.pack_note);
  if (!locked) {
    if (!picked) body += `<div class="pack-inputs two no-print"><label class="field">Picked<input name="picked" type="number" min="0" inputmode="numeric" value="${l.final_qty}"></label>
      <button class="primary" data-step-confirm="pick">Picked ✓</button></div>
      <label class="field diff-note hidden no-print">Why is it different? *<input name="note" placeholder="e.g. only 3 on the shelf"></label>`;
    else if (!packed) body += `<div class="pack-inputs no-print"><label class="field">Packed<input name="packed" type="number" min="0" inputmode="numeric" value="${l.picked_qty}"></label>
      <label class="field">Pallet<input name="pallet" inputmode="numeric" value="${esc(LAST_PALLET)}"></label>
      <button class="primary accent-btn" data-step-confirm="pack">Packed ✓</button></div>
      <label class="field diff-note hidden no-print">Why is it different? *<input name="note" placeholder="e.g. 1 case damaged while wrapping"></label>
      <div class="no-print"><button class="small link-btn" data-undo="picked" style="text-decoration:underline">Undo picked</button></div>`;
    else body += `<div class="no-print"><button class="small link-btn" data-undo="packed" style="text-decoration:underline">Undo packed</button></div>`;
  }
  const stage = packed ? 'Packed' : picked ? 'Picked · now pack' : 'To pick';
  return `<div class="card pack-line ${packed ? 'done' : picked ? 'picked' : ''} ${pickDiff || packDiff ? 'diff' : ''}" data-sku="${esc(l.sku)}" data-final="${l.final_qty}" data-picked="${l.picked_qty ?? ''}">
    <div class="row" style="align-items:flex-start"><div style="flex:1"><b>${esc(l.name)}</b><div class="small muted">${esc(l.sku)}${l.uom ? ' · ' + esc(l.uom) : ''}${l.bb_date ? ' · BB ' + fmtDate(l.bb_date) : ''}</div>
      <div class="small stage-tag">${stage}</div></div>
      <div class="pick-qty"><span class="small muted">Order</span><b>${int(l.final_qty)}</b><span class="small muted">cases</span></div></div>
    ${body}
    <div class="print-only small">Picked: ______ &nbsp; Packed: ______ &nbsp; Pallet: ____ &nbsp; Initials: ____</div>
  </div>`;
}

function pickPhotos() {
  return new Promise((resolve) => {
    const i = document.createElement('input'); i.type = 'file'; i.accept = 'image/*'; i.multiple = true; i.setAttribute('capture', 'environment');
    i.onchange = () => resolve([...i.files]); i.click();
  });
}
// Phone photos are large; resize to 1600px JPEG before upload to keep the disk small and uploads quick.
async function shrinkPhoto(file) {
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const s = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return await new Promise((r) => c.toBlob((b) => r(b || file), 'image/jpeg', 0.82));
  } catch { return file; }
}
