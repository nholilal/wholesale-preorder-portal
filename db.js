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
  role TEXT NOT NULL CHECK (role IN ('admin','staff','warehouse','wholesaler')),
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

// ---------- later additions (safe to run on an existing database) ----------
function addColumn(table, col, def) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
}
// business verification before a wholesaler can order
addColumn('users', 'website', 'TEXT');
addColumn('users', 'business_description', 'TEXT');
addColumn('users', 'license_number', 'TEXT');
addColumn('users', 'resale_cert_number', 'TEXT');
addColumn('users', 'resale_cert_state', 'TEXT');
addColumn('users', 'resale_cert_expiry', 'TEXT');
addColumn('users', 'verification_status', "TEXT NOT NULL DEFAULT 'not_submitted'"); // not_submitted | pending | approved | rejected
addColumn('users', 'verification_note', 'TEXT');
addColumn('users', 'submitted_at', 'TEXT');
addColumn('users', 'reviewed_at', 'TEXT');
db.exec(`
CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('business_license','resale_certificate')),
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  data BLOB NOT NULL,
  uploaded_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS documents_user ON documents(user_id, kind);

-- past orders uploaded by the admin (orders placed in the portal are read from orders/order_lines)
CREATE TABLE IF NOT EXISTS history_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  order_date TEXT NOT NULL,
  label TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS history_lines (
  history_id INTEGER NOT NULL REFERENCES history_orders(id) ON DELETE CASCADE,
  sku TEXT NOT NULL,
  name TEXT,
  qty INTEGER NOT NULL,
  PRIMARY KEY (history_id, sku)
);
`);
// team roles: older databases allowed fewer roles, so rebuild the users table once to allow staff and warehouse
{
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='users'").get().sql;
  if (!sql.includes("'warehouse'")) {
    db.pragma('foreign_keys = OFF');
    db.transaction(() => {
      db.exec(sql.replace(/CREATE TABLE (IF NOT EXISTS )?users/, 'CREATE TABLE users_new').replace(/\('admin',('staff',)?'wholesaler'\)/, "('admin','staff','warehouse','wholesaler')"));
      db.exec('INSERT INTO users_new SELECT * FROM users; DROP TABLE users; ALTER TABLE users_new RENAME TO users;');
    })();
    db.pragma('foreign_keys = ON');
  }
}
// where a customer may sign in from, what they've declared, and who added them
addColumn('users', 'zip_codes', 'TEXT');                       // e.g. "77002, 77057"
addColumn('users', 'location_radius', 'INTEGER NOT NULL DEFAULT 50'); // miles
addColumn('users', 'location_check', 'INTEGER NOT NULL DEFAULT 1');
addColumn('users', 'affiliates', 'TEXT');                      // JSON list
addColumn('users', 'affiliates_none', 'INTEGER NOT NULL DEFAULT 0');
addColumn('users', 'affiliates_declared_at', 'TEXT');
addColumn('users', 'terms_version', 'TEXT');
addColumn('users', 'terms_accepted_at', 'TEXT');
addColumn('users', 'terms_name', 'TEXT');
addColumn('users', 'terms_ip', 'TEXT');
addColumn('users', 'created_by', 'INTEGER');
addColumn('users', 'edi_id', 'TEXT');          // their EDI interchange ID (ISA06 on files they send)
addColumn('users', 'edi_qualifier', "TEXT NOT NULL DEFAULT 'ZZ'");
addColumn('orders', 'edi_ref', 'TEXT');
addColumn('orders', 'qb_exported_at', 'TEXT');
addColumn('round_items', 'category', 'TEXT');      // e.g. Sauces & condiments (for filtering later)
addColumn('round_items', 'country', 'TEXT');       // country of origin, e.g. South Africa
// packing the final order onto pallets
addColumn('order_lines', 'packed_qty', 'INTEGER');
addColumn('order_lines', 'packed_at', 'TEXT');
addColumn('order_lines', 'packed_by', 'INTEGER');
addColumn('order_lines', 'pallet', 'TEXT');
addColumn('order_lines', 'pack_note', 'TEXT');
// picking is its own step before packing
addColumn('order_lines', 'picked_qty', 'INTEGER');
addColumn('order_lines', 'picked_at', 'TEXT');
addColumn('order_lines', 'picked_by', 'INTEGER');
addColumn('order_lines', 'pick_note', 'TEXT');
// lines packed before picking was a separate step count as picked at the same moment
db.prepare('UPDATE order_lines SET picked_qty = packed_qty, picked_at = packed_at, picked_by = packed_by WHERE packed_qty IS NOT NULL AND picked_qty IS NULL').run();
addColumn('orders', 'packing_status', "TEXT NOT NULL DEFAULT 'not_started'"); // not_started | in_progress | packed
addColumn('orders', 'packing_started_at', 'TEXT');
addColumn('orders', 'packed_at', 'TEXT');
addColumn('orders', 'packed_by', 'INTEGER');
addColumn('orders', 'pallet_count', 'INTEGER');
addColumn('orders', 'pack_note', 'TEXT');
db.exec(`
CREATE TABLE IF NOT EXISTS pack_extras (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  sku TEXT, description TEXT NOT NULL, qty INTEGER NOT NULL,
  source TEXT NOT NULL,       -- warehouse stock, supplier, substitute, other
  note TEXT, pallet TEXT,
  at TEXT NOT NULL, user_id INTEGER
);
CREATE TABLE IF NOT EXISTS pack_photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  mime TEXT NOT NULL, size INTEGER NOT NULL, data BLOB NOT NULL, caption TEXT,
  at TEXT NOT NULL, user_id INTEGER
);
-- every packing action, with the second it happened, for checking camera footage
CREATE TABLE IF NOT EXISTS pack_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, sku TEXT, qty INTEGER, detail TEXT,
  at TEXT NOT NULL, user_id INTEGER
);
CREATE INDEX IF NOT EXISTS pack_events_order ON pack_events(order_id, at);
`);
db.exec(`
CREATE TABLE IF NOT EXISTS disputes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sku TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('damaged','price','not_received')),
  qty INTEGER,                -- cases damaged / not received (or affected by the price issue)
  expected_price REAL,        -- price issue: the price per case they expected
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'draft',   -- draft | open | accepted | rejected
  credit REAL,                -- agreed credit when accepted
  resolution TEXT,            -- note back to the customer
  created_at TEXT NOT NULL, submitted_at TEXT, resolved_at TEXT, resolved_by INTEGER
);
CREATE INDEX IF NOT EXISTS disputes_status ON disputes(status, submitted_at);
CREATE TABLE IF NOT EXISTS dispute_photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dispute_id INTEGER NOT NULL REFERENCES disputes(id) ON DELETE CASCADE,
  mime TEXT NOT NULL, size INTEGER NOT NULL, data BLOB NOT NULL, at TEXT NOT NULL
);
`);
db.exec(`
CREATE TABLE IF NOT EXISTS product_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  round_id INTEGER NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  description TEXT NOT NULL,
  pack TEXT,                 -- units per case, as the customer describes it
  qty INTEGER NOT NULL,      -- cases wanted
  note TEXT,
  status TEXT NOT NULL DEFAULT 'pending',  -- pending | confirmed | declined
  sku TEXT,                  -- the product it became / was matched to
  reply TEXT,                -- note back to the customer
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at TEXT,
  resolved_by INTEGER
);
CREATE INDEX IF NOT EXISTS product_requests_round ON product_requests(round_id, status);
`);   // when the invoice went into a QuickBooks CSV
addColumn('round_items', 'qb_item', 'TEXT');     // QuickBooks product/service name, if different          // where an order came from EDI: interchange + PO
addColumn('sessions', 'location_ok', 'INTEGER NOT NULL DEFAULT 1');
// uploads by staff wait for the owner
addColumn('documents', 'status', "TEXT NOT NULL DEFAULT 'approved'");   // pending | approved | rejected
addColumn('documents', 'uploaded_by', 'INTEGER');
addColumn('documents', 'review_note', 'TEXT');
addColumn('history_orders', 'status', "TEXT NOT NULL DEFAULT 'approved'");
addColumn('history_orders', 'uploaded_by', 'INTEGER');
db.exec(`
CREATE TABLE IF NOT EXISTS login_checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  ok INTEGER NOT NULL,
  distance_mi REAL, accuracy_m REAL, lat REAL, lng REAL, nearest TEXT,
  reason TEXT, ip TEXT
);
CREATE INDEX IF NOT EXISTS login_checks_user ON login_checks(user_id, at);
`);
// the owner and staff never need verifying
db.prepare("UPDATE users SET verification_status = 'approved' WHERE role IN ('admin','staff','warehouse') AND verification_status != 'approved'").run();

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

