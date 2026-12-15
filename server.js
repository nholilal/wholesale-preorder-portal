// Wholesale Pre-Order Portal — server
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const ExcelJS = require('exceljs');
const zipcodes = require('zipcodes');
const edi = require('./edi');
const { portalTermsText, portalTermsVersion, db, hashPassword, verifyPassword, randomPassword, getSettings, setSettings, nextNumber, termsText, log, seed, insertRoundItems } = require('./db');
const mail = require('./mail');

seed();

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '2mb' }));

const SESSION_DAYS = 14;
const COOKIE = 'wpp_session';
const isProd = process.env.NODE_ENV === 'production';

// ---------------- helpers ----------------
const today = () => new Date().toISOString().slice(0, 10);
const nowIso = () => new Date().toISOString();
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const intOrNull = (v) => (v === '' || v == null ? null : Math.max(0, parseInt(v, 10) || 0));
const strOrNull = (v) => (v === '' || v == null ? null : String(v).trim());
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const wrap = (fn) => (req, res, next) => { try { const r = fn(req, res, next); if (r && r.catch) r.catch(next); } catch (e) { next(e); } };

function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach((p) => { const i = p.indexOf('='); if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); });
  return out;
}
function setSessionCookie(res, token, maxAgeSec) {
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${isProd ? '; Secure' : ''}`);
}

// session loader
app.use((req, res, next) => {
  const token = parseCookies(req)[COOKIE];
  if (token) {
    const row = db.prepare('SELECT s.expires, s.location_ok, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?').get(token);
    if (row && row.expires > Date.now() && row.active) { delete row.pw_hash; req.user = row; req.token = token; req.locationPending = !row.location_ok; }
  }
  next();
});
// a customer who has typed the right password but not yet passed the location check can do nothing else
app.use('/api', (req, res, next) => {
  if (!req.locationPending || ['/me', '/login/location', '/logout'].includes(req.path)) return next();
  res.status(401).json({ error: 'Please confirm your location to continue', location_required: true });
});

// basic CSRF guard: state-changing API calls must be same-origin JSON / fetch
app.use('/api', (req, res, next) => {
  if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method)) {
    if (req.get('X-Requested-With') !== 'portal') return res.status(403).json({ error: 'Bad request origin' });
  }
  next();
});

const requireUser = (req, res, next) => (req.user ? next() : res.status(401).json({ error: 'Please sign in' }));
// owner = 'admin' role (full control). staff = their team: customers, uploads and products; owner approves.
const isOwner = (req) => req.user && req.user.role === 'admin';
const isTeam = (req) => req.user && (req.user.role === 'admin' || req.user.role === 'staff');
const requireAdmin = (req, res, next) => (isTeam(req) ? next() : res.status(403).json({ error: 'Team members only' }));
const isPacker = (req) => req.user && ['admin', 'staff', 'warehouse'].includes(req.user.role);
const requirePacker = (req, res, next) => (isPacker(req) ? next() : res.status(403).json({ error: 'Packing team only' }));
app.use('/api', (req, res, next) => {
  if (!req.user || req.user.role !== 'warehouse') return next();
  if (req.path.startsWith('/pack/') || ['/me', '/logout', '/me/password', '/password'].includes(req.path)) return next();
  res.status(403).json({ error: 'Warehouse logins can only use packing' });
});
const requireOwner = (req, res, next) => (isOwner(req) ? next() : res.status(403).json({ error: 'Only the owner can do this' }));
// wholesalers can only see and place orders once we've checked their business documents
function onboardingNeeds(u) {
  if (u.role !== 'wholesaler') return [];
  const needs = [];
  if (!u.affiliates_declared_at || !u.website || !u.business_description) needs.push('details');
  if (u.terms_version !== portalTermsVersion()) needs.push('terms');
  if (u.verification_status !== 'approved') needs.push('approval');
  return needs;
}
app.use('/api/my/rounds', (req, res, next) => {
  if (req.user && req.user.role === 'wholesaler' && onboardingNeeds(req.user).length) {
    return res.status(403).json({ error: 'Please finish setting up your account before ordering.', needs: onboardingNeeds(req.user) });
  }
  next();
});

// ---------------- auth ----------------
const attempts = new Map(); // ip -> {n, until}
app.post('/api/login', wrap((req, res) => {
  const ip = req.ip;
  const a = attempts.get(ip) || { n: 0, until: 0 };
  if (a.until > Date.now()) throw new HttpError(429, 'Too many attempts. Try again in a few minutes.');
  const { username, password } = req.body || {};
  const u = db.prepare('SELECT * FROM users WHERE username = ?').get(String(username || '').trim());
  if (!u || !u.active || !verifyPassword(password || '', u.pw_hash)) {
    a.n += 1; if (a.n >= 8) { a.until = Date.now() + 10 * 60 * 1000; a.n = 0; }
    attempts.set(ip, a);
    throw new HttpError(401, 'Username or password is incorrect');
  }
  attempts.delete(ip);
  const token = crypto.randomBytes(32).toString('hex');
  const needLoc = u.role === 'wholesaler' && u.location_check ? 1 : 0;
  db.prepare('INSERT INTO sessions (token, user_id, expires, location_ok) VALUES (?, ?, ?, ?)').run(token, u.id, Date.now() + SESSION_DAYS * 864e5, needLoc ? 0 : 1);
  db.prepare('DELETE FROM sessions WHERE expires < ?').run(Date.now());
  setSessionCookie(res, token, SESSION_DAYS * 86400);
  res.json({ role: u.role, location_required: !!needLoc });
}));

// ---------------- location check (customers, after the password) ----------------
const parseZips = (v) => [...new Set(String(v || '').split(/[\s,;]+/).map((z) => z.trim().slice(0, 5)).filter((z) => /^\d{5}$/.test(z)))];
function zipInfo(z) { const r = zipcodes.lookup(z); return r && r.latitude ? r : null; }
function milesBetween(a, b) {
  const R = 3958.8, rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
app.post('/api/login/location', wrap((req, res) => {
  if (!req.user) throw new HttpError(401, 'Please sign in');
  if (!req.locationPending) return res.json({ ok: true });
  const b = req.body || {};
  const u = req.user;
  const record = (ok, extra) => db.prepare(`INSERT INTO login_checks (user_id, ok, distance_mi, accuracy_m, lat, lng, nearest, reason, ip)
    VALUES (@user_id, @ok, @distance_mi, @accuracy_m, @lat, @lng, @nearest, @reason, @ip)`).run({ user_id: u.id, ok: ok ? 1 : 0, distance_mi: null, accuracy_m: null, lat: null, lng: null, nearest: null, reason: null, ip: req.ip, ...extra });
  const refuse = (reason, msg, extra = {}) => {
    record(false, { reason, ...extra });
    db.prepare('DELETE FROM sessions WHERE token = ?').run(req.token);
    setSessionCookie(res, '', 0);
    log(`Sign-in blocked for ${u.business_name || u.username}: ${reason}`, { user_id: u.id });
    throw new HttpError(403, msg);
  };
  if (b.error) refuse(`location not shared (${String(b.error).slice(0, 40)})`, 'We need your location to confirm it’s you. Please allow location access for this site and sign in again.');
  const lat = Number(b.lat), lng = Number(b.lng), acc = Math.max(0, Number(b.accuracy) || 0);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) refuse('no valid location received', 'We couldn’t read your location. Please try again.');
  const areas = parseZips(u.zip_codes).map((z) => ({ z, info: zipInfo(z) })).filter((a) => a.info);
  const where = { lat: Math.round(lat * 100) / 100, lng: Math.round(lng * 100) / 100, accuracy_m: Math.round(acc) };
  if (!areas.length) refuse('no approved area set for this customer', 'Your sign-in area hasn’t been set up yet. Please contact us.', where);
  let best = null;
  for (const a of areas) { const d = milesBetween({ lat, lng }, { lat: a.info.latitude, lng: a.info.longitude }); if (!best || d < best.d) best = { d, a }; }
  const radius = Math.max(1, Number(u.location_radius) || 50);
  const slack = Math.min(acc / 1609.34, 25); // allow for a fuzzy reading, up to 25 miles
  const nearest = `${best.a.z} ${best.a.info.city}, ${best.a.info.state}`;
  const extra = { ...where, distance_mi: Math.round(best.d * 10) / 10, nearest };
  if (best.d - slack > radius) refuse(`${Math.round(best.d)} miles from ${nearest} (allowed ${radius})`, 'This sign-in is outside the area we have for your business, so we can’t let you in. If you’ve moved or are travelling, please contact us.', extra);
  record(true, extra);
  db.prepare('UPDATE sessions SET location_ok = 1 WHERE token = ?').run(req.token);
  res.json({ ok: true, role: u.role });
}));

app.post('/api/logout', (req, res) => {
  if (req.token) db.prepare('DELETE FROM sessions WHERE token = ?').run(req.token);
  setSessionCookie(res, '', 0);
  res.json({ ok: true });
});

app.get('/api/me', requireUser, (req, res) => {
  const s = getSettings();
  const u = { ...req.user }; delete u.affiliates;
  res.json({ user: u, company: publicCompany(s), location_required: !!req.locationPending, needs: onboardingNeeds(req.user) });
});

app.post('/api/me/password', requireUser, wrap((req, res) => {
  const { current, next: nw } = req.body || {};
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!verifyPassword(current || '', u.pw_hash)) throw new HttpError(400, 'Current password is incorrect');
  if (!nw || String(nw).length < 8) throw new HttpError(400, 'New password must be at least 8 characters');
  db.prepare('UPDATE users SET pw_hash = ? WHERE id = ?').run(hashPassword(nw), u.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(u.id, req.token);
  res.json({ ok: true });
}));

function publicCompany(s) {
  return { name: s.company_name, address: s.company_address, email: s.company_email, phone: s.company_phone,
    tax_id: s.company_tax_id, currency: s.currency, tax_rate: Number(s.tax_rate) || 0, tax_label: s.tax_label,
    payment_days: Number(s.payment_days) || 14, payment_instructions: s.payment_instructions, notice: s.portal_notice };
}

// ---------------- shared data builders ----------------
function getRound(id) {
  const r = db.prepare('SELECT * FROM rounds WHERE id = ?').get(id);
  if (!r) throw new HttpError(404, 'Order round not found');
  return r;
}
function getOrCreateOrder(roundId, userId) {
  let o = db.prepare('SELECT * FROM orders WHERE round_id = ? AND user_id = ?').get(roundId, userId);
  if (!o) {
    const id = db.prepare('INSERT INTO orders (round_id, user_id) VALUES (?, ?)').run(roundId, userId).lastInsertRowid;
    o = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
  }
  return o;
}
function previousQtys(roundId, userId) {
  const prev = db.prepare(`SELECT o.id, r.name FROM orders o JOIN rounds r ON r.id = o.round_id
    WHERE o.user_id = ? AND o.round_id < ? AND o.status != 'draft' ORDER BY o.round_id DESC LIMIT 1`).get(userId, roundId);
  if (!prev) return { name: null, qty: {} };
  const qty = {};
  for (const l of db.prepare('SELECT sku, COALESCE(final_qty, qty) q FROM order_lines WHERE order_id = ?').all(prev.id)) qty[l.sku] = l.q;
  return { name: prev.name, qty };
}

// Everything needed to render a PO, a confirmation, or an invoice
function orderDoc(orderId) {
  const doc = orderDocBase(orderId);
  doc.requests = db.prepare("SELECT description, pack, qty, note, status, reply FROM product_requests WHERE order_id = ? AND status = 'pending' ORDER BY id").all(orderId);
  return doc;
}
function orderDocBase(orderId) {
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  if (!o) throw new HttpError(404, 'Order not found');
  const round = getRound(o.round_id);
  const w = db.prepare('SELECT id, username, business_name, contact_name, email, phone, address, account_code FROM users WHERE id = ?').get(o.user_id);
  const lines = db.prepare(`SELECT l.*, i.name, i.pack, i.uom, i.flag_note, i.price AS current_price,
      COALESCE(i.expected_arrival, ?) AS expected_arrival, i.bb_date, i.received_date, i.supplier_status, i.action, i.action_notes, i.sort
    FROM order_lines l JOIN round_items i ON i.round_id = ? AND i.sku = l.sku
    WHERE l.order_id = ? ORDER BY i.sort`).all(round.expected_arrival, o.round_id, o.id);
  const s = getSettings();
  const taxRate = Number(s.tax_rate) || 0;
  let poTotal = 0, cases = 0, units = 0, finalCases = 0, finalUnits = 0, invSub = 0;
  for (const l of lines) {
    const pack = parseInt(l.pack, 10) || 1;
    l.units = l.qty * pack;
    l.line_total = round2(l.qty * l.unit_price);
    poTotal += l.line_total; cases += l.qty; units += l.units;
    if (l.final_qty != null) {
      l.final_units = l.final_qty * pack;
      l.difference = l.final_qty - l.qty;
      const price = l.invoice_price ?? l.current_price;
      l.final_price = price;
      l.final_total = round2(l.final_qty * price);
      finalCases += l.final_qty; finalUnits += l.final_units; invSub += l.final_total;
    }
    l.reason = reasonFor(l);
  }
  const shipping = round2(o.shipping_cost);
  const tax = round2((invSub + shipping) * taxRate / 100);
  return {
    order: o, round, wholesaler: w, lines, company: publicCompany(s),
    terms: o.terms_snapshot || termsText(),
    totals: { po_total: round2(poTotal), cases, units, final_cases: finalCases, final_units: finalUnits,
      subtotal: round2(invSub), shipping, tax_rate: taxRate, tax, total: round2(invSub + shipping + tax) },
  };
}

function reasonFor(l) {
  if (l.final_qty == null) return '';
  if (l.final_qty === l.qty) return '';
  if (l.supplier_status === 'not_available') return 'Not available from supplier';
  if (l.supplier_status === 'cancelled') return 'Line cancelled';
  if (l.line_note) return l.line_note;
  if (l.final_qty < l.qty) return 'Short supplied — stock shared across wholesalers';
  return 'Extra stock allocated';
}

function canSeeOrder(req, orderId) {
  if (isTeam(req)) return true;
  const o = db.prepare('SELECT user_id FROM orders WHERE id = ?').get(orderId);
  return o && o.user_id === req.user.id;
}

// ---------------- business verification ----------------
const DOC_KINDS = { business_license: 'Business license', resale_certificate: 'Resale certificate' };
const MAX_DOC = 10 * 1024 * 1024;
function sniffMime(buf) {
  if (buf.length > 4 && buf.slice(0, 4).toString('latin1') === '%PDF') return 'application/pdf';
  if (buf.length > 8 && buf[0] === 0x89 && buf.slice(1, 4).toString('latin1') === 'PNG') return 'image/png';
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  return null;
}
function normalizeWebsite(v) {
  let t = String(v || '').trim();
  if (!t) return null;
  if (!/^https?:\/\//i.test(t)) t = 'https://' + t;
  try { const u = new URL(t); if (!u.hostname.includes('.') || !['http:', 'https:'].includes(u.protocol)) return null; return u.href.replace(/\/$/, ''); } catch { return null; }
}
function docsFor(userId) {
  return db.prepare(`SELECT d.id, d.kind, d.filename, d.mime, d.size, d.uploaded_at, d.status, d.review_note, u.contact_name AS by_name
    FROM documents d LEFT JOIN users u ON u.id = d.uploaded_by WHERE d.user_id = ? ORDER BY d.uploaded_at DESC, d.id DESC`).all(userId);
}
function profileOf(userId) {
  const u = db.prepare(`SELECT id, username, business_name, contact_name, email, phone, address, account_code, website, business_description, license_number,
    resale_cert_number, resale_cert_state, resale_cert_expiry, verification_status, verification_note, submitted_at, reviewed_at,
    zip_codes, location_radius, location_check, edi_id, edi_qualifier, affiliates, affiliates_none, affiliates_declared_at, terms_version, terms_accepted_at, terms_name, terms_ip, created_by, active
    FROM users WHERE id = ? AND role = 'wholesaler'`).get(userId);
  if (!u) throw new HttpError(404, 'Wholesaler not found');
  u.affiliates = (() => { try { return JSON.parse(u.affiliates || '[]'); } catch { return []; } })();
  u.terms_current = u.terms_version === portalTermsVersion();
  u.areas = parseZips(u.zip_codes).map((z) => { const i = zipInfo(z); return { zip: z, place: i ? `${i.city}, ${i.state}` : 'unknown ZIP' }; });
  u.created_by_name = u.created_by ? (db.prepare('SELECT contact_name, username FROM users WHERE id = ?').get(u.created_by) || {}).contact_name : null;
  const docs = docsFor(userId);
  const latest = {};
  for (const d of docs) if (d.status !== 'rejected' && !latest[d.kind]) latest[d.kind] = d;
  const checks = db.prepare('SELECT at, ok, distance_mi, accuracy_m, nearest, reason FROM login_checks WHERE user_id = ? ORDER BY id DESC LIMIT 8').all(userId);
  return { ...u, documents: latest, document_history: docs, login_checks: checks, flags: competitorFlags(u) };
}

// Warn the owner when a customer's affiliated businesses look like a competitor or another customer.
const normName = (t) => String(t || '').toLowerCase().replace(/https?:\/\/(www\.)?/, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\b(inc|llc|ltd|co|corp|company|the|and|store|stores|foods?|shop|market|trading|imports?|international|group)\b/g, ' ').replace(/\s+/g, ' ').trim();
const domainOf = (w) => { try { return new URL(/^https?:/i.test(w) ? w : 'https://' + w).hostname.replace(/^www\./, ''); } catch { return ''; } };
function namesMatch(a, b) {
  const x = normName(a), y = normName(b);
  if (x.length < 3 || y.length < 3) return false;
  return x === y || (x.length >= 5 && y.includes(x)) || (y.length >= 5 && x.includes(y));
}
function competitorFlags(u) {
  const flags = [];
  const competitors = String(getSettings().competitors || '').split('\n').map((t) => t.trim()).filter(Boolean);
  const mine = [{ name: u.business_name, website: u.website, own: true }, ...(u.affiliates || [])];
  for (const a of mine) {
    for (const c of competitors) {
      if (namesMatch(a.name, c) || (a.website && domainOf(a.website) && domainOf(a.website) === domainOf(c))) flags.push(`${a.own ? 'Business' : 'Affiliated business'} "${a.name}" matches competitor "${c}"`);
    }
  }
  const others = db.prepare("SELECT id, business_name, website, affiliates FROM users WHERE role = 'wholesaler' AND id != ?").all(u.id);
  for (const o of others) {
    let oa = []; try { oa = JSON.parse(o.affiliates || '[]'); } catch {}
    const theirs = [{ name: o.business_name, website: o.website }, ...oa];
    for (const a of mine) for (const t of theirs) {
      if (namesMatch(a.name, t.name) || (a.website && t.website && domainOf(a.website) === domainOf(t.website))) {
        flags.push(`"${a.name}" is linked to another customer, ${o.business_name}`); break;
      }
    }
  }
  return [...new Set(flags)];
}
const PROFILE_FIELDS = ['business_name', 'contact_name', 'email', 'phone', 'address', 'business_description', 'license_number', 'resale_cert_number', 'resale_cert_state', 'resale_cert_expiry'];

// What the customer sees and fills in: their details, affiliated businesses, and the portal terms.
// Documents are uploaded by our team, not by the customer.
app.get('/api/my/profile', requireUser, (req, res) => {
  const p = profileOf(req.user.id);
  for (const k of Object.keys(p.documents)) p.documents[k] = { kind: k, status: p.documents[k].status };
  delete p.document_history; delete p.login_checks; delete p.flags;
  res.json({ ...p, needs: onboardingNeeds(req.user), terms: { text: portalTermsText(), version: portalTermsVersion(), current: req.user.terms_version === portalTermsVersion() } });
});

const REL = ['owner', 'partner', 'director', 'employee', 'family', 'investor', 'other'];
function cleanAffiliates(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 20).map((a) => ({
    name: String(a.name || '').trim().slice(0, 120), website: String(a.website || '').trim().slice(0, 200),
    location: String(a.location || '').trim().slice(0, 120), relationship: REL.includes(a.relationship) ? a.relationship : 'other',
    business_type: String(a.business_type || '').trim().slice(0, 120),
  })).filter((a) => a.name);
}

app.post('/api/my/onboarding', requireUser, wrap((req, res) => {
  const u = req.user;
  if (u.role !== 'wholesaler') throw new HttpError(400, 'Only customers complete this');
  const b = req.body || {};
  const termsOnly = !!b.terms_only && u.affiliates_declared_at;
  const incomplete = !u.affiliates_declared_at || !u.website || !u.business_description;
  if (!termsOnly && (u.verification_status !== 'approved' || incomplete)) {
    const website = normalizeWebsite(b.website);
    if (!website) throw new HttpError(400, 'Please enter your website, e.g. www.yourbusiness.com');
    const desc = String(b.business_description || '').trim();
    if (desc.length < 20) throw new HttpError(400, 'Please describe your business in a sentence or two (at least 20 characters).');
    const aff = cleanAffiliates(b.affiliates);
    if (!aff.length && !b.affiliates_none) throw new HttpError(400, 'Please list your other businesses, or tick that you have none.');
    if (aff.length && b.affiliates_none) throw new HttpError(400, 'You listed other businesses but also ticked "none". Please choose one.');
    db.prepare(`UPDATE users SET website = ?, business_description = ?, contact_name = COALESCE(?, contact_name), email = COALESCE(?, email),
      phone = COALESCE(?, phone), address = COALESCE(?, address), affiliates = ?, affiliates_none = ?, affiliates_declared_at = datetime('now') WHERE id = ?`)
      .run(website, desc.slice(0, 1000), strOrNull(b.contact_name), strOrNull(b.email), strOrNull(b.phone), strOrNull(b.address),
        JSON.stringify(aff), aff.length ? 0 : 1, u.id);
  }
  const t = b.terms || {};
  if (!t.accept) throw new HttpError(400, 'Please tick that you accept the portal terms.');
  const name = String(t.name || '').trim();
  if (name.length < 3 || !name.includes(' ')) throw new HttpError(400, 'Please type your full name to sign the terms.');
  if (t.version !== portalTermsVersion()) throw new HttpError(409, 'The terms have just been updated. Please reload the page and read them again.');
  db.prepare("UPDATE users SET terms_version = ?, terms_accepted_at = datetime('now'), terms_name = ?, terms_ip = ? WHERE id = ?").run(t.version, name.slice(0, 120), req.ip, u.id);
  if (u.verification_status === 'not_submitted' || u.verification_status === 'rejected') {
    db.prepare("UPDATE users SET verification_status = 'pending', submitted_at = datetime('now') WHERE id = ?").run(u.id);
  }
  log(`${u.business_name || u.username} ${termsOnly ? 'accepted updated portal terms' : 'completed their account details and signed the portal terms'} (${name})`, { user_id: u.id });
  const fresh = db.prepare('SELECT * FROM users WHERE id = ?').get(u.id);
  res.json({ ok: true, needs: onboardingNeeds(fresh) });
}));

// admin review
app.get('/api/admin/wholesalers/:id/profile', requireAdmin, wrap((req, res) => res.json(profileOf(req.params.id))));

// our team uploads the customer's documents; staff uploads wait for the owner
app.post('/api/admin/wholesalers/:id/documents', requireAdmin, express.raw({ type: '*/*', limit: '11mb' }), wrap((req, res) => {
  const w = db.prepare("SELECT id, business_name FROM users WHERE id = ? AND role = 'wholesaler'").get(req.params.id);
  if (!w) throw new HttpError(404, 'Wholesaler not found');
  const kind = String(req.query.kind || '');
  if (!DOC_KINDS[kind]) throw new HttpError(400, 'Unknown document type');
  const buf = req.body;
  if (!Buffer.isBuffer(buf) || !buf.length) throw new HttpError(400, 'No file received');
  if (buf.length > MAX_DOC) throw new HttpError(400, 'That file is over 10 MB. Please upload a smaller PDF or photo.');
  const mime = sniffMime(buf);
  if (!mime) throw new HttpError(400, 'Please upload a PDF, JPG or PNG file.');
  const filename = String(req.query.filename || 'document').replace(/[^\w .()-]/g, '').slice(0, 120) || 'document';
  const status = isOwner(req) ? 'approved' : 'pending';
  db.prepare('INSERT INTO documents (user_id, kind, filename, mime, size, data, status, uploaded_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(w.id, kind, filename, mime, buf.length, buf, status, req.user.id);
  log(`${DOC_KINDS[kind]} uploaded for ${w.business_name} by ${req.user.contact_name || req.user.username}${status === 'pending' ? ' (waiting for owner approval)' : ''}`, { user_id: w.id });
  res.json(profileOf(w.id));
}));
app.post('/api/admin/documents/:id/review', requireOwner, wrap((req, res) => {
  const decision = { approve: 'approved', reject: 'rejected' }[(req.body || {}).decision];
  if (!decision) throw new HttpError(400, 'Choose approve or reject');
  const d = db.prepare('SELECT user_id, kind FROM documents WHERE id = ?').get(req.params.id);
  if (!d) throw new HttpError(404, 'Document not found');
  db.prepare('UPDATE documents SET status = ?, review_note = ? WHERE id = ?').run(decision, strOrNull((req.body || {}).note), req.params.id);
  log(`${DOC_KINDS[d.kind]} ${decision}`, { user_id: d.user_id });
  res.json(profileOf(d.user_id));
}));
app.get('/api/admin/documents/:id', requireAdmin, wrap((req, res) => {
  const d = db.prepare('SELECT * FROM documents WHERE id = ?').get(req.params.id);
  if (!d) throw new HttpError(404, 'Document not found');
  sendDoc(res, d);
}));
app.post('/api/admin/wholesalers/:id/verify', requireOwner, wrap((req, res) => {
  const b = req.body || {};
  const decision = { approve: 'approved', reject: 'rejected', reopen: 'not_submitted' }[b.decision];
  if (!decision) throw new HttpError(400, 'Choose approve or reject');
  if (decision === 'rejected' && !strOrNull(b.note)) throw new HttpError(400, 'Tell the wholesaler what needs fixing');
  const r = db.prepare(`UPDATE users SET verification_status = ?, verification_note = ?, reviewed_at = datetime('now') WHERE id = ? AND role = 'wholesaler'`)
    .run(decision, strOrNull(b.note), req.params.id);
  if (!r.changes) throw new HttpError(404, 'Wholesaler not found');
  if (decision === 'approved') db.prepare("UPDATE documents SET status = 'approved' WHERE user_id = ? AND status = 'pending'").run(req.params.id);
  const w = db.prepare('SELECT business_name FROM users WHERE id = ?').get(req.params.id);
  log(`Business verification ${decision === 'not_submitted' ? 'reopened' : decision}: ${w.business_name}${b.note ? ' — ' + b.note : ''}`, { user_id: Number(req.params.id) });
  res.json(profileOf(req.params.id));
}));

// ---------------- order history & suggestions ----------------
// Every past order for a wholesaler, newest first: orders placed here (signed or later) plus uploaded history.
function historyFor(userId, excludeRoundId = null) {
  const out = [];
  const portal = db.prepare(`SELECT o.id, r.name, COALESCE(substr(o.signed_at, 1, 10), substr(o.updated_at, 1, 10)) AS d
    FROM orders o JOIN rounds r ON r.id = o.round_id WHERE o.user_id = ? AND o.status != 'draft' AND o.round_id IS NOT ?`).all(userId, excludeRoundId);
  const pl = db.prepare('SELECT sku, COALESCE(final_qty, qty) q FROM order_lines WHERE order_id = ?');
  for (const o of portal) {
    const qty = {}; for (const l of pl.all(o.id)) if (l.q > 0) qty[l.sku] = l.q;
    out.push({ source: 'portal', id: o.id, date: o.d, label: o.name, qty });
  }
  const up = db.prepare("SELECT id, order_date, label FROM history_orders WHERE user_id = ? AND status = 'approved'").all(userId);
  const hl = db.prepare('SELECT sku, qty FROM history_lines WHERE history_id = ?');
  for (const h of up) {
    const qty = {}; for (const l of hl.all(h.id)) if (l.qty > 0) qty[l.sku] = (qty[l.sku] || 0) + l.qty;
    out.push({ source: 'upload', id: h.id, date: h.order_date, label: h.label || 'Previous order', qty });
  }
  out.sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.id - a.id);
  return out;
}

// Suggested cases per item from the last few orders (newest weighted most, then blended with the latest order).
// An item is suggested only if it was on the latest order or on at least half of the recent orders,
// so lines they've stopped buying fade out.
const SUGGEST_ORDERS = 4;
function suggestionsFrom(history) {
  const recent = history.slice(0, SUGGEST_ORDERS);
  const n = recent.length;
  const out = {};
  if (!n) return out;
  const skus = new Set(recent.flatMap((h) => Object.keys(h.qty)));
  for (const sku of skus) {
    const qs = recent.map((h) => h.qty[sku] || 0);            // newest first
    const times = qs.filter((q) => q > 0).length;
    let wsum = 0, tot = 0;
    qs.forEach((q, i) => { const w = n - i; wsum += w; tot += w * q; });
    const wavg = tot / wsum;
    const keep = qs[0] > 0 || times * 2 >= n;
    let trend = 'steady';
    if (n >= 2) {
      const older = qs.slice(1).reduce((a, b) => a + b, 0) / (n - 1);
      if (qs[0] === 0) trend = 'down';
      else if (older === 0) trend = 'new';
      else if (qs[0] >= older * 1.15) trend = 'up';
      else if (qs[0] <= older * 0.85) trend = 'down';
    }
    // lean halfway towards the latest order so rising or falling demand shows up in the suggestion
    const base = qs[0] > 0 ? (wavg + qs[0]) / 2 : wavg;
    out[sku] = { qty: keep ? Math.max(1, Math.round(base)) : 0, trend, history: qs, times, orders: n };
  }
  return out;
}

app.get('/api/admin/wholesalers/:id/history', requireAdmin, wrap((req, res) => {
  const h = historyFor(Number(req.params.id)).map((o) => ({ source: o.source, id: o.id, date: o.date, label: o.label, status: 'approved', lines: Object.keys(o.qty).length, cases: Object.values(o.qty).reduce((a, b) => a + b, 0) }));
  const other = db.prepare(`SELECT h.id, h.order_date AS date, h.label, h.status, u.contact_name AS by_name,
      (SELECT COUNT(*) FROM history_lines WHERE history_id = h.id) AS lines, (SELECT COALESCE(SUM(qty),0) FROM history_lines WHERE history_id = h.id) AS cases
    FROM history_orders h LEFT JOIN users u ON u.id = h.uploaded_by WHERE h.user_id = ? AND h.status != 'approved' ORDER BY h.order_date DESC`).all(req.params.id)
    .map((o) => ({ ...o, source: 'upload' }));
  res.json([...other, ...h]);
}));
// What a customer's order form will suggest for a round, plus anything that stops it showing
app.get('/api/admin/wholesalers/:id/suggestions', requireAdmin, wrap((req, res) => {
  const w = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'wholesaler'").get(req.params.id);
  if (!w) throw new HttpError(404, 'Wholesaler not found');
  const round = req.query.round ? getRound(req.query.round) : db.prepare("SELECT * FROM rounds WHERE status IN ('open','draft') ORDER BY status = 'open' DESC, id DESC").get();
  if (!round) return res.json({ round: null, lines: [], history: [], blockers: ['There is no open order round.'] });
  const items = db.prepare('SELECT sku, name, price FROM round_items WHERE round_id = ? AND active = 1 ORDER BY sort').all(round.id);
  const bySku = new Map(items.map((i) => [i.sku, i]));
  const history = historyFor(w.id, round.id);
  const sug = suggestionsFrom(history);
  const last = history[0] ? history[0].qty : {};
  const lines = Object.entries(sug).filter(([k]) => bySku.has(k)).map(([sku, v]) => ({ sku, name: bySku.get(sku).name, price: bySku.get(sku).price, last: last[sku] || 0, ...v }))
    .sort((a, b) => b.qty - a.qty || a.name.localeCompare(b.name));
  const histSkus = new Set(history.slice(0, SUGGEST_ORDERS).flatMap((h) => Object.keys(h.qty)));
  const notOnForm = [...histSkus].filter((k) => !bySku.has(k)).length;
  const pending = db.prepare("SELECT COUNT(*) n FROM history_orders WHERE user_id = ? AND status = 'pending'").get(w.id).n;
  const blockers = [];
  if (!history.length) blockers.push(pending ? `${pending} uploaded order(s) are waiting for owner approval. Approve them under Approvals and they'll be used.` : 'No past orders yet. Upload one under Order history.');
  else if (!lines.length) blockers.push('None of the items in their past orders are on this round\'s product list, so there is nothing to suggest.');
  if (pending && history.length) blockers.push(`${pending} more uploaded order(s) are waiting for owner approval and aren't used yet.`);
  const needs = onboardingNeeds(w);
  const status = [];
  if (w.verification_status !== 'approved') status.push('approve the customer');
  if (needs.includes('details')) status.push('the customer completes their details and other businesses');
  if (needs.includes('terms')) status.push('the customer signs the portal terms');
  if (w.location_check && !parseZips(w.zip_codes).length) status.push('add a ZIP code so they can sign in (or turn off the location check)');
  res.json({ round: { id: round.id, name: round.name, status: round.status }, history: history.slice(0, SUGGEST_ORDERS).map((h) => ({ date: h.date, label: h.label, lines: Object.keys(h.qty).length })),
    lines, total_cases: lines.reduce((a, l) => a + l.qty, 0), value: round2(lines.reduce((a, l) => a + l.qty * l.price, 0)), not_on_form: notOnForm, blockers, before_they_see_it: status });
}));

