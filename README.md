# Wholesale Pre-Order Portal

An online version of your Wholesale Pre-Order Form. Wholesalers sign in with the username and password you give them, fill in their order, and sign a purchase order. You consolidate every order, record what you ordered and received, resolve differences, confirm each wholesaler's final order with best-before dates, and invoice them with shipping.

It comes loaded with the 729 products from your master template.

---

## How it works

### Wholesalers (portal at `/portal`)
1. **Sign in** with the username and password you issued. Each wholesaler sees only their own orders.
2. **Fill in the order form.** You can search, use + / − buttons, show only the items on your order, or hide "possibly discontinued" lines. The order shows cases, units (cases × pack), estimated value and the expected arrival date. Changes save automatically. There are also:
   - **Copy last order**, which fills in the quantities from their previous round (like the "What is on your January preorder?" column).
   - **Upload filled Excel form**: if they still fill in the old spreadsheet, the ORDER column is read in.
3. **Review & sign the PO.** They accept the terms and conditions, type their name, and draw a signature. This creates a numbered PO (PO-1001, …) that they can print or save as PDF. They can change the order until the due date, but they have to sign again after any change.
4. **Final order confirmation.** Once you confirm, they see ordered vs confirmed quantities, the difference and the reason, **best-before dates**, the delivery date and the expected invoice total.
5. **Invoice.** They can view, print and download the invoice.

### You (back office at `/admin`)
| Tab | What you do there |
|---|---|
| **Order rounds** | Create a round (e.g. "April order arriving end of June"), set the due date, the expected arrival and the important notes. Import products from your Excel template. Open the round for orders and close it on the due date. |
| **Consolidated order & receiving** | All signed orders added together, with one column per wholesaler. For each product: qty to order, **supplier status** (not yet ordered / ordered / not available / cancelled), ordered date, **qty received**, **source** (supplier / purchased by us / both), received date, **difference**, **suggested action**, **action taken**, notes, resolved, **best-before date** and expected arrival. Use **Allocate received stock** to share short stock pro-rata, or click a product to set each wholesaler's quantity by hand. Exports go to Excel (the consolidated sheet and the supplier order). |
| **Wholesaler orders & invoices** | One row per wholesaler: PO status, lines still to allocate, delivery date, goods value, a **Shipping** column, tax, invoice total, invoice number and paid. Buttons: **Lines** (adjust quantities, invoice prices or the message), **Confirm final**, **Invoice**. There is an Excel invoice register too. |
| **Wholesaler logins** | Add a wholesaler. You choose the username, and the password can be generated or typed in. You get a ready-to-send message with their login. You can reset passwords and disable accounts. |
| **Settings & terms** | Company details, currency, tax rate, payment days, bank details, PO and invoice numbering, and the **terms and conditions** text. |
| **Activity** | Log of signings, confirmations, invoices, etc. |

Suggested actions for differences: allocate in full, share pro-rata, purchase locally to cover the shortfall, claim credit from the supplier, back-order to the next round, offer a substitute, cancel the line, hold the surplus as stock, offer the surplus to wholesalers, or return the surplus.

Prices: the PO uses the price at the time of ordering. If prices change (tariffs, exchange rate), edit the price in the consolidated sheet. The invoice uses the current price, or a per-line override you set under **Lines**.

---

## Put it online (Render, about 15 minutes)

You need a GitHub account and a Render account (render.com). The Starter plan plus a 1 GB disk costs about $7–8/month. The disk keeps your orders safe between restarts.

1. Create a **private** GitHub repository and upload everything in this folder **except** `node_modules` and `data`.
2. In Render, choose **New → Blueprint**, then connect the repository. Render reads `render.yaml`.
3. When asked, enter an **ADMIN_PASSWORD** (at least 8 characters). Your admin username is `admin`.
4. Click **Apply**. After the build finishes you get a web address like `https://wholesale-preorder-portal.onrender.com`.
5. Sign in at `/login` as `admin`. Then:
   - **Settings & terms**: enter your company details, currency and bank details, and **review the terms** (have your lawyer check them).
   - **Order rounds**: rename the round, set the due date and expected arrival, then set the status to **Open**.
   - **Wholesaler logins**: add each wholesaler and send them their login message.
6. Optional: add your own domain (e.g. `orders.yourcompany.com`) under Render → Settings → Custom Domains.

