// ANSI X12 004010 EDI: read 850 purchase orders, write 855 acknowledgments, 856 ship notices and 810 invoices.
// Files are exchanged through the portal (upload / download), so no VAN or AS2 account is needed.

const VERSION = '00401';
const GS_VERSION = '004010';

// ---------- reading ----------
// Works out the separators from the fixed-width ISA header, then splits the file into segments.
function tokenize(raw) {
  const text = String(raw || '').replace(/^﻿/, '');
  const start = text.indexOf('ISA');
  if (start < 0) throw new Error('This is not an X12 EDI file (no ISA header found).');
  const t = text.slice(start);
  if (t.length < 106) throw new Error('The ISA header is incomplete.');
  const el = t[3];
  const sub = t[104];
  let seg = t[105];
  if (/[\r\n]/.test(seg)) seg = '\n';
  const segs = t.split(seg).map((s) => s.replace(/^[\r\n]+|[\r\n]+$/g, '')).filter((s) => s.trim());
  return { el, sub, segs: segs.map((s) => s.split(el)) };
}

const ID_PREFERENCE = ['VN', 'VP', 'SK', 'BP', 'IN', 'PI', 'MG', 'VA', 'CB'];
const CASE_UOMS = ['CA', 'CS', 'BX', 'CT', 'PK'];
const ymd = (d) => (d && /^\d{8}$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : d && /^\d{6}$/.test(d) ? `20${d.slice(0, 2)}-${d.slice(2, 4)}-${d.slice(4, 6)}` : null);

function parse850(raw) {
  const { segs } = tokenize(raw);
  const isa = segs.find((s) => s[0] === 'ISA');
  const out = {
    sender_qual: (isa[5] || '').trim(), sender_id: (isa[6] || '').trim(),
    receiver_qual: (isa[7] || '').trim(), receiver_id: (isa[8] || '').trim(),
    interchange_control: (isa[13] || '').trim(), test: (isa[15] || '').trim() === 'T',
    orders: [],
  };
  let po = null, inN1 = null;
  for (const s of segs) {
    const [tag] = s;
    if (tag === 'ST') {
      if (s[1] !== '850') throw new Error(`This file holds a ${s[1]} transaction, not an 850 purchase order.`);
      po = { po_number: null, po_date: null, purpose: null, ship_to: null, bill_to: null, requested_delivery: null, notes: [], lines: [], declared_lines: null };
      out.orders.push(po); inN1 = null;
    } else if (!po) continue;
    else if (tag === 'BEG') { po.purpose = s[1]; po.po_number = (s[3] || '').trim(); po.po_date = ymd(s[5]); }
    else if (tag === 'DTM' && ['002', '010', '037', '074'].includes(s[1])) po.requested_delivery = po.requested_delivery || ymd(s[2]);
    else if (tag === 'N1') { inN1 = s[1]; if (s[1] === 'ST') po.ship_to = { name: s[2] || '', id: s[4] || '' }; if (s[1] === 'BT' || s[1] === 'BY') po.bill_to = { name: s[2] || '', id: s[4] || '' }; }
    else if (tag === 'N3' && inN1 === 'ST' && po.ship_to) po.ship_to.address = [s[1], s[2]].filter(Boolean).join(', ');
    else if (tag === 'N4' && inN1 === 'ST' && po.ship_to) po.ship_to.city = [s[1], s[2], s[3]].filter(Boolean).join(' ');
    else if (tag === 'MSG' || tag === 'NTE') po.notes.push((tag === 'NTE' ? s[2] : s[1]) || '');
    else if (tag === 'PO1') {
      const ids = [];
      for (let i = 6; i + 1 < s.length; i += 2) if (s[i] && s[i + 1]) ids.push({ q: s[i].trim(), id: s[i + 1].trim() });
      ids.sort((a, b) => (ID_PREFERENCE.indexOf(a.q) + 1 || 99) - (ID_PREFERENCE.indexOf(b.q) + 1 || 99));
      po.lines.push({ line: (s[1] || '').trim(), qty: Number(s[2]) || 0, uom: (s[3] || '').trim().toUpperCase(), price: s[4] === '' || s[4] == null ? null : Number(s[4]), ids, description: null });
    } else if (tag === 'PID' && po.lines.length) po.lines[po.lines.length - 1].description = s[5] || po.lines[po.lines.length - 1].description;
    else if (tag === 'CTT') po.declared_lines = Number(s[1]) || null;
  }
  if (!out.orders.length) throw new Error('No 850 purchase order found in the file.');
  for (const o of out.orders) {
    if (!o.po_number) throw new Error('The 850 has no PO number (BEG segment).');
    if (!o.lines.length) throw new Error(`PO ${o.po_number} has no item lines (PO1 segments).`);
  }
  return out;
}