app.post('/api/admin/history/:id/review', requireOwner, wrap((req, res) => {
  const decision = { approve: 'approved', reject: 'rejected' }[(req.body || {}).decision];
  if (!decision) throw new HttpError(400, 'Choose approve or reject');
  const h = db.prepare('SELECT user_id, label FROM history_orders WHERE id = ?').get(req.params.id);
  if (!h) throw new HttpError(404, 'Not found');
  db.prepare('UPDATE history_orders SET status = ? WHERE id = ?').run(decision, req.params.id);
  log(`Order history "${h.label}" ${decision}`, { user_id: h.user_id });
  res.json({ ok: true });
}));

// Upload a previous order (or a sales history export) for one wholesaler.
// Needs an item number column and a quantity column; a date column splits the file into one order per date.
app.post('/api/admin/wholesalers/:id/history', requireAdmin, express.raw({ type: '*/*', limit: '15mb' }), wrap(async (req, res) => {
  const w = db.prepare("SELECT id, business_name FROM users WHERE id = ? AND role = 'wholesaler'").get(req.params.id);
  if (!w) throw new HttpError(404, 'Wholesaler not found');
  const parsed = await parseHistory(req.body);
  const fallbackDate = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || '')) ? String(req.query.date) : null;
  const label = strOrNull(req.query.label);
  const groups = new Map();
  let undated = 0;
  for (const r of parsed.rows) {
    const d = r.date || fallbackDate;
    if (!d) { undated++; continue; }
    if (!groups.has(d)) groups.set(d, new Map());
    const g = groups.get(d); const cur = g.get(r.sku) || { name: r.name, qty: 0 }; cur.qty += r.qty; g.set(r.sku, cur);
  }
  if (!groups.size) throw new HttpError(400, undated ? 'Pick the date of this order (the file has no date column).' : 'No ordered quantities found. The sheet needs an "Item Number" column and a quantity column such as "Order", "Qty" or "Cases".');
  const insH = db.prepare('INSERT INTO history_orders (user_id, order_date, label, status, uploaded_by) VALUES (?, ?, ?, ?, ?)');
  const insL = db.prepare('INSERT INTO history_lines (history_id, sku, name, qty) VALUES (?, ?, ?, ?)');
  const hstatus = isOwner(req) ? 'approved' : 'pending';
  let lines = 0;
  db.transaction(() => {
    for (const [d, g] of groups) {
      const h = insH.run(w.id, d, label || (groups.size > 1 ? `Order ${d}` : 'Previous order'), hstatus, req.user.id).lastInsertRowid;
      for (const [sku, v] of g) { insL.run(h, sku, v.name || null, v.qty); lines++; }
    }
  })();
  log(`Order history uploaded for ${w.business_name} by ${req.user.contact_name || req.user.username}: ${groups.size} order(s), ${lines} lines${hstatus === 'pending' ? ' (waiting for owner approval)' : ''}`, { user_id: w.id });
  res.json({ status: hstatus, orders: groups.size, lines, skipped_undated: undated, qty_column: parsed.qtyColumn, date_column: parsed.dateColumn });
}));

app.delete('/api/admin/history/:id', requireAdmin, wrap((req, res) => {
  const r = isOwner(req) ? db.prepare('DELETE FROM history_orders WHERE id = ?').run(req.params.id)
    : db.prepare("DELETE FROM history_orders WHERE id = ? AND status != 'approved' AND uploaded_by = ?").run(req.params.id, req.user.id);
  if (!r.changes && !isOwner(req)) throw new HttpError(403, 'Only the owner can remove approved history');
  if (!r.changes) throw new HttpError(404, 'Not found');
  res.json({ ok: true });
}));

// ---------------- EDI (X12 004010: 850 in; 855, 856, 810 out) ----------------
function ourEdiId(s = getSettings()) {
  return (s.edi_id || (s.company_name || 'SUPPLIER').toUpperCase().replace(/[^A-Z0-9]/g, '')).slice(0, 15) || 'SUPPLIER';
}
function theirEdiId(w) { return (w.edi_id || w.account_code || w.username || 'CUSTOMER').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 15) || 'CUSTOMER'; }
function ediIds(w) {
  const control = db.transaction(() => { const n = parseInt(getSettings().next_edi_control, 10) || 1; setSettings({ next_edi_control: String(n >= 999999999 ? 1 : n + 1) }); return n; })();
  const s = getSettings();
  return { sender_qual: s.edi_qualifier || 'ZZ', sender_id: ourEdiId(s), receiver_qual: w.edi_qualifier || 'ZZ', receiver_id: theirEdiId(w), control, test: s.edi_test === '1' };
}
const sameId = (a, b) => String(a || '').trim().toUpperCase() === String(b || '').trim().toUpperCase();
function read850(buf) {
  if (!buf || !buf.length) throw new HttpError(400, 'No file received');
  if (buf.length > 5 * 1024 * 1024) throw new HttpError(400, 'That EDI file is too large');
  try { return edi.parse850(buf.toString('latin1')); } catch (e) { throw new HttpError(400, e.message); }
}
function ediAvailable(o) {
  return { '855': o.status !== 'draft', '856': ['confirmed', 'invoiced'].includes(o.status), '810': o.status === 'invoiced' };
}

