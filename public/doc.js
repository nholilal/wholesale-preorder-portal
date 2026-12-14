// Printable documents: purchase order, final order confirmation, invoice
(async function () {
  const qs = new URLSearchParams(location.search);
  const id = qs.get('order');
  let type = qs.get('type') || 'po';
  let me, d;
  try { me = (await loadMe()).user; d = await api(`/api/orders/${id}/doc`); }
  catch (e) { $('#out').innerHTML = `<div class="doc"><div class="notice bad">${esc(e.message)}</div></div>`; return; }
  const isAdmin = me.role === 'admin';
  const st = d.order.status;
  const back = isAdmin ? `/admin#orders/${d.round.id}` : '/portal';
  const has = { po: true, confirmation: ['confirmed', 'invoiced'].includes(st), invoice: st === 'invoiced' };
  if (!has[type]) type = 'po';
  const tb = $('#toolbar');
  tb.innerHTML = `<a class="btn" href="${back}">← Back</a>
    ${['po', 'confirmation', 'invoice'].filter((t) => has[t]).map((t) => `<a class="btn ${t === type ? 'primary' : ''}" href="?order=${id}&type=${t}">${{ po: 'Purchase order', confirmation: 'Final order', invoice: 'Invoice' }[t]}</a>`).join('')}
    <span class="spacer"></span>
    <button onclick="window.print()">Print / Save as PDF</button>
    <button id="xl">Download Excel</button>`;
  $('#xl').onclick = () => download(`/api/orders/${id}/export.xlsx`).catch(fail);

  const c = d.company, w = d.wholesaler, o = d.order, t = d.totals;
  const lines = (s) => esc(s || '').replace(/\n/g, '<br>');
  const companyBlock = `<div><div style="font-size:1.25rem;font-weight:800">${esc(c.name)}</div>
    <div class="small muted">${lines(c.address)}${c.phone ? '<br>' + esc(c.phone) : ''}${c.email ? '<br>' + esc(c.email) : ''}${c.tax_id ? '<br>Tax ID ' + esc(c.tax_id) : ''}</div></div>`;
  const customer = `<div><h3>${type === 'invoice' ? 'Bill to' : 'Customer'}</h3><b>${esc(w.business_name || w.username)}</b>${w.account_code ? ` <span class="muted">(${esc(w.account_code)})</span>` : ''}
    <div class="small">${w.contact_name ? esc(w.contact_name) + '<br>' : ''}${lines(w.address)}${w.phone ? '<br>' + esc(w.phone) : ''}${w.email ? '<br>' + esc(w.email) : ''}</div></div>`;
  const meta = (pairs) => `<dl class="doc-meta">${pairs.filter((p) => p[1]).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>`;
  let html = '';

  if (type === 'po') {
    document.title = `Purchase Order ${o.po_number || ''} — ${w.business_name || ''}`;
    html = `<div class="doc">
      ${!o.signed_at ? `<div class="notice bad" style="margin-bottom:1rem">Draft — this purchase order has not been signed.</div>` : ''}
      ${qs.get('signed') ? `<div class="notice good no-print" style="margin-bottom:1rem">Thank you — your purchase order is signed. ${isAdmin ? '' : 'You can come back to this page any time from your portal.'}</div>` : ''}
      <div class="doc-head">${companyBlock}<div><div class="doc-title">Purchase Order</div>
        ${meta([['PO number', esc(o.po_number || 'Draft')], ['Order round', esc(d.round.name)], ['Signed', o.signed_at ? fmtDateTime(o.signed_at) : ''], ['Your reference', esc(o.customer_ref || '')], ['Expected arrival', d.round.expected_arrival ? fmtDate(d.round.expected_arrival) : 'To be confirmed']])}</div></div>
      <div class="doc-parties"><div><h3>Supplier</h3><b>${esc(c.name)}</b></div>${customer}</div>
      <table><thead><tr><th>Item #</th><th>Description</th><th>Unit of measure</th><th class="num">Cases</th><th class="num">Units</th><th class="num">Price / case</th><th class="num">Total</th></tr></thead>
      <tbody>${d.lines.map((l) => `<tr><td>${esc(l.sku)}</td><td>${esc(l.name)}${l.flag_note ? ' <span class="badge flag">May not be in final loading</span>' : ''}</td><td>${esc(l.uom)}</td><td class="num">${int(l.qty)}</td><td class="num">${int(l.units)}</td><td class="num">${money(l.unit_price)}</td><td class="num">${money(l.line_total)}</td></tr>`).join('')}</tbody></table>
      <table class="totals"><tr><td>Total cases</td><td class="num">${int(t.cases)}</td></tr><tr><td>Total units</td><td class="num">${int(t.units)}</td></tr>
        <tr class="grand"><td>Estimated total</td><td class="num">${money(t.po_total)}</td></tr></table>
      ${(d.requests || []).length ? `<h3 style="margin-top:1rem">Requested products (not yet confirmed)</h3>
        <p class="small muted">Items you asked us to source. They are not priced or included in the totals above. When we confirm one, we add it to this order at our confirmed price and case size.</p>
        <table><thead><tr><th>Product requested</th><th>Units per case</th><th class="num">Cases</th><th>Notes</th></tr></thead>
        <tbody>${d.requests.map((r) => `<tr><td>${esc(r.description)}</td><td>${esc(r.pack || '')}</td><td class="num">${int(r.qty)}</td><td>${esc(r.note || '')}</td></tr>`).join('')}</tbody></table>` : ''}
      <p class="small muted">Estimated total excludes shipping${c.tax_rate ? ' and ' + esc(c.tax_label || 'tax') : ''}. Final prices and quantities are confirmed on your Final Order Confirmation and invoice.</p>
      ${o.wholesaler_notes ? `<p class="small"><b>Customer notes:</b> ${esc(o.wholesaler_notes)}</p>` : ''}
      <h3 style="margin-top:1.5rem">Terms and conditions</h3>
      <div class="terms" style="max-height:none">${esc(d.terms)}</div>
      ${o.signed_at ? `<div class="sig-block" style="margin-top:1.5rem">
        <div class="small muted">Signed for and on behalf of ${esc(w.business_name || '')}</div>
        ${o.signature ? `<img src="${esc(o.signature)}" alt="Signature">` : ''}
        <div><b>${esc(o.signed_name)}</b>${o.signed_title ? ', ' + esc(o.signed_title) : ''}</div>
        <div class="small muted">Signed electronically ${fmtDateTime(o.signed_at)}${isAdmin && o.signed_ip ? ' · IP ' + esc(o.signed_ip) : ''}</div></div>` : ''}
    </div>`;
  }

  if (type === 'confirmation') {
    document.title = `Final Order Confirmation — ${w.business_name || ''}`;
    const changed = d.lines.filter((l) => l.difference);
    html = `<div class="doc">
      <div class="doc-head">${companyBlock}<div><div class="doc-title">Final Order Confirmation</div>
        ${meta([['PO number', esc(o.po_number)], ['Order round', esc(d.round.name)], ['Confirmed', fmtDate(o.confirmed_at)], ['Expected delivery', o.delivery_date ? fmtDate(o.delivery_date) : 'To be confirmed']])}</div></div>
      <div class="doc-parties">${customer}<div><h3>What to expect</h3>
        <div><b>${int(t.final_cases)}</b> cases (<b>${int(t.final_units)}</b> units) of the ${int(t.cases)} cases you ordered.</div>
        <div>Goods value <b>${money(t.subtotal)}</b>${t.shipping ? ` + shipping ${money(t.shipping)}` : ''}.</div>
        ${changed.length ? `<div style="margin-top:.3rem" class="small">${changed.length} line${changed.length > 1 ? 's' : ''} changed from your PO — see the Difference column.</div>` : '<div class="small" style="margin-top:.3rem">Everything on your PO is confirmed in full.</div>'}
      </div></div>
      ${o.confirmation_notes ? `<div class="notice info" style="margin-bottom:1rem">${lines(o.confirmation_notes)}</div>` : ''}
      <table><thead><tr><th>Item #</th><th>Description</th><th class="num">Ordered</th><th class="num">Confirmed</th><th class="num">Units</th><th class="num">Difference</th><th>Reason</th><th>Best-before</th><th class="num">Price</th><th class="num">Total</th></tr></thead>
      <tbody>${d.lines.map((l) => `<tr><td>${esc(l.sku)}</td><td>${esc(l.name)}<div class="small muted">${esc(l.uom)}</div></td>
        <td class="num">${int(l.qty)}</td><td class="num"><b>${int(l.final_qty)}</b></td><td class="num">${int(l.final_units)}</td>
        <td class="num ${l.difference < 0 ? 'diff-neg' : l.difference > 0 ? 'diff-pos' : ''}">${l.difference ? (l.difference > 0 ? '+' : '') + l.difference : '—'}</td>
        <td class="small">${esc(l.reason)}</td><td>${l.final_qty ? (fmtDate(l.bb_date) || '<span class="muted small">TBC</span>') : ''}</td>
        <td class="num">${money(l.final_price)}</td><td class="num">${money(l.final_total)}</td></tr>`).join('')}</tbody></table>
      <table class="totals"><tr><td>Confirmed cases</td><td class="num">${int(t.final_cases)}</td></tr><tr><td>Goods</td><td class="num">${money(t.subtotal)}</td></tr>
        <tr><td>Shipping</td><td class="num">${t.shipping ? money(t.shipping) : 'TBC'}</td></tr>
        ${t.tax_rate ? `<tr><td>${esc(c.tax_label)} (${t.tax_rate}%)</td><td class="num">${money(t.tax)}</td></tr>` : ''}
        <tr class="grand"><td>Expected invoice total</td><td class="num">${money(t.total)}</td></tr></table>
      <p class="small muted">Best-before dates are as supplied by the manufacturer. Please check your delivery on arrival and report any shortage or damage within 48 hours.</p>
    </div>`;
  }

  if (type === 'invoice') {
    document.title = `Invoice ${o.invoice_number} — ${w.business_name || ''}`;
    const inv = d.lines.filter((l) => l.final_qty > 0);
    html = `<div class="doc">
      <div class="doc-head">${companyBlock}<div><div class="doc-title">Invoice</div>
        ${meta([['Invoice number', esc(o.invoice_number)], ['Invoice date', fmtDate(o.invoice_date)], ['Due date', fmtDate(o.invoice_due)], ['PO number', esc(o.po_number)], ['Your reference', esc(o.customer_ref || '')], ['Status', o.paid ? '<span class="badge good">Paid</span>' : '']])}</div></div>
      <div class="doc-parties">${customer}<div><h3>Order</h3>${esc(d.round.name)}<div class="small">Delivery ${o.delivery_date ? fmtDate(o.delivery_date) : 'TBC'}</div></div></div>
      <table><thead><tr><th>Item #</th><th>Description</th><th>Unit of measure</th><th>Best-before</th><th class="num">Cases</th><th class="num">Units</th><th class="num">Price / case</th><th class="num">Amount</th></tr></thead>
      <tbody>${inv.map((l) => `<tr><td>${esc(l.sku)}</td><td>${esc(l.name)}</td><td>${esc(l.uom)}</td><td>${fmtDate(l.bb_date)}</td><td class="num">${int(l.final_qty)}</td><td class="num">${int(l.final_units)}</td><td class="num">${money(l.final_price)}</td><td class="num">${money(l.final_total)}</td></tr>`).join('')}</tbody></table>
      <table class="totals"><tr><td>Subtotal</td><td class="num">${money(t.subtotal)}</td></tr><tr><td>Shipping</td><td class="num">${money(t.shipping)}</td></tr>
        ${t.tax_rate ? `<tr><td>${esc(c.tax_label)} (${t.tax_rate}%)</td><td class="num">${money(t.tax)}</td></tr>` : ''}
        <tr class="grand"><td>Total due</td><td class="num">${money(t.total)}</td></tr></table>
      ${c.payment_instructions ? `<h3 style="margin-top:1.5rem">Payment</h3><p class="small">${lines(c.payment_instructions)}</p>` : ''}
      <p class="small muted">Payment is due within ${c.payment_days} days of the invoice date.</p>
    </div>`;
  }
  $('#out').innerHTML = html;
})();