const DEFAULT_PORTAL_TERMS = `PORTAL ACCESS TERMS

These terms apply every time you use the {company} wholesale pre-order portal. They are separate from the terms on each Purchase Order.

1. Your account. Your username and password are for your business only. Do not share them. You are responsible for all orders placed with your login. Tell us straight away if you think someone else has used it.

2. Location check. To confirm it is really you, the portal checks your device's location when you sign in and compares it with the area we hold for your business. We use your location only for this check and keep a record of the result for security.

3. Accurate information. The business details, website, description and documents you give us must be true and up to date. Tell us within 14 days if anything changes, including your resale certificate or business license.

4. Affiliated businesses. You have told us about every other business you own, manage, work for or have a financial interest in. Tell us before you become involved in any other business that imports, distributes or sells similar products. We may decline orders from, or close the accounts of, businesses connected to our competitors.

5. Confidential information. Our prices, product lists, order forms, arrival dates and your order history are confidential. Use them only to place orders with us. Do not share them with any other business, supplier or competitor.

6. Resale. You buy for resale in the normal course of your business, as shown on your resale certificate. You must not resell our goods to businesses we have told you we do not supply.

7. Your information. We keep your business details, documents, orders and sign-in records to run your account, meet tax and legal requirements, and prevent fraud. We do not sell them.

8. Suspension. We may suspend or close your access if these terms are broken, if your documents are not valid, or if we cannot confirm your identity or location.

9. Electronic acceptance. Typing your name and accepting below has the same effect as a handwritten signature. If we change these terms, we will ask you to accept them again before you continue.`;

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
  portal_terms: DEFAULT_PORTAL_TERMS,
  competitors: '',
  edi_id: '',
  edi_qualifier: 'ZZ',
  edi_test: '0',
  qb_item_name: 'name',          // what to use as the QuickBooks product/service: name | sku | sku_name
  qb_shipping_item: 'Shipping',
  next_edi_control: '1',
  default_location_radius: '50',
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
function portalTermsText() {
  const s = getSettings();
  return (s.portal_terms || DEFAULT_PORTAL_TERMS).replaceAll('{company}', s.company_name || 'our');
}
const portalTermsVersion = () => crypto.createHash('sha256').update(portalTermsText()).digest('hex').slice(0, 12);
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
  // optional test logins (DEMO_PASSWORD): 'demo' is verified and has made-up order history,
  // 'newcustomer' has to go through business verification first
  if (process.env.DEMO_PASSWORD) seedDemo(process.env.DEMO_PASSWORD);
  const roundCount = db.prepare('SELECT COUNT(*) c FROM rounds').get().c;
  const seedFile = path.join(__dirname, 'seed', 'products.json');
  if (!roundCount && fs.existsSync(seedFile)) {
    const products = JSON.parse(fs.readFileSync(seedFile, 'utf8'));
    const r = db.prepare("INSERT INTO rounds (name, status, notes) VALUES (?, 'open', ?)")
      .run('January 2027 Pre-Order (arrival March 2027)', 'Order form for January 2027, for arrival March 2027. Prices are suggested and may change before invoicing.');
    insertRoundItems(r.lastInsertRowid, products);
  }
}