// customer: upload their 850; it fills the order form for them to check and sign
app.post('/api/my/rounds/:id/edi850', requireUser, express.raw({ type: '*/*', limit: '6mb' }), wrap((req, res) => {
  const round = getRound(req.params.id);
  const existing = db.prepare('SELECT * FROM orders WHERE round_id = ? AND user_id = ?').get(round.id, req.user.id);
  if (!isEditable(round, existing)) throw new HttpError(400, 'This order can no longer be changed.');
  const f = read850(req.body);
  if (req.user.edi_id && !sameId(f.sender_id, req.user.edi_id)) throw new HttpError(400, `This file was sent from EDI ID ${f.sender_id}, but your account's EDI ID is ${req.user.edi_id}. Please contact us.`);
  if (f.orders.length > 1) throw new HttpError(400, `This file holds ${f.orders.length} purchase orders. Please upload one PO per file for this order round.`);
  const po = f.orders[0];
  const items = db.prepare('SELECT sku, name, pack, price FROM round_items WHERE round_id = ? AND active = 1').all(round.id);
  const m = edi.matchLines(po, items);
  const o = existing || getOrCreateOrder(round.id, req.user.id);
  db.prepare('UPDATE orders SET customer_ref = ?, edi_ref = ? WHERE id = ?').run(po.po_number, `850 ${po.po_number} (ISA ${f.interchange_control})`, o.id);
  log(`EDI 850 PO ${po.po_number} uploaded by ${req.user.business_name}: ${Object.keys(m.lines).length} items matched, ${m.unmatched.length} not found`, { user_id: req.user.id, order_id: o.id, round_id: round.id });
  res.json({ po_number: po.po_number, requested_delivery: po.requested_delivery, test: f.test, ...m });
}));

app.get('/api/my/edi', requireUser, (req, res) => {
  const s = getSettings();
  res.json({ our_id: ourEdiId(s), our_qualifier: s.edi_qualifier || 'ZZ', your_id: theirEdiId(req.user), your_qualifier: req.user.edi_qualifier || 'ZZ', registered: !!req.user.edi_id });
});

app.get('/api/my/rounds/:id/edi/sample-850', requireUser, wrap((req, res) => {
  const round = getRound(req.params.id);
  const items = db.prepare('SELECT sku, name, price FROM round_items WHERE round_id = ? AND active = 1 ORDER BY sort LIMIT 3').all(round.id);
  const s = getSettings();
  // a sample is sent from the customer to us, so the IDs are swapped
  const ids = { sender_qual: req.user.edi_qualifier || 'ZZ', sender_id: theirEdiId(req.user), receiver_qual: s.edi_qualifier || 'ZZ', receiver_id: ourEdiId(s), control: 1, test: true };
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="sample-850.edi"');
  res.send(edi.sample850(items, ids, req.user));
}));

// download 855 / 856 / 810 for an order
app.get('/api/orders/:id/edi/:type', requireUser, wrap((req, res) => {
  if (!canSeeOrder(req, req.params.id)) throw new HttpError(404, 'Order not found');
  const type = req.params.type;
  const doc = orderDoc(req.params.id);
  if (!['855', '856', '810'].includes(type)) throw new HttpError(404, 'Unknown EDI document');
  const avail = ediAvailable(doc.order);
  if (!avail[type]) throw new HttpError(400, { '855': 'The acknowledgment is ready once the PO is signed.', '856': 'The ship notice is ready once the final order is confirmed.', '810': 'The EDI invoice is ready once the invoice is issued.' }[type]);
  const w = db.prepare('SELECT * FROM users WHERE id = ?').get(doc.order.user_id);
  const ids = ediIds(w);
  const text = { '855': edi.build855, '856': edi.build856, '810': edi.build810 }[type](doc, ids);
  log(`EDI ${type} created for ${w.business_name} (control ${ids.control})`, { user_id: w.id, order_id: doc.order.id });
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${type}-${String(doc.order.customer_ref || doc.order.po_number || doc.order.id).replace(/[^\w.-]/g, '')}.edi"`);
  res.send(text);
}));

// team: upload a customer's 850. Matched to the customer by EDI ID, or the customer picked in the form.
app.post('/api/admin/edi/850', requireAdmin, express.raw({ type: '*/*', limit: '6mb' }), wrap((req, res) => {
  const round = getRound(req.query.round);
  if (!['draft', 'open'].includes(round.status)) throw new HttpError(400, 'Pick an order round that is still open.');
  const f = read850(req.body);
  let w = null;
  if (req.query.customer) w = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'wholesaler'").get(req.query.customer);
  else w = db.prepare("SELECT * FROM users WHERE role = 'wholesaler' AND edi_id IS NOT NULL AND UPPER(TRIM(edi_id)) = UPPER(?)").get(f.sender_id);
  if (!w) throw new HttpError(400, `No customer has EDI ID ${f.sender_id}. Choose the customer, or add this EDI ID to their details.`);
  if (w.edi_id && !sameId(w.edi_id, f.sender_id)) throw new HttpError(400, `This file was sent from EDI ID ${f.sender_id}, but ${w.business_name}'s EDI ID is ${w.edi_id}.`);
  if (f.orders.length > 1) throw new HttpError(400, `This file holds ${f.orders.length} purchase orders. Upload one PO per file.`);
  const po = f.orders[0];
  const existing = db.prepare('SELECT * FROM orders WHERE round_id = ? AND user_id = ?').get(round.id, w.id);
  if (existing && ['confirmed', 'invoiced'].includes(existing.status)) throw new HttpError(400, `${w.business_name}'s order for this round is already confirmed.`);
  const items = db.prepare('SELECT sku, name, pack, price FROM round_items WHERE round_id = ? AND active = 1').all(round.id);
  const m = edi.matchLines(po, items);
  if (!Object.keys(m.lines).length) throw new HttpError(400, 'None of the items in this 850 match the product list for this round.');
  const o = existing || getOrCreateOrder(round.id, w.id);
  const priceOf = db.prepare('SELECT price FROM round_items WHERE round_id = ? AND sku = ?');
  db.transaction(() => {
    db.prepare('DELETE FROM order_lines WHERE order_id = ?').run(o.id);
    const ins = db.prepare('INSERT INTO order_lines (order_id, sku, qty, unit_price) VALUES (?, ?, ?, ?)');
    for (const [sku, q] of Object.entries(m.lines)) if (q > 0) ins.run(o.id, sku, q, priceOf.get(round.id, sku).price);
    db.prepare(`UPDATE orders SET customer_ref = ?, edi_ref = ?, status = 'draft', signed_at = NULL, signature = NULL, updated_at = datetime('now') WHERE id = ?`)
      .run(po.po_number, `850 ${po.po_number} (ISA ${f.interchange_control})`, o.id);
  })();
  log(`EDI 850 PO ${po.po_number} loaded for ${w.business_name} by ${req.user.contact_name || req.user.username}: ${Object.keys(m.lines).length} items, ${m.unmatched.length} not found. Waiting for the customer to sign.`, { user_id: w.id, order_id: o.id, round_id: round.id });
  res.json({ customer: w.business_name, po_number: po.po_number, order_id: o.id, ...m, was_signed: existing && existing.status === 'signed' });
}));

