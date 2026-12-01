/* MediAccess shared client: API wrapper with silent token refresh, realtime (SSE),
   icons, toasts, modals and formatting helpers. Exposed as window.MA. */
(function () {
  'use strict';
  const store = {
    get token() { return sessionStorage.getItem('ma_at'); },
    set token(v) { v ? sessionStorage.setItem('ma_at', v) : sessionStorage.removeItem('ma_at'); },
    get user() { try { return JSON.parse(sessionStorage.getItem('ma_user')); } catch { return null; } },
    set user(v) { v ? sessionStorage.setItem('ma_user', JSON.stringify(v)) : sessionStorage.removeItem('ma_user'); },
  };

  class ApiError extends Error { constructor(status, data) { super(data?.error || 'Request failed'); this.status = status; this.data = data; } }

  let refreshing = null;
  async function refresh() {
    if (!refreshing) {
      refreshing = fetch('/api/auth/refresh', { method: 'POST', credentials: 'same-origin' })
        .then(async (r) => {
          if (!r.ok) throw new ApiError(r.status, await r.json().catch(() => ({})));
          const d = await r.json();
          store.token = d.accessToken; store.user = d.user;
          return d;
        })
        .finally(() => { refreshing = null; });
    }
    return refreshing;
  }

  async function api(method, path, body, retry = true) {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (store.token) headers.Authorization = 'Bearer ' + store.token;
    const res = await fetch(path, { method, headers, credentials: 'same-origin', body: body !== undefined ? JSON.stringify(body) : undefined });
    if (res.status === 401 && retry && !path.startsWith('/api/auth/login')) {
      try { await refresh(); return api(method, path, body, false); } catch { /* fall through */ }
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, data);
    return data;
  }

  // Non-sensitive hint so anonymous visitors don't trigger a pointless refresh call
  const hint = { get: () => localStorage.getItem('ma_has_session') === '1', set: (v) => (v ? localStorage.setItem('ma_has_session', '1') : localStorage.removeItem('ma_has_session')) };

  async function ensureSession() {
    if (!store.token && !hint.get()) return null;
    if (store.token) {
      try { const { user } = await api('GET', '/api/auth/me'); store.user = user; return user; } catch { /* try refresh */ }
    }
    try { const d = await refresh(); return d.user; } catch { hint.set(false); return null; }
  }

  function setSession(d) { store.token = d.accessToken; store.user = d.user; hint.set(true); }
  async function logout() {
    try { await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }); } catch { /* ignore */ }
    store.token = null; store.user = null; hint.set(false);
  }

  /* ---------------- Realtime (Server-Sent Events) ---------------- */
  function realtime(handlers, { auth = false, onStatus } = {}) {
    let es = null; let closed = false; let attempt = 0;
    async function open() {
      if (closed) return;
      let url = '/api/realtime/public';
      if (auth) {
        try { const { ticket } = await api('POST', '/api/realtime/ticket'); url = '/api/realtime/stream?ticket=' + encodeURIComponent(ticket); }
        catch { return retry(); }
      }
      es = new EventSource(url);
      es.addEventListener('connected', () => { attempt = 0; onStatus && onStatus(true); });
      Object.entries(handlers).forEach(([evt, fn]) => es.addEventListener(evt, (e) => { try { fn(JSON.parse(e.data)); } catch (err) { console.error(err); } }));
      es.onerror = () => { onStatus && onStatus(false); es.close(); retry(); };
    }
    function retry() { if (closed) return; attempt++; setTimeout(open, Math.min(15000, 1000 * 2 ** attempt)); }
    open();
    return { close() { closed = true; es && es.close(); } };
  }

  /* ---------------- Icons (inline SVG, CSP-safe) ---------------- */
  const P = {
    heart: '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>',
    brain: '<path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z"/><path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z"/><path d="M12 5v13"/>',
    bone: '<path d="M17 10c.7-.7 1.69 0 2.5 0a2.5 2.5 0 1 0 0-5 .5.5 0 0 1-.5-.5 2.5 2.5 0 1 0-5 0c0 .81.7 1.8 0 2.5l-7 7c-.7.7-1.69 0-2.5 0a2.5 2.5 0 0 0 0 5c.28 0 .5.22.5.5a2.5 2.5 0 1 0 5 0c0-.81-.7-1.8 0-2.5Z"/>',
    baby: '<path d="M9 12h.01M15 12h.01M10 16c.5.3 1.2.5 2 .5s1.5-.2 2-.5"/><path d="M19 6.3a9 9 0 0 1 1.8 3.9 2 2 0 0 1 0 3.6 9 9 0 0 1-17.6 0 2 2 0 0 1 0-3.6A9 9 0 0 1 12 3c2 0 3.5 1.1 3.5 2.5s-.9 2.5-2 2.5c-.8 0-1.5-.4-1.5-1"/>',
    skin: '<path d="M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5s-3.5-4-4-6.5c-.5 2.5-2 4.9-4 6.5C6 11.1 5 13 5 15a7 7 0 0 0 7 7z"/>',
    eye: '<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
    tooth: '<path d="M7 3c-2 0-4 2-4 5 0 4 2 5 2.5 9 .3 2.5 1 4 2 4 2 0 1.5-5 4.5-5s2.5 5 4.5 5c1 0 1.7-1.5 2-4 .5-4 2.5-5 2.5-9 0-3-2-5-4-5-2.5 0-3 1-5 1S9.5 3 7 3Z"/>',
    lungs: '<path d="M12 4v9M8 9c-3 0-5 4-5 8 0 2 1 3 3 3 3 0 4-2 4-5v-4M16 9c3 0 5 4 5 8 0 2-1 3-3 3-3 0-4-2-4-5v-4"/>',
    ear: '<path d="M6 8.5a6.5 6.5 0 1 1 13 0c0 6-6 6-6 10a3.5 3.5 0 1 1-7 0"/><path d="M15 8.5a2.5 2.5 0 0 0-5 0v1a2 2 0 1 1 0 4"/>',
    stethoscope: '<path d="M4.8 2.3A.3.3 0 1 0 5 2H4a2 2 0 0 0-2 2v5a6 6 0 0 0 6 6 6 6 0 0 0 6-6V4a2 2 0 0 0-2-2h-1a.2.2 0 1 0 .3.3"/><path d="M8 15v1a6 6 0 0 0 6 6 6 6 0 0 0 6-6v-4"/><circle cx="20" cy="10" r="2"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    cross: '<path d="M12 3v18M3 12h18"/>',
    home: '<path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M9 22V12h6v10"/>',
    calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
    calPlus: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18M12 14v4M10 16h4"/>',
    clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
    user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
    bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
    key: '<circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6M15.5 7.5l3 3L22 7l-3-3"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
    chart: '<path d="M3 3v18h18"/><path d="M18 17V9M13 17V5M8 17v-3"/>',
    building: '<rect x="4" y="2" width="16" height="20" rx="2"/><path d="M9 22v-4h6v4M8 6h.01M16 6h.01M12 6h.01M12 10h.01M12 14h.01M16 10h.01M16 14h.01M8 10h.01M8 14h.01"/>',
    megaphone: '<path d="m3 11 18-5v12L3 14v-3z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4M12 17h.01"/>',
    search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
    activity: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
    lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
    rupee: '<path d="M6 3h12M6 8h12M6 13l8.5 8M6 13h3a5 5 0 0 0 0-10"/>',
    zap: '<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/>',
    file: '<path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><path d="M14 2v6h6M16 13H8M16 17H8M10 9H8"/>',
    trash: '<path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
    edit: '<path d="M12 20h9M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-10 5L2 7"/>',
    phone: '<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.8 19.8 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.8 19.8 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z"/>',
    arrow: '<path d="M5 12h14M12 5l7 7-7 7"/>',
    refresh: '<path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/>',
  };
  const icon = (name, cls = '') => `<svg class="i ${cls}" viewBox="0 0 24 24" aria-hidden="true">${P[name] || P.cross}</svg>`;

  /* ---------------- Helpers ---------------- */
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const initials = (n) => String(n || '?').replace(/^Dr\.?\s*/i, '').split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
  const parseLocal = (s) => { const [d, t = '00:00'] = String(s).split('T'); const [y, m, dd] = d.split('-').map(Number); const [h, mi] = t.split(':').map(Number); return new Date(y, m - 1, dd, h, mi); };
  const fmtTime = (s) => parseLocal(s).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
  const fmtDate = (s) => parseLocal(s).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
  const fmtDateTime = (s) => `${fmtDate(s)}, ${fmtTime(s)}`;
  const fmtTs = (s) => { if (!s) return '-'; const d = new Date(String(s).includes('T') ? s : s.replace(' ', 'T') + 'Z'); return d.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }); };
  const ago = (s) => { const d = new Date(String(s).includes('T') ? s : s.replace(' ', 'T') + 'Z'); const sec = Math.round((Date.now() - d) / 1000); if (sec < 60) return 'just now'; if (sec < 3600) return Math.floor(sec / 60) + 'm ago'; if (sec < 86400) return Math.floor(sec / 3600) + 'h ago'; return Math.floor(sec / 86400) + 'd ago'; };
  const pad = (n) => String(n).padStart(2, '0');
  const localDate = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const money = (n) => '₹' + Number(n || 0).toLocaleString('en-IN');
  const badge = (status, label) => `<span class="badge b-${esc(status)}">${esc(label || String(status).replace('_', ' '))}</span>`;

  function toast(title, body = '', type = 'success') {
    let box = document.getElementById('toasts');
    if (!box) { box = document.createElement('div'); box.id = 'toasts'; document.body.appendChild(box); }
    const el = document.createElement('div');
    el.className = 'toast ' + type;
    el.innerHTML = `${icon(type === 'error' ? 'alert' : type === 'warning' ? 'bell' : 'check')}<div><div class="t-title">${esc(title)}</div>${body ? `<div class="t-body">${esc(body)}</div>` : ''}</div>`;
    box.appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .3s'; setTimeout(() => el.remove(), 300); }, 4500);
  }

  function errorMessage(err) {
    if (err?.data?.details) return Object.entries(err.data.details).map(([k, v]) => `${k.replace(/_/g, ' ')} ${v}`).join('. ');
    return err?.message || 'Something went wrong';
  }

  /** Opens a modal. `onSubmit(form, close)` gets the <form>; return false to keep it open. */
  function modal({ title, body, submitLabel = 'Save', onSubmit, wide = false, danger = false, hideFooter = false }) {
    const wrap = document.createElement('div');
    wrap.className = 'modal-backdrop';
    wrap.innerHTML = `<form class="modal ${wide ? 'wide' : ''}" novalidate>
      <div class="modal-head"><h3>${esc(title)}</h3><button type="button" class="icon-btn" data-close>${icon('x')}</button></div>
      <div class="modal-body">${body}</div>
      ${hideFooter ? '' : `<div class="modal-foot"><button type="button" class="btn btn-ghost" data-close>Close</button>${onSubmit ? `<button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" type="submit">${esc(submitLabel)}</button>` : ''}</div>`}
    </form>`;
    const close = () => wrap.remove();
    wrap.addEventListener('click', (e) => { if (e.target === wrap || e.target.closest('[data-close]')) close(); });
    const form = wrap.querySelector('form');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!onSubmit) return close();
      const btn = form.querySelector('button[type=submit]');
      btn.disabled = true;
      try { const keep = await onSubmit(form, close); if (keep !== false) close(); }
      catch (err) { toast('Could not complete', errorMessage(err), 'error'); }
      finally { btn.disabled = false; }
    });
    document.body.appendChild(wrap);
    const first = form.querySelector('input, select, textarea');
    if (first) first.focus();
    return { el: wrap, form, close };
  }

  const formData = (form) => {
    const out = {};
    form.querySelectorAll('[name]').forEach((el) => {
      if (el.type === 'checkbox') out[el.name] = el.checked;
      else if (el.value !== '') out[el.name] = el.dataset.type === 'int' ? Number(el.value) : el.value;
    });
    return out;
  };

  function desktopNotify(title, body) {
    if (!('Notification' in window) || Notification.permission !== 'granted' || document.visibilityState === 'visible') return;
    try { new Notification(title, { body, icon: '/favicon.svg' }); } catch { /* ignore */ }
  }

  window.MA = { api, ApiError, store, refresh, ensureSession, setSession, logout, realtime, icon, esc, initials, parseLocal, fmtTime, fmtDate, fmtDateTime, fmtTs, ago, localDate, money, badge, toast, errorMessage, modal, formData, desktopNotify };
})();