// Match 850 lines to the round's products. Quantities in eaches are converted to cases.
function matchLines(po, items) {
  const bySku = new Map(items.map((i) => [String(i.sku).replace(/\.0+$/, '').trim(), i]));
  const lines = {}; const unmatched = []; const warnings = [];
  for (const l of po.lines) {
    let item = null;
    for (const c of l.ids) { const k = c.id.replace(/^0+(?=\d)/, ''); item = bySku.get(c.id) || bySku.get(k); if (item) break; }
    if (!item) { unmatched.push({ line: l.line, ids: l.ids.map((c) => `${c.q} ${c.id}`).join(', '), qty: l.qty, uom: l.uom, description: l.description }); continue; }
    const pack = parseInt(item.pack, 10) || 1;
    let cases = l.qty;
    if (l.uom && !CASE_UOMS.includes(l.uom) && pack > 1) {
      cases = Math.ceil(l.qty / pack);
      if (l.qty % pack) warnings.push(`Line ${l.line} (${item.name}): ${l.qty} ${l.uom} rounded up to ${cases} cases of ${pack}`);
      else warnings.push(`Line ${l.line} (${item.name}): ${l.qty} ${l.uom} = ${cases} cases`);
    }
    cases = Math.max(0, Math.round(cases));
    if (l.price != null && item.price && Math.abs(l.price - item.price) > 0.005 && CASE_UOMS.concat(['']).includes(l.uom)) {
      warnings.push(`Line ${l.line} (${item.name}): your price ${l.price.toFixed(2)} differs from ours ${Number(item.price).toFixed(2)}. Our price applies.`);
    }
    lines[item.sku] = (lines[item.sku] || 0) + cases;
  }
  if (po.declared_lines && po.declared_lines !== po.lines.length) warnings.push(`CTT says ${po.declared_lines} lines but the file has ${po.lines.length}.`);
  return { lines, unmatched, warnings };
}