### Email notifications (optional)
Without email set up, everything still works: wholesalers see their documents when they sign in. To send emails automatically (PO signed, final order confirmed, invoice issued), add these environment variables in Render:

```
SMTP_HOST, SMTP_PORT (587), SMTP_USER, SMTP_PASS, MAIL_FROM, ADMIN_EMAIL, PUBLIC_URL (your web address)
```
Any SMTP provider works (Google Workspace, Microsoft 365, SendGrid, Mailgun, Brevo…).

### Backups
All data is in one SQLite file: `portal.db` in the data folder (`/var/data` on Render). Download it now and then from Render's **Shell** tab, or turn on disk snapshots.

### Other ways to run it
- **Your own computer or server:** install Node.js 20+, then `npm install` and `ADMIN_PASSWORD=yourpassword npm start`. Open http://localhost:3000.
- **Docker:** `docker build -t portal . && docker run -p 3000:3000 -v portal-data:/data -e ADMIN_PASSWORD=yourpassword portal`

If you don't set ADMIN_PASSWORD, a random password is printed in the server log on first start.

---

## Security notes
- Passwords are stored hashed (scrypt). Sessions last 14 days. Login is locked for 10 minutes after repeated failed attempts.
- Wholesalers can only reach their own orders and documents. Admin pages and data need an admin login.
- Every signed PO stores the signer's name, the drawn signature, the time, the IP address and a copy of the terms as they were at signing.
- Always run it over HTTPS (Render does this for you).

## Prices for each order round

Before you open a round, click **Reload prices from Excel** on the round and upload the latest pre-order form.
Prices come from the form's price column or, if it has none, from the sheet with "Item Number" and
"Regular Price for UOM 1" (the item export, e.g. Sheet2). Unsigned orders move to the new prices; signed POs
keep the prices they were signed at. Products with no price in the file keep their old price and are listed.

## Business verification

New wholesalers must add their website and a short business description, and upload a business license and a
resale certificate (PDF, JPG or PNG, up to 10 MB) before they can see or place orders. Review them under
**Wholesaler logins → Review**, then Approve or Ask for changes (with a note they'll see). Documents are stored in the
database, so use a paid plan with a disk before taking real customers.

## Order history and suggested orders

Under **Wholesaler logins → Order history**, upload a previous order: any Excel file with an Item Number column and a
quantity column (Order, Qty, Cases…), such as a filled-in pre-order form. A Date column (e.g. a sales history export)
splits the file into one order per date. Orders signed in the portal are added automatically.
The order form shows the wholesaler's **last order** next to each line, plus a **suggested** quantity from their last
4 orders (newest weighted most, blended with the latest order). Items they've stopped buying drop off, and a button
fills in the suggested order for them to adjust.

## Team, approvals and secure sign-in

- **Owner and staff.** The `admin` login is the owner. Add staff under **Team**. Staff can add customers, upload customer
  documents and order history, add items and import product lists, and work on consolidation and receiving.
  Customers they add and files they upload wait in **Approvals** for the owner. Only the owner approves customers,
  changes prices, settings and terms, confirms final orders and issues invoices.
- **Documents come from your team.** Upload each customer's business license and resale certificate from
  **Customers → Customer file**.
- **Customer declaration.** On first sign-in a customer confirms their website and business description, lists every
  other business they're involved in (or ticks none), and signs the portal access terms with their typed name.
  Changing the portal terms in Settings makes every customer sign again. Affiliated businesses that match the
  competitor list in Settings, or another customer, are flagged in the customer file.
- **Location check.** After the password, the customer's phone or browser shares its location, which must be within
  the allowed distance (default 50 miles) of one of their ZIP codes. Every check is logged in the customer file.
  ZIP lookup is offline (zipcodes package).

## EDI (ANSI X12 004010)

Orders can come in as EDI without an EDI provider: files are exchanged through the portal.

- **850 purchase order in.** A customer uploads their 850 on the order form (**Upload EDI 850**); it fills in their
  quantities and PO number for them to check and sign. Your team can also load a customer's 850 from
  **Wholesaler orders → Upload EDI 850**, matched to the customer by the sender EDI ID (ISA06) or chosen by hand.
  Lines match on our item number (PO1 qualifier VN; VP, SK, BP, IN also accepted). Quantities in eaches are converted
  to cases and rounded up. Prices in the 850 are ignored. One PO per file.
- **855 acknowledgment** once the PO is signed; after the final order is confirmed it shows ACK IA/IQ/IR per line.
- **856 ship notice** once confirmed: shipped cases per line (SN1) with best-before dates (DTM 036).
- **810 invoice** once invoiced, with shipping (SAC D240) and tax (TXI).

Set your EDI ID, qualifier and test/production mode in **Settings → EDI**, and each customer's EDI ID in their
details. Customers find the layout and a sample 850 under **EDI help** on the order form.

## QuickBooks Online

**Wholesaler orders & invoices → QuickBooks CSV** downloads every issued invoice not sent before, in QuickBooks
Online's invoice import layout (InvoiceNo, Customer, InvoiceDate, DueDate, Memo, Item(Product/Service),
ItemDescription, ItemQuantity, ItemRate, ItemAmount; shipping as its own line; no sales tax). Import it under
**Settings → Import data → Invoices**. Up to 100 invoices per file; download again for the next batch.
Choose how products are named (item name, number, or both) and the shipping product in **Settings → QuickBooks Online**.

