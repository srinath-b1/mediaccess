(function () {
  'use strict';
  const { api, setSession, ensureSession, icon, errorMessage, formData } = window.MA;
  const $ = (s) => document.querySelector(s);
  const params = new URLSearchParams(location.search);

  $('#roleFeatures').innerHTML = [
    ['calPlus', 'Patients', 'Book live time slots across departments and track every visit.'],
    ['stethoscope', 'Doctors', 'Manage your schedule and view your patients’ booking records.'],
    ['building', 'Owner', 'Full administrative control: staff, permissions, analytics, audit.'],
  ].map(([i, t, b]) => `<div class="role-feature"><div class="ri">${icon(i)}</div><div><b>${t}</b><div class="small" style="opacity:.7">${b}</div></div></div>`).join('');

  function setTab(tab) {
    document.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    $('#loginForm').classList.toggle('hidden', tab !== 'login');
    $('#registerForm').classList.toggle('hidden', tab !== 'register');
    $('#formTitle').textContent = tab === 'login' ? 'Welcome back' : 'Create your account';
    $('#formSub').textContent = tab === 'login' ? 'Sign in as a patient, doctor or hospital owner.' : 'Patients can register and book in under a minute.';
  }
  document.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));
  if (params.get('mode') === 'register') setTab('register');

  document.querySelectorAll('[data-demo]').forEach((b) => b.addEventListener('click', () => {
    const [email, pw] = b.dataset.demo.split('|');
    setTab('login');
    $('#loginForm').email.value = email;
    $('#loginForm').password.value = pw;
  }));

  function go(user) {
    const pending = sessionStorage.getItem('ma_pending_slot');
    if (pending && user.permissions.includes('appointments:book')) location.href = '/app#book';
    else location.href = '/app';
  }

  async function submit(form, path, errorEl) {
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true; $(errorEl).textContent = '';
    try {
      const data = await api('POST', path, formData(form));
      setSession(data);
      go(data.user);
    } catch (err) {
      $(errorEl).textContent = errorMessage(err);
    } finally { btn.disabled = false; }
  }

  $('#loginForm').addEventListener('submit', (e) => { e.preventDefault(); submit(e.target, '/api/auth/login', '#loginError'); });
  $('#registerForm').addEventListener('submit', (e) => { e.preventDefault(); submit(e.target, '/api/auth/register', '#registerError'); });

  // Already signed in? go straight to the dashboard.
  ensureSession().then((u) => { if (u) go(u); });
})();