// ---------- writing ----------
const clean = (v, max = 60) => String(v ?? '').replace(/[*~>^\r\n|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const pad = (v, n) => clean(v, n).padEnd(n, ' ');
const d8 = (iso) => String(iso || '').slice(0, 10).replace(/-/g, '');
const amt = (n) => (Math.round((Number(n) || 0) * 100) / 100).toFixed(2).replace(/\.00$/, '');
const cents = (n) => String(Math.round((Number(n) || 0) * 100));

function envelope(type, functional, body, ids) {
  const now = new Date();
  const ctl = String(ids.control).padStart(9, '0');
  const yymmdd = now.toISOString().slice(2, 10).replace(/-/g, '');
  const ccyymmdd = now.toISOString().slice(0, 10).replace(/-/g, '');
  const hhmm = now.toISOString().slice(11, 16).replace(':', '');
  const segs = [
    ['ISA', '00', ' '.repeat(10), '00', ' '.repeat(10), pad(ids.sender_qual || 'ZZ', 2), pad(ids.sender_id, 15), pad(ids.receiver_qual || 'ZZ', 2), pad(ids.receiver_id, 15),
      yymmdd, hhmm, 'U', VERSION, ctl, '0', ids.test ? 'T' : 'P', '>'],
    ['GS', functional, clean(ids.sender_id, 15), clean(ids.receiver_id, 15), ccyymmdd, hhmm, String(ids.control), 'X', GS_VERSION],
    ['ST', type, '0001'],
    ...body,
  ];
  const stCount = body.length + 2;
  segs.push(['SE', String(stCount), '0001'], ['GE', '1', String(ids.control)], ['IEA', '1', ctl]);
  return segs.map((s) => s.join('*') + '~').join('\n') + '\n';
}

// trims trailing empty elements, which X12 doesn't allow
const seg = (...els) => { const a = els.map((e) => (e == null ? '' : String(e))); while (a.length > 1 && a[a.length - 1] === '') a.pop(); return a; };
const itemIds = (l) => ['VN', clean(l.sku, 48)];
const poNumber = (doc) => clean(doc.order.customer_ref || doc.order.po_number || `ORDER${doc.order.id}`, 22);
const poDate = (doc) => d8(doc.order.signed_at || doc.order.updated_at);

function build855(doc, ids) {
  const o = doc.order;
  const final = ['confirmed', 'invoiced'].includes(o.status);
  const changed = final && doc.lines.some((l) => (l.final_qty ?? l.qty) !== l.qty);
  const body = [seg('BAK', '00', changed ? 'AC' : 'AD', poNumber(doc), poDate(doc), '', '', '', o.po_number ? clean(o.po_number, 30) : '', d8(new Date().toISOString()))];
  if (o.po_number) body.push(seg('REF', 'VN', clean(o.po_number, 30)));
  const arrival = o.delivery_date || doc.round.expected_arrival;
  if (arrival) body.push(seg('DTM', '067', d8(arrival)));
  body.push(seg('N1', 'ST', clean(doc.wholesaler.business_name), '92', clean(doc.wholesaler.account_code || doc.wholesaler.username, 20)));
  body.push(seg('N1', 'SU', clean(doc.company.name)));
  doc.lines.forEach((l, i) => {
    body.push(seg('PO1', String(i + 1), String(l.qty), 'CA', amt(l.unit_price), 'PE', ...itemIds(l)));
    body.push(seg('PID', 'F', '', '', '', clean(l.name, 80)));
    const q = final ? (l.final_qty ?? l.qty) : l.qty;
    const code = q === 0 ? 'IR' : q !== l.qty ? 'IQ' : 'IA';
    const when = l.expected_arrival || arrival;
    body.push(seg('ACK', code, String(q), 'CA', when ? '067' : '', when ? d8(when) : ''));
  });
  body.push(seg('CTT', String(doc.lines.length)));
  return envelope('855', 'PR', body, ids);
}

function build856(doc, ids) {
  const o = doc.order;
  const shipLines = doc.lines.filter((l) => (l.final_qty || 0) > 0);
  const shipDate = o.delivery_date || doc.round.expected_arrival || new Date().toISOString();
  const body = [seg('BSN', '00', clean(`${o.po_number || o.id}-ASN`, 30), d8(new Date().toISOString()), new Date().toISOString().slice(11, 16).replace(':', ''), '0001')];
  let hl = 1;
  body.push(seg('HL', String(hl), '', 'S'));
  const totalCases = shipLines.reduce((a, l) => a + l.final_qty, 0);
  body.push(seg('TD1', 'CTN', String(totalCases)));
  body.push(seg('DTM', '011', d8(shipDate)));
  body.push(seg('N1', 'SF', clean(doc.company.name)));
  body.push(seg('N1', 'ST', clean(doc.wholesaler.business_name), '92', clean(doc.wholesaler.account_code || doc.wholesaler.username, 20)));
  const orderHl = ++hl;
  body.push(seg('HL', String(orderHl), '1', 'O'));
  body.push(seg('PRF', poNumber(doc), '', '', poDate(doc)));
  for (const l of shipLines) {
    body.push(seg('HL', String(++hl), String(orderHl), 'I'));
    body.push(seg('LIN', '', ...itemIds(l)));
    body.push(seg('SN1', '', String(l.final_qty), 'CA', '', String(l.qty), 'CA'));
    body.push(seg('PID', 'F', '', '', '', clean(l.name, 80)));
    if (l.bb_date) body.push(seg('DTM', '036', d8(l.bb_date)));
  }
  body.push(seg('CTT', String(hl)));
  return envelope('856', 'SH', body, ids);
}

function build810(doc, ids) {
  const o = doc.order;
  const lines = doc.lines.filter((l) => (l.final_qty || 0) > 0);
  const body = [seg('BIG', d8(o.invoice_date), clean(o.invoice_number, 22), poDate(doc), poNumber(doc))];
  if (o.po_number) body.push(seg('REF', 'VN', clean(o.po_number, 30)));
  body.push(seg('N1', 'RE', clean(doc.company.name)));
  body.push(seg('N1', 'ST', clean(doc.wholesaler.business_name), '92', clean(doc.wholesaler.account_code || doc.wholesaler.username, 20)));
  if (o.invoice_due) body.push(seg('ITD', '01', '3', '', '', '', d8(o.invoice_due), String(Math.max(0, Math.round((new Date(o.invoice_due) - new Date(o.invoice_date)) / 864e5)))));
  if (o.delivery_date || doc.round.expected_arrival) body.push(seg('DTM', '011', d8(o.delivery_date || doc.round.expected_arrival)));
  lines.forEach((l, i) => {
    body.push(seg('IT1', String(i + 1), String(l.final_qty), 'CA', amt(l.final_price), 'PE', ...itemIds(l)));
    body.push(seg('PID', 'F', '', '', '', clean(l.name, 80)));
  });
  const t = doc.totals;
  body.push(seg('TDS', cents(t.total), cents(t.subtotal)));
  if (t.tax) body.push(seg('TXI', 'ST', amt(t.tax), t.tax_rate ? String(t.tax_rate) : ''));
  if (t.shipping) body.push(seg('SAC', 'C', 'D240', '', '', cents(t.shipping), '', '', '', '', '', '', '06', '', '', 'Shipping'));
  body.push(seg('CTT', String(lines.length)));
  return envelope('810', 'IN', body, ids);
}

// A sample 850 so a customer's EDI team can see the layout we read.
function sample850(items, ids, customer) {
  const body = [seg('BEG', '00', 'SA', 'YOURPO123', '', d8(new Date().toISOString()))];
  body.push(seg('DTM', '002', d8(new Date(Date.now() + 60 * 864e5).toISOString())));
  body.push(seg('N1', 'ST', clean(customer.business_name), '92', clean(customer.account_code || customer.username, 20)));
  items.slice(0, 3).forEach((it, i) => {
    body.push(seg('PO1', String(i + 1), String(i + 2), 'CA', amt(it.price), 'PE', 'VN', clean(it.sku, 48)));
    body.push(seg('PID', 'F', '', '', '', clean(it.name, 80)));
  });
  body.push(seg('CTT', String(Math.min(3, items.length))));
  return envelope('850', 'PO', body, ids);
}

module.exports = { parse850, matchLines, build855, build856, build810, sample850 };
