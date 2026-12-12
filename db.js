// Database setup (SQLite). The file lives in DATA_DIR (default ./data).
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const Database = require('better-sqlite3');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new Database(path.join(DATA_DIR, 'portal.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  role TEXT NOT NULL CHECK (role IN ('admin','wholesaler')),
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  pw_hash TEXT NOT NULL,
  business_name TEXT, contact_name TEXT, email TEXT, phone TEXT, address TEXT,
  account_code TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS rounds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','open','closed','complete')),
  due_date TEXT,
  expected_arrival TEXT,
  notes TEXT,
  supplier_po_ref TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One row per product per round. Holds the catalogue snapshot AND the
-- consolidation / receiving columns for that product.
CREATE TABLE IF NOT EXISTS round_items (
  round_id INTEGER NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  pack TEXT,
  uom TEXT,
  price REAL NOT NULL DEFAULT 0,
  flag_note TEXT,
  sort INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  expected_arrival TEXT,
  supplier_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (supplier_status IN ('pending','ordered','not_available','cancelled')),
  qty_to_order INTEGER,
  ordered_date TEXT,
  qty_received INTEGER,
  source TEXT,              -- supplier | purchased | mixed
  received_date TEXT,
  bb_date TEXT,
  action TEXT,
  action_notes TEXT,
  resolved INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (round_id, sku)
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  round_id INTEGER NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','signed','confirmed','invoiced')),
  po_number TEXT,
  customer_ref TEXT,
  wholesaler_notes TEXT,
  signed_name TEXT, signed_title TEXT, signature TEXT, signed_at TEXT, signed_ip TEXT,
  terms_snapshot TEXT,
  delivery_date TEXT,
  confirmed_at TEXT,
  confirmation_notes TEXT,
  shipping_cost REAL NOT NULL DEFAULT 0,
  invoice_number TEXT, invoice_date TEXT, invoice_due TEXT,
  paid INTEGER NOT NULL DEFAULT 0, paid_date TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (round_id, user_id)
);

CREATE TABLE IF NOT EXISTS order_lines (
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  sku TEXT NOT NULL,
  qty INTEGER NOT NULL,
  unit_price REAL NOT NULL,
  final_qty INTEGER,
  invoice_price REAL,
  line_note TEXT,
  PRIMARY KEY (order_id, sku)
);

CREATE TABLE IF NOT EXISTS activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  user_id INTEGER, order_id INTEGER, round_id INTEGER,
  message TEXT NOT NULL
);
`);

// ---------- passwords ----------
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(pw), salt, 64);
  return 'scrypt$' + salt.toString('hex') + '$' + hash.toString('hex');
}
function verifyPassword(pw, stored) {
  try {
    const [, saltHex, hashHex] = String(stored).split('$');
    const hash = crypto.scryptSync(String(pw), Buffer.from(saltHex, 'hex'), 64);
    return crypto.timingSafeEqual(hash, Buffer.from(hashHex, 'hex'));
  } catch { return false; }
}
function randomPassword() {
  const words = 'maple,river,cedar,amber,coral,delta,ember,flint,grove,harbor,ivory,jade,koala,lunar,mango,nova,olive,pecan,quartz,rustic,sage,tango,umber,velvet,willow,zest'.split(',');
  const pick = () => words[crypto.randomInt(words.length)];
  return pick() + '-' + pick() + '-' + crypto.randomInt(100, 999);
}

// ---------- settings ----------
const DEFAULT_TERMS = `PRE-ORDER TERMS AND CONDITIONS

1. Pre-order commitment. By signing this Purchase Order you commit to buy the quantities listed, subject to availability and to these terms.

2. Pricing. Prices shown are suggested prices at the time of ordering. Because of manufacturer price increases, exchange-rate movements and tariff changes, prices may change before your invoice is issued. The prices on your final invoice apply. If a price rises by more than 10% we will tell you before invoicing, and you may remove that line.

3. Availability and allocation. Items marked "possibly discontinued / not always available" may not be included in the final loading. Where the supplier cannot supply the full quantity ordered across all wholesalers, available stock will be allocated fairly, normally in proportion to the quantities ordered. You will only be invoiced for the goods confirmed in your Final Order Confirmation.

4. Discounts. Pre-order discounts are paused until further notice unless agreed in writing.

5. Changes and cancellations. You may change your order in the portal until the order due date. After the due date the signed order is binding and cannot be cancelled.

6. Arrival dates. Expected arrival dates are estimates. {company} is not liable for delays caused by suppliers, shipping lines, customs, or events outside our reasonable control.

7. Best-before dates. Goods are supplied with the best-before dates provided by the manufacturer. Best-before dates will be shown on your Final Order Confirmation before dispatch.

8. Shipping. Shipping and delivery costs are charged separately and shown on your invoice.

9. Payment. Payment is due within {payment_days} days of the invoice date. Ownership of the goods passes to you when payment is received in full.

10. Claims. Shortages, damage or incorrect items must be reported in writing within 48 hours of receipt, with photos. Claims reported later may not be accepted.

11. Electronic signature. Typing your name and signing below has the same effect as a handwritten signature.`;

const DEFAULT_SETTINGS = {
  company_name: 'SA Import Company',
  company_address: '',
  company_email: '',
  company_phone: '',
  company_tax_id: '',
  currency: 'USD',
  tax_rate: '0',
  tax_label: 'Sales tax',
  payment_days: '14',
  payment_instructions: 'Please pay by bank transfer and quote your invoice number as the reference.',
  po_prefix: 'PO-',
  invoice_prefix: 'INV-',
  next_po: '1001',
  next_invoice: '1001',
  terms: DEFAULT_TERMS,
  portal_notice: '',
};

function getSettings() {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const s = { ...DEFAULT_SETTINGS };
  for (const r of rows) s[r.key] = r.value;
  return s;
}
function setSettings(obj) {
  const stmt = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const tx = db.transaction((o) => { for (const [k, v] of Object.entries(o)) if (k in DEFAULT_SETTINGS) stmt.run(k, v == null ? '' : String(v)); });
  tx(obj);
}
function nextNumber(kind) { // kind: 'po' | 'invoice'
  return db.transaction(() => {
    const s = getSettings();
    const n = parseInt(s['next_' + kind], 10) || 1001;
    setSettings({ ['next_' + kind]: String(n + 1) });
    return (s[kind + '_prefix'] || '') + n;
  })();
}
function termsText() {
  const s = getSettings();
  return (s.terms || '').replaceAll('{company}', s.company_name || 'We').replaceAll('{payment_days}', s.payment_days || '14');
}

function log(message, ids = {}) {
  db.prepare('INSERT INTO activity (message, user_id, order_id, round_id) VALUES (?, ?, ?, ?)')
    .run(message, ids.user_id ?? null, ids.order_id ?? null, ids.round_id ?? null);
}

// ---------- first-run seed ----------
function seed() {
  const adminCount = db.prepare("SELECT COUNT(*) c FROM users WHERE role='admin'").get().c;
  if (!adminCount) {
    const username = process.env.ADMIN_USERNAME || 'admin';
    const password = process.env.ADMIN_PASSWORD || randomPassword();
    db.prepare("INSERT INTO users (role, username, pw_hash, business_name, contact_name) VALUES ('admin', ?, ?, ?, ?)")
      .run(username, hashPassword(password), 'Admin', 'Admin');
    console.log('\n==============================================');
    console.log(' Admin account created');
    console.log('   username: ' + username);
    console.log('   password: ' + (process.env.ADMIN_PASSWORD ? '(from ADMIN_PASSWORD)' : password));
    console.log(' Change it after first login (Settings > My password).');
    console.log('==============================================\n');
  }
  // optional test wholesaler, so the order form can be tried straight away
  if (process.env.DEMO_PASSWORD && !db.prepare("SELECT 1 FROM users WHERE username = 'demo'").get()) {
    db.prepare("INSERT INTO users (role, username, pw_hash, business_name, contact_name) VALUES ('wholesaler', 'demo', ?, 'Demo Wholesaler', 'Demo')")
      .run(hashPassword(process.env.DEMO_PASSWORD));
  }
  const roundCount = db.prepare('SELECT COUNT(*) c FROM rounds').get().c;
  const seedFile = path.join(__dirname, 'seed', 'products.json');
  if (!roundCount && fs.existsSync(seedFile)) {
    const products = JSON.parse(fs.readFileSync(seedFile, 'utf8'));
    const r = db.prepare("INSERT INTO rounds (name, status, notes) VALUES (?, 'open', ?)")
      .run('January 2027 Pre-Order (arrival March 2027)', 'Order form for January 2027, for arrival March 2027. Prices are suggested and may change before invoicing.');
    insertRoundItems(r.lastInsertRowid, products);
  }
}

function insertRoundItems(roundId, products, { replace = false } = {}) {
  const ins = db.prepare(`INSERT INTO round_items (round_id, sku, name, pack, uom, price, flag_note, sort)
    VALUES (@round_id, @sku, @name, @pack, @uom, @price, @flag_note, @sort)
    ON CONFLICT(round_id, sku) DO UPDATE SET name=excluded.name, pack=excluded.pack, uom=excluded.uom,
      price=CASE WHEN @has_price = 1 THEN excluded.price ELSE round_items.price END, flag_note=excluded.flag_note, sort=excluded.sort, active=1`);
  return db.transaction(() => {
    if (replace) db.prepare('UPDATE round_items SET active = 0 WHERE round_id = ?').run(roundId);
    let i = 0;
    for (const p of products) {
      ins.run({ round_id: roundId, sku: String(p.sku), name: p.name, pack: p.pack ?? '', uom: p.uom ?? '',
        price: p.price == null ? 0 : Number(p.price) || 0, has_price: p.price == null ? 0 : 1, flag_note: p.note || p.flag_note || '', sort: i++ });
    }
    return i;
  })();
}

module.exports = { db, hashPassword, verifyPassword, randomPassword, getSettings, setSettings, nextNumber, termsText, log, seed, insertRoundItems, DEFAULT_TERMS };
