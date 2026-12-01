/* Public landing page: live department/doctor catalogue and slot booking. */
(function () {
  'use strict';
  const { api, icon, esc, initials, fmtTime, fmtDateTime, parseLocal, money, toast, errorMessage, modal, store } = window.MA;
  const $ = (s) => document.querySelector(s);

  const state = { departments: [], doctors: [], dep: null, doctor: null, date: null, days: [], slots: [], selected: null, user: null };

  document.getElementById('year').textContent = new Date().getFullYear();

  async function loadInfo() {
    const info = await api('GET', '/api/public/info');
    $('#statDeps').textContent = info.departments;
    $('#statDocs').textContent = info.doctors;
    $('#statSlots').textContent = info.open_slots;
    $('#brandName').textContent = info.hospitalName.replace(/ Hospital$/, '');
    $('#footName').textContent = info.hospitalName;
  }

  async function loadDepartments() {
    const { departments } = await api('GET', '/api/public/departments');
    state.departments = departments;
    renderDepartments();
  }

  function renderDepartments() {
    $('#deptGrid').innerHTML = [
      `<button class="dept ${state.dep === null ? 'active' : ''}" data-dep="" style="--c:#0f766e"><div class="d-ico">${icon('cross')}</div><b>All departments</b><span class="muted small">${state.departments.reduce((a, d) => a + d.doctor_count, 0)} doctors</span></button>`,
      ...state.departments.map((d) => `<button class="dept ${state.dep === d.id ? 'active' : ''}" data-dep="${d.id}" style="--c:${esc(d.color)}">
        <div class="d-ico">${icon(d.icon)}</div><b>${esc(d.name)}</b><span class="muted small">${d.doctor_count} doctor${d.doctor_count === 1 ? '' : 's'}</span></button>`),
    ].join('');
  }

  async function loadDoctors() {
    const qs = state.dep ? `?department_id=${state.dep}` : '';
    const { doctors } = await api('GET', '/api/public/doctors' + qs);
    state.doctors = doctors;
    const dep = state.departments.find((d) => d.id === state.dep);
    $('#docTitle').textContent = dep ? `${dep.name} specialists` : 'All doctors';
    renderDoctors();
    if (!state.dep) renderHeroNext();
  }

  function renderDoctors() {
    if (!state.doctors.length) { $('#docGrid').innerHTML = `<div class="empty card">${icon('users')}<div>No doctors available in this department yet.</div></div>`; return; }
    $('#docGrid').innerHTML = state.doctors.map((d) => `
      <div class="doc ${state.doctor?.id === d.id ? 'active' : ''}" data-doc="${d.id}" tabindex="0">
        <div class="row"><div class="avatar lg" style="background:linear-gradient(135deg, ${esc(d.color)}, #0f172a)">${esc(initials(d.name))}</div>
          <div class="grow"><b style="font-size:15.5px">${esc(d.name)}</b><div class="muted small">${esc(d.specialization || '')}</div>
          <span class="badge" style="background:color-mix(in srgb, ${esc(d.color)} 14%, white);color:${esc(d.color)};margin-top:6px">${esc(d.department)}</span></div></div>
        <div class="meta"><span><b>${d.experience_years}+</b> yrs</span><span><b>${money(d.fee)}</b> fee</span><span><b>${d.open_slots}</b> open slots</span></div>
        <div class="small" style="margin-top:10px;color:${d.next_available ? 'var(--brand-700)' : 'var(--muted)'}">${icon('clock')} ${d.next_available ? 'Next: ' + esc(fmtDateTime(d.next_available)) : 'No open slots this week'}</div>
      </div>`).join('');
  }

  function renderHeroNext() {
    const list = state.doctors.filter((d) => d.next_available).sort((a, b) => a.next_available.localeCompare(b.next_available)).slice(0, 3);
    $('#heroNext').innerHTML = list.length ? list.map((d) => `
      <div class="mini" data-doc="${d.id}" style="cursor:pointer"><div class="avatar" style="background:linear-gradient(135deg, ${esc(d.color)}, #0f172a)">${esc(initials(d.name))}</div>
        <div class="grow"><b>${esc(d.name)}</b><div class="muted small">${esc(d.department)}</div></div>
        <div style="text-align:right"><b style="color:var(--brand-700)">${esc(fmtTime(d.next_available))}</b><div class="muted small">${esc(parseLocal(d.next_available).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric' }))}</div></div></div>`).join('')
      : '<div class="mini">No open slots right now.</div>';
  }

  async function selectDoctor(id) {
    const doc = state.doctors.find((d) => d.id === id) || (await api('GET', '/api/public/doctors')).doctors.find((d) => d.id === id);
    if (!doc) return;
    state.doctor = doc; state.selected = null;
    renderDoctors();
    $('#bookingPanel').classList.remove('hidden');
    $('#bpAvatar').textContent = initials(doc.name);
    $('#bpAvatar').style.background = `linear-gradient(135deg, ${doc.color}, #0f172a)`;
    $('#bpName').textContent = doc.name;
    $('#bpMeta').textContent = `${doc.department} · ${doc.specialization || ''} · ${doc.qualification || ''} · Room ${doc.room || '-'} · Fee ${money(doc.fee)}`;
    const first = await api('GET', `/api/public/doctors/${doc.id}/slots`);
    state.days = first.days;
    state.date = (first.days.find((d) => d.available > 0) || first.days[0] || { date: first.date }).date;
    await loadSlots();
    $('#bookingPanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  async function loadSlots() {
    const data = await api('GET', `/api/public/doctors/${state.doctor.id}/slots?date=${state.date}`);
    state.slots = data.slots; state.days = data.days;
    renderDates(); renderSlots();
  }

  function renderDates() {
    $('#dateStrip').innerHTML = state.days.length ? state.days.map((d) => {
      const dt = parseLocal(d.date);
      return `<button class="date-chip ${d.date === state.date ? 'active' : ''} ${d.available ? '' : 'full'}" data-date="${d.date}">
        <div class="dw">${dt.toLocaleDateString('en-IN', { weekday: 'short' })}</div><div class="dd">${dt.getDate()}</div>
        <div class="dc">${d.available ? d.available + ' open' : 'Full'}</div></button>`;
    }).join('') : '<div class="muted">This doctor has not published any upcoming slots.</div>';
  }

  function renderSlots() {
    $('#slotGrid').innerHTML = state.slots.length ? state.slots.map((s) => `
      <button class="slot ${s.status === 'booked' ? 'booked' : ''} ${state.selected?.id === s.id ? 'selected' : ''}" data-slot="${s.id}" ${s.status === 'booked' ? 'disabled title="Already booked"' : ''}>${esc(fmtTime(s.start_at))}</button>`).join('')
      : '<div class="muted" style="grid-column:1/-1">No slots on this day.</div>';
    $('#bookBtn').disabled = !state.selected;
    $('#selSummary').innerHTML = state.selected
      ? `Selected <b>${esc(fmtDateTime(state.selected.start_at))}</b> with <b>${esc(state.doctor.name)}</b>`
      : 'Select a time slot to continue.';
  }

  async function book() {
    const slot = state.selected;
    if (!slot) return;
    if (!state.user) {
      sessionStorage.setItem('ma_pending_slot', JSON.stringify({ id: slot.id, doctor: state.doctor.name, start_at: slot.start_at }));
      location.href = '/login?next=book';
      return;
    }
    if (!state.user.permissions.includes('appointments:book')) { toast('Patients only', 'Sign in with a patient account to book.', 'warning'); return; }
    modal({
      title: 'Confirm your appointment',
      submitLabel: 'Confirm booking',
      body: `<div class="stack"><div class="card card-pad" style="background:var(--brand-50);border-color:var(--brand-100)">
        <b>${esc(state.doctor.name)}</b> · ${esc(state.doctor.department)}<div class="muted">${esc(fmtDateTime(slot.start_at))} · Fee ${money(state.doctor.fee)}</div></div>
        <label class="field"><span>Reason for visit (optional)</span><textarea class="input" name="reason" maxlength="500" placeholder="e.g. Follow-up, chest pain, routine check-up"></textarea></label></div>`,
      onSubmit: async (form) => {
        const reason = form.reason.value.trim();
        const { appointment } = await api('POST', '/api/appointments', { slot_id: slot.id, reason: reason || undefined });
        toast('Appointment confirmed', `Ref ${appointment.ref} · ${fmtDateTime(appointment.start_at)}`);
        state.selected = null;
        setTimeout(() => { location.href = '/app#appointments'; }, 1200);
      },
    });
  }

  // ---------- Events ----------
  document.addEventListener('click', async (e) => {
    const dep = e.target.closest('[data-dep]');
    if (dep) { state.dep = dep.dataset.dep ? Number(dep.dataset.dep) : null; renderDepartments(); await loadDoctors(); $('#book').scrollIntoView({ behavior: 'smooth' }); return; }
    const doc = e.target.closest('[data-doc]');
    if (doc) { selectDoctor(Number(doc.dataset.doc)).catch((err) => toast('Error', errorMessage(err), 'error')); return; }
    const date = e.target.closest('[data-date]');
    if (date) { state.date = date.dataset.date; state.selected = null; loadSlots(); return; }
    const slot = e.target.closest('[data-slot]');
    if (slot && !slot.disabled) { state.selected = state.slots.find((s) => s.id === Number(slot.dataset.slot)); renderSlots(); }
  });
  $('#bookBtn').addEventListener('click', book);

  // ---------- Feature cards ----------
  const FEATURES = [
    ['calPlus', 'Patients', 'Browse departments, see live open slots and book in seconds. Get confirmations by email, in-app and desktop alerts.'],
    ['stethoscope', 'Doctors', 'Publish your schedule, see every booking and patient history assigned to you, and record visit notes.'],
    ['building', 'Owners', 'Run the whole hospital: departments, doctors, users, permissions, analytics and a tamper-proof audit trail.'],
    ['shield', 'Security first', 'JWT sessions with refresh-token rotation, RBAC, account lockout, rate limiting, CSP and row-level data access.'],
  ];
  $('#features-grid').innerHTML = FEATURES.map(([i, t, b]) => `<div class="feature"><div class="f-ico">${icon(i)}</div><h3 style="font-size:16px">${t}</h3><p class="muted" style="margin:6px 0 0">${b}</p></div>`).join('');

  // ---------- Real-time: slot changes stream in from the server ----------
  MA.realtime({
    'slot:updated': (s) => {
      if (state.doctor && s.doctor_id === state.doctor.id && s.start_at.startsWith(state.date)) {
        const local = state.slots.find((x) => x.id === s.id);
        if (local) {
          local.status = s.status === 'deleted' ? 'blocked' : s.status;
          if (state.selected?.id === s.id && s.status !== 'available') { state.selected = null; toast('Slot just taken', 'Someone booked that time — please pick another.', 'warning'); }
          state.slots = state.slots.filter((x) => x.status !== 'blocked');
          renderSlots();
          const el = document.querySelector(`[data-slot="${s.id}"]`);
          if (el) el.classList.add('flash');
        } else if (s.status === 'available') loadSlots();
      }
      clearTimeout(window.__catalogTimer);
      window.__catalogTimer = setTimeout(() => { loadInfo(); loadDoctors(); }, 600);
    },
    'slots:changed': () => { if (state.doctor) loadSlots(); loadInfo(); loadDoctors(); },
    'catalog:changed': () => { loadDepartments(); loadDoctors(); loadInfo(); },
  });

  // ---------- Session-aware nav ----------
  (async () => {
    const user = store.token ? await MA.ensureSession() : await MA.ensureSession().catch(() => null);
    state.user = user;
    if (user) $('#navAuth').innerHTML = `<a class="btn btn-primary btn-sm" href="/app">${icon('home')} Dashboard</a>`;
  })();

  Promise.all([loadInfo(), loadDepartments(), loadDoctors()]).catch((err) => toast('Could not load data', errorMessage(err), 'error'));
})();