function seedDemo(password) {
  if (!db.prepare("SELECT 1 FROM users WHERE username = 'teststaff'").get()) {
    db.prepare("INSERT INTO users (role, username, pw_hash, business_name, contact_name, verification_status) VALUES ('staff', 'teststaff', ?, 'Test Staff', 'Test Staff', 'approved')")
      .run(hashPassword(password));
  }
  if (!db.prepare("SELECT 1 FROM users WHERE username = 'testwarehouse'").get()) {
    db.prepare("INSERT INTO users (role, username, pw_hash, business_name, contact_name, verification_status, location_check) VALUES ('warehouse', 'testwarehouse', ?, 'Test Warehouse', 'Test Packer', 'approved', 0)")
      .run(hashPassword(password));
  }
  if (!db.prepare("SELECT 1 FROM users WHERE username = 'newcustomer'").get()) {
    db.prepare("INSERT INTO users (role, username, pw_hash, business_name, contact_name, location_check) VALUES ('wholesaler', 'newcustomer', ?, 'New Customer (test)', 'Test', 1)")
      .run(hashPassword(password));
  }
  if (db.prepare("SELECT 1 FROM users WHERE username = 'demo'").get()) return;
  const id = db.prepare(`INSERT INTO users (role, username, pw_hash, business_name, contact_name, website, business_description,
      verification_status, verification_note, reviewed_at, location_check) VALUES ('wholesaler', 'demo', ?, 'Demo Wholesaler', 'Demo', 'https://example.com',
      'Test account with made-up order history.', 'approved', 'Test account', datetime('now'), 0)`).run(hashPassword(password)).lastInsertRowid;
  const seedFile = path.join(__dirname, 'seed', 'products.json');
  if (!fs.existsSync(seedFile)) return;
  const products = JSON.parse(fs.readFileSync(seedFile, 'utf8'));
  // three made-up past orders over the same 40 products, with some trending up, some down, some dropped
  let x = 7; const rnd = () => (x = (x * 48271) % 2147483647) / 2147483647;
  const picks = products.filter((_, i) => i % 18 === 0).slice(0, 40);
  const dates = [['2026-01-15', 'January 2026 pre-order'], ['2026-05-14', 'May 2026 pre-order'], ['2026-09-17', 'September 2026 pre-order']];
  const insH = db.prepare('INSERT INTO history_orders (user_id, order_date, label) VALUES (?, ?, ?)');
  const insL = db.prepare('INSERT INTO history_lines (history_id, sku, name, qty) VALUES (?, ?, ?, ?)');
  db.transaction(() => {
    dates.forEach(([d, label], k) => {
      const h = insH.run(id, d, label + ' (test data)').lastInsertRowid;
      picks.forEach((p, i) => {
        const base = 1 + Math.floor(rnd() * 6);
        const pattern = i % 5; // 0 up, 1 down, 2 steady, 3 dropped lately, 4 new lately
        let q = pattern === 0 ? base + k * 2 : pattern === 1 ? Math.max(0, base + 4 - k * 2) : pattern === 2 ? base : pattern === 3 ? (k < 2 ? base : 0) : (k === 2 ? base : 0);
        if (q > 0) insL.run(h, p.sku, p.name, q);
      });
    });
  })();
}