## Product requests, categories and countries

- **Customers request products** at the bottom of their order form: description (brand, name, size), units per case if
  known, cases wanted and a note. Pending requests appear on their PO as "not yet confirmed" (not priced or totalled).
- **Your team reviews them** from **Consolidated order → Review requests**: confirm with the correct product code, name,
  case size, unit of measure, price (owner only), category and country. A new code adds the product to the round's list
  for everyone; an existing code just adds the cases. Or decline with a note the customer sees.
- **Category and country** are stored on every product. Edit them by clicking a product name on the consolidated order,
  or in bulk by adding **Category** and **Country** columns to your Excel form and using **Import products**. They carry
  into new rounds and give customers category/country filters on the order form once filled in.

## Packing (warehouse)

- **Warehouse logins** (Team → Add team member → Warehouse) see only the Packing screen at `/packing`.
- Every **confirmed final order** appears as a **pick list**: item, code, unit, best-before and cases to pick.
  Each line has two confirmations: **Picked** (cases taken off the shelf) and then **Packed** (cases put on a pallet,
  with the pallet number). Each records the quantity, the time to the second and who did it, for checking camera
  footage. Picking a different quantity from the order, or packing a different quantity from what was picked, needs a
  reason. A line can only be packed after it's picked.
- **Extra items** (e.g. from warehouse stock, a substitute) can be added with where they came from and a note.
- **Pallet photos** are taken on the phone (resized to 1600px before upload). At least one photo and all lines confirmed
  are needed to **Mark as packed**, with the number of pallets. Packed orders are locked; the office can reopen them.
- A full **timeline** of every action, to the second, is kept per order. The pick list can be printed with blanks for
  packed quantity, pallet and initials. Packing status shows on Wholesaler orders & invoices.

## Receiving in bulk

- **Select items** with the tick boxes on Consolidated order & receiving (the header box selects everything shown).
  The bar that appears can **Mark ordered today**, mark **Received in full today** (qty received = qty to order;
  not-available and cancelled items are skipped), or **Set dates, source or status** for all of them at once.
  Then adjust the exceptions by hand.
- **Excel: receiving sheet** downloads every ordered item with the yellow columns to fill in: qty to order, supplier
  status, ordered date, qty received (a number or "full"), received from, received date, best-before date, expected
  arrival and notes. **Upload receiving sheet** shows what will change and any cells it can't read before applying.
  Blank cells are left unchanged; "clear" empties a cell. Rows are matched on Item Number.

## Disputes

- Customers open **Report a problem** on a confirmed or invoiced order, pick the item and choose:
  **Damaged** (cases + at least one photo, required), **Price issue** (cases, the lower price they expected, and why),
  or **Not received** (cases only). One open report per item and type; cases can't exceed what was delivered.
- The **Disputes** tab shows each report next to the packing record for that line: picked and packed quantities with
  times to the second, packer, pallet, extras, when the order was marked packed, and the pallet photos, for checking
  camera footage. A credit is suggested (cases × invoiced price, or price difference × cases for price issues).
- The owner **accepts with a credit** or **rejects with a note**; the customer sees the outcome on their report.
  Staff can view disputes; warehouse logins can't.
