// Optional e-mail notifications. Set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS and MAIL_FROM to switch on.
// Without them the portal works the same; wholesalers simply see their documents when they sign in.
const nodemailer = require('nodemailer');

let transport = null;
if (process.env.SMTP_HOST) {
  transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: Number(process.env.SMTP_PORT) === 465,
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
  });
}

const money = (n, cur) => { try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: cur || 'USD' }).format(n); } catch { return Number(n).toFixed(2); } };

function notify(event, d, base) {
  if (!transport) return;
  const from = process.env.MAIL_FROM || d.company.email;
  const to = d.wholesaler.email;
  const admin = process.env.ADMIN_EMAIL || d.company.email;
  const link = `${base}/doc?order=${d.order.id}&type=`;
  const who = d.wholesaler.business_name || d.wholesaler.username;
  const msgs = [];
  if (event === 'signed') {
    if (to) msgs.push({ to, subject: `Your signed purchase order ${d.order.po_number} — ${d.round.name}`,
      text: `Hi ${d.wholesaler.contact_name || who},\n\nThank you. We have received your signed purchase order ${d.order.po_number} for ${d.round.name}.\n\n${d.totals.cases} cases (${d.totals.units} units), estimated value ${money(d.totals.po_total, d.company.currency)}.\nExpected arrival: ${d.round.expected_arrival || 'to be confirmed'}.\n\nView or print your PO: ${link}po\n\n${d.company.name}` });
    if (admin) msgs.push({ to: admin, subject: `PO ${d.order.po_number} signed by ${who}`, text: `${who} signed PO ${d.order.po_number} for ${d.round.name}: ${d.totals.cases} cases, ${money(d.totals.po_total, d.company.currency)}.\n${link}po` });
  }
  if (event === 'confirmed' && to) msgs.push({ to, subject: `Final order confirmation — ${d.round.name}`,
    text: `Hi ${d.wholesaler.contact_name || who},\n\nYour final order for ${d.round.name} is confirmed: ${d.totals.final_cases} cases (${d.totals.final_units} units).\nDelivery date: ${d.order.delivery_date || 'to be confirmed'}.\n\nSee what to expect, including best-before dates and any differences from your PO: ${link}confirmation\n\n${d.company.name}` });
  if (event === 'invoiced' && to) msgs.push({ to, subject: `Invoice ${d.order.invoice_number} from ${d.company.name}`,
    text: `Hi ${d.wholesaler.contact_name || who},\n\nYour invoice ${d.order.invoice_number} for ${d.round.name} is ready.\nTotal due: ${money(d.totals.total, d.company.currency)} by ${d.order.invoice_due}.\n\nView or print: ${link}invoice\n\n${d.company.payment_instructions || ''}\n\n${d.company.name}` });
  for (const m of msgs) transport.sendMail({ from, ...m }).catch((e) => console.error('Mail failed:', e.message));
}

module.exports = { notify, enabled: () => !!transport };