// ---------------- QuickBooks Online: invoice import CSV ----------------
// Settings → Import data → Invoices in QuickBooks Online. One row per invoice line; shipping is its own line.
// QuickBooks takes up to 100 invoices and 1,000 rows per file, so a download holds at most that and marks
// those invoices as exported; download again for the next batch.
const csvCell = (v) => { const t = String(v ?? ''); return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
const usDate = (iso) => { const t = String(iso || '').slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(t) ? `${t.slice(5, 7)}/${t.slice(8, 10)}/${t.slice(0, 4)}` : ''; };
function quickbooksRows(o) {
  const doc = orderDoc(o.id);
  const s = getSettings();
  const lines = doc.lines.filter((l) => (l.final_qty || 0) > 0);
  const itemName = (l) => l.qb_item || (s.qb_item_name === 'sku' ? l.sku : s.qb_item_name === 'sku_name' ? `${l.sku} ${l.name}` : l.name);
  const memo = [o.customer_ref ? `Customer PO ${o.customer_ref}` : '', o.po_number ? `Our PO ${o.po_number}` : '', doc.round.name].filter(Boolean).join(' · ');
  const base = [o.invoice_number, doc.wholesaler.business_name, usDate(o.invoice_date), usDate(o.invoice_due || o.invoice_date), '', memo];
  const rows = lines.map((l) => [...base, itemName(l), `Item ${l.sku}${l.uom ? ' · ' + l.uom : ''}${l.bb_date ? ' · best before ' + usDate(l.bb_date) : ''}`,
    l.final_qty, round2(l.final_price).toFixed(2), round2(l.final_qty * l.final_price).toFixed(2)]);
  if (doc.totals.shipping) rows.push([...base, s.qb_shipping_item || 'Shipping', 'Shipping', 1, round2(doc.totals.shipping).toFixed(2), round2(doc.totals.shipping).toFixed(2)]);
  return rows;
}
app.get('/api/admin/quickbooks/status', requireOwner, (req, res) => {
  const c = db.prepare("SELECT COUNT(*) n FROM orders WHERE status = 'invoiced' AND qb_exported_at IS NULL").get().n;
  const last = db.prepare("SELECT MAX(qb_exported_at) d FROM orders").get().d;
  res.json({ waiting: c, last_export: last });
});
app.get('/api/admin/quickbooks/invoices.csv', requireOwner, wrap((req, res) => {
  const again = req.query.all === '1';
  const where = again ? "status = 'invoiced'" + (req.query.round ? ' AND round_id = ?' : '') : "status = 'invoiced' AND qb_exported_at IS NULL";
  const orders = db.prepare(`SELECT * FROM orders WHERE ${where} ORDER BY invoice_date, invoice_number`).all(...(again && req.query.round ? [req.query.round] : []));
  if (!orders.length) throw new HttpError(400, again ? 'No invoices to export.' : 'No new invoices since the last QuickBooks export.');
  const header = ['InvoiceNo', 'Customer', 'InvoiceDate', 'DueDate', 'Terms', 'Memo', 'Item(Product/Service)', 'ItemDescription', 'ItemQuantity', 'ItemRate', 'ItemAmount'];
  const out = []; const used = [];
  for (const o of orders) {
    const rows = quickbooksRows(o);
    if (used.length >= 100 || out.length + rows.length > 999) break;
    out.push(...rows); used.push(o.id);
  }
  if (!again) {
    const mark = db.prepare("UPDATE orders SET qb_exported_at = datetime('now') WHERE id = ?");
    db.transaction(() => used.forEach((id) => mark.run(id)))();
    log(`QuickBooks CSV downloaded: ${used.length} invoice(s)`, {});
  }
  const left = orders.length - used.length;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="quickbooks-invoices-${today()}.csv"`);
  res.setHeader('X-Invoices', String(used.length)); res.setHeader('X-Remaining', String(left));
  res.send('﻿' + [header, ...out].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n');
}));
app.post('/api/admin/quickbooks/reset/:orderId', requireOwner, wrap((req, res) => {
  db.prepare('UPDATE orders SET qb_exported_at = NULL WHERE id = ?').run(req.params.orderId);
  res.json({ ok: true });
}));

// ---------------- product requests (customers ask for items not on the list) ----------------
function unsignIfSigned(o, userId, roundId, why) {
  if (o.status !== 'signed') return false;
  db.prepare("UPDATE orders SET status='draft', signed_at=NULL, signature=NULL, updated_at=datetime('now') WHERE id = ?").run(o.id);
  log(`${why} — signature cleared`, { user_id: userId, order_id: o.id, round_id: roundId });
  return true;
}
app.post('/api/my/rounds/:id/requests', requireUser, wrap((req, res) => {
  const round = getRound(req.params.id);
  const existing = db.prepare('SELECT * FROM orders WHERE round_id = ? AND user_id = ?').get(round.id, req.user.id);
  if (!isEditable(round, existing)) throw new HttpError(400, 'This order can no longer be changed.');
  const b = req.body || {};
  const description = String(b.description || '').trim();
  if (description.length < 3) throw new HttpError(400, 'Describe the product: brand, name and size, e.g. "Mrs Balls Chutney Original 470g".');
  const qty = parseInt(b.qty, 10);
  if (!(qty > 0 && qty <= 10000)) throw new HttpError(400, 'Enter how many cases you want.');
  if (db.prepare("SELECT COUNT(*) n FROM product_requests WHERE user_id = ? AND round_id = ? AND status = 'pending'").get(req.user.id, round.id).n >= 50) throw new HttpError(400, 'You have 50 requests waiting already. Please contact us.');
  const o = existing || getOrCreateOrder(round.id, req.user.id);
  const id = db.prepare('INSERT INTO product_requests (round_id, order_id, user_id, description, pack, qty, note) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(round.id, o.id, req.user.id, description.slice(0, 200), strOrNull(String(b.pack || '').slice(0, 40)), qty, strOrNull(String(b.note || '').slice(0, 300))).lastInsertRowid;
  const unsigned = unsignIfSigned(o, req.user.id, round.id, 'Product requested after signing');
  log(`Product requested by ${req.user.business_name}: "${description}" × ${qty} cases`, { user_id: req.user.id, order_id: o.id, round_id: round.id });
  res.json({ id, unsigned });
}));
app.delete('/api/my/requests/:id', requireUser, wrap((req, res) => {
  const r = db.prepare("SELECT * FROM product_requests WHERE id = ? AND user_id = ?").get(req.params.id, req.user.id);
  if (!r) throw new HttpError(404, 'Request not found');
  if (r.status !== 'pending') throw new HttpError(400, 'We have already answered this request.');
  const round = getRound(r.round_id); const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(r.order_id);
  if (!isEditable(round, o)) throw new HttpError(400, 'This order can no longer be changed.');
  db.prepare('DELETE FROM product_requests WHERE id = ?').run(r.id);
  res.json({ ok: true, unsigned: unsignIfSigned(o, req.user.id, round.id, 'Product request removed after signing') });
}));

app.get('/api/admin/rounds/:id/requests', requireAdmin, wrap((req, res) => {
  const round = getRound(req.params.id);
  const list = db.prepare(`SELECT r.*, u.business_name, o.status AS order_status, s.contact_name AS resolved_by_name
    FROM product_requests r JOIN users u ON u.id = r.user_id JOIN orders o ON o.id = r.order_id LEFT JOIN users s ON s.id = r.resolved_by
    WHERE r.round_id = ? ORDER BY r.status = 'pending' DESC, r.id DESC`).all(round.id);
  const categories = db.prepare("SELECT DISTINCT category FROM round_items WHERE category IS NOT NULL AND category != '' ORDER BY category").all().map((x) => x.category);
  const countries = db.prepare("SELECT DISTINCT country FROM round_items WHERE country IS NOT NULL AND country != '' ORDER BY country").all().map((x) => x.country);
  res.json({ requests: list, pending: list.filter((r) => r.status === 'pending').length, categories, countries });
}));

// Confirm a request: either match an item already on the list, or add it as a new product.
// The product joins the round's list (for everyone) and the customer's order gets the confirmed cases.
app.post('/api/admin/requests/:id/confirm', requireAdmin, wrap((req, res) => {
  const r = db.prepare('SELECT * FROM product_requests WHERE id = ?').get(req.params.id);
  if (!r) throw new HttpError(404, 'Request not found');
  if (r.status !== 'pending') throw new HttpError(400, 'This request has already been answered.');
  const round = getRound(r.round_id);
  const b = req.body || {};
  const sku = normSku(b.sku);
  if (!sku || !/^[\w.-]{1,40}$/.test(sku)) throw new HttpError(400, 'Enter the product code (item number).');
  const qty = parseInt(b.qty, 10);
  if (!(qty >= 0 && qty <= 10000)) throw new HttpError(400, 'Enter the number of cases.');
  const existing = db.prepare('SELECT * FROM round_items WHERE round_id = ? AND sku = ?').get(round.id, sku);
  let added = false;
  db.transaction(() => {
    if (!existing || !existing.active) {
      if (!strOrNull(b.name)) throw new HttpError(400, 'Enter the product name.');
      const sort = (db.prepare('SELECT MAX(sort) m FROM round_items WHERE round_id = ?').get(round.id).m ?? -1) + 1;
      const price = isOwner(req) && Number(b.price) > 0 ? round2(b.price) : (existing ? existing.price : 0);
      insertRoundItems(round.id, [{ sku, name: b.name.trim(), pack: strOrNull(b.pack) || '', uom: strOrNull(b.uom) || '', price, category: strOrNull(b.category), country: strOrNull(b.country) }]);
      db.prepare('UPDATE round_items SET sort = ? WHERE round_id = ? AND sku = ?').run(sort, round.id, sku);
      added = true;
    } else {
      const sets = []; const vals = [];
      for (const k of ['category', 'country']) if (strOrNull(b[k]) && !existing[k]) { sets.push(`${k} = ?`); vals.push(strOrNull(b[k])); }
      if (sets.length) db.prepare(`UPDATE round_items SET ${sets.join(', ')} WHERE round_id = ? AND sku = ?`).run(...vals, round.id, sku);
    }
    const item = db.prepare('SELECT * FROM round_items WHERE round_id = ? AND sku = ?').get(round.id, sku);
    if (qty > 0) {
      const cur = db.prepare('SELECT qty FROM order_lines WHERE order_id = ? AND sku = ?').get(r.order_id, sku);
      db.prepare(`INSERT INTO order_lines (order_id, sku, qty, unit_price) VALUES (?, ?, ?, ?)
        ON CONFLICT(order_id, sku) DO UPDATE SET qty = ?, unit_price = excluded.unit_price`).run(r.order_id, sku, qty + (cur ? cur.qty : 0), item.price, qty + (cur ? cur.qty : 0));
    }
    db.prepare("UPDATE product_requests SET status = 'confirmed', sku = ?, qty = ?, reply = ?, resolved_at = datetime('now'), resolved_by = ? WHERE id = ?")
      .run(sku, qty, strOrNull(b.reply), req.user.id, r.id);
    db.prepare("UPDATE orders SET updated_at = datetime('now') WHERE id = ?").run(r.order_id);
  })();
  const item = db.prepare('SELECT name, price FROM round_items WHERE round_id = ? AND sku = ?').get(round.id, sku);
  const w = db.prepare('SELECT business_name FROM users WHERE id = ?').get(r.user_id);
  log(`Product request "${r.description}" from ${w.business_name} confirmed as ${sku} ${item.name} × ${qty}${added ? ' (added to the product list)' : ''} by ${req.user.contact_name || req.user.username}`, { user_id: r.user_id, order_id: r.order_id, round_id: round.id });
  res.json({ ok: true, added, sku, price: item.price, needs_price: !(item.price > 0) });
}));
app.post('/api/admin/requests/:id/decline', requireAdmin, wrap((req, res) => {
  const r = db.prepare("SELECT * FROM product_requests WHERE id = ? AND status = 'pending'").get(req.params.id);
  if (!r) throw new HttpError(404, 'Request not found or already answered');
  const reply = strOrNull((req.body || {}).reply);
  if (!reply) throw new HttpError(400, 'Tell the customer why, e.g. "We can\'t source this item this round."');
  db.prepare("UPDATE product_requests SET status = 'declined', reply = ?, resolved_at = datetime('now'), resolved_by = ? WHERE id = ?").run(reply, req.user.id, r.id);
  log(`Product request "${r.description}" declined: ${reply}`, { user_id: r.user_id, order_id: r.order_id, round_id: r.round_id });
  res.json({ ok: true });
}));

// ---------------- packing (pick list, confirmed quantities with timestamps, extras, pallet photos) ----------------
const packEvent = (orderId, userId, kind, sku, qty, detail) => db.prepare('INSERT INTO pack_events (order_id, kind, sku, qty, detail, at, user_id) VALUES (?, ?, ?, ?, ?, ?, ?)').run(orderId, kind, sku ?? null, qty ?? null, detail ?? null, nowIso(), userId);
function packOrder(id) {
  const o = db.prepare(`SELECT o.*, u.business_name, u.contact_name, u.phone, u.address, u.account_code, r.name AS round_name, r.expected_arrival,
      p.contact_name AS packed_by_name FROM orders o JOIN users u ON u.id = o.user_id JOIN rounds r ON r.id = o.round_id LEFT JOIN users p ON p.id = o.packed_by WHERE o.id = ?`).get(id);
  if (!o || !['confirmed', 'invoiced'].includes(o.status)) throw new HttpError(404, 'This order isn\'t ready to pack. Only confirmed final orders appear here.');
  return o;
}
function packDetail(id) {
  const o = packOrder(id);
  const lines = db.prepare(`SELECT l.sku, l.final_qty, l.picked_qty, l.picked_at, l.pick_note, l.packed_qty, l.packed_at, l.pallet, l.pack_note,
      i.name, i.pack, i.uom, i.bb_date, i.category, p.contact_name AS packed_by_name, k.contact_name AS picked_by_name
    FROM order_lines l JOIN round_items i ON i.round_id = ? AND i.sku = l.sku LEFT JOIN users p ON p.id = l.packed_by LEFT JOIN users k ON k.id = l.picked_by
    WHERE l.order_id = ? ORDER BY i.sort`).all(o.round_id, o.id);
  const extras = db.prepare('SELECT e.*, u.contact_name AS by_name FROM pack_extras e LEFT JOIN users u ON u.id = e.user_id WHERE e.order_id = ? ORDER BY e.id').all(o.id);
  const photos = db.prepare('SELECT p.id, p.caption, p.size, p.at, u.contact_name AS by_name FROM pack_photos p LEFT JOIN users u ON u.id = p.user_id WHERE p.order_id = ? ORDER BY p.id').all(o.id);
  const events = db.prepare('SELECT e.kind, e.sku, e.qty, e.detail, e.at, u.contact_name AS by_name FROM pack_events e LEFT JOIN users u ON u.id = e.user_id WHERE e.order_id = ? ORDER BY e.id DESC LIMIT 300').all(o.id);
  const toPick = lines.filter((l) => (l.final_qty || 0) > 0);
  return { order: { id: o.id, po_number: o.po_number, customer_ref: o.customer_ref, status: o.status, packing_status: o.packing_status, packed_at: o.packed_at, packed_by_name: o.packed_by_name,
      pallet_count: o.pallet_count, pack_note: o.pack_note, delivery_date: o.delivery_date || o.expected_arrival, round_name: o.round_name },
    customer: { name: o.business_name, contact: o.contact_name, phone: o.phone, address: o.address, account_code: o.account_code },
    lines: toPick, not_shipping: lines.filter((l) => !(l.final_qty > 0)).map((l) => ({ sku: l.sku, name: l.name })),
    extras, photos, events,
    progress: { lines: toPick.length, picked: toPick.filter((l) => l.picked_qty != null).length, confirmed: toPick.filter((l) => l.packed_qty != null).length,
      cases: toPick.reduce((a, l) => a + l.final_qty, 0), picked_cases: toPick.reduce((a, l) => a + (l.picked_qty || 0), 0), packed_cases: toPick.reduce((a, l) => a + (l.packed_qty || 0), 0),
      picked_at: toPick.length && toPick.every((l) => l.picked_at) ? toPick.map((l) => l.picked_at).sort().pop() : null,
      differences: toPick.filter((l) => (l.packed_qty != null && l.packed_qty !== l.final_qty) || (l.picked_qty != null && l.picked_qty !== l.final_qty)).length } };
}
const assertPackable = (o) => { if (o.packing_status === 'packed') throw new HttpError(400, 'This order is marked as packed. Ask the office to reopen it to make changes.'); };
const startPacking = (o, userId) => { if (o.packing_status === 'not_started') { db.prepare("UPDATE orders SET packing_status = 'in_progress', packing_started_at = ? WHERE id = ?").run(nowIso(), o.id); packEvent(o.id, userId, 'started'); } };

app.get('/api/pack/orders', requirePacker, (req, res) => {
  const rows = db.prepare(`SELECT o.id, o.po_number, o.status, o.packing_status, o.packed_at, o.pallet_count, u.business_name, r.name AS round_name, r.id AS round_id,
      COALESCE(o.delivery_date, r.expected_arrival) AS delivery_date,
      (SELECT COUNT(*) FROM order_lines WHERE order_id = o.id AND final_qty > 0) AS lines,
      (SELECT COALESCE(SUM(final_qty),0) FROM order_lines WHERE order_id = o.id) AS cases,
      (SELECT COUNT(*) FROM order_lines WHERE order_id = o.id AND final_qty > 0 AND picked_qty IS NOT NULL) AS picked,
      (SELECT COUNT(*) FROM order_lines WHERE order_id = o.id AND final_qty > 0 AND packed_qty IS NOT NULL) AS confirmed
    FROM orders o JOIN users u ON u.id = o.user_id JOIN rounds r ON r.id = o.round_id
    WHERE o.status IN ('confirmed','invoiced') AND (o.packing_status != 'packed' OR o.packed_at >= ?)
    ORDER BY o.packing_status = 'packed', COALESCE(o.delivery_date, r.expected_arrival), u.business_name COLLATE NOCASE`).all(new Date(Date.now() - 30 * 864e5).toISOString());
  res.json(rows);
});
app.get('/api/pack/orders/:id', requirePacker, wrap((req, res) => res.json(packDetail(req.params.id))));

// step 1: picked off the shelf
app.post('/api/pack/orders/:id/lines/:sku/pick', requirePacker, wrap((req, res) => {
  const o = packOrder(req.params.id); assertPackable(o);
  const l = db.prepare('SELECT * FROM order_lines WHERE order_id = ? AND sku = ?').get(o.id, req.params.sku);
  if (!l || !(l.final_qty > 0)) throw new HttpError(404, 'That item isn\'t on this pick list');
  const b = req.body || {};
  if (b.undo === true) {
    if (l.packed_qty != null) throw new HttpError(400, 'Undo the packed confirmation first.');
    db.prepare('UPDATE order_lines SET picked_qty = NULL, picked_at = NULL, picked_by = NULL, pick_note = NULL WHERE order_id = ? AND sku = ?').run(o.id, l.sku);
    packEvent(o.id, req.user.id, 'pick_undone', l.sku, null, null);
    return res.json({ ok: true, at: null });
  }
  const qty = parseInt(b.picked_qty, 10);
  if (!(qty >= 0 && qty <= 100000)) throw new HttpError(400, 'Enter the number of cases picked');
  const note = strOrNull(b.note);
  if (qty !== l.final_qty && !note) throw new HttpError(400, `You picked ${qty} but the order says ${l.final_qty}. Add a note saying why (e.g. "only 3 on the shelf").`);
  startPacking(o, req.user.id);
  const at = nowIso();
  db.prepare('UPDATE order_lines SET picked_qty = ?, picked_at = ?, picked_by = ?, pick_note = ? WHERE order_id = ? AND sku = ?').run(qty, at, req.user.id, note, o.id, l.sku);
  packEvent(o.id, req.user.id, 'line_picked', l.sku, qty, note);
  res.json({ ok: true, at });
}));

// step 2: packed onto a pallet
app.post('/api/pack/orders/:id/lines/:sku', requirePacker, wrap((req, res) => {
  const o = packOrder(req.params.id); assertPackable(o);
  const l = db.prepare('SELECT * FROM order_lines WHERE order_id = ? AND sku = ?').get(o.id, req.params.sku);
  if (!l || !(l.final_qty > 0)) throw new HttpError(404, 'That item isn\'t on this pick list');
  const b = req.body || {};
  const undo = b.undo === true;
  if (!undo && l.picked_qty == null) throw new HttpError(400, 'Confirm this line as picked first.');
  const qty = undo ? null : parseInt(b.packed_qty, 10);
  if (!undo && !(qty >= 0 && qty <= 100000)) throw new HttpError(400, 'Enter the number of cases packed');
  const note = strOrNull(b.note);
  if (!undo && qty !== l.picked_qty && !note) throw new HttpError(400, `You packed ${qty} but ${l.picked_qty} were picked. Add a note saying why (e.g. "1 case damaged").`);
  startPacking(o, req.user.id);
  const at = nowIso();
  db.prepare('UPDATE order_lines SET packed_qty = ?, packed_at = ?, packed_by = ?, pallet = ?, pack_note = ? WHERE order_id = ? AND sku = ?')
    .run(qty, undo ? null : at, undo ? null : req.user.id, undo ? null : strOrNull(b.pallet), undo ? null : note, o.id, l.sku);
  packEvent(o.id, req.user.id, undo ? 'line_undone' : 'line_packed', l.sku, qty, undo ? null : [b.pallet ? `pallet ${b.pallet}` : '', note || ''].filter(Boolean).join(' · ') || null);
  res.json({ ok: true, at: undo ? null : at });
}));

app.post('/api/pack/orders/:id/extras', requirePacker, wrap((req, res) => {
  const o = packOrder(req.params.id); assertPackable(o);
  const b = req.body || {};
  const sku = strOrNull(b.sku) ? normSku(b.sku) : null;
  let description = strOrNull(b.description);
  if (sku && !description) { const it = db.prepare('SELECT name FROM round_items WHERE round_id = ? AND sku = ?').get(o.round_id, sku); description = it ? it.name : null; }
  if (!description) throw new HttpError(400, 'Describe the item, or enter an item number from the list');
  const qty = parseInt(b.qty, 10);
  if (!(qty > 0 && qty <= 100000)) throw new HttpError(400, 'Enter the number of cases');
  const source = ['warehouse stock', 'supplier', 'substitute', 'other'].includes(b.source) ? b.source : 'warehouse stock';
  if (source === 'other' && !strOrNull(b.note)) throw new HttpError(400, 'Say where it came from in the note');
  startPacking(o, req.user.id);
  const at = nowIso();
  const id = db.prepare('INSERT INTO pack_extras (order_id, sku, description, qty, source, note, pallet, at, user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(o.id, sku, description.slice(0, 200), qty, source, strOrNull(b.note), strOrNull(b.pallet), at, req.user.id).lastInsertRowid;
  packEvent(o.id, req.user.id, 'extra_added', sku, qty, `${description} · from ${source}${b.note ? ' · ' + b.note : ''}`);
  log(`Extra item packed for order ${o.po_number || o.id}: ${description} × ${qty} from ${source}`, { order_id: o.id, user_id: o.user_id });
  res.json({ id, at });
}));
app.delete('/api/pack/extras/:id', requirePacker, wrap((req, res) => {
  const e = db.prepare('SELECT * FROM pack_extras WHERE id = ?').get(req.params.id);
  if (!e) throw new HttpError(404, 'Not found');
  const o = packOrder(e.order_id); assertPackable(o);
  db.prepare('DELETE FROM pack_extras WHERE id = ?').run(e.id);
  packEvent(o.id, req.user.id, 'extra_removed', e.sku, e.qty, e.description);
  res.json({ ok: true });
}));

app.post('/api/pack/orders/:id/photos', requirePacker, express.raw({ type: '*/*', limit: '13mb' }), wrap((req, res) => {
  const o = packOrder(req.params.id); assertPackable(o);
  const buf = req.body;
  if (!Buffer.isBuffer(buf) || !buf.length) throw new HttpError(400, 'No photo received');
  if (buf.length > 12 * 1024 * 1024) throw new HttpError(400, 'That photo is too large');
  const mime = sniffMime(buf);
  if (!['image/jpeg', 'image/png'].includes(mime)) throw new HttpError(400, 'Please upload a JPG or PNG photo');
  if (db.prepare('SELECT COUNT(*) n FROM pack_photos WHERE order_id = ?').get(o.id).n >= 30) throw new HttpError(400, 'That\'s the limit of 30 photos for one order');
  startPacking(o, req.user.id);
  const at = nowIso();
  const id = db.prepare('INSERT INTO pack_photos (order_id, mime, size, data, caption, at, user_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(o.id, mime, buf.length, buf, strOrNull(String(req.query.caption || '').slice(0, 120)), at, req.user.id).lastInsertRowid;
  packEvent(o.id, req.user.id, 'photo_added', null, null, req.query.caption ? String(req.query.caption).slice(0, 120) : null);
  res.json({ id, at });
}));
app.get('/api/pack/photos/:id', requirePacker, wrap((req, res) => {
  const p = db.prepare('SELECT * FROM pack_photos WHERE id = ?').get(req.params.id);
  if (!p) throw new HttpError(404, 'Photo not found');
  res.setHeader('Content-Type', p.mime); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Cache-Control', 'private, max-age=86400');
  res.end(p.data);
}));
app.delete('/api/pack/photos/:id', requirePacker, wrap((req, res) => {
  const p = db.prepare('SELECT order_id FROM pack_photos WHERE id = ?').get(req.params.id);
  if (!p) throw new HttpError(404, 'Photo not found');
  const o = packOrder(p.order_id); assertPackable(o);
  db.prepare('DELETE FROM pack_photos WHERE id = ?').run(req.params.id);
  packEvent(o.id, req.user.id, 'photo_removed');
  res.json({ ok: true });
}));

app.post('/api/pack/orders/:id/complete', requirePacker, wrap((req, res) => {
  const o = packOrder(req.params.id); assertPackable(o);
  const d = packDetail(o.id);
  const left = d.lines.filter((l) => l.packed_qty == null);
  if (left.length) throw new HttpError(400, `${left.length} line${left.length > 1 ? 's are' : ' is'} not packed yet: ${left.slice(0, 3).map((l) => l.name).join(', ')}${left.length > 3 ? '…' : ''}`);
  if (!d.photos.length) throw new HttpError(400, 'Add at least one photo of the pallet(s) before finishing.');
  const pallets = parseInt((req.body || {}).pallets, 10);
  if (!(pallets >= 1 && pallets <= 99)) throw new HttpError(400, 'Enter how many pallets');
  const at = nowIso();
  db.prepare("UPDATE orders SET packing_status = 'packed', packed_at = ?, packed_by = ?, pallet_count = ?, pack_note = ? WHERE id = ?").run(at, req.user.id, pallets, strOrNull((req.body || {}).note), o.id);
  packEvent(o.id, req.user.id, 'packed', null, pallets, (req.body || {}).note || null);
  log(`Order ${o.po_number || o.id} for ${o.business_name} packed: ${pallets} pallet(s), ${d.progress.packed_cases} cases${d.progress.differences ? `, ${d.progress.differences} line(s) differ from the order` : ''}${d.extras.length ? `, ${d.extras.length} extra item(s)` : ''}`, { order_id: o.id, user_id: o.user_id });
  res.json({ ok: true, at });
}));
app.post('/api/pack/orders/:id/reopen', requireAdmin, wrap((req, res) => {
  const o = packOrder(req.params.id);
  if (o.packing_status !== 'packed') return res.json({ ok: true });
  db.prepare("UPDATE orders SET packing_status = 'in_progress', packed_at = NULL, packed_by = NULL WHERE id = ?").run(o.id);
  packEvent(o.id, req.user.id, 'reopened', null, null, strOrNull((req.body || {}).reason));
  res.json({ ok: true });
}));

// ---------------- disputes: customers report damaged, price or not-received lines ----------------
const DISPUTE_TYPES = { damaged: 'Damaged', price: 'Price issue', not_received: 'Not received' };
function disputeLine(orderId, sku) {
  const doc = orderDoc(orderId);
  const l = doc.lines.find((x) => x.sku === sku);
  return { doc, l };
}
function suggestedCredit(d, l) {
  if (!l) return 0;
  if (d.type === 'price') return Math.max(0, round2((l.final_price - (d.expected_price || 0)) * (d.qty || l.final_qty || 0)));
  return round2((d.qty || 0) * l.final_price);
}
function disputeView(d, forTeam) {
  const { doc, l } = disputeLine(d.order_id, d.sku);
  const photos = db.prepare('SELECT id, at FROM dispute_photos WHERE dispute_id = ? ORDER BY id').all(d.id);
  const out = { ...d, type_label: DISPUTE_TYPES[d.type], item: l ? { name: l.name, uom: l.uom, ordered: l.qty, delivered: l.final_qty, price: l.final_price } : null, photos };
  if (forTeam) {
    out.suggested_credit = suggestedCredit(d, l);
    out.customer = doc.wholesaler.business_name;
    out.order = { id: doc.order.id, po_number: doc.order.po_number, invoice_number: doc.order.invoice_number, status: doc.order.status, round: doc.round.name };
    const pl = db.prepare(`SELECT l.picked_qty, l.picked_at, l.pick_note, l.packed_qty, l.packed_at, l.pallet, l.pack_note, k.contact_name AS picked_by, p.contact_name AS packed_by
      FROM order_lines l LEFT JOIN users k ON k.id = l.picked_by LEFT JOIN users p ON p.id = l.packed_by WHERE l.order_id = ? AND l.sku = ?`).get(d.order_id, d.sku) || {};
    const o = db.prepare('SELECT o.packing_status, o.packed_at, o.pallet_count, u.contact_name AS packed_by FROM orders o LEFT JOIN users u ON u.id = o.packed_by WHERE o.id = ?').get(d.order_id);
    const extras = db.prepare('SELECT description, qty, source, note, at FROM pack_extras WHERE order_id = ? AND sku = ?').all(d.order_id, d.sku);
    out.packing = { ...pl, order_status: o.packing_status, order_packed_at: o.packed_at, order_packed_by: o.packed_by, pallet_count: o.pallet_count, extras,
      pallet_photos: db.prepare('SELECT id, caption, at FROM pack_photos WHERE order_id = ? ORDER BY id').all(d.order_id) };
    out.resolved_by_name = d.resolved_by ? (db.prepare('SELECT contact_name FROM users WHERE id = ?').get(d.resolved_by) || {}).contact_name : null;
  }
  return out;
}
const myOrder = (req) => {
  const o = db.prepare('SELECT * FROM orders WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!o) throw new HttpError(404, 'Order not found');
  if (!['confirmed', 'invoiced'].includes(o.status)) throw new HttpError(400, 'You can report a problem once your final order is confirmed.');
  return o;
};
const myDispute = (req) => {
  const d = db.prepare('SELECT * FROM disputes WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!d) throw new HttpError(404, 'Not found');
  return d;
};

app.get('/api/my/orders/:id/disputes', requireUser, wrap((req, res) => {
  const o = myOrder(req);
  const doc = orderDoc(o.id);
  const lines = doc.lines.filter((l) => l.final_qty > 0).map((l) => ({ sku: l.sku, name: l.name, uom: l.uom, delivered: l.final_qty, price: l.final_price }));
  db.prepare("DELETE FROM disputes WHERE order_id = ? AND user_id = ? AND status = 'draft' AND created_at < ?").run(o.id, req.user.id, new Date(Date.now() - 864e5).toISOString());
  const disputes = db.prepare('SELECT * FROM disputes WHERE order_id = ? AND user_id = ? ORDER BY id DESC').all(o.id, req.user.id).map((d) => disputeView(d, false));
  res.json({ order: { id: o.id, po_number: o.po_number, invoice_number: o.invoice_number, round: doc.round.name }, lines, disputes });
}));

app.post('/api/my/orders/:id/disputes', requireUser, wrap((req, res) => {
  const o = myOrder(req);
  const b = req.body || {};
  if (!DISPUTE_TYPES[b.type]) throw new HttpError(400, 'Choose what the problem is');
  const { l } = disputeLine(o.id, String(b.sku || ''));
  if (!l || !(l.final_qty > 0)) throw new HttpError(400, 'Pick an item from your order');
  const qty = parseInt(b.qty, 10);
  if (!(qty >= 1 && qty <= l.final_qty)) throw new HttpError(400, `Enter how many cases (1 to ${l.final_qty})`);
  const reason = strOrNull(String(b.reason || '').slice(0, 1000));
  let expected = null;
  if (b.type === 'price') {
    expected = Number(b.expected_price);
    if (!(expected >= 0) || String(b.expected_price ?? '').trim() === '') throw new HttpError(400, 'Enter the price per case you expected');
    if (round2(expected) >= round2(l.final_price)) throw new HttpError(400, `Your invoice price is ${round2(l.final_price).toFixed(2)} a case. Enter the lower price you expected.`);
    if (!reason) throw new HttpError(400, 'Tell us why you expected that price (e.g. the quote or price list you were given)');
    expected = round2(expected);
  }
  if (b.type === 'damaged' && !reason) { /* optional */ }
  const open = db.prepare("SELECT COUNT(*) n FROM disputes WHERE order_id = ? AND sku = ? AND type = ? AND status IN ('draft','open')").get(o.id, l.sku, b.type).n;
  if (open) throw new HttpError(400, 'You already have an open report of this type for this item. We\'ll get back to you on it.');
  const id = db.prepare('INSERT INTO disputes (order_id, user_id, sku, type, qty, expected_price, reason, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(o.id, req.user.id, l.sku, b.type, qty, expected, reason, 'draft', nowIso()).lastInsertRowid;
  res.json({ id, needs_photo: b.type === 'damaged' });
}));

app.post('/api/my/disputes/:id/photos', requireUser, express.raw({ type: '*/*', limit: '13mb' }), wrap((req, res) => {
  const d = myDispute(req);
  if (!['draft', 'open'].includes(d.status)) throw new HttpError(400, 'This report has already been answered.');
  const buf = req.body;
  if (!Buffer.isBuffer(buf) || !buf.length) throw new HttpError(400, 'No photo received');
  if (buf.length > 12 * 1024 * 1024) throw new HttpError(400, 'That photo is too large');
  const mime = sniffMime(buf);
  if (!['image/jpeg', 'image/png'].includes(mime)) throw new HttpError(400, 'Please upload a JPG or PNG photo');
  if (db.prepare('SELECT COUNT(*) n FROM dispute_photos WHERE dispute_id = ?').get(d.id).n >= 10) throw new HttpError(400, 'Up to 10 photos per report');
  const id = db.prepare('INSERT INTO dispute_photos (dispute_id, mime, size, data, at) VALUES (?, ?, ?, ?, ?)').run(d.id, mime, buf.length, buf, nowIso()).lastInsertRowid;
  res.json({ id });
}));
app.get('/api/my/disputes/:id/photos/:pid', requireUser, wrap((req, res) => {
  const d = myDispute(req);
  const p = db.prepare('SELECT * FROM dispute_photos WHERE id = ? AND dispute_id = ?').get(req.params.pid, d.id);
  if (!p) throw new HttpError(404, 'Photo not found');
  res.setHeader('Content-Type', p.mime); res.setHeader('X-Content-Type-Options', 'nosniff'); res.end(p.data);
}));
app.post('/api/my/disputes/:id/submit', requireUser, wrap((req, res) => {
  const d = myDispute(req);
  if (d.status !== 'draft') return res.json({ ok: true });
  const photos = db.prepare('SELECT COUNT(*) n FROM dispute_photos WHERE dispute_id = ?').get(d.id).n;
  if (d.type === 'damaged' && !photos) throw new HttpError(400, 'Add at least one photo of the damage.');
  db.prepare("UPDATE disputes SET status = 'open', submitted_at = ? WHERE id = ?").run(nowIso(), d.id);
  const { l, doc } = disputeLine(d.order_id, d.sku);
  log(`Dispute from ${req.user.business_name} on ${doc.order.invoice_number || doc.order.po_number}: ${DISPUTE_TYPES[d.type]} — ${l ? l.name : d.sku} × ${d.qty}${d.type === 'price' ? ` (expected ${d.expected_price})` : ''}`, { user_id: req.user.id, order_id: d.order_id });
  res.json({ ok: true });
}));
app.delete('/api/my/disputes/:id', requireUser, wrap((req, res) => {
  const d = myDispute(req);
  if (d.status !== 'draft') throw new HttpError(400, 'This report has been sent. Contact us to withdraw it.');
  db.prepare('DELETE FROM disputes WHERE id = ?').run(d.id);
  res.json({ ok: true });
}));

app.get('/api/admin/disputes', requireAdmin, (req, res) => {
  const st = ['open', 'accepted', 'rejected'].includes(req.query.status) ? req.query.status : 'open';
  const list = db.prepare("SELECT * FROM disputes WHERE status = ? ORDER BY submitted_at DESC LIMIT 300").all(st).map((d) => disputeView(d, true));
  const counts = Object.fromEntries(db.prepare("SELECT status, COUNT(*) n FROM disputes WHERE status != 'draft' GROUP BY status").all().map((x) => [x.status, x.n]));
  res.json({ status: st, disputes: list, counts });
});
app.get('/api/admin/dispute-photos/:pid', requireAdmin, wrap((req, res) => {
  const p = db.prepare('SELECT * FROM dispute_photos WHERE id = ?').get(req.params.pid);
  if (!p) throw new HttpError(404, 'Photo not found');
  res.setHeader('Content-Type', p.mime); res.setHeader('X-Content-Type-Options', 'nosniff'); res.end(p.data);
}));
app.post('/api/admin/disputes/:id/resolve', requireOwner, wrap((req, res) => {
  const d = db.prepare("SELECT * FROM disputes WHERE id = ? AND status = 'open'").get(req.params.id);
  if (!d) throw new HttpError(404, 'Not found or already resolved');
  const b = req.body || {};
  const decision = { accept: 'accepted', reject: 'rejected' }[b.decision];
  if (!decision) throw new HttpError(400, 'Choose accept or reject');
  const note = strOrNull(b.note);
  if (decision === 'rejected' && !note) throw new HttpError(400, 'Tell the customer why, e.g. "Packed and photographed on the pallet at 10:42 on Mar 3."');
  const credit = decision === 'accepted' ? round2(Number(b.credit) || 0) : null;
  if (decision === 'accepted' && credit < 0) throw new HttpError(400, 'Credit can\'t be negative');
  db.prepare('UPDATE disputes SET status = ?, credit = ?, resolution = ?, resolved_at = ?, resolved_by = ? WHERE id = ?').run(decision, credit, note, nowIso(), req.user.id, d.id);
  log(`Dispute #${d.id} ${decision}${credit ? ` — credit ${credit.toFixed(2)}` : ''}${note ? ': ' + note : ''}`, { user_id: d.user_id, order_id: d.order_id });
  res.json({ ok: true });
}));

// ---------------- wholesaler API ----------------
app.get('/api/my/rounds', requireUser, (req, res) => {
  const rows = db.prepare(`SELECT r.*, o.id AS order_id, o.status AS order_status, o.po_number, o.invoice_number,
      (SELECT COALESCE(SUM(qty),0) FROM order_lines WHERE order_id = o.id) AS cases
    FROM rounds r LEFT JOIN orders o ON o.round_id = r.id AND o.user_id = ?
    WHERE r.status IN ('open','closed','complete') AND (r.status = 'open' OR o.id IS NOT NULL)
    ORDER BY r.id DESC`).all(req.user.id);
  res.json(rows);
});

app.get('/api/my/rounds/:id', requireUser, wrap((req, res) => {
  const round = getRound(req.params.id);
  if (round.status === 'draft' && req.user.role !== 'admin') throw new HttpError(404, 'Order round not found');
  const o = db.prepare('SELECT * FROM orders WHERE round_id = ? AND user_id = ?').get(round.id, req.user.id);
  const items = db.prepare(`SELECT sku, name, pack, uom, price, flag_note, category, country, COALESCE(expected_arrival, ?) AS expected_arrival
    FROM round_items WHERE round_id = ? AND active = 1 ORDER BY sort`).all(round.expected_arrival, round.id);
  const lines = {};
  if (o) for (const l of db.prepare('SELECT sku, qty FROM order_lines WHERE order_id = ?').all(o.id)) lines[l.sku] = l.qty;
  const history = historyFor(req.user.id, round.id);
  const last = history[0];
  const previous = last ? { name: last.label, date: last.date, qty: last.qty } : { name: null, qty: {} };
  const onForm = new Set(items.map((i) => i.sku));
  const sugAll = suggestionsFrom(history);
  const suggestions = {}; const notOnForm = [];
  for (const [sku, v] of Object.entries(sugAll)) { if (onForm.has(sku)) suggestions[sku] = v; else if (v.qty) notOnForm.push(sku); }
  const requests = o ? db.prepare('SELECT id, description, pack, qty, note, status, sku, reply, created_at FROM product_requests WHERE order_id = ? ORDER BY id').all(o.id) : [];
  res.json({ round, order: o || null, items, lines, previous, suggestions, requests,
    history: history.slice(0, SUGGEST_ORDERS).map((h) => ({ date: h.date, label: h.label })), not_on_form: notOnForm.length,
    editable: isEditable(round, o) });
}));

function isEditable(round, o) {
  if (round.status !== 'open') return false;
  if (round.due_date && today() > round.due_date) return false;
  if (o && ['confirmed', 'invoiced'].includes(o.status)) return false;
  return true;
}

app.put('/api/my/rounds/:id/lines', requireUser, wrap((req, res) => {
  const round = getRound(req.params.id);
  const existing = db.prepare('SELECT * FROM orders WHERE round_id = ? AND user_id = ?').get(round.id, req.user.id);
  if (!isEditable(round, existing)) throw new HttpError(400, 'This order can no longer be changed. Contact us if you need to make a change.');
  const lines = (req.body && req.body.lines) || {};
  const o = existing || getOrCreateOrder(round.id, req.user.id);
  const priceOf = db.prepare('SELECT price FROM round_items WHERE round_id = ? AND sku = ? AND active = 1');
  const up = db.prepare(`INSERT INTO order_lines (order_id, sku, qty, unit_price) VALUES (?, ?, ?, ?)
    ON CONFLICT(order_id, sku) DO UPDATE SET qty = excluded.qty, unit_price = excluded.unit_price`);
  const del = db.prepare('DELETE FROM order_lines WHERE order_id = ? AND sku = ?');
  let unsigned = false;
  db.transaction(() => {
    for (const [sku, raw] of Object.entries(lines)) {
      const q = Math.max(0, Math.min(100000, parseInt(raw, 10) || 0));
      const item = priceOf.get(round.id, sku);
      if (!item) continue;
      if (q === 0) del.run(o.id, sku); else up.run(o.id, sku, q, item.price);
    }
    if (o.status === 'signed') { // any change after signing needs a new signature
      db.prepare("UPDATE orders SET status='draft', signed_at=NULL, signature=NULL, updated_at=datetime('now') WHERE id = ?").run(o.id);
      unsigned = true;
    } else db.prepare("UPDATE orders SET updated_at=datetime('now') WHERE id = ?").run(o.id);
  })();
  if (unsigned) log('Order changed after signing — signature cleared', { user_id: req.user.id, order_id: o.id, round_id: round.id });
  res.json({ ok: true, unsigned, order_id: o.id });
}));

app.put('/api/my/rounds/:id/details', requireUser, wrap((req, res) => {
  const round = getRound(req.params.id);
  const o = getOrCreateOrder(round.id, req.user.id);
  if (!isEditable(round, o)) throw new HttpError(400, 'This order can no longer be changed.');
  db.prepare('UPDATE orders SET customer_ref = ?, wholesaler_notes = ? WHERE id = ?')
    .run(strOrNull(req.body.customer_ref), strOrNull(req.body.wholesaler_notes), o.id);
  res.json({ ok: true });
}));

// wholesaler uploads their filled-in Excel order form to prefill quantities
app.post('/api/my/rounds/:id/import', requireUser, express.raw({ type: '*/*', limit: '15mb' }), wrap(async (req, res) => {
  const parsed = await parseTemplate(req.body);
  const qty = {};
  for (const p of parsed.rows) if (p.order > 0) qty[p.sku] = p.order;
  res.json({ lines: qty, count: Object.keys(qty).length });
}));

app.post('/api/my/rounds/:id/sign', requireUser, wrap((req, res) => {
  const round = getRound(req.params.id);
  const o = db.prepare('SELECT * FROM orders WHERE round_id = ? AND user_id = ?').get(round.id, req.user.id);
  if (!o) throw new HttpError(400, 'Add some items to your order first');
  if (!isEditable(round, o)) throw new HttpError(400, 'This order can no longer be signed.');
  const n = db.prepare('SELECT COUNT(*) c FROM order_lines WHERE order_id = ?').get(o.id).c;
  if (!n) throw new HttpError(400, 'Your order has no items');
  const { name, title, signature, accept } = req.body || {};
  if (!accept) throw new HttpError(400, 'Please accept the terms and conditions');
  if (!name || String(name).trim().length < 2) throw new HttpError(400, 'Please type your full name');
  if (!signature || !String(signature).startsWith('data:image/png;base64,') || signature.length > 400000) throw new HttpError(400, 'Please draw your signature');
  const po = o.po_number || nextNumber('po');
  db.prepare(`UPDATE orders SET status='signed', po_number=?, signed_name=?, signed_title=?, signature=?, signed_at=?, signed_ip=?,
    terms_snapshot=?, updated_at=datetime('now') WHERE id = ?`)
    .run(po, String(name).trim(), strOrNull(title), signature, nowIso(), req.ip, termsText(), o.id);
  log(`PO ${po} signed by ${String(name).trim()}`, { user_id: req.user.id, order_id: o.id, round_id: round.id });
  mail.notify('signed', orderDoc(o.id), baseUrl(req));
  res.json({ ok: true, order_id: o.id, po_number: po });
}));

// documents (PO / confirmation / invoice) — owner or admin
app.get('/api/orders/:id/doc', requireUser, wrap((req, res) => {
  if (!canSeeOrder(req, req.params.id)) throw new HttpError(404, 'Order not found');
  const d = orderDoc(req.params.id);
  if (req.user.role !== 'admin') { delete d.order.signed_ip; }
  res.json(d);
}));

app.get('/api/orders/:id/export.xlsx', requireUser, wrap(async (req, res) => {
  if (!canSeeOrder(req, req.params.id)) throw new HttpError(404, 'Order not found');
  const d = orderDoc(req.params.id);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Order');
  ws.addRow([d.company.name]).font = { bold: true, size: 14 };
  ws.addRow([`${d.wholesaler.business_name || d.wholesaler.username} — ${d.round.name}`]);
  ws.addRow([`PO: ${d.order.po_number || '(not signed)'}   Invoice: ${d.order.invoice_number || '-'}   Status: ${d.order.status}`]);
  ws.addRow([]);
  const hdr = ws.addRow(['Item Number', 'Item Name', 'Pack', 'Unit of Measure', 'Price (order)', 'Cases ordered', 'Units ordered', 'Confirmed cases', 'Confirmed units', 'Difference', 'Reason', 'Best-before', 'Expected arrival', 'Invoice price', 'Line total']);
  hdr.font = { bold: true };
  for (const l of d.lines) ws.addRow([l.sku, l.name, l.pack, l.uom, l.unit_price, l.qty, l.units, l.final_qty, l.final_units, l.difference, l.reason, l.bb_date, l.expected_arrival, l.final_price, l.final_total]);
  ws.addRow([]);
  ws.addRow(['', '', '', '', 'PO total', '', '', '', '', '', '', '', '', '', d.totals.po_total]);
  ws.addRow(['', '', '', '', 'Invoice subtotal', '', '', '', '', '', '', '', '', '', d.totals.subtotal]);
  ws.addRow(['', '', '', '', 'Shipping', '', '', '', '', '', '', '', '', '', d.totals.shipping]);
  ws.addRow(['', '', '', '', d.company.tax_label, '', '', '', '', '', '', '', '', '', d.totals.tax]);
  ws.addRow(['', '', '', '', 'Invoice total', '', '', '', '', '', '', '', '', '', d.totals.total]).font = { bold: true };
  ws.columns.forEach((c, i) => { c.width = [12, 34, 6, 20, 12, 10, 10, 12, 12, 10, 30, 12, 14, 12, 12][i] || 12; });
  await sendWorkbook(res, wb, `${safe(d.wholesaler.business_name || 'order')}-${safe(d.round.name)}.xlsx`);
}));

// ---------------- admin: settings ----------------
app.get('/api/admin/settings', requireOwner, (req, res) => res.json(getSettings()));
app.put('/api/admin/settings', requireOwner, wrap((req, res) => { setSettings(req.body || {}); res.json(getSettings()); }));
app.get('/api/admin/activity', requireOwner, (req, res) => {
  res.json(db.prepare(`SELECT a.*, u.business_name FROM activity a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 200`).all());
});

// ---------------- admin: wholesalers ----------------
app.get('/api/admin/wholesalers', requireAdmin, (req, res) => {
  res.json(db.prepare(`SELECT id, username, business_name, contact_name, email, phone, address, account_code, active, created_at,
    website, verification_status, submitted_at, reviewed_at, resale_cert_expiry, zip_codes, location_check, location_radius, terms_version, affiliates_declared_at,
    (SELECT COUNT(*) FROM documents WHERE user_id = users.id AND status = 'pending') AS pending_docs,
    (SELECT COUNT(*) FROM history_orders WHERE user_id = users.id AND status = 'pending') AS pending_history,
    (SELECT COUNT(DISTINCT kind) FROM documents WHERE user_id = users.id AND status != 'rejected') AS doc_kinds,
    (SELECT COUNT(*) FROM history_orders WHERE user_id = users.id) + (SELECT COUNT(*) FROM orders WHERE user_id = users.id AND status != 'draft') AS history_orders,
    (SELECT MAX(expires) FROM sessions WHERE user_id = users.id) AS last_session
    FROM users WHERE role = 'wholesaler' ORDER BY business_name COLLATE NOCASE`).all().map((w) => ({ ...w, terms_current: w.terms_version === portalTermsVersion() })));
});
function checkZips(raw, required) {
  const zips = parseZips(raw);
  const bad = String(raw || '').split(/[\s,;]+/).filter(Boolean).filter((z) => !/^\d{5}$/.test(z.trim().slice(0, 5)) || !zipInfo(z.trim().slice(0, 5)));
  if (bad.length) throw new HttpError(400, `Unknown ZIP code: ${bad.join(', ')}`);
  if (required && !zips.length) throw new HttpError(400, 'Enter the ZIP code(s) the customer will sign in from, or turn off the location check.');
  return zips.join(', ') || null;
}
const radiusOf = (v) => Math.max(1, Math.min(500, parseInt(v, 10) || Number(getSettings().default_location_radius) || 50));

app.post('/api/admin/wholesalers', requireAdmin, wrap((req, res) => {
  const b = req.body || {};
  const username = String(b.username || '').trim();
  if (!/^[A-Za-z0-9._-]{3,40}$/.test(username)) throw new HttpError(400, 'Username must be 3–40 letters, numbers, dots, dashes or underscores');
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) throw new HttpError(400, 'That username is already taken');
  if (!b.business_name) throw new HttpError(400, 'Business name is required');
  const password = b.password && String(b.password).length >= 8 ? String(b.password) : randomPassword();
  const locCheck = isOwner(req) && b.location_check === false ? 0 : 1;
  const zips = checkZips(b.zip_codes, locCheck);
  const website = b.website ? normalizeWebsite(b.website) : null;
  if (b.website && !website) throw new HttpError(400, 'That website address doesn’t look right');
  const id = db.prepare(`INSERT INTO users (role, username, pw_hash, business_name, contact_name, email, phone, address, account_code,
      zip_codes, location_radius, location_check, website, business_description, license_number, resale_cert_number, resale_cert_state, resale_cert_expiry, created_by)
    VALUES ('wholesaler', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(username, hashPassword(password), b.business_name, strOrNull(b.contact_name),
    strOrNull(b.email), strOrNull(b.phone), strOrNull(b.address), strOrNull(b.account_code), zips, radiusOf(b.location_radius), locCheck, website,
    strOrNull(b.business_description), strOrNull(b.license_number), strOrNull(b.resale_cert_number), strOrNull(b.resale_cert_state), strOrNull(b.resale_cert_expiry), req.user.id).lastInsertRowid;
  log(`Customer account created by ${req.user.contact_name || req.user.username}: ${b.business_name} (${username})${isOwner(req) ? '' : ' — waiting for owner approval'}`, { user_id: id });
  res.json({ id, username, password });
}));

app.put('/api/admin/wholesalers/:id', requireAdmin, wrap((req, res) => {
  const b = req.body || {};
  const cur = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'wholesaler'").get(req.params.id);
  if (!cur) throw new HttpError(404, 'Wholesaler not found');
  const owner = isOwner(req);
  const active = owner && 'active' in b ? (b.active ? 1 : 0) : cur.active;
  const locCheck = owner && 'location_check' in b ? (b.location_check ? 1 : 0) : cur.location_check;
  const zips = 'zip_codes' in b ? checkZips(b.zip_codes, locCheck) : cur.zip_codes;
  const website = 'website' in b ? (b.website ? normalizeWebsite(b.website) : null) : cur.website;
  if (b.website && !website) throw new HttpError(400, 'That website address doesn’t look right');
  const v = (k) => (k in b ? strOrNull(b[k]) : cur[k]);
  if ('edi_id' in b) {
    const e = strOrNull(b.edi_id);
    if (e && !/^[A-Za-z0-9 ._-]{2,15}$/.test(e)) throw new HttpError(400, 'EDI ID must be up to 15 letters or numbers');
    if (e && db.prepare('SELECT 1 FROM users WHERE UPPER(edi_id) = UPPER(?) AND id != ?').get(e, cur.id)) throw new HttpError(400, 'Another customer already has that EDI ID');
    db.prepare('UPDATE users SET edi_id = ?, edi_qualifier = ? WHERE id = ?').run(e, (strOrNull(b.edi_qualifier) || 'ZZ').slice(0, 2).toUpperCase(), cur.id);
  }
  db.prepare(`UPDATE users SET business_name = ?, contact_name = ?, email = ?, phone = ?, address = ?, account_code = ?, active = ?,
      zip_codes = ?, location_radius = ?, location_check = ?, website = ?, business_description = ?, license_number = ?,
      resale_cert_number = ?, resale_cert_state = ?, resale_cert_expiry = ? WHERE id = ?`)
    .run(b.business_name || cur.business_name, v('contact_name'), v('email'), v('phone'), v('address'), v('account_code'), active,
      zips, 'location_radius' in b ? radiusOf(b.location_radius) : cur.location_radius, locCheck, website, v('business_description'),
      v('license_number'), v('resale_cert_number'), v('resale_cert_state'), v('resale_cert_expiry'), cur.id);
  if (!active) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(cur.id);
  res.json(profileOf(cur.id));
}));

app.post('/api/admin/wholesalers/:id/password', requireAdmin, wrap((req, res) => {
  const pw = req.body && req.body.password && String(req.body.password).length >= 8 ? String(req.body.password) : randomPassword();
  const r = db.prepare("UPDATE users SET pw_hash = ? WHERE id = ? AND role = 'wholesaler'").run(hashPassword(pw), req.params.id);
  if (!r.changes) throw new HttpError(404, 'Wholesaler not found');
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(req.params.id);
  res.json({ password: pw });
}));

// ---------------- owner: team members ----------------
app.get('/api/admin/staff', requireOwner, (req, res) => {
  res.json(db.prepare(`SELECT id, username, contact_name, email, phone, active, created_at, (SELECT MAX(expires) FROM sessions WHERE user_id = users.id) AS last_session, role
    FROM users WHERE role IN ('staff','warehouse') ORDER BY role, contact_name COLLATE NOCASE`).all());
});
app.post('/api/admin/staff', requireOwner, wrap((req, res) => {
  const b = req.body || {};
  const username = String(b.username || '').trim();
  if (!/^[A-Za-z0-9._-]{3,40}$/.test(username)) throw new HttpError(400, 'Username must be 3–40 letters, numbers, dots, dashes or underscores');
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) throw new HttpError(400, 'That username is already taken');
  if (!strOrNull(b.contact_name)) throw new HttpError(400, 'Name is required');
  const password = b.password && String(b.password).length >= 8 ? String(b.password) : randomPassword();
  const role = b.role === 'warehouse' ? 'warehouse' : 'staff';
  const id = db.prepare(`INSERT INTO users (role, username, pw_hash, business_name, contact_name, email, phone, verification_status, location_check, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'approved', 0, ?)`).run(role, username, hashPassword(password), getSettings().company_name, b.contact_name.trim(), strOrNull(b.email), strOrNull(b.phone), req.user.id).lastInsertRowid;
  log(`${role === 'warehouse' ? 'Warehouse' : 'Team'} member added: ${b.contact_name} (${username})`, { user_id: id });
  res.json({ id, username, password, role });
}));
app.put('/api/admin/staff/:id', requireOwner, wrap((req, res) => {
  const b = req.body || {};
  const r = db.prepare("UPDATE users SET contact_name = COALESCE(?, contact_name), email = ?, phone = ?, active = ? WHERE id = ? AND role IN ('staff','warehouse')")
    .run(strOrNull(b.contact_name), strOrNull(b.email), strOrNull(b.phone), b.active ? 1 : 0, req.params.id);
  if (!r.changes) throw new HttpError(404, 'Team member not found');
  if (!b.active) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(req.params.id);
  res.json({ ok: true });
}));
app.post('/api/admin/staff/:id/password', requireOwner, wrap((req, res) => {
  const pw = req.body && req.body.password && String(req.body.password).length >= 8 ? String(req.body.password) : randomPassword();
  const r = db.prepare("UPDATE users SET pw_hash = ? WHERE id = ? AND role IN ('staff','warehouse')").run(hashPassword(pw), req.params.id);
  if (!r.changes) throw new HttpError(404, 'Team member not found');
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(req.params.id);
  res.json({ password: pw });
}));

// everything waiting for the owner
app.get('/api/admin/approvals', requireOwner, (req, res) => {
  const customers = db.prepare(`SELECT u.id, u.business_name, u.username, u.verification_status, u.submitted_at, u.created_at, c.contact_name AS created_by_name,
      (SELECT COUNT(DISTINCT kind) FROM documents WHERE user_id = u.id AND status != 'rejected') AS doc_kinds
    FROM users u LEFT JOIN users c ON c.id = u.created_by WHERE u.role = 'wholesaler' AND u.active = 1 AND u.verification_status IN ('pending','not_submitted')
    ORDER BY u.verification_status = 'pending' DESC, u.created_at DESC`).all();
  const documents = db.prepare(`SELECT d.id, d.kind, d.filename, d.size, d.uploaded_at, w.id AS user_id, w.business_name, s.contact_name AS by_name
    FROM documents d JOIN users w ON w.id = d.user_id LEFT JOIN users s ON s.id = d.uploaded_by WHERE d.status = 'pending' ORDER BY d.id DESC`).all();
  const history = db.prepare(`SELECT h.id, h.order_date, h.label, h.created_at, w.id AS user_id, w.business_name, s.contact_name AS by_name,
      (SELECT COUNT(*) FROM history_lines WHERE history_id = h.id) AS lines, (SELECT COALESCE(SUM(qty),0) FROM history_lines WHERE history_id = h.id) AS cases
    FROM history_orders h JOIN users w ON w.id = h.user_id LEFT JOIN users s ON s.id = h.uploaded_by WHERE h.status = 'pending' ORDER BY h.id DESC`).all();
  res.json({ customers, documents, history, count: customers.filter((c) => c.verification_status === 'pending').length + documents.length + history.length });
});

// ---------------- admin: rounds ----------------
app.get('/api/admin/rounds', requireAdmin, (req, res) => {
  res.json(db.prepare(`SELECT r.*,
      (SELECT COUNT(*) FROM round_items WHERE round_id = r.id AND active = 1) AS items,
      (SELECT COUNT(*) FROM orders WHERE round_id = r.id AND status != 'draft') AS signed_orders,
      (SELECT COUNT(*) FROM orders o WHERE round_id = r.id AND status = 'draft' AND EXISTS (SELECT 1 FROM order_lines WHERE order_id = o.id)) AS draft_orders
    FROM rounds r ORDER BY r.id DESC`).all());
});

app.post('/api/admin/rounds', requireOwner, wrap((req, res) => {
  const b = req.body || {};
  if (!b.name) throw new HttpError(400, 'Name is required');
  const id = db.prepare('INSERT INTO rounds (name, due_date, expected_arrival, notes) VALUES (?, ?, ?, ?)')
    .run(b.name, strOrNull(b.due_date), strOrNull(b.expected_arrival), strOrNull(b.notes)).lastInsertRowid;
  if (b.copy_from) { // copy catalogue from an earlier round
    db.prepare(`INSERT INTO round_items (round_id, sku, name, pack, uom, price, flag_note, sort, active, category, country, qb_item)
      SELECT ?, sku, name, pack, uom, price, flag_note, sort, active, category, country, qb_item FROM round_items WHERE round_id = ? AND active = 1`).run(id, b.copy_from);
  }
  log(`Order round created: ${b.name}`, { round_id: id });
  res.json({ id });
}));

app.put('/api/admin/rounds/:id', requireOwner, wrap((req, res) => {
  const r = getRound(req.params.id);
  const b = req.body || {};
  const status = ['draft', 'open', 'closed', 'complete'].includes(b.status) ? b.status : r.status;
  db.prepare('UPDATE rounds SET name = ?, status = ?, due_date = ?, expected_arrival = ?, notes = ?, supplier_po_ref = ? WHERE id = ?')
    .run(b.name ?? r.name, status, strOrNull(b.due_date ?? r.due_date), strOrNull(b.expected_arrival ?? r.expected_arrival),
      strOrNull(b.notes ?? r.notes), strOrNull(b.supplier_po_ref ?? r.supplier_po_ref), r.id);
  if (status !== r.status) log(`Round "${r.name}" status: ${r.status} → ${status}`, { round_id: r.id });
  res.json(getRound(r.id));
}));

app.delete('/api/admin/rounds/:id', requireOwner, wrap((req, res) => {
  const r = getRound(req.params.id);
  const n = db.prepare("SELECT COUNT(*) c FROM orders WHERE round_id = ? AND status != 'draft'").get(r.id).c;
  if (n) throw new HttpError(400, 'This round has signed orders and cannot be deleted. Mark it complete instead.');
  db.prepare('DELETE FROM rounds WHERE id = ?').run(r.id);
  res.json({ ok: true });
}));

// import products from the master template (.xlsx)
app.post('/api/admin/rounds/:id/import', requireAdmin, express.raw({ type: '*/*', limit: '15mb' }), wrap(async (req, res) => {
  const r = getRound(req.params.id);
  const parsed = await parseTemplate(req.body);
  if (!parsed.rows.length) throw new HttpError(400, 'No products found. The first sheet needs "Item Number" and "Item Name" columns.');
  const n = insertRoundItems(r.id, parsed.rows.map((p) => ({ ...p, note: p.note })), { replace: req.query.replace === '1' });
  const noPrice = parsed.rows.filter((p) => p.price == null || p.price === 0).map((p) => `${p.sku} ${p.name}`);
  log(`Imported ${n} products into "${r.name}" (prices from ${parsed.priceSource || 'nowhere'})`, { round_id: r.id });
  res.json({ imported: n, notes: parsed.notes, price_source: parsed.priceSource, no_price: noPrice });
}));

// add one product to a round's list by hand
app.post('/api/admin/rounds/:id/items', requireAdmin, wrap((req, res) => {
  const r = getRound(req.params.id);
  const b = req.body || {};
  const sku = normSku(b.sku);
  if (!sku || !/^[\w.-]{1,40}$/.test(sku)) throw new HttpError(400, 'Enter an item number');
  if (!strOrNull(b.name)) throw new HttpError(400, 'Enter the item name');
  const exists = db.prepare('SELECT active FROM round_items WHERE round_id = ? AND sku = ?').get(r.id, sku);
  if (exists && exists.active) throw new HttpError(400, `Item ${sku} is already on this list`);
  const sort = (db.prepare('SELECT MAX(sort) m FROM round_items WHERE round_id = ?').get(r.id).m ?? -1) + 1;
  insertRoundItems(r.id, [{ sku, name: b.name.trim(), pack: strOrNull(b.pack) || '', uom: strOrNull(b.uom) || '', price: isOwner(req) && Number(b.price) > 0 ? round2(b.price) : 0, note: strOrNull(b.note) || '', category: strOrNull(b.category), country: strOrNull(b.country) }]);
  db.prepare('UPDATE round_items SET sort = ? WHERE round_id = ? AND sku = ?').run(sort, r.id, sku);
  log(`Item added to "${r.name}" by ${req.user.contact_name || req.user.username}: ${sku} ${b.name.trim()}`, { round_id: r.id });
  res.json({ ok: true });
}));

// reload prices only (before each order round, so every wholesaler orders at the same, current price)
app.post('/api/admin/rounds/:id/prices', requireOwner, express.raw({ type: '*/*', limit: '15mb' }), wrap(async (req, res) => {
  const r = getRound(req.params.id);
  const parsed = await parseTemplate(req.body);
  if (!parsed.priceSource) throw new HttpError(400, 'No prices found. The file needs a price column, or a sheet with "Item Number" and "Regular Price for UOM 1".');
  const items = new Map(db.prepare('SELECT sku, name, price FROM round_items WHERE round_id = ? AND active = 1').all(r.id).map((i) => [normSku(i.sku), i]));
  const setPrice = db.prepare('UPDATE round_items SET price = ? WHERE round_id = ? AND sku = ?');
  const setDraft = db.prepare(`UPDATE order_lines SET unit_price = ? WHERE sku = ? AND order_id IN (SELECT id FROM orders WHERE round_id = ? AND status = 'draft')`);
  const out = { updated: [], unchanged: 0, no_price: [], not_in_file: [], draft_lines_updated: 0, price_source: parsed.priceSource };
  const seen = new Set();
  db.transaction(() => {
    for (const p of parsed.rows) {
      const k = normSku(p.sku); const it = items.get(k);
      if (!it || seen.has(k)) continue;
      seen.add(k);
      if (p.price == null || p.price === 0) { out.no_price.push(`${it.sku} ${it.name}`); continue; }
      if (round2(it.price) === p.price) { out.unchanged++; continue; }
      setPrice.run(p.price, r.id, it.sku);
      out.draft_lines_updated += setDraft.run(p.price, it.sku, r.id).changes;
      out.updated.push({ sku: it.sku, name: it.name, old: it.price, new: p.price });
    }
  })();
  for (const [k, it] of items) if (!seen.has(k)) out.not_in_file.push(`${it.sku} ${it.name}`);
  out.signed_orders = db.prepare("SELECT COUNT(*) c FROM orders WHERE round_id = ? AND status != 'draft'").get(r.id).c;
  log(`Reloaded prices for "${r.name}": ${out.updated.length} changed, ${out.unchanged} unchanged`, { round_id: r.id });
  res.json(out);
}));

// Bulk-set expected arrival for every item
app.post('/api/admin/rounds/:id/arrival', requireAdmin, wrap((req, res) => {
  const r = getRound(req.params.id);
  db.prepare('UPDATE rounds SET expected_arrival = ? WHERE id = ?').run(strOrNull(req.body.date), r.id);
  if (req.body.clear_overrides) db.prepare('UPDATE round_items SET expected_arrival = NULL WHERE round_id = ?').run(r.id);
  res.json({ ok: true });
}));

// ---------------- admin: consolidation sheet ----------------
function consolidation(roundId) {
  const round = getRound(roundId);
  const items = db.prepare('SELECT * FROM round_items WHERE round_id = ? AND active = 1 ORDER BY sort').all(roundId);
  const orders = db.prepare(`SELECT o.id, o.status, o.user_id, u.business_name, u.username FROM orders o JOIN users u ON u.id = o.user_id
    WHERE o.round_id = ? AND o.status != 'draft' ORDER BY u.business_name COLLATE NOCASE`).all(roundId);
  const drafts = db.prepare(`SELECT o.id, u.business_name, (SELECT COALESCE(SUM(qty),0) FROM order_lines WHERE order_id = o.id) cases
    FROM orders o JOIN users u ON u.id = o.user_id WHERE o.round_id = ? AND o.status = 'draft'`).all(roundId).filter((d) => d.cases > 0);
  const lines = db.prepare(`SELECT l.order_id, l.sku, l.qty, l.final_qty FROM order_lines l JOIN orders o ON o.id = l.order_id
    WHERE o.round_id = ? AND o.status != 'draft'`).all(roundId);
  const bySku = {};
  for (const l of lines) (bySku[l.sku] ||= []).push(l);
  const rows = [];
  for (const it of items) {
    const ls = bySku[it.sku] || [];
    const total = ls.reduce((a, l) => a + l.qty, 0);
    if (!total && it.supplier_status === 'pending' && it.qty_received == null) { it._empty = true; }
    const per = {};
    for (const l of ls) per[l.order_id] = { qty: l.qty, final: l.final_qty };
    const toOrder = it.qty_to_order ?? total;
    const allocated = ls.reduce((a, l) => a + (l.final_qty ?? 0), 0);
    const allocatedAll = ls.length > 0 && ls.every((l) => l.final_qty != null);
    const diff = ['not_available', 'cancelled'].includes(it.supplier_status) ? (total ? -total : null)
      : it.qty_received == null ? null : it.qty_received - total;
    rows.push({ ...it, total_ordered: total, qty_to_order_eff: toOrder, per, allocated, allocated_all: allocatedAll,
      difference: diff, suggested: suggest(it, total, diff), wholesalers: ls.length, empty: !!it._empty });
  }
  return { round, orders, drafts, rows };
}

function suggest(it, total, diff) {
  if (!total && !it.qty_received) return '';
  if (it.supplier_status === 'not_available') return 'Not available: cancel line for all wholesalers, offer a substitute, or back-order to next round';
  if (it.supplier_status === 'cancelled') return 'Cancelled: set confirmed qty to 0 and tell wholesalers';
  if (it.supplier_status === 'pending') return 'Place this on the supplier order';
  if (it.qty_received == null) return 'Awaiting delivery';
  if (diff === 0) return 'Received in full: allocate as ordered';
  if (diff < 0) return `Short ${-diff}: buy locally to cover, claim credit from supplier, or share stock pro-rata`;
  return `Over ${diff}: hold as stock, offer to wholesalers, or return to supplier`;
}

app.get('/api/admin/rounds/:id/consolidation', requireAdmin, wrap((req, res) => res.json(consolidation(req.params.id))));

const ITEM_FIELDS = { price: 'num', expected_arrival: 'str', supplier_status: 'status', qty_to_order: 'int', ordered_date: 'str',
  qty_received: 'int', source: 'str', received_date: 'str', bb_date: 'str', action: 'str', action_notes: 'str', resolved: 'bool', flag_note: 'str', active: 'bool',
  name: 'str', pack: 'str', uom: 'str', category: 'str', country: 'str' };

app.put('/api/admin/rounds/:id/items/:sku', requireAdmin, wrap((req, res) => {
  const r = getRound(req.params.id);
  if ('price' in (req.body || {}) && !isOwner(req)) throw new HttpError(403, 'Only the owner can change prices');
  const sets = [], vals = [];
  for (const [k, v] of Object.entries(req.body || {})) {
    const t = ITEM_FIELDS[k]; if (!t) continue;
    let val;
    if (t === 'num') val = round2(v);
    else if (t === 'int') val = intOrNull(v);
    else if (t === 'bool') val = v ? 1 : 0;
    else if (t === 'status') { if (!['pending', 'ordered', 'not_available', 'cancelled'].includes(v)) continue; val = v; }
    else val = strOrNull(v);
    sets.push(`${k} = ?`); vals.push(val);
  }
  if (!sets.length) return res.json({ ok: true });
  const before = db.prepare('SELECT price, name FROM round_items WHERE round_id = ? AND sku = ?').get(r.id, req.params.sku);
  db.prepare(`UPDATE round_items SET ${sets.join(', ')} WHERE round_id = ? AND sku = ?`).run(...vals, r.id, req.params.sku);
  if ('price' in req.body && before && round2(req.body.price) !== before.price) {
    // unsigned orders follow the new price; signed POs keep the price they signed for
    db.prepare(`UPDATE order_lines SET unit_price = ? WHERE sku = ? AND order_id IN (SELECT id FROM orders WHERE round_id = ? AND status = 'draft')`).run(round2(req.body.price), req.params.sku, r.id);
    log(`Price changed for ${before.name}: ${before.price} → ${round2(req.body.price)}`, { round_id: r.id });
  }
  res.json(db.prepare('SELECT * FROM round_items WHERE round_id = ? AND sku = ?').get(r.id, req.params.sku));
}));

// ---- receiving in bulk: update many items at once, or from an Excel sheet ----
const SRC_KEYS = { supplier: 'supplier', 'from supplier': 'supplier', 'purchased by us': 'purchased', purchased: 'purchased', us: 'purchased', 'bought by us': 'purchased', 'our stock': 'purchased', 'warehouse stock': 'purchased', 'supplier + purchased': 'mixed', mixed: 'mixed', both: 'mixed' };
const SRC_LABEL = { supplier: 'Supplier', purchased: 'Purchased by us', mixed: 'Supplier + purchased' };
const STATUS_KEYS = { pending: 'pending', 'not yet ordered': 'pending', ordered: 'ordered', 'not available': 'not_available', not_available: 'not_available', cancelled: 'cancelled', canceled: 'cancelled' };
const isoDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null;
function excelDate(v) {
  if (v && typeof v === 'object' && 'result' in v) v = v.result;
  if (v instanceof Date && !isNaN(v)) return v.toISOString().slice(0, 10);
  if (typeof v === 'number' && v > 20000 && v < 80000) return new Date(Math.round((v - 25569) * 864e5)).toISOString().slice(0, 10);
  const t = String(v ?? '').trim(); if (!t) return null;
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/); if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/); if (m) { const y = m[3].length === 2 ? '20' + m[3] : m[3]; return `${y}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`; }
  return undefined; // not a date
}

app.post('/api/admin/rounds/:id/items/batch', requireAdmin, wrap((req, res) => {
  const c = consolidation(req.params.id);
  const b = req.body || {}; const set = b.set || {};
  const skus = Array.isArray(b.skus) ? b.skus.map(String) : [];
  if (!skus.length) throw new HttpError(400, 'Select at least one item');
  const bySku = new Map(c.rows.map((r) => [r.sku, r]));
  const day = (k) => { if (!(k in set) || set[k] === '' || set[k] == null) return undefined; const d = isoDay(set[k]); if (!d) throw new HttpError(400, `Pick a valid date for ${k.replace('_', ' ')}`); return d; };
  const ordered = day('ordered_date'), received = day('received_date'), bb = day('bb_date'), arrival = day('expected_arrival');
  if (set.supplier_status && !STATUS_LABEL[set.supplier_status]) throw new HttpError(400, 'Unknown supplier status');
  if (set.source && !SRC_LABEL[set.source]) throw new HttpError(400, 'Unknown source');
  let n = 0;
  db.transaction(() => {
    for (const sku of skus) {
      const r = bySku.get(sku); if (!r) continue;
      const u = {};
      if (set.supplier_status) u.supplier_status = set.supplier_status;
      if (ordered) { u.ordered_date = ordered; if (!set.supplier_status && r.supplier_status === 'pending') u.supplier_status = 'ordered'; }
      if ((u.supplier_status === 'ordered' || ordered) && r.qty_to_order == null && r.total_ordered) u.qty_to_order = r.total_ordered;
      if (set.received === 'full') {
        if (['not_available', 'cancelled'].includes(u.supplier_status || r.supplier_status)) continue;
        u.qty_received = r.qty_to_order_eff || 0;
        if ((u.supplier_status || r.supplier_status) === 'pending') u.supplier_status = 'ordered';
        if (!received && !r.received_date) u.received_date = today();
      } else if (set.received === 'clear') { u.qty_received = null; u.received_date = null; }
      if (received) u.received_date = received;
      if (set.source) u.source = set.source;
      if (bb) u.bb_date = bb;
      if (arrival) u.expected_arrival = arrival;
      const keys = Object.keys(u); if (!keys.length) continue;
      db.prepare(`UPDATE round_items SET ${keys.map((k) => k + ' = ?').join(', ')} WHERE round_id = ? AND sku = ?`).run(...keys.map((k) => u[k]), c.round.id, sku);
      n++;
    }
  })();
  log(`Bulk update of ${n} item(s) by ${req.user.contact_name || req.user.username}: ${Object.entries(set).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join(', ')}`, { round_id: c.round.id });
  res.json({ updated: n });
}));

app.get('/api/admin/rounds/:id/export/receiving.xlsx', requireAdmin, wrap(async (req, res) => {
  const c = consolidation(req.params.id);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Receiving', { views: [{ state: 'frozen', ySplit: 1, xSplit: 2 }] });
  const cols = [['Item Number', 12], ['Item Name', 38], ['Unit of Measure', 20], ['Customers ordered', 11], ['Qty to order', 10], ['Supplier status', 16], ['Ordered date', 13],
    ['Qty received', 11], ['Received from', 20], ['Received date', 13], ['Best-before date', 14], ['Expected arrival', 14], ['Notes', 30]];
  ws.columns = cols.map(([header, width]) => ({ header, width }));
  ws.getRow(1).font = { bold: true }; ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8F0EA' } };
  const d = (iso) => (iso ? new Date(iso + 'T00:00:00Z') : null);
  for (const r of c.rows) {
    if (!(r.total_ordered > 0 || r.qty_received != null)) continue;
    ws.addRow([r.sku, r.name, r.uom, r.total_ordered, r.qty_to_order_eff, STATUS_LABEL[r.supplier_status] || r.supplier_status, d(r.ordered_date),
      r.qty_received, SRC_LABEL[r.source] || '', d(r.received_date), d(r.bb_date), d(r.expected_arrival), r.action_notes || '']);
  }
  const last = ws.rowCount;
  for (const col of [7, 10, 11, 12]) ws.getColumn(col).numFmt = 'mm/dd/yyyy';
  for (let i = 2; i <= last; i++) {
    ws.getCell(i, 6).dataValidation = { type: 'list', allowBlank: true, formulae: ['"Not yet ordered,Ordered,Not available,Cancelled"'] };
    ws.getCell(i, 9).dataValidation = { type: 'list', allowBlank: true, formulae: ['"Supplier,Purchased by us,Supplier + purchased"'] };
    for (const col of [5, 7, 8, 9, 10, 11, 12, 13]) ws.getCell(i, col).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFBEA' } };
  }
  const help = wb.addWorksheet('How to use');
  ['Fill in the yellow columns, save, and upload this file on Consolidated order → Upload receiving sheet.',
    'Blank cells are left as they are in the app. Type "clear" to empty a cell.',
    'Qty received: a number of cases, or "full" for the full Qty to order.',
    'Received from: Supplier, Purchased by us, or Supplier + purchased.',
    'Dates: any normal date, e.g. 12/01/2027.',
    'Don\'t change the Item Number column; rows are matched on it. Other columns (names, customer totals) are ignored.'].forEach((t) => help.addRow([t]));
  help.getColumn(1).width = 110;
  await sendWorkbook(res, wb, `${safe(c.round.name)}-receiving.xlsx`);
}));

app.post('/api/admin/rounds/:id/import/receiving', requireAdmin, express.raw({ type: '*/*', limit: '15mb' }), wrap(async (req, res) => {
  const c = consolidation(req.params.id);
  const bySku = new Map(c.rows.map((r) => [normSku(r.sku), r]));
  const H = { sku: ['item number', 'item no', 'sku', 'item #', 'item code'], qty_to_order: ['qty to order', 'quantity to order', 'cases to order'], supplier_status: ['supplier status', 'status'],
    ordered_date: ['ordered date', 'date ordered', 'ordered on', 'order date'], qty_received: ['qty received', 'quantity received', 'received qty', 'cases received', 'received'],
    source: ['received from', 'source', 'from'], received_date: ['received date', 'date received', 'received on'], bb_date: ['best-before date', 'best before date', 'best-before', 'best before', 'bb date', 'bb', 'expiry', 'expiry date'],
    expected_arrival: ['expected arrival', 'arrival date', 'eta'], action_notes: ['notes', 'note', 'action notes'] };
  let cols = null; const changes = []; const errors = []; const unknown = [];
  await streamSheets(req.body, (i) => {
    if (i > 0) return null;
    return { row(v, rn) {
      if (!cols) {
        if (rn > 15) return;
        const map = {};
        v.forEach((val, cn) => { const t = cellTxt(val).trim().toLowerCase().replace(/\s+/g, ' '); for (const [k, names] of Object.entries(H)) if (!map[k] && names.includes(t)) map[k] = cn; });
        if (map.sku && Object.keys(map).length > 1) cols = map;
        return;
      }
      const sku = normSku(cellTxt(v[cols.sku])); if (!sku) return;
      const r = bySku.get(sku); if (!r) { unknown.push(sku); return; }
      const u = {}; const bad = (msg) => errors.push(`Row ${rn} (${sku}): ${msg}`);
      const raw = (k) => (cols[k] ? v[cols[k]] : undefined);
      const txt = (k) => cellTxt(raw(k)).trim();
      for (const k of ['qty_to_order', 'qty_received']) {
        const t = txt(k); if (!t) continue;
        if (t.toLowerCase() === 'clear') { u[k] = null; continue; }
        if (k === 'qty_received' && /^(full|all|in full)$/i.test(t)) { u[k] = r.qty_to_order_eff || 0; continue; }
        const n = Number(t); if (!Number.isInteger(n) || n < 0) { bad(`"${t}" isn't a whole number of cases`); continue; }
        u[k] = n;
      }
      const st = txt('supplier_status').toLowerCase(); if (st) { if (STATUS_KEYS[st]) u.supplier_status = STATUS_KEYS[st]; else bad(`unknown supplier status "${txt('supplier_status')}"`); }
      const so = txt('source').toLowerCase(); if (so) { if (so === 'clear') u.source = null; else if (SRC_KEYS[so]) u.source = SRC_KEYS[so]; else bad(`unknown "Received from" value "${txt('source')}"`); }
      for (const k of ['ordered_date', 'received_date', 'bb_date', 'expected_arrival']) {
        const rv = raw(k); const t = cellTxt(rv).trim(); if (!t) continue;
        if (t.toLowerCase() === 'clear') { u[k] = null; continue; }
        const dd = excelDate(rv); if (dd) u[k] = dd; else bad(`"${t}" isn't a date`);
      }
      const nt = txt('action_notes'); if (nt) u.action_notes = nt.toLowerCase() === 'clear' ? null : nt.slice(0, 500);
      if ('qty_received' in u && u.qty_received != null && !('received_date' in u) && !r.received_date) u.received_date = today();
      if ('qty_received' in u && u.qty_received != null && (u.supplier_status || r.supplier_status) === 'pending') u.supplier_status = 'ordered';
      if ('qty_received' in u && u.qty_received == null && !('received_date' in u)) u.received_date = null;
      if ('qty_to_order' in u && r.qty_to_order == null && u.qty_to_order === r.qty_to_order_eff) delete u.qty_to_order; // just showing the default
      const diff = Object.keys(u).filter((k) => (u[k] ?? null) !== (r[k] ?? null));
      if (diff.length) changes.push({ sku: r.sku, u: Object.fromEntries(diff.map((k) => [k, u[k]])) });
    } };
  });
  if (!cols) throw new HttpError(400, 'Could not find the columns. Use the receiving sheet downloaded from this page: it needs an "Item Number" column plus columns such as "Qty received" or "Best-before date".');
  if (req.query.preview === '1') return res.json({ preview: true, changes: changes.length, errors, unknown });
  db.transaction(() => {
    for (const ch of changes) { const ks = Object.keys(ch.u); db.prepare(`UPDATE round_items SET ${ks.map((k) => k + ' = ?').join(', ')} WHERE round_id = ? AND sku = ?`).run(...ks.map((k) => ch.u[k]), c.round.id, ch.sku); }
  })();
  log(`Receiving sheet uploaded by ${req.user.contact_name || req.user.username}: ${changes.length} item(s) updated${errors.length ? `, ${errors.length} problem(s)` : ''}`, { round_id: c.round.id });
  res.json({ updated: changes.length, errors, unknown });
}));

