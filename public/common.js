// Shared helpers for every page
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let COMPANY = { currency: 'USD', name: '' };
const money = (n) => { try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: COMPANY.currency || 'USD' }).format(Number(n) || 0); } catch { return (Number(n) || 0).toFixed(2); } };
const int = (n) => new Intl.NumberFormat('en-US').format(Number(n) || 0);
const fmtDate = (d) => { if (!d) return ''; const x = new Date(String(d).length === 10 ? d + 'T00:00:00' : d); return isNaN(x) ? d : x.toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric' }); };
const fmtDateTime = (d) => { if (!d) return ''; const x = new Date(d.includes('T') ? d : d.replace(' ', 'T') + 'Z'); return isNaN(x) ? d : x.toLocaleString('en-US', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }); };
const STATUS_TEXT = { draft: 'Not signed', signed: 'PO signed', confirmed: 'Final order confirmed', invoiced: 'Invoiced', open: 'Open for orders', closed: 'Closed', complete: 'Complete' };
const badge = (s, text) => `<span class="badge ${esc(s)}">${esc(text || STATUS_TEXT[s] || s)}</span>`;

async function api(path, opts = {}) {
  const init = { method: opts.method || 'GET', headers: { 'X-Requested-With': 'portal' }, credentials: 'same-origin' };
  if (opts.body instanceof Blob || opts.body instanceof ArrayBuffer) { init.body = opts.body; init.headers['Content-Type'] = 'application/octet-stream'; }
  else if (opts.body !== undefined) { init.body = JSON.stringify(opts.body); init.headers['Content-Type'] = 'application/json'; }
  const res = await fetch(path, init);
  if (res.status === 401 && !path.endsWith('/login')) { location.href = '/login?next=' + encodeURIComponent(location.pathname + location.search + location.hash); throw new Error('Please sign in'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(data.error || 'Request failed'); e.status = res.status; throw e; }
  return data;
}

let toastTimer;
function toast(msg, isErr = false) {
  let t = $('#toast'); if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); }
  t.textContent = msg; t.className = 'show' + (isErr ? ' err' : '');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.className = ''), isErr ? 5000 : 2500);
}
const fail = (e) => toast(e.message || String(e), true);

async function loadMe() {
  const me = await api('/api/me');
  COMPANY = me.company; return me;
}
async function logout() { await api('/api/logout', { method: 'POST' }).catch(() => {}); location.href = '/login'; }

function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

function dialog(html, { wide = false } = {}) {
  const d = document.createElement('dialog');
  if (wide) d.style.maxWidth = 'min(1100px, 96vw)';
  d.innerHTML = html;
  document.body.appendChild(d);
  d.addEventListener('close', () => d.remove());
  $$('[data-close]', d).forEach((b) => b.addEventListener('click', () => d.close()));
  d.showModal();
  return d;
}

function passwordDialog() {
  const d = dialog(`<div class="dlg-head"><h2>Change my password</h2></div>
    <div class="dlg-body stack">
      <label class="field">Current password<input type="password" name="current" autocomplete="current-password"></label>
      <label class="field">New password (8+ characters)<input type="password" name="next" autocomplete="new-password"></label>
    </div>
    <div class="dlg-foot"><button data-close>Cancel</button><button class="primary" data-save>Save</button></div>`);
  $('[data-save]', d).onclick = async () => {
    try { await api('/api/me/password', { method: 'POST', body: { current: $('[name=current]', d).value, next: $('[name=next]', d).value } }); toast('Password changed'); d.close(); }
    catch (e) { fail(e); }
  };
}

async function download(url) {
  const res = await fetch(url, { credentials: 'same-origin' });
  if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error || 'Download failed'); }
  const blob = await res.blob();
  const name = (res.headers.get('Content-Disposition') || '').match(/filename="([^"]+)"/)?.[1] || 'export.xlsx';
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

function pickFile(accept) {
  return new Promise((resolve) => {
    const i = document.createElement('input'); i.type = 'file'; i.accept = accept;
    i.onchange = () => resolve(i.files[0] || null); i.click();
  });
}

// Photos from a phone camera or library, resized to 1600px JPEG before upload (keeps uploads quick and the disk small).
function pickPhotos() {
  return new Promise((resolve) => {
    const i = document.createElement('input'); i.type = 'file'; i.accept = 'image/*'; i.multiple = true; i.setAttribute('capture', 'environment');
    i.onchange = () => resolve([...i.files]); i.click();
  });
}
async function shrinkPhoto(file) {
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const s = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return await new Promise((r) => c.toBlob((b) => r(b || file), 'image/jpeg', 0.82));
  } catch { return file; }
}
const fmtTime = (d) => { if (!d) return ''; const x = new Date(d); return isNaN(x) ? d : x.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' }); };