function insertRoundItems(roundId, products, { replace = false } = {}) {
  const ins = db.prepare(`INSERT INTO round_items (round_id, sku, name, pack, uom, price, flag_note, sort, category, country)
    VALUES (@round_id, @sku, @name, @pack, @uom, @price, @flag_note, @sort, @category, @country)
    ON CONFLICT(round_id, sku) DO UPDATE SET name=excluded.name, pack=excluded.pack, uom=excluded.uom,
      category=COALESCE(excluded.category, round_items.category), country=COALESCE(excluded.country, round_items.country),
      price=CASE WHEN @has_price = 1 THEN excluded.price ELSE round_items.price END, flag_note=excluded.flag_note, sort=excluded.sort, active=1`);
  return db.transaction(() => {
    if (replace) db.prepare('UPDATE round_items SET active = 0 WHERE round_id = ?').run(roundId);
    let i = 0;
    for (const p of products) {
      ins.run({ round_id: roundId, sku: String(p.sku), name: p.name, pack: p.pack ?? '', uom: p.uom ?? '',
        price: p.price == null ? 0 : Number(p.price) || 0, has_price: p.price == null ? 0 : 1, flag_note: p.note || p.flag_note || '', sort: i++,
        category: p.category || null, country: p.country || null });
    }
    return i;
  })();
}

module.exports = { portalTermsText, portalTermsVersion, seedDemo, db, hashPassword, verifyPassword, randomPassword, getSettings, setSettings, nextNumber, termsText, log, seed, insertRoundItems, DEFAULT_TERMS };