// Mark every ordered-but-pending line as ordered with the supplier today
app.post('/api/admin/rounds/:id/mark-ordered', requireAdmin, wrap((req, res) => {
  const c = consolidation(req.params.id);
  const up = db.prepare("UPDATE round_items SET supplier_status = 'ordered', ordered_date = ?, qty_to_order = COALESCE(qty_to_order, ?) WHERE round_id = ? AND sku = ?");
  let n = 0;
  db.transaction(() => { for (const row of c.rows) if (row.total_ordered > 0 && row.supplier_status === 'pending') { up.run(req.body.date || today(), row.total_ordered, c.round.id, row.sku); n++; } })();
  res.json({ updated: n });
}));

// Allocation: share received stock across wholesalers
function allocateSku(roundId, sku, { overwrite = false } = {}) {
  const it = db.prepare('SELECT * FROM round_items WHERE round_id = ? AND sku = ?').get(roundId, sku);
  const ls = db.prepare(`SELECT l.order_id, l.qty, l.final_qty, o.status FROM order_lines l JOIN orders o ON o.id = l.order_id
    WHERE o.round_id = ? AND l.sku = ? AND o.status != 'draft' ORDER BY l.qty DESC, l.order_id`).all(roundId, sku);
  const eligible = ls.filter((l) => l.status === 'signed' && (overwrite || l.final_qty == null));
  if (!eligible.length) return 0;
  let available;
  if (['not_available', 'cancelled'].includes(it.supplier_status)) available = 0;
  else if (it.qty_received == null) return 0; // nothing received yet
  else available = it.qty_received - ls.filter((l) => !eligible.includes(l)).reduce((a, l) => a + (l.final_qty ?? 0), 0);
  available = Math.max(0, available);
  const total = eligible.reduce((a, l) => a + l.qty, 0);
  const out = new Map();
  if (available >= total) eligible.forEach((l) => out.set(l.order_id, l.qty));
  else {
    let used = 0;
    const shares = eligible.map((l) => { const exact = (l.qty * available) / total; const base = Math.floor(exact); used += base; return { l, base, frac: exact - base }; });
    shares.sort((a, b) => b.frac - a.frac || b.l.qty - a.l.qty);
    for (let i = 0; i < shares.length && used < available; i++) { shares[i].base += 1; used += 1; }
    shares.forEach((s) => out.set(s.l.order_id, Math.min(s.base, s.l.qty)));
  }
  const up = db.prepare('UPDATE order_lines SET final_qty = ? WHERE order_id = ? AND sku = ?');
  for (const [oid, q] of out) up.run(q, oid, sku);
  return out.size;
}

app.post('/api/admin/rounds/:id/allocate', requireAdmin, wrap((req, res) => {
  const r = getRound(req.params.id);
  const skus = req.body.sku ? [req.body.sku] : db.prepare('SELECT sku FROM round_items WHERE round_id = ?').all(r.id).map((x) => x.sku);
  let n = 0;
  db.transaction(() => { for (const s of skus) n += allocateSku(r.id, s, { overwrite: !!req.body.overwrite }); })();
  log(`Auto-allocation run (${n} lines)`, { round_id: r.id });
  res.json({ lines: n });
}));

app.get('/api/admin/rounds/:id/items/:sku/allocation', requireAdmin, wrap((req, res) => {
  const r = getRound(req.params.id);
  const item = db.prepare('SELECT * FROM round_items WHERE round_id = ? AND sku = ?').get(r.id, req.params.sku);
  const lines = db.prepare(`SELECT l.*, o.status, u.business_name FROM order_lines l JOIN orders o ON o.id = l.order_id JOIN users u ON u.id = o.user_id
    WHERE o.round_id = ? AND l.sku = ? AND o.status != 'draft' ORDER BY u.business_name COLLATE NOCASE`).all(r.id, req.params.sku);
  res.json({ item, lines });
}));

app.put('/api/admin/orders/:id/lines/:sku', requireAdmin, wrap((req, res) => {
  const b = req.body || {};
  const sets = [], vals = [];
  if ('final_qty' in b) { sets.push('final_qty = ?'); vals.push(intOrNull(b.final_qty)); }
  if ('line_note' in b) { sets.push('line_note = ?'); vals.push(strOrNull(b.line_note)); }
  if ('invoice_price' in b) { sets.push('invoice_price = ?'); vals.push(b.invoice_price === '' || b.invoice_price == null ? null : round2(b.invoice_price)); }
  if ('qty' in b) { sets.push('qty = ?'); vals.push(Math.max(0, parseInt(b.qty, 10) || 0)); }
  if (!sets.length) return res.json({ ok: true });
  db.prepare(`UPDATE order_lines SET ${sets.join(', ')} WHERE order_id = ? AND sku = ?`).run(...vals, req.params.id, req.params.sku);
  res.json({ ok: true });
}));

// ---------------- admin: orders, confirmations, invoices ----------------
app.get('/api/admin/rounds/:id/orders', requireAdmin, wrap((req, res) => {
  const r = getRound(req.params.id);
  const rows = db.prepare(`SELECT o.*, u.business_name, u.username, u.email,
      (SELECT COALESCE(SUM(qty),0) FROM order_lines WHERE order_id = o.id) AS cases,
      (SELECT COALESCE(SUM(qty*unit_price),0) FROM order_lines WHERE order_id = o.id) AS po_total,
      (SELECT COUNT(*) FROM order_lines WHERE order_id = o.id AND final_qty IS NULL) AS unallocated,
      (SELECT COUNT(*) FROM order_lines WHERE order_id = o.id) AS line_count
    FROM orders o JOIN users u ON u.id = o.user_id WHERE o.round_id = ? ORDER BY u.business_name COLLATE NOCASE`).all(r.id);
  for (const o of rows) { delete o.signature; const d = orderDoc(o.id); o.invoice_subtotal = d.totals.subtotal; o.invoice_total = d.totals.total; o.tax = d.totals.tax; }
  // wholesalers with no order yet
  const missing = db.prepare(`SELECT id, business_name, username, email FROM users WHERE role='wholesaler' AND active=1
    AND id NOT IN (SELECT user_id FROM orders WHERE round_id = ? AND EXISTS (SELECT 1 FROM order_lines WHERE order_id = orders.id))
    ORDER BY business_name COLLATE NOCASE`).all(r.id);
  res.json({ round: r, orders: rows, missing });
}));

app.put('/api/admin/orders/:id', requireOwner, wrap((req, res) => {
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
  if (!o) throw new HttpError(404, 'Order not found');
  const b = req.body || {};
  const f = {
    shipping_cost: 'shipping_cost' in b ? round2(b.shipping_cost) : o.shipping_cost,
    delivery_date: 'delivery_date' in b ? strOrNull(b.delivery_date) : o.delivery_date,
    confirmation_notes: 'confirmation_notes' in b ? strOrNull(b.confirmation_notes) : o.confirmation_notes,
    invoice_due: 'invoice_due' in b ? strOrNull(b.invoice_due) : o.invoice_due,
    paid: 'paid' in b ? (b.paid ? 1 : 0) : o.paid,
  };
  f.paid_date = f.paid ? (o.paid_date || today()) : null;
  db.prepare('UPDATE orders SET shipping_cost=?, delivery_date=?, confirmation_notes=?, invoice_due=?, paid=?, paid_date=? WHERE id=?')
    .run(f.shipping_cost, f.delivery_date, f.confirmation_notes, f.invoice_due, f.paid, f.paid_date, o.id);
  res.json({ ok: true });
}));

// reopen: send back to the wholesaler (clears signature) or step back from confirmed
app.post('/api/admin/orders/:id/status', requireOwner, wrap((req, res) => {
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
  if (!o) throw new HttpError(404, 'Order not found');
  const to = req.body.status;
  if (to === 'draft') db.prepare("UPDATE orders SET status='draft', signature=NULL, signed_at=NULL WHERE id = ?").run(o.id);
  else if (to === 'signed') db.prepare("UPDATE orders SET status='signed', confirmed_at=NULL WHERE id = ?").run(o.id);
  else if (to === 'confirmed' && o.status === 'invoiced') db.prepare("UPDATE orders SET status='confirmed' WHERE id = ?").run(o.id);
  else throw new HttpError(400, 'Unsupported status change');
  log(`Order status set back to ${to}`, { order_id: o.id, round_id: o.round_id, user_id: o.user_id });
  res.json({ ok: true });
}));

app.post('/api/admin/orders/:id/confirm', requireOwner, wrap((req, res) => {
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
  if (!o) throw new HttpError(404, 'Order not found');
  if (o.status !== 'signed') throw new HttpError(400, o.status === 'draft' ? 'The wholesaler has not signed this PO yet' : 'Already confirmed');
  const pending = db.prepare('SELECT COUNT(*) c FROM order_lines WHERE order_id = ? AND final_qty IS NULL').get(o.id).c;
  if (pending && !req.body.force) throw new HttpError(409, `${pending} line(s) have no confirmed quantity yet`);
  const round = getRound(o.round_id);
  db.transaction(() => {
    if (pending) db.prepare("UPDATE order_lines SET final_qty = 0, line_note = COALESCE(line_note, 'Not supplied in this shipment') WHERE order_id = ? AND final_qty IS NULL").run(o.id);
    db.prepare("UPDATE orders SET status='confirmed', confirmed_at=?, delivery_date=COALESCE(delivery_date, ?) WHERE id = ?").run(nowIso(), round.expected_arrival, o.id);
  })();
  log(`Final order confirmed${o.po_number ? ' for ' + o.po_number : ''}`, { order_id: o.id, round_id: o.round_id, user_id: o.user_id });
  mail.notify('confirmed', orderDoc(o.id), baseUrl(req));
  res.json({ ok: true });
}));

app.post('/api/admin/orders/:id/invoice', requireOwner, wrap((req, res) => {
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
  if (!o) throw new HttpError(404, 'Order not found');
  if (!['confirmed', 'invoiced'].includes(o.status)) throw new HttpError(400, 'Confirm the final order before invoicing');
  const s = getSettings();
  const inv = o.invoice_number || nextNumber('invoice');
  const date = req.body.date || o.invoice_date || today();
  const due = new Date(date + 'T00:00:00Z'); due.setUTCDate(due.getUTCDate() + (parseInt(s.payment_days, 10) || 14));
  db.transaction(() => {
    // lock in the current price for each line unless one was set by hand
    db.prepare(`UPDATE order_lines SET invoice_price = COALESCE(invoice_price,
      (SELECT price FROM round_items WHERE round_id = ? AND sku = order_lines.sku)) WHERE order_id = ?`).run(o.round_id, o.id);
    db.prepare("UPDATE orders SET status='invoiced', invoice_number=?, invoice_date=?, invoice_due=COALESCE(invoice_due, ?) WHERE id = ?")
      .run(inv, date, due.toISOString().slice(0, 10), o.id);
  })();
  log(`Invoice ${inv} issued`, { order_id: o.id, round_id: o.round_id, user_id: o.user_id });
  mail.notify('invoiced', orderDoc(o.id), baseUrl(req));
  res.json({ ok: true, invoice_number: inv });
}));

// ---------------- Excel exports ----------------
app.get('/api/admin/rounds/:id/export/consolidation.xlsx', requireAdmin, wrap(async (req, res) => {
  const c = consolidation(req.params.id);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Consolidated order', { views: [{ state: 'frozen', xSplit: 3, ySplit: 3 }] });
  ws.addRow([`${c.round.name} — consolidated order`]).font = { bold: true, size: 14 };
  ws.addRow([`Due ${c.round.due_date || '-'} · Expected arrival ${c.round.expected_arrival || '-'} · ${c.orders.length} signed orders · exported ${today()}`]);
  const who = c.orders.map((o) => o.business_name || o.username);
  const head = ['Item Number', 'Item Name', 'Unit of Measure', 'Price', ...who, 'Total ordered', 'Qty to order', 'Supplier status', 'Ordered date',
    'Qty received', 'Source', 'Received date', 'Difference', 'Suggested action', 'Action taken', 'Action notes', 'Resolved', 'Best-before', 'Expected arrival', 'Allocated'];
  const hr = ws.addRow(head); hr.font = { bold: true }; hr.alignment = { wrapText: true, vertical: 'top' };
  for (const r of c.rows) {
    if (r.empty && req.query.all !== '1') continue;
    const row = ws.addRow([r.sku, r.name, r.uom, r.price, ...c.orders.map((o) => (r.per[o.id] ? r.per[o.id].qty : null)), r.total_ordered, r.qty_to_order_eff,
      STATUS_LABEL[r.supplier_status], r.ordered_date, r.qty_received, SOURCE_LABEL[r.source] || r.source, r.received_date, r.difference, r.suggested, r.action, r.action_notes,
      r.resolved ? 'Yes' : '', r.bb_date, r.expected_arrival || c.round.expected_arrival, r.allocated]);
    if (r.difference != null && r.difference !== 0) row.getCell(head.indexOf('Difference') + 1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: r.difference < 0 ? 'FFFDE2E1' : 'FFFFF4CC' } };
  }
  ws.getColumn(2).width = 34; ws.getColumn(3).width = 20; ws.getColumn(head.indexOf('Suggested action') + 1).width = 40; ws.getColumn(head.indexOf('Action notes') + 1).width = 30;
  ws.autoFilter = { from: { row: 3, column: 1 }, to: { row: 3, column: head.length } };
  await sendWorkbook(res, wb, `${safe(c.round.name)}-consolidated.xlsx`);
}));

app.get('/api/admin/rounds/:id/export/supplier.xlsx', requireAdmin, wrap(async (req, res) => {
  const c = consolidation(req.params.id);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Supplier order');
  ws.addRow([`${getSettings().company_name} — supplier order — ${c.round.name}`]).font = { bold: true, size: 14 };
  ws.addRow([`Ref ${c.round.supplier_po_ref || '-'} · ${today()}`]);
  ws.addRow([]);
  const h = ws.addRow(['Item Number', 'Item Name', 'Pack', 'Unit of Measure', 'Cases', 'Units', 'Cost', 'Line total']); h.font = { bold: true };
  let tot = 0, cases = 0;
  for (const r of c.rows) {
    const q = r.qty_to_order_eff; if (!q || ['not_available', 'cancelled'].includes(r.supplier_status)) continue;
    const lt = round2(q * r.price); tot += lt; cases += q;
    ws.addRow([r.sku, r.name, r.pack, r.uom, q, q * (parseInt(r.pack, 10) || 1), r.price, lt]);
  }
  ws.addRow([]); ws.addRow(['', 'TOTAL', '', '', cases, '', '', round2(tot)]).font = { bold: true };
  ws.getColumn(2).width = 36; ws.getColumn(4).width = 20;
  await sendWorkbook(res, wb, `${safe(c.round.name)}-supplier-order.xlsx`);
}));

app.get('/api/admin/rounds/:id/export/invoices.xlsx', requireOwner, wrap(async (req, res) => {
  const r = getRound(req.params.id);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Invoices');
  const h = ws.addRow(['Wholesaler', 'PO', 'Status', 'Cases ordered', 'Cases confirmed', 'Goods', 'Shipping', 'Tax', 'Total', 'Invoice', 'Invoice date', 'Due', 'Paid']); h.font = { bold: true };
  for (const o of db.prepare('SELECT id FROM orders WHERE round_id = ? AND status != \'draft\'').all(r.id)) {
    const d = orderDoc(o.id);
    ws.addRow([d.wholesaler.business_name, d.order.po_number, d.order.status, d.totals.cases, d.totals.final_cases, d.totals.subtotal, d.totals.shipping, d.totals.tax, d.totals.total,
      d.order.invoice_number, d.order.invoice_date, d.order.invoice_due, d.order.paid ? 'Yes' : '']);
  }
  ws.getColumn(1).width = 28;
  await sendWorkbook(res, wb, `${safe(r.name)}-invoices.xlsx`);
}));

const SOURCE_LABEL = { supplier: 'Supplier', purchased: 'Purchased by us', mixed: 'Supplier + purchased' };
const STATUS_LABEL = { pending: 'Not yet ordered', ordered: 'Ordered', not_available: 'Not available', cancelled: 'Cancelled' };

// ---------------- Excel template parsing ----------------
// ---- spreadsheet reading ----
// Order forms can be large (a hidden item export with thousands of rows and 100+ columns), so workbooks are
// streamed row by row instead of loaded whole; loading them whole runs the server out of memory.
const cellTxt = (v) => {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object') { if (v.richText) return v.richText.map((t) => t.text).join(''); if ('result' in v) return String(v.result ?? ''); if (v.text) return String(v.text); if (v.error) return ''; }
  return String(v);
};
const cellNum = (v) => { if (v && typeof v === 'object' && 'result' in v) v = v.result; const n = Number(String(v ?? '').replace(/[^0-9.\-]/g, '')); return Number.isFinite(n) ? n : 0; };
// visit(sheetIndex, sheetName) returns { row(values, rowNumber) } or null to skip that sheet. values is 1-indexed.
async function streamSheets(buf, visit) {
  if (!buf || !buf.length) throw new HttpError(400, 'No file received');
  if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) throw new HttpError(400, 'That file could not be read. Please upload an .xlsx file (in Google Sheets: File → Download → Microsoft Excel).');
  const { Readable } = require('stream');
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(Readable.from([buf]), { sharedStrings: 'cache', hyperlinks: 'ignore', styles: 'ignore', worksheets: 'emit', entries: 'emit' });
  let idx = 0;
  try {
    for await (const ws of reader) {
      const h = visit(idx, ws.name || `Sheet ${idx + 1}`); idx++;
      for await (const row of ws) { if (h) h.row(row.values || [], row.number); }
    }
  } catch (e) {
    if (e instanceof HttpError) throw e;
    console.error('xlsx read failed:', e.message);
    throw new HttpError(400, 'That file could not be read. Please upload an .xlsx file.');
  }
}

async function parseTemplate(buf) {
  let headerRow = null, cols = {}, maxKnown = 0, priceSource = null;
  const pre = []; const notes = []; const rows = []; const priceMap = new Map();
  await streamSheets(buf, (i, name) => {
    if (i === 0) {
      return { row(v, rn) {
        if (!headerRow) {
          const map = {};
          v.forEach((val, cn) => {
            const t = cellTxt(val).trim().toLowerCase();
            if (t === 'item number' || t === 'item no' || t === 'sku') map.sku = cn;
            else if (t === 'item name' || t === 'description') map.name = cn;
            else if (t === 'attribute' || t === 'pack') map.pack = cn;
            else if (t.startsWith('unit of measure')) map.uom = cn;
            else if (t.includes('cost') || t.includes('price')) { map.price = cn; map.priceName = cellTxt(val).trim(); }
            else if (t === 'order' || t === 'qty' || t === 'quantity') map.order = cn;
            else if (t === 'category' || t === 'department' || t === 'product category') map.category = cn;
            else if (t === 'country' || t === 'country of origin' || t === 'origin') map.country = cn;
          });
          if (map.sku && map.name) {
            headerRow = rn; cols = map; maxKnown = Math.max(...['sku', 'name', 'pack', 'uom', 'price', 'order', 'category', 'country'].map((k) => map[k] || 0));
            if (map.price) priceSource = `"${map.priceName}" column`;
            notes.push(...pre);
          } else if (pre.length < 50) { const t = v.map(cellTxt).filter(Boolean).join(' ').trim(); if (t) pre.push(t); }
          return;
        }
        const sku = cellTxt(v[cols.sku]).trim(), nm = cellTxt(v[cols.name]).trim();
        if (!sku || !nm) return;
        let note = '';
        for (let c = maxKnown + 1; c <= maxKnown + 6; c++) { const t = cellTxt(v[c]).trim(); if (t.length > 12 && isNaN(Number(t))) { note = t; break; } }
        rows.push({ sku, name: nm, pack: cols.pack ? cellTxt(v[cols.pack]).trim() : '', uom: cols.uom ? cellTxt(v[cols.uom]).trim() : '',
          price: cols.price ? round2(cellNum(v[cols.price])) : null, note, order: cols.order ? Math.max(0, Math.round(cellNum(v[cols.order]))) : 0,
          category: cols.category ? cellTxt(v[cols.category]).trim() || null : null, country: cols.country ? cellTxt(v[cols.country]).trim() || null : null });
      } };
    }
    // The order form often has no price column. Then take the case price from another sheet that has
    // "Item Number" and "Regular Price for UOM 1" (the item export).
    if (cols.price || priceSource) return null;
    let skuCol = 0, priceCol = 0, hdr = 0;
    return { row(v, rn) {
      if (priceSource && !hdr) return;
      if (!hdr) {
        if (rn > 10) return;
        let s = 0, p = 0, prefer = 0, pname = '';
        v.forEach((val, cn) => {
          const t = cellTxt(val).trim().toLowerCase();
          if (t === 'item number') s = cn;
          else if (t === 'regular price for uom 1') { p = cn; prefer = 2; pname = cellTxt(val).trim(); }
          else if (t === 'regular price' && prefer < 1) { p = cn; prefer = 1; pname = cellTxt(val).trim(); }
        });
        if (s && p) { hdr = rn; skuCol = s; priceCol = p; priceSource = `"${pname}" on sheet "${name}"`; }
        return;
      }
      const k = normSku(cellTxt(v[skuCol])); const pv = v[priceCol];
      if (k && pv != null && pv !== '' && cellNum(pv) > 0) priceMap.set(k, round2(cellNum(pv)));
    } };
  });
  if (!headerRow) return { rows: [], notes, priceSource: null };
  if (!cols.price) for (const r of rows) { const k = normSku(r.sku); r.price = priceMap.has(k) ? priceMap.get(k) : null; }
  return { rows, notes, priceSource };
}

async function parseHistory(buf) {
  const toDate = (v) => {
    if (v && typeof v === 'object' && 'result' in v) v = v.result;
    if (v instanceof Date && !isNaN(v)) return v.toISOString().slice(0, 10);
    if (typeof v === 'number' && v > 20000 && v < 80000) return new Date(Math.round((v - 25569) * 864e5)).toISOString().slice(0, 10);
    const t = String(v ?? '').trim(); if (!t) return null;
    let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/); if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
    m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/); if (m) { const y = m[3].length === 2 ? '20' + m[3] : m[3]; return `${y}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`; }
    const d = new Date(t); return isNaN(d) ? null : d.toISOString().slice(0, 10);
  };
  const QTY = ['order', 'orders', 'qty', 'quantity', 'cases', 'qty ordered', 'quantity ordered', 'order qty', 'cases ordered', 'ordered', 'qty (cases)', 'confirmed cases', 'cases shipped', 'qty shipped', 'quantity shipped'];
  const DATE = ['date', 'order date', 'invoice date', 'ship date', 'po date', 'shipped date'];
  let found = null; const rows = [];
  await streamSheets(buf, () => {
    if (found) return null;
    let cols = null;
    return { row(v, rn) {
      if (found && !cols) return;
      if (!cols) {
        if (rn > 30) return;
        const map = {};
        v.forEach((val, cn) => {
          const t = cellTxt(val).trim().toLowerCase().replace(/\s+/g, ' ');
          if (['item number', 'item no', 'item #', 'item', 'sku', 'product code', 'item code'].includes(t) && !map.sku) map.sku = cn;
          else if (['item name', 'description', 'product', 'product name', 'item description'].includes(t) && !map.name) map.name = cn;
          else if (QTY.includes(t) && !map.qty) { map.qty = cn; map.qtyName = t; }
          else if (DATE.includes(t) && !map.date) { map.date = cn; map.dateName = t; }
        });
        if (map.sku && map.qty) { cols = map; found = map; }
        return;
      }
      const sku = normSku(cellTxt(v[cols.sku]));
      const qty = Math.round(cellNum(v[cols.qty]));
      if (!sku || !(qty > 0)) return;
      rows.push({ sku, qty, name: cols.name ? cellTxt(v[cols.name]).trim() : '', date: cols.date ? toDate(v[cols.date]) : null });
    } };
  });
  if (!found) throw new HttpError(400, 'Could not find the columns. The sheet needs an "Item Number" column and a quantity column such as "Order", "Qty" or "Cases".');
  return { rows, qtyColumn: found.qtyName, dateColumn: found.dateName || null };
}
const normSku = (v) => String(v ?? '').trim().replace(/\.0+$/, '');

async function sendWorkbook(res, wb, filename) {
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  await wb.xlsx.write(res); res.end();
}
const safe = (s) => String(s || 'file').replace(/[^A-Za-z0-9 _.-]/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'file';
const baseUrl = (req) => process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;

// ---------------- pages ----------------
app.use(express.static(path.join(__dirname, 'public'), { index: false, extensions: ['html'] }));
app.get('/', (req, res) => {
  if (!req.user) return res.redirect('/login');
  res.redirect({ admin: '/admin', staff: '/admin', warehouse: '/packing' }[req.user.role] || '/portal');
});
app.get('/healthz', (req, res) => res.send('ok'));

// errors
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
app.use((err, req, res, next) => {
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? 'Something went wrong on the server' : err.message });
});

const PORT = process.env.PORT || 3000;
if (require.main === module) app.listen(PORT, () => console.log(`Wholesale portal running on http://localhost:${PORT}`));
module.exports = app;
