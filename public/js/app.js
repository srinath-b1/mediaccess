/* MediAccess dashboard (single-page app for Owner, Doctor and Patient roles).
   Navigation and every action are gated by the user's effective permissions,
   which the server re-checks on every API call. */
(function () {
  'use strict';
  const M = window.MA;
  const { api, icon, esc, initials, fmtTime, fmtDate, fmtDateTime, fmtTs, ago, localDate, parseLocal, money, badge, toast, errorMessage, modal, formData } = M;
  const $ = (s, el = document) => el.querySelector(s);
  const view = () => $('#view');

  let user = null;
  let current = null;
  let unread = 0;
  const can = (...perms) => perms.some((p) => user.permissions.includes(p));
  const isRole = (r) => user.role === r;

  /* ======================================================================
     View registry
     ====================================================================== */
  const VIEWS = [
    { group: 'Main' },
    { id: 'overview', label: 'Overview', icon: 'home', render: renderOverview, live: ['appointment:created', 'appointment:updated', 'stats:changed'] },
    { id: 'book', label: 'Book appointment', icon: 'calPlus', perms: ['appointments:book'], render: renderBook },
    { id: 'appointments', label: () => (isRole('patient') ? 'My appointments' : 'Appointments'), icon: 'calendar', perms: ['appointments:read:all', 'appointments:read:assigned', 'appointments:read:own'], render: renderAppointments, live: ['appointment:created', 'appointment:updated'] },
    { id: 'schedule', label: () => (can('slots:manage:all') ? 'Schedules' : 'My schedule'), icon: 'clock', perms: ['slots:manage:own', 'slots:manage:all'], render: renderSchedule, live: ['appointment:created', 'appointment:updated'] },
    { id: 'patients', label: () => (can('patients:read:all') ? 'Patients' : 'My patients'), icon: 'users', perms: ['patients:read:assigned', 'patients:read:all'], render: renderPatients },
    { group: 'Administration', perms: ['doctors:manage', 'departments:manage', 'users:manage', 'permissions:manage', 'audit:read'] },
    { id: 'doctors', label: 'Doctors', icon: 'stethoscope', perms: ['doctors:manage'], render: renderDoctors },
    { id: 'departments', label: 'Departments', icon: 'building', perms: ['departments:manage'], render: renderDepartments },
    { id: 'users', label: 'Users & access', icon: 'user', perms: ['users:manage'], render: renderUsers },
    { id: 'permissions', label: 'Permissions', icon: 'key', perms: ['permissions:manage'], render: renderPermissions },
    { id: 'audit', label: 'Audit logs', icon: 'shield', perms: ['audit:read'], render: renderAudit },
    { id: 'broadcast', label: 'Announcements', icon: 'megaphone', perms: ['notifications:broadcast'], render: renderBroadcast },
    { group: 'Account' },
    { id: 'notifications', label: 'Notifications', icon: 'bell', render: renderNotifications, live: ['notification'] },
    { id: 'profile', label: 'Profile & security', icon: 'lock', render: renderProfile },
  ];
  const allowed = (v) => !v.perms || can(...v.perms);
  const labelOf = (v) => (typeof v.label === 'function' ? v.label() : v.label);

  function renderNav() {
    $('#nav').innerHTML = VIEWS.filter(allowed).map((v) => v.group
      ? `<div class="nav-group">${v.group}</div>`
      : `<a class="nav-item ${current === v.id ? 'active' : ''}" href="#${v.id}">${icon(v.icon)}<span>${esc(labelOf(v))}</span>${v.id === 'notifications' && unread ? `<span class="count">${unread}</span>` : ''}</a>`).join('');
    $('#bellBtn').innerHTML = icon('bell') + (unread ? `<span class="dot">${unread > 99 ? '99+' : unread}</span>` : '');
  }

  async function route() {
    const id = (location.hash || '#overview').slice(1).split('?')[0];
    const v = VIEWS.find((x) => x.id === id && allowed(x)) || VIEWS.find((x) => x.id === 'overview');
    current = v.id;
    renderNav();
    $('#viewTitle').textContent = labelOf(v);
    $('#sidebar').classList.remove('open');
    view().innerHTML = '<div class="spinner"></div>';
    try { await v.render(view()); } catch (err) {
      view().innerHTML = `<div class="card empty">${icon('alert')}<div><b>Could not load this page</b></div><div>${esc(errorMessage(err))}</div></div>`;
    }
  }
  const refreshCurrent = debounce(() => {
    const v = VIEWS.find((x) => x.id === current);
    if (v && document.querySelectorAll('.modal-backdrop').length === 0) v.render(view()).catch(() => {});
  }, 400);
  function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

  /* ======================================================================
     Shared fragments
     ====================================================================== */
  const kpi = (label, value, ic, tone, sub = '') => `<div class="card kpi"><div class="k-ico ${tone}">${icon(ic)}</div><div class="k-label">${esc(label)}</div><div class="k-value">${value}</div>${sub ? `<div class="k-sub">${sub}</div>` : ''}</div>`;
  const emptyState = (ic, text) => `<div class="empty">${icon(ic)}<div>${esc(text)}</div></div>`;
  const notifTone = (t) => ({ success: 'tone-green', warning: 'tone-amber', announcement: 'tone-violet', error: 'tone-red' }[t] || 'tone-blue');
  const notifIcon = (t) => ({ success: 'check', warning: 'alert', announcement: 'megaphone' }[t] || 'bell');

  function apptRow(a) {
    const cols = [];
    cols.push(`<td><div class="row" style="gap:10px"><div class="date-tile" style="width:54px;padding:6px 4px"><div class="m">${parseLocal(a.start_at).toLocaleDateString('en-IN', { month: 'short' })}</div><div class="d" style="font-size:20px">${parseLocal(a.start_at).getDate()}</div></div>
      <div><b>${esc(fmtTime(a.start_at))}</b><div class="muted small">${esc(parseLocal(a.start_at).toLocaleDateString('en-IN', { weekday: 'long' }))}</div></div></div></td>`);
    if (!isRole('patient')) cols.push(`<td><b>${esc(a.patient_name)}</b><div class="muted small">${esc(a.patient_phone || a.patient_email)}</div></td>`);
    if (!isRole('doctor')) cols.push(`<td><b>${esc(a.doctor_name)}</b><div class="small" style="color:${esc(a.department_color)}">${esc(a.department)}</div></td>`);
    cols.push(`<td class="small" style="max-width:240px">${esc(a.reason || '—')}</td>`);
    cols.push(`<td>${badge(a.status)}</td>`);
    cols.push(`<td class="mono">${esc(a.ref)}</td>`);
    const upcoming = a.start_at >= nowLocalStr();
    const actions = [`<button class="btn btn-ghost btn-sm" data-act="appt-view" data-id="${a.id}">View</button>`];
    if (a.status !== 'cancelled' && (can('appointments:manage:all') || (can('appointments:update:assigned') && a.doctor_id === user.doctorId))) {
      actions.push(`<button class="btn btn-ghost btn-sm" data-act="appt-update" data-id="${a.id}">${icon('edit')}Update</button>`);
    }
    if (a.status === 'confirmed' && (can('appointments:manage:all') || (can('appointments:update:assigned') && a.doctor_id === user.doctorId) || (can('appointments:cancel:own') && a.patient_id === user.id && upcoming))) {
      actions.push(`<button class="btn btn-danger btn-sm" data-act="appt-cancel" data-id="${a.id}">Cancel</button>`);
    }
    cols.push(`<td><div class="row" style="gap:6px;justify-content:flex-end">${actions.join('')}</div></td>`);
    return `<tr>${cols.join('')}</tr>`;
  }
  function apptHead() {
    return `<tr><th>When</th>${isRole('patient') ? '' : '<th>Patient</th>'}${isRole('doctor') ? '' : '<th>Doctor</th>'}<th>Reason</th><th>Status</th><th>Ref</th><th></th></tr>`;
  }
  const nowLocalStr = () => { const d = new Date(); return `${localDate(d)}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

  async function apptDetails(id) {
    const { appointment: a } = await api('GET', `/api/appointments/${id}`);
    modal({
      title: `Appointment ${a.ref}`,
      body: `<div class="grid g2">
        <div><div class="muted small">When</div><b>${esc(fmtDateTime(a.start_at))} – ${esc(fmtTime(a.end_at))}</b></div>
        <div><div class="muted small">Status</div>${badge(a.status)}</div>
        <div><div class="muted small">Doctor</div><b>${esc(a.doctor_name)}</b><div class="small muted">${esc(a.specialization || '')}</div></div>
        <div><div class="muted small">Department · Room</div><b>${esc(a.department)}</b> · ${esc(a.room || '-')}</div>
        <div><div class="muted small">Patient</div><b>${esc(a.patient_name)}</b><div class="small muted">${esc(a.patient_email)} ${a.patient_phone ? '· ' + esc(a.patient_phone) : ''}</div></div>
        <div><div class="muted small">Consultation fee</div><b>${money(a.fee)}</b></div>
      </div>
      <div style="margin-top:16px"><div class="muted small">Reason for visit</div><div>${esc(a.reason || '—')}</div></div>
      <div style="margin-top:12px"><div class="muted small">Doctor's notes</div><div>${esc(a.doctor_notes || '—')}</div></div>
      <div class="muted small" style="margin-top:14px">Booked ${esc(fmtTs(a.created_at))} · Last update ${esc(fmtTs(a.updated_at))}</div>`,
    });
  }

  function apptUpdate(id) {
    api('GET', `/api/appointments/${id}`).then(({ appointment: a }) => {
      modal({
        title: `Update ${a.ref}`,
        submitLabel: 'Save changes',
        body: `<div class="stack"><div class="muted">${esc(a.patient_name)} · ${esc(fmtDateTime(a.start_at))}</div>
          <label class="field"><span>Status</span><select class="input" name="status">
            ${['confirmed', 'completed', 'no_show'].map((s) => `<option value="${s}" ${a.status === s ? 'selected' : ''}>${s.replace('_', ' ')}</option>`).join('')}</select></label>
          <label class="field"><span>Clinical notes</span><textarea class="input" name="doctor_notes" maxlength="2000" placeholder="Diagnosis, prescription, follow-up advice…">${esc(a.doctor_notes || '')}</textarea></label></div>`,
        onSubmit: async (form) => {
          await api('PATCH', `/api/appointments/${id}`, formData(form));
          toast('Appointment updated');
          refreshCurrent();
        },
      });
    }).catch((e) => toast('Error', errorMessage(e), 'error'));
  }

  function apptCancel(id) {
    modal({
      title: 'Cancel appointment?',
      danger: true,
      submitLabel: 'Yes, cancel it',
      body: '<p style="margin:0">The time slot will be released immediately and both the patient and doctor will be notified.</p>',
      onSubmit: async () => { await api('PATCH', `/api/appointments/${id}/cancel`); toast('Appointment cancelled', '', 'warning'); refreshCurrent(); },
    });
  }

  /* ======================================================================
     Overview
     ====================================================================== */
  async function renderOverview(el) {
    if (can('stats:read')) return renderOwnerOverview(el);
    if (isRole('doctor') || can('appointments:read:assigned')) return renderDoctorOverview(el);
    return renderPatientOverview(el);
  }

  const greeting = () => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };

  async function renderPatientOverview(el) {
    const [{ appointments: up }, { appointments: all }, { notifications }] = await Promise.all([
      api('GET', '/api/appointments?when=upcoming&status=confirmed'),
      api('GET', '/api/appointments'),
      api('GET', '/api/notifications'),
    ]);
    const next = up[0];
    el.innerHTML = `<div class="stack" style="--gap:18px">
      <div class="welcome"><div><h2>${greeting()}, ${esc(user.name.split(' ')[0])} 👋</h2><p>Book specialists, manage visits and get instant updates.</p></div>
        <a class="btn btn-primary btn-lg" href="#book">${icon('calPlus')} Book appointment</a></div>
      <div class="grid g3">
        ${kpi('Upcoming visits', up.length, 'calendar', 'tone-teal')}
        ${kpi('Completed visits', all.filter((a) => a.status === 'completed').length, 'check', 'tone-green')}
        ${kpi('Total bookings', all.length, 'list', 'tone-blue')}
      </div>
      <div class="grid g2">
        <div class="card"><div class="card-head"><h3>Next appointment</h3><a href="#appointments" class="small">View all</a></div>
          <div class="card-pad">${next ? `<div class="next-appt"><div class="date-tile"><div class="m">${parseLocal(next.start_at).toLocaleDateString('en-IN', { month: 'short' })}</div><div class="d">${parseLocal(next.start_at).getDate()}</div></div>
            <div class="grow"><b style="font-size:17px">${esc(next.doctor_name)}</b><div class="muted">${esc(next.department)} · Room ${esc(next.room || '-')}</div>
            <div style="margin-top:6px">${icon('clock')} <b>${esc(fmtTime(next.start_at))}</b> · ${badge(next.status)} <span class="mono muted">${esc(next.ref)}</span></div></div>
            <button class="btn btn-danger btn-sm" data-act="appt-cancel" data-id="${next.id}">Cancel</button></div>` : emptyState('calendar', 'No upcoming appointments. Book one in seconds!')}</div></div>
        <div class="card"><div class="card-head"><h3>Recent notifications</h3><a href="#notifications" class="small">See all</a></div>
          ${notifications.slice(0, 4).map(notifItem).join('') || emptyState('bell', 'Nothing yet')}</div>
      </div></div>`;
  }

  async function renderDoctorOverview(el) {
    const today = localDate();
    const [{ appointments: todays }, { appointments: up }, { patients }, slots] = await Promise.all([
      api('GET', `/api/appointments?date=${today}`),
      api('GET', '/api/appointments?when=upcoming&status=confirmed'),
      can('patients:read:assigned', 'patients:read:all') ? api('GET', '/api/patients') : Promise.resolve({ patients: [] }),
      can('slots:manage:own') ? api('GET', '/api/slots') : Promise.resolve({ slots: [] }),
    ]);
    const open = slots.slots.filter((s) => s.status === 'available' && s.start_at > nowLocalStr()).length;
    const sorted = todays.sort((a, b) => a.start_at.localeCompare(b.start_at));
    el.innerHTML = `<div class="stack">
      <div class="welcome"><div><h2>${greeting()}, ${esc(user.name)}</h2><p>You have <b style="color:#fff">${sorted.filter((a) => a.status === 'confirmed').length}</b> confirmed appointment(s) today.</p></div>
        <a class="btn btn-light btn-lg" href="#schedule">${icon('clock')} Manage schedule</a></div>
      <div class="grid g4">
        ${kpi("Today's patients", sorted.filter((a) => a.status !== 'cancelled').length, 'calendar', 'tone-teal')}
        ${kpi('Upcoming bookings', up.length, 'clock', 'tone-blue')}
        ${kpi('My patients', patients.length, 'users', 'tone-violet')}
        ${kpi('Open slots (7 days)', open, 'calPlus', 'tone-amber')}
      </div>
      <div class="grid g2">
        <div class="card"><div class="card-head"><h3>Today's schedule</h3><span class="muted small">${esc(fmtDate(today))}</span></div>
          ${sorted.length ? sorted.map((a) => `<div class="timeline-item"><div class="time">${esc(fmtTime(a.start_at))}</div>
            <div><b>${esc(a.patient_name)}</b><div class="muted small">${esc(a.reason || 'No reason given')}</div></div>
            <div class="row" style="gap:6px">${badge(a.status)}${a.status === 'confirmed' ? `<button class="btn btn-ghost btn-sm" data-act="appt-update" data-id="${a.id}">Update</button>` : ''}</div></div>`).join('') : emptyState('calendar', 'No appointments today')}</div>
        <div class="card"><div class="card-head"><h3>Next bookings</h3><a class="small" href="#appointments">All</a></div>
          ${up.slice(0, 6).map((a) => `<div class="timeline-item"><div class="time small">${esc(fmtDate(a.start_at))}<div class="muted">${esc(fmtTime(a.start_at))}</div></div>
            <div><b>${esc(a.patient_name)}</b><div class="muted small">${esc(a.patient_phone || a.patient_email)}</div></div><span class="mono muted">${esc(a.ref)}</span></div>`).join('') || emptyState('clock', 'No upcoming bookings')}</div>
      </div></div>`;
  }

  async function renderOwnerOverview(el) {
    const [s, audit] = await Promise.all([api('GET', '/api/admin/stats'), can('audit:read') ? api('GET', '/api/admin/audit?limit=12') : Promise.resolve({ logs: [] })]);
    const t = s.totals;
    const maxTrend = Math.max(1, ...s.trend.map((x) => x.count));
    const maxDep = Math.max(1, ...s.byDepartment.map((x) => x.count));
    el.innerHTML = `<div class="stack">
      <div class="welcome"><div><h2>${greeting()}, ${esc(user.name.split(' ')[0])}</h2><p>Hospital operations at a glance · live</p></div>
        <div class="row wrap">${can('doctors:manage') ? `<a class="btn btn-light" href="#doctors">${icon('plus')} Add doctor</a>` : ''}<a class="btn btn-primary" href="#appointments">${icon('calendar')} All appointments</a></div></div>
      <div class="grid g4">
        ${kpi("Today's appointments", t.today, 'calendar', 'tone-teal', `${t.upcoming} upcoming in total`)}
        ${kpi('Patients', t.patients, 'users', 'tone-blue', `${t.appointments} bookings all-time`)}
        ${kpi('Doctors', t.doctors, 'stethoscope', 'tone-violet', `${t.departments} departments`)}
        ${kpi('Revenue (completed)', money(t.revenue), 'rupee', 'tone-green', `${t.open_slots} open slots · ${t.live_connections} live users`)}
      </div>
      <div class="grid g2">
        <div class="card"><div class="card-head"><h3>Bookings — last 7 days</h3><span class="muted small">by booking date</span></div>
          <div class="card-pad"><div class="bars">${s.trend.map((x) => `<div class="bar"><span class="v">${x.count}</span><div class="fill" style="height:${(x.count / maxTrend) * 140 + 4}px"></div><span class="l">${esc(parseLocal(x.date).toLocaleDateString('en-IN', { weekday: 'short' }))}</span></div>`).join('')}</div></div></div>
        <div class="card"><div class="card-head"><h3>Load by department</h3></div>
          <div class="card-pad">${s.byDepartment.map((d) => `<div class="hbar"><span>${esc(d.name)}</span><div class="track"><span style="width:${(d.count / maxDep) * 100}%;background:${esc(d.color)}"></span></div><b>${d.count}</b></div>`).join('')}</div></div>
      </div>
      <div class="grid g3">
        <div class="card"><div class="card-head"><h3>Top doctors</h3></div>
          ${s.topDoctors.map((d) => `<div class="timeline-item" style="grid-template-columns:40px 1fr auto"><div class="avatar">${esc(initials(d.name))}</div><div><b>${esc(d.name)}</b><div class="muted small">${esc(d.department)}</div></div><b>${d.count}</b></div>`).join('')}</div>
        <div class="card"><div class="card-head"><h3>Appointment status</h3></div>
          <div class="card-pad stack">${s.byStatus.map((x) => `<div class="row between">${badge(x.status)}<b>${x.count}</b></div>`).join('') || emptyState('list', 'No data')}</div></div>
        <div class="card"><div class="card-head"><h3>Security (24h)</h3>${icon('shield')}</div>
          <div class="card-pad stack">
            <div class="row between"><span>Failed sign-ins</span><b style="color:${s.security.failed_logins_24h ? 'var(--warn)' : 'inherit'}">${s.security.failed_logins_24h}</b></div>
            <div class="row between"><span>Access denied events</span><b style="color:${s.security.denied_24h ? 'var(--bad)' : 'inherit'}">${s.security.denied_24h}</b></div>
            <div class="row between"><span>Locked accounts</span><b>${s.security.locked_accounts}</b></div>
            ${can('audit:read') ? '<a class="btn btn-ghost btn-sm" href="#audit">Open audit log</a>' : ''}</div></div>
      </div>
      ${can('audit:read') ? `<div class="card"><div class="card-head"><h3><span class="live-dot" style="display:inline-block;margin-right:8px"></span>Live activity</h3><a class="small" href="#audit">Audit log</a></div>
        <div id="liveFeed">${audit.logs.map(feedItem).join('')}</div></div>` : ''}
    </div>`;
  }

  function feedItem(l) {
    const tone = l.status === 'success' ? 'tone-teal' : l.status === 'denied' ? 'tone-red' : 'tone-amber';
    const ic = l.action.startsWith('auth') ? 'lock' : l.action.startsWith('appointment') ? 'calendar' : l.action.startsWith('permission') ? 'key' : 'activity';
    return `<div class="feed-item"><div class="fi ${tone}">${icon(ic)}</div><div class="grow"><b>${esc(l.action)}</b> ${l.status !== 'success' ? badge(l.status) : ''}
      <div class="muted small">${esc(l.actor_name || (l.actor_id ? 'User #' + l.actor_id : 'Anonymous'))}${l.actor_role ? ' · ' + esc(l.actor_role) : ''} · ${esc(l.ip || '')}</div></div>
      <span class="muted small">${esc(ago(l.created_at || l.ts))}</span></div>`;
  }

  /* ======================================================================
     Booking (patients)
     ====================================================================== */
  const book = { dep: null, doctor: null, date: null, selected: null, doctors: [], slots: [], days: [] };
  async function renderBook(el) {
    const [{ departments }, { doctors }] = await Promise.all([api('GET', '/api/public/departments'), api('GET', '/api/public/doctors')]);
    book.doctors = doctors;
    el.innerHTML = `<div class="stack">
      <div class="card card-pad"><div class="eyebrow">1 · Department</div><div class="row wrap" id="bkDeps">
        <button class="btn ${book.dep ? 'btn-ghost' : 'btn-primary'} btn-sm" data-bk-dep="">All</button>
        ${departments.map((d) => `<button class="btn ${book.dep === d.id ? 'btn-primary' : 'btn-ghost'} btn-sm" data-bk-dep="${d.id}">${icon(d.icon)}${esc(d.name)}</button>`).join('')}</div></div>
      <div><div class="eyebrow">2 · Doctor</div><div class="doc-grid" id="bkDocs"></div></div>
      <div class="card card-pad hidden" id="bkPanel"><div class="eyebrow">3 · Date &amp; time</div><div class="date-strip" id="bkDates"></div><div class="slot-grid" id="bkSlots"></div>
        <div class="row between wrap" style="margin-top:18px;border-top:1px solid var(--line-2);padding-top:14px"><div id="bkSummary" class="muted">Pick a time slot.</div><button class="btn btn-primary btn-lg" id="bkConfirm" disabled>Book now</button></div></div>
    </div>`;
    drawBookDoctors();
    if (book.doctor) await loadBookSlots();
    const pending = sessionStorage.getItem('ma_pending_slot');
    if (pending) {
      sessionStorage.removeItem('ma_pending_slot');
      const p = JSON.parse(pending);
      confirmBooking({ id: p.id, start_at: p.start_at }, { name: p.doctor });
    }
  }
  function drawBookDoctors() {
    const list = book.doctors.filter((d) => !book.dep || d.department_id === book.dep);
    $('#bkDocs').innerHTML = list.map((d) => `<div class="doc ${book.doctor?.id === d.id ? 'active' : ''}" data-bk-doc="${d.id}">
      <div class="row"><div class="avatar lg" style="background:linear-gradient(135deg, ${esc(d.color)}, #0f172a)">${esc(initials(d.name))}</div>
      <div><b>${esc(d.name)}</b><div class="muted small">${esc(d.specialization || '')} · ${esc(d.department)}</div></div></div>
      <div class="meta"><span><b>${money(d.fee)}</b></span><span><b>${d.open_slots}</b> open</span><span>${d.next_available ? 'Next ' + esc(fmtDateTime(d.next_available)) : 'No slots'}</span></div></div>`).join('') || emptyState('users', 'No doctors here yet');
  }
  async function loadBookSlots() {
    const data = await api('GET', `/api/public/doctors/${book.doctor.id}/slots${book.date ? '?date=' + book.date : ''}`);
    book.days = data.days; book.slots = data.slots;
    if (!book.date) { book.date = (data.days.find((d) => d.available) || data.days[0] || { date: data.date }).date; if (book.date !== data.date) return loadBookSlots(); }
    $('#bkPanel').classList.remove('hidden');
    $('#bkDates').innerHTML = book.days.map((d) => { const dt = parseLocal(d.date); return `<button class="date-chip ${d.date === book.date ? 'active' : ''} ${d.available ? '' : 'full'}" data-bk-date="${d.date}"><div class="dw">${dt.toLocaleDateString('en-IN', { weekday: 'short' })}</div><div class="dd">${dt.getDate()}</div><div class="dc">${d.available ? d.available + ' open' : 'Full'}</div></button>`; }).join('') || '<div class="muted">No upcoming slots published.</div>';
    drawBookSlots();
  }
  function drawBookSlots() {
    $('#bkSlots').innerHTML = book.slots.map((s) => `<button class="slot ${s.status === 'booked' ? 'booked' : ''} ${book.selected?.id === s.id ? 'selected' : ''}" data-bk-slot="${s.id}" ${s.status === 'booked' ? 'disabled' : ''}>${esc(fmtTime(s.start_at))}</button>`).join('') || '<div class="muted">No slots this day.</div>';
    $('#bkConfirm').disabled = !book.selected;
    $('#bkSummary').innerHTML = book.selected ? `<b>${esc(book.doctor.name)}</b> · ${esc(fmtDateTime(book.selected.start_at))} · ${money(book.doctor.fee)}` : 'Pick a time slot.';
  }
  function confirmBooking(slot, doctor) {
    modal({
      title: 'Confirm appointment',
      submitLabel: 'Confirm booking',
      body: `<div class="stack"><div class="card card-pad" style="background:var(--brand-50);border-color:var(--brand-100)"><b>${esc(doctor.name)}</b><div class="muted">${esc(fmtDateTime(slot.start_at))}</div></div>
        <label class="field"><span>Reason for visit (optional)</span><textarea class="input" name="reason" maxlength="500"></textarea></label>
        <div class="small muted">${icon('mail')} You and the doctor will be notified instantly (in-app, email${user.telegramChatId ? ', Telegram' : ''}).</div></div>`,
      onSubmit: async (form) => {
        const reason = form.reason.value.trim();
        const { appointment } = await api('POST', '/api/appointments', { slot_id: slot.id, reason: reason || undefined });
        toast('Appointment confirmed 🎉', `Ref ${appointment.ref} · ${fmtDateTime(appointment.start_at)}`);
        book.selected = null;
        location.hash = '#appointments';
      },
    });
  }

  /* ======================================================================
     Appointments list
     ====================================================================== */
  const apptFilter = { when: 'upcoming', status: '', date: '', q: '' };
  async function renderAppointments(el) {
    const qs = new URLSearchParams(Object.entries(apptFilter).filter(([, v]) => v)).toString();
    const { appointments } = await api('GET', '/api/appointments?' + qs);
    el.innerHTML = `<div class="card">
      <div class="card-head"><div class="filters">
        <select class="input" id="fWhen"><option value="upcoming">Upcoming</option><option value="past">Past</option><option value="">All time</option></select>
        <select class="input" id="fStatus"><option value="">Any status</option><option value="confirmed">Confirmed</option><option value="completed">Completed</option><option value="cancelled">Cancelled</option><option value="no_show">No show</option></select>
        <input class="input" type="date" id="fDate" value="${esc(apptFilter.date)}">
        <input class="input" id="fQ" placeholder="Search name, ref, department" value="${esc(apptFilter.q)}" style="min-width:240px">
      </div><span class="muted small">${appointments.length} record(s)</span></div>
      <div class="table-wrap">${appointments.length ? `<table class="table"><thead>${apptHead()}</thead><tbody>${appointments.map(apptRow).join('')}</tbody></table>` : emptyState('calendar', 'No appointments match these filters')}</div></div>`;
    $('#fWhen').value = apptFilter.when; $('#fStatus').value = apptFilter.status;
    const apply = () => { apptFilter.when = $('#fWhen').value; apptFilter.status = $('#fStatus').value; apptFilter.date = $('#fDate').value; apptFilter.q = $('#fQ').value.trim(); renderAppointments(el); };
    ['#fWhen', '#fStatus', '#fDate'].forEach((s) => $(s).addEventListener('change', apply));
    $('#fQ').addEventListener('input', debounce(apply, 400));
  }

  /* ======================================================================
     Schedule (slots)
     ====================================================================== */
  const sched = { doctorId: null, from: localDate() };
  async function renderSchedule(el) {
    let doctors = [];
    if (can('slots:manage:all')) {
      doctors = (await api('GET', '/api/admin/doctors')).doctors;
      if (!sched.doctorId && !user.doctorId) sched.doctorId = doctors[0]?.id || null;
    }
    const docId = sched.doctorId || user.doctorId;
    if (!docId) { el.innerHTML = `<div class="card">${emptyState('stethoscope', 'Add a doctor first to manage schedules.')}</div>`; return; }
    const to = addDaysStr(sched.from, 6);
    const { slots } = await api('GET', `/api/slots?doctor_id=${docId}&from=${sched.from}&to=${to}`);
    const byDay = {};
    slots.forEach((s) => (byDay[s.start_at.slice(0, 10)] ||= []).push(s));
    const counts = { available: 0, booked: 0, blocked: 0 };
    slots.forEach((s) => { counts[s.status]++; });
    el.innerHTML = `<div class="stack">
      <div class="card card-pad"><div class="row between wrap">
        <div class="row wrap">
          ${doctors.length ? `<select class="input" id="sDoc" style="width:auto">${doctors.map((d) => `<option value="${d.id}" ${d.id === docId ? 'selected' : ''}>${esc(d.name)} — ${esc(d.department)}</option>`).join('')}</select>` : ''}
          <button class="btn btn-ghost btn-sm" id="sPrev">← Prev week</button><b>${esc(fmtDate(sched.from))} – ${esc(fmtDate(to))}</b><button class="btn btn-ghost btn-sm" id="sNext">Next week →</button>
        </div>
        <div class="row wrap">${badge('available', counts.available + ' open')} ${badge('booked', counts.booked + ' booked')} ${badge('blocked', counts.blocked + ' blocked')}
          <button class="btn btn-primary" id="sGen">${icon('plus')} Generate slots</button></div></div></div>
      ${Object.keys(byDay).length ? Object.entries(byDay).map(([day, list]) => `<div><div class="day-head">${icon('calendar')} ${esc(parseLocal(day).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' }))} <span class="muted small">${list.length} slots</span></div>
        <div class="slot-admin">${list.map((s) => {
          const past = s.start_at < nowLocalStr();
          return `<div class="slot-card s-${s.status}"><div class="row between"><span class="st">${esc(fmtTime(s.start_at))}</span>${badge(s.status)}</div>
            ${s.status === 'booked' ? `<div class="small"><b>${esc(s.patient_name || '')}</b> <span class="mono muted">${esc(s.ref || '')}</span></div>${s.appointment_id ? `<button class="btn btn-ghost btn-sm" data-act="appt-view" data-id="${s.appointment_id}">View booking</button>` : ''}` : past ? '<span class="muted small">Past</span>' : `<div class="row" style="gap:6px">
              <button class="btn btn-ghost btn-sm" data-slot-toggle="${s.id}" data-to="${s.status === 'blocked' ? 'available' : 'blocked'}">${s.status === 'blocked' ? 'Open' : 'Block'}</button>
              <button class="btn btn-danger btn-sm" data-slot-del="${s.id}" title="Delete">${icon('trash')}</button></div>`}</div>`;
        }).join('')}</div></div>`).join('') : `<div class="card">${emptyState('clock', 'No slots this week. Use “Generate slots” to publish availability.')}</div>`}
    </div>`;
    if ($('#sDoc')) $('#sDoc').addEventListener('change', (e) => { sched.doctorId = Number(e.target.value); renderSchedule(el); });
    $('#sPrev').addEventListener('click', () => { sched.from = addDaysStr(sched.from, -7); renderSchedule(el); });
    $('#sNext').addEventListener('click', () => { sched.from = addDaysStr(sched.from, 7); renderSchedule(el); });
    $('#sGen').addEventListener('click', () => generateSlots(docId));
  }
  function addDaysStr(s, n) { const d = parseLocal(s); d.setDate(d.getDate() + n); return localDate(d); }
  function generateSlots(doctorId) {
    modal({
      title: 'Generate time slots',
      submitLabel: 'Generate',
      body: `<div class="grid g2">
        <label class="field"><span>Start date</span><input class="input" type="date" name="date" value="${localDate()}" min="${localDate()}" required></label>
        <label class="field"><span>Number of days</span><input class="input" type="number" name="days" data-type="int" value="5" min="1" max="30"></label>
        <label class="field"><span>From</span><input class="input" type="time" name="start" value="09:00" required></label>
        <label class="field"><span>To</span><input class="input" type="time" name="end" value="17:00" required></label>
        <label class="field"><span>Slot length (minutes)</span><select class="input" name="duration" data-type="int"><option>10</option><option>15</option><option selected>30</option><option>45</option><option>60</option></select></label>
        <div></div>
        <label class="field"><span>Break from (optional)</span><input class="input" type="time" name="break_start" value="13:00"></label>
        <label class="field"><span>Break to</span><input class="input" type="time" name="break_end" value="14:00"></label>
        <label class="check"><input type="checkbox" name="skip_sundays" checked> Skip Sundays</label></div>
        <p class="small muted">Existing or overlapping slots are skipped automatically. Patients see new slots instantly.</p>`,
      onSubmit: async (form) => {
        const body = formData(form);
        body.doctor_id = doctorId;
        const r = await api('POST', '/api/slots/generate', body);
        toast('Slots published', `${r.created} new slot(s) created${r.skipped ? `, ${r.skipped} skipped` : ''}`);
        refreshCurrent();
      },
    });
  }

  /* ======================================================================
     Patients
     ====================================================================== */
  async function renderPatients(el) {
    const { patients } = await api('GET', '/api/patients');
    el.innerHTML = `<div class="card"><div class="card-head"><input class="input" id="pQ" placeholder="Search patients" style="max-width:320px"><span class="muted small">${patients.length} patient(s)</span></div>
      <div class="table-wrap">${patients.length ? `<table class="table"><thead><tr><th>Patient</th><th>Contact</th><th>Visits</th><th>Last visit</th><th>Next visit</th><th></th></tr></thead><tbody id="pBody">
      ${patients.map((p) => `<tr data-search="${esc((p.name + ' ' + p.email + ' ' + (p.phone || '')).toLowerCase())}"><td><div class="row"><div class="avatar">${esc(initials(p.name))}</div><b>${esc(p.name)}</b></div></td>
        <td class="small">${esc(p.email)}<div class="muted">${esc(p.phone || '')}</div></td><td><b>${p.visits}</b> <span class="muted small">(${p.completed || 0} done)</span></td>
        <td class="small">${p.last_visit ? esc(fmtDateTime(p.last_visit)) : '—'}</td><td class="small">${p.next_visit ? esc(fmtDateTime(p.next_visit)) : '—'}</td>
        <td><button class="btn btn-ghost btn-sm" data-act="patient-view" data-id="${p.id}">${icon('file')} Records</button></td></tr>`).join('')}</tbody></table>` : emptyState('users', 'No patients yet')}</div></div>`;
    const q = $('#pQ');
    q && q.addEventListener('input', () => { const v = q.value.toLowerCase(); document.querySelectorAll('#pBody tr').forEach((tr) => { tr.style.display = tr.dataset.search.includes(v) ? '' : 'none'; }); });
  }
  async function patientRecords(id) {
    const { patient, history } = await api('GET', `/api/patients/${id}`);
    modal({
      title: `Patient record — ${patient.name}`,
      wide: true,
      body: `<div class="row" style="margin-bottom:16px"><div class="avatar lg">${esc(initials(patient.name))}</div><div><b style="font-size:16px">${esc(patient.name)}</b><div class="muted small">${esc(patient.email)} · ${esc(patient.phone || 'no phone')} · Patient since ${esc(fmtTs(patient.created_at))}</div></div></div>
        <div class="table-wrap"><table class="table"><thead><tr><th>Date</th><th>Doctor</th><th>Reason</th><th>Notes</th><th>Status</th></tr></thead><tbody>
        ${history.map((h) => `<tr><td class="small">${esc(fmtDateTime(h.start_at))}<div class="mono muted">${esc(h.ref)}</div></td><td class="small"><b>${esc(h.doctor_name)}</b><div class="muted">${esc(h.department)}</div></td>
          <td class="small">${esc(h.reason || '—')}</td><td class="small">${esc(h.doctor_notes || '—')}</td><td>${badge(h.status)}</td></tr>`).join('')}</tbody></table></div>`,
    });
  }

  /* ======================================================================
     Doctors (owner)
     ====================================================================== */
  async function renderDoctors(el) {
    const [{ doctors }, { departments }] = await Promise.all([api('GET', '/api/admin/doctors'), api('GET', '/api/admin/departments')]);
    el.innerHTML = `<div class="card"><div class="card-head"><h3>${doctors.length} doctors</h3><button class="btn btn-primary" id="addDoc">${icon('plus')} Add doctor</button></div>
      <div class="table-wrap"><table class="table"><thead><tr><th>Doctor</th><th>Department</th><th>Experience</th><th>Fee</th><th>Room</th><th>Bookings</th><th>Open slots</th><th>Status</th><th></th></tr></thead><tbody>
      ${doctors.map((d) => `<tr><td><div class="row"><div class="avatar">${esc(initials(d.name))}</div><div><b>${esc(d.name)}</b><div class="muted small">${esc(d.email)}</div></div></div></td>
        <td>${esc(d.department)}<div class="muted small">${esc(d.specialization || '')}</div></td><td>${d.experience_years} yrs</td><td>${money(d.fee)}</td><td>${esc(d.room || '-')}</td>
        <td><b>${d.total_appointments}</b></td><td>${d.open_slots}</td><td>${badge(d.is_active ? 'active' : 'inactive')}</td>
        <td><div class="row" style="gap:6px"><button class="btn btn-ghost btn-sm" data-doc-edit="${d.id}">${icon('edit')}</button>
          <button class="btn btn-ghost btn-sm" data-sched="${d.id}">${icon('clock')} Slots</button></div></td></tr>`).join('')}</tbody></table></div></div>`;
    const depOptions = (sel) => departments.filter((d) => d.is_active).map((d) => `<option value="${d.id}" ${sel === d.id ? 'selected' : ''}>${esc(d.name)}</option>`).join('');
    $('#addDoc').addEventListener('click', () => modal({
      title: 'Onboard a new doctor',
      submitLabel: 'Create doctor account',
      wide: true,
      body: `<div class="grid g2">
        <label class="field"><span>Full name *</span><input class="input" name="name" required placeholder="Dr. Jane Doe"></label>
        <label class="field"><span>Email (login) *</span><input class="input" name="email" type="email" required></label>
        <label class="field"><span>Phone</span><input class="input" name="phone"></label>
        <label class="field"><span>Temporary password *</span><input class="input" name="password" type="text" required placeholder="8+ chars, Aa1@"></label>
        <label class="field"><span>Department *</span><select class="input" name="department_id" data-type="int">${depOptions()}</select></label>
        <label class="field"><span>Specialization</span><input class="input" name="specialization"></label>
        <label class="field"><span>Qualification</span><input class="input" name="qualification" placeholder="MBBS, MD"></label>
        <label class="field"><span>Experience (years)</span><input class="input" type="number" name="experience_years" data-type="int" min="0" value="0"></label>
        <label class="field"><span>Consultation fee (₹)</span><input class="input" type="number" name="fee" data-type="int" min="0" value="500"></label>
        <label class="field"><span>Room</span><input class="input" name="room"></label></div>
        <label class="field" style="margin-top:12px"><span>Short bio</span><textarea class="input" name="bio"></textarea></label>`,
      onSubmit: async (form) => { await api('POST', '/api/admin/doctors', formData(form)); toast('Doctor onboarded', 'A welcome notification was sent.'); refreshCurrent(); },
    }));
    el.querySelectorAll('[data-doc-edit]').forEach((b) => b.addEventListener('click', () => {
      const d = doctors.find((x) => x.id === Number(b.dataset.docEdit));
      modal({
        title: `Edit ${d.name}`,
        wide: true,
        body: `<div class="grid g2">
          <label class="field"><span>Department</span><select class="input" name="department_id" data-type="int">${depOptions(d.department_id)}</select></label>
          <label class="field"><span>Specialization</span><input class="input" name="specialization" value="${esc(d.specialization || '')}"></label>
          <label class="field"><span>Qualification</span><input class="input" name="qualification" value="${esc(d.qualification || '')}"></label>
          <label class="field"><span>Experience (years)</span><input class="input" type="number" data-type="int" name="experience_years" value="${d.experience_years}"></label>
          <label class="field"><span>Fee (₹)</span><input class="input" type="number" data-type="int" name="fee" value="${d.fee}"></label>
          <label class="field"><span>Room</span><input class="input" name="room" value="${esc(d.room || '')}"></label></div>
          <label class="field" style="margin-top:12px"><span>Bio</span><textarea class="input" name="bio">${esc(d.bio || '')}</textarea></label>`,
        onSubmit: async (form) => { await api('PUT', `/api/admin/doctors/${d.id}`, formData(form)); toast('Doctor updated'); refreshCurrent(); },
      });
    }));
    el.querySelectorAll('[data-sched]').forEach((b) => b.addEventListener('click', () => { sched.doctorId = Number(b.dataset.sched); location.hash = '#schedule'; }));
  }

  /* ======================================================================
     Departments (owner)
     ====================================================================== */
  const ICONS = ['heart', 'brain', 'bone', 'baby', 'eye', 'tooth', 'lungs', 'skin', 'stethoscope', 'ear'];
  async function renderDepartments(el) {
    const { departments } = await api('GET', '/api/admin/departments');
    el.innerHTML = `<div class="row between" style="margin-bottom:16px"><span class="muted">${departments.length} departments</span><button class="btn btn-primary" id="addDep">${icon('plus')} New department</button></div>
      <div class="dept-grid" style="grid-template-columns:repeat(auto-fill,minmax(250px,1fr))">${departments.map((d) => `
        <div class="dept" style="--c:${esc(d.color)};cursor:default;${d.is_active ? '' : 'opacity:.55'}"><div class="row between"><div class="d-ico">${icon(d.icon)}</div>${badge(d.is_active ? 'active' : 'inactive')}</div>
          <b>${esc(d.name)}</b><div class="muted small" style="min-height:38px">${esc(d.description || '')}</div>
          <div class="row between" style="margin-top:10px"><span class="small"><b>${d.doctor_count}</b> doctors</span><button class="btn btn-ghost btn-sm" data-dep-edit="${d.id}">${icon('edit')} Edit</button></div></div>`).join('')}</div>`;
    const form = (d = {}) => `<div class="stack"><label class="field"><span>Name</span><input class="input" name="name" value="${esc(d.name || '')}" required></label>
      <label class="field"><span>Description</span><textarea class="input" name="description">${esc(d.description || '')}</textarea></label>
      <div class="grid g2"><label class="field"><span>Icon</span><select class="input" name="icon">${ICONS.map((i) => `<option ${d.icon === i ? 'selected' : ''}>${i}</option>`).join('')}</select></label>
      <label class="field"><span>Color</span><input class="input" type="color" name="color" value="${esc(d.color || '#0ea5a4')}" style="height:44px"></label></div>
      ${d.id ? `<label class="check"><input type="checkbox" name="is_active" ${d.is_active ? 'checked' : ''}> Department is active (visible for booking)</label>` : ''}</div>`;
    $('#addDep').addEventListener('click', () => modal({ title: 'New department', body: form(), submitLabel: 'Create', onSubmit: async (f) => { await api('POST', '/api/admin/departments', formData(f)); toast('Department created'); refreshCurrent(); } }));
    el.querySelectorAll('[data-dep-edit]').forEach((b) => b.addEventListener('click', () => {
      const d = departments.find((x) => x.id === Number(b.dataset.depEdit));
      modal({ title: `Edit ${d.name}`, body: form(d), onSubmit: async (f) => { await api('PUT', `/api/admin/departments/${d.id}`, formData(f)); toast('Department saved'); refreshCurrent(); } });
    }));
  }

  /* ======================================================================
     Users & access (owner)
     ====================================================================== */
  const userFilter = { role: '', q: '' };
  async function renderUsers(el) {
    const qs = new URLSearchParams(Object.entries(userFilter).filter(([, v]) => v)).toString();
    const { users } = await api('GET', '/api/admin/users?' + qs);
    const nowIso = new Date().toISOString();
    el.innerHTML = `<div class="card"><div class="card-head"><div class="filters">
        <select class="input" id="uRole"><option value="">All roles</option><option value="owner">Owners</option><option value="doctor">Doctors</option><option value="patient">Patients</option></select>
        <input class="input" id="uQ" placeholder="Search name or email" value="${esc(userFilter.q)}" style="min-width:240px"></div><span class="muted small">${users.length} user(s)</span></div>
      <div class="table-wrap"><table class="table"><thead><tr><th>User</th><th>Role</th><th>Status</th><th>Last sign-in</th><th>Joined</th><th>Overrides</th><th></th></tr></thead><tbody>
      ${users.map((u) => {
        const locked = u.locked_until && u.locked_until > nowIso;
        const self = u.id === user.id;
        return `<tr><td><div class="row"><div class="avatar">${esc(initials(u.name))}</div><div><b>${esc(u.name)}</b>${self ? ' <span class="muted small">(you)</span>' : ''}<div class="muted small">${esc(u.email)}</div></div></div></td>
        <td>${badge(u.role)}</td><td>${badge(u.is_active ? 'active' : 'inactive')} ${locked ? badge('blocked', 'locked') : ''}</td>
        <td class="small">${esc(fmtTs(u.last_login_at))}</td><td class="small">${esc(fmtTs(u.created_at))}</td><td>${u.overrides ? `<b>${u.overrides}</b>` : '<span class="muted">—</span>'}</td>
        <td><div class="row" style="gap:6px;justify-content:flex-end">
          ${can('permissions:manage') ? `<button class="btn btn-ghost btn-sm" data-u-perm="${u.id}">${icon('key')} Permissions</button>` : ''}
          ${locked ? `<button class="btn btn-ghost btn-sm" data-u-unlock="${u.id}">Unlock</button>` : ''}
          ${self ? '' : `<button class="btn btn-ghost btn-sm" data-u-revoke="${u.id}" title="Sign out from all devices">${icon('logout')}</button>
          <button class="btn ${u.is_active ? 'btn-danger' : 'btn-primary'} btn-sm" data-u-active="${u.id}" data-to="${u.is_active ? 'false' : 'true'}">${u.is_active ? 'Deactivate' : 'Activate'}</button>`}
        </div></td></tr>`;
      }).join('')}</tbody></table></div></div>`;
    $('#uRole').value = userFilter.role;
    $('#uRole').addEventListener('change', (e) => { userFilter.role = e.target.value; renderUsers(el); });
    $('#uQ').addEventListener('input', debounce((e) => { userFilter.q = e.target.value.trim(); renderUsers(el); }, 400));
    el.querySelectorAll('[data-u-active]').forEach((b) => b.addEventListener('click', () => {
      const activate = b.dataset.to === 'true';
      modal({ title: activate ? 'Activate user?' : 'Deactivate user?', danger: !activate, submitLabel: activate ? 'Activate' : 'Deactivate',
        body: `<p style="margin:0">${activate ? 'The user will be able to sign in again.' : 'The user is signed out everywhere immediately and can no longer sign in. Doctors disappear from booking.'}</p>`,
        onSubmit: async () => { await api('PATCH', `/api/admin/users/${b.dataset.uActive}/status`, { is_active: activate }); toast(activate ? 'User activated' : 'User deactivated'); refreshCurrent(); } });
    }));
    el.querySelectorAll('[data-u-revoke]').forEach((b) => b.addEventListener('click', async () => {
      try { await api('POST', `/api/admin/users/${b.dataset.uRevoke}/revoke-sessions`); toast('Sessions revoked', 'The user was signed out from every device.'); } catch (e) { toast('Error', errorMessage(e), 'error'); }
    }));
    el.querySelectorAll('[data-u-unlock]').forEach((b) => b.addEventListener('click', async () => { await api('POST', `/api/admin/users/${b.dataset.uUnlock}/unlock`); toast('Account unlocked'); refreshCurrent(); }));
    el.querySelectorAll('[data-u-perm]').forEach((b) => b.addEventListener('click', () => userPermissions(Number(b.dataset.uPerm))));
  }

  async function userPermissions(id) {
    const [{ user: u, overrides, effective }, { permissions, matrix }] = await Promise.all([api('GET', `/api/admin/users/${id}/permissions`), api('GET', '/api/admin/permissions')]);
    const roleSet = new Set(matrix[u.role] || []);
    const ov = Object.fromEntries(overrides.map((o) => [o.key, o.effect]));
    let cat = '';
    modal({
      title: `Permissions — ${u.name}`,
      wide: true,
      submitLabel: 'Save overrides',
      body: `<p class="muted small" style="margin-top:0">Role <b>${esc(u.role)}</b> grants the defaults. Use <b>Allow</b>/<b>Deny</b> to override for this user only. Effective now: ${effective.length} permission(s).</p>
        <div class="table-wrap"><table class="table"><thead><tr><th>Permission</th><th>From role</th><th style="width:160px">Override</th></tr></thead><tbody>
        ${permissions.map((p) => { const head = p.category !== cat ? `<tr class="perm-cat"><td colspan="3">${esc((cat = p.category))}</td></tr>` : ''; return `${head}<tr><td><b class="mono">${esc(p.key)}</b><div class="muted small">${esc(p.description)}</div></td>
          <td>${roleSet.has(p.key) ? badge('success', 'granted') : '<span class="muted small">—</span>'}</td>
          <td><select class="input" data-ov="${esc(p.key)}"><option value="">Inherit</option><option value="allow" ${ov[p.key] === 'allow' ? 'selected' : ''}>Allow</option><option value="deny" ${ov[p.key] === 'deny' ? 'selected' : ''}>Deny</option></select></td></tr>`; }).join('')}
        </tbody></table></div>`,
      onSubmit: async (form) => {
        const list = [...form.querySelectorAll('[data-ov]')].filter((s) => s.value).map((s) => ({ key: s.dataset.ov, effect: s.value }));
        const r = await api('PUT', `/api/admin/users/${id}/permissions`, { overrides: list });
        toast('Permissions saved', `${r.effective.length} effective permission(s)`);
        refreshCurrent();
      },
    });
  }

  /* ======================================================================
     Role permission matrix (owner)
     ====================================================================== */
  async function renderPermissions(el) {
    const { permissions, roles, matrix, protected: prot } = await api('GET', '/api/admin/permissions');
    let cat = '';
    el.innerHTML = `<div class="stack"><div class="card card-pad row between wrap"><div><b>Role-based access control</b><div class="muted small">Tick what each role may do. Changes apply instantly to every signed-in user of that role and are recorded in the audit log.</div></div>
      <button class="btn btn-primary" id="savePerms">${icon('check')} Save changes</button></div>
      <div class="card"><div class="table-wrap"><table class="table perm-matrix"><thead><tr><th>Permission</th>${roles.map((r) => `<th>${badge(r.name, r.label)}</th>`).join('')}</tr></thead><tbody>
      ${permissions.map((p) => { const head = p.category !== cat ? `<tr class="perm-cat"><td colspan="${roles.length + 1}">${esc((cat = p.category))}</td></tr>` : ''; return `${head}<tr><td><b class="mono">${esc(p.key)}</b><div class="muted small">${esc(p.description)}</div></td>
        ${roles.map((r) => { const locked = r.name === 'owner' && prot.owner.includes(p.key); return `<td><label class="check"><input type="checkbox" data-role="${r.name}" data-key="${esc(p.key)}" ${(matrix[r.name] || []).includes(p.key) ? 'checked' : ''} ${locked ? 'disabled title="Protected to prevent lock-out"' : ''}></label></td>`; }).join('')}</tr>`; }).join('')}
      </tbody></table></div></div></div>`;
    $('#savePerms').addEventListener('click', async () => {
      try {
        for (const r of roles) {
          const keys = [...el.querySelectorAll(`input[data-role="${r.name}"]`)].filter((i) => i.checked).map((i) => i.dataset.key);
          const before = (matrix[r.name] || []).slice().sort().join();
          if (keys.slice().sort().join() !== before) await api('PUT', `/api/admin/roles/${r.name}/permissions`, { permissions: keys });
        }
        toast('Permissions updated', 'Role access changed and logged.');
        renderPermissions(el);
      } catch (e) { toast('Could not save', errorMessage(e), 'error'); }
    });
  }

  /* ======================================================================
     Audit log (owner)
     ====================================================================== */
  const auditFilter = { action: '', status: '', offset: 0 };
  async function renderAudit(el) {
    const qs = new URLSearchParams({ ...Object.fromEntries(Object.entries(auditFilter).filter(([, v]) => v !== '')), limit: 50 }).toString();
    const { logs, total } = await api('GET', '/api/admin/audit?' + qs);
    el.innerHTML = `<div class="card"><div class="card-head"><div class="filters">
        <select class="input" id="aAction"><option value="">All actions</option><option value="auth">Authentication</option><option value="appointment">Appointments</option><option value="slot">Schedules</option><option value="permissions">Permissions</option><option value="user">Users</option><option value="doctor">Doctors</option><option value="department">Departments</option><option value="access">Access denied</option><option value="patient">Patient records</option></select>
        <select class="input" id="aStatus"><option value="">Any result</option><option value="success">Success</option><option value="failure">Failure</option><option value="denied">Denied</option><option value="blocked">Blocked</option></select>
      </div><div class="row"><span class="muted small">${total} events · append-only</span>
        <button class="btn btn-ghost btn-sm" id="aPrev" ${auditFilter.offset ? '' : 'disabled'}>←</button><button class="btn btn-ghost btn-sm" id="aNext" ${auditFilter.offset + 50 < total ? '' : 'disabled'}>→</button></div></div>
      <div class="table-wrap"><table class="table"><thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Result</th><th>Entity</th><th>IP</th><th>Details</th></tr></thead><tbody id="auditBody">
      ${logs.map(auditRow).join('')}</tbody></table>${logs.length ? '' : emptyState('shield', 'No events')}</div></div>`;
    $('#aAction').value = auditFilter.action; $('#aStatus').value = auditFilter.status;
    $('#aAction').addEventListener('change', (e) => { auditFilter.action = e.target.value; auditFilter.offset = 0; renderAudit(el); });
    $('#aStatus').addEventListener('change', (e) => { auditFilter.status = e.target.value; auditFilter.offset = 0; renderAudit(el); });
    $('#aPrev').addEventListener('click', () => { auditFilter.offset = Math.max(0, auditFilter.offset - 50); renderAudit(el); });
    $('#aNext').addEventListener('click', () => { auditFilter.offset += 50; renderAudit(el); });
  }
  function auditRow(l) {
    const meta = l.meta ? JSON.stringify(l.meta) : '';
    return `<tr><td class="small" style="white-space:nowrap">${esc(fmtTs(l.created_at || l.ts))}</td>
      <td class="small"><b>${esc(l.actor_name || (l.actor_id ? '#' + l.actor_id : 'anonymous'))}</b><div class="muted">${esc(l.actor_role || '')}</div></td>
      <td class="mono">${esc(l.action)}</td><td>${badge(l.status === 'success' ? 'success' : l.status === 'denied' ? 'denied' : 'warning', l.status)}</td>
      <td class="small">${esc(l.entity || '')} ${esc(l.entity_id || '')}</td><td class="mono">${esc(l.ip || '')}</td>
      <td class="mono small" style="max-width:320px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(meta)}">${esc(meta)}</td></tr>`;
  }

  /* ======================================================================
     Broadcast (owner)
     ====================================================================== */
  async function renderBroadcast(el) {
    el.innerHTML = `<div class="card card-pad" style="max-width:680px"><h3>Send an announcement</h3><p class="muted">Delivered instantly in-app and by email (plus Telegram where linked) — no paid services required.</p>
      <form id="bcForm" class="stack" novalidate>
        <label class="field"><span>Audience</span><select class="input" name="audience"><option value="all">Everyone</option><option value="doctor">All doctors</option><option value="patient">All patients</option></select></label>
        <label class="field"><span>Title</span><input class="input" name="title" maxlength="100" required placeholder="e.g. OPD timings changed for Diwali"></label>
        <label class="field"><span>Message</span><textarea class="input" name="body" maxlength="1000" required></textarea></label>
        <button class="btn btn-primary" type="submit">${icon('megaphone')} Send announcement</button></form></div>`;
    $('#bcForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try { const r = await api('POST', '/api/admin/broadcast', formData(e.target)); toast('Announcement sent', `${r.recipients} recipient(s)`); e.target.reset(); } catch (err) { toast('Could not send', errorMessage(err), 'error'); }
    });
  }

  /* ======================================================================
     Notifications
     ====================================================================== */
  function notifItem(n) {
    const ch = n.channels ? Object.entries(n.channels).filter(([, v]) => v !== 'skipped').map(([k, v]) => `${k.replace('_', '-')}: ${v}`).join(' · ') : '';
    return `<div class="notif-item ${n.is_read ? '' : 'unread'}" data-notif="${n.id}"><div class="ni ${notifTone(n.type)}">${icon(notifIcon(n.type))}</div>
      <div class="grow"><div class="row between"><b>${esc(n.title)}</b><span class="muted small">${esc(ago(n.created_at))}</span></div><div class="small">${esc(n.body)}</div>${ch ? `<div class="muted small" style="margin-top:3px">${esc(ch)}</div>` : ''}</div></div>`;
  }
  async function renderNotifications(el) {
    const { notifications, unread: u } = await api('GET', '/api/notifications');
    unread = u; renderNav();
    const perm = 'Notification' in window ? Notification.permission : 'unsupported';
    el.innerHTML = `<div class="card"><div class="card-head"><h3>${u} unread</h3><div class="row">
      ${perm === 'default' ? `<button class="btn btn-ghost btn-sm" id="enableDesk">${icon('bell')} Enable desktop alerts</button>` : ''}
      <button class="btn btn-ghost btn-sm" id="readAll">${icon('check')} Mark all read</button></div></div>
      ${notifications.map(notifItem).join('') || emptyState('bell', 'You have no notifications')}</div>`;
    $('#readAll').addEventListener('click', async () => { await api('POST', '/api/notifications/read-all'); renderNotifications(el); });
    const d = $('#enableDesk');
    d && d.addEventListener('click', async () => { await Notification.requestPermission(); renderNotifications(el); });
    el.querySelectorAll('[data-notif]').forEach((n) => n.addEventListener('click', async () => {
      if (!n.classList.contains('unread')) return;
      await api('PATCH', `/api/notifications/${n.dataset.notif}/read`); n.classList.remove('unread'); unread = Math.max(0, unread - 1); renderNav();
    }));
  }

  /* ======================================================================
     Profile & security
     ====================================================================== */
  async function renderProfile(el) {
    el.innerHTML = `<div class="grid g2">
      <div class="card card-pad"><div class="row" style="margin-bottom:18px"><div class="avatar lg">${esc(initials(user.name))}</div><div><b style="font-size:17px">${esc(user.name)}</b><div class="muted">${esc(user.email)}</div>${badge(user.role)}</div></div>
        <form id="profForm" class="stack" novalidate>
          <label class="field"><span>Name</span><input class="input" name="name" value="${esc(user.name)}"></label>
          <label class="field"><span>Phone</span><input class="input" name="phone" value="${esc(user.phone || '')}"></label>
          <label class="field"><span>Telegram chat id (free booking alerts)</span><input class="input" name="telegram_chat_id" value="${esc(user.telegramChatId || '')}" placeholder="e.g. 123456789"></label>
          <p class="small muted" style="margin:0">Open the hospital's Telegram bot, press Start, then paste your chat id here (get it from @userinfobot).</p>
          <button class="btn btn-primary" type="submit">Save profile</button></form></div>
      <div class="stack">
        <div class="card card-pad"><h3>Change password</h3><form id="pwForm" class="stack" novalidate style="margin-top:12px">
          <label class="field"><span>Current password</span><input class="input" type="password" name="currentPassword" autocomplete="current-password"></label>
          <label class="field"><span>New password</span><input class="input" type="password" name="newPassword" autocomplete="new-password" placeholder="8+ chars, Aa1@"></label>
          <button class="btn btn-primary" type="submit">Update password</button></form></div>
        <div class="card card-pad"><h3>Sessions</h3><p class="muted small">Signs you out on every browser and device, revoking all refresh tokens.</p><button class="btn btn-danger" id="logoutAll">${icon('logout')} Sign out everywhere</button></div>
        <div class="card card-pad"><h3>Your permissions</h3><div class="row wrap" style="margin-top:10px;gap:6px">${user.permissions.map((p) => `<span class="badge b-info mono" style="text-transform:none">${esc(p)}</span>`).join('')}</div></div>
      </div></div>`;
    $('#profForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try { const d = formData(e.target); const r = await api('PATCH', '/api/auth/me', d); user = r.user; M.store.user = user; paintUser(); toast('Profile saved'); } catch (err) { toast('Could not save', errorMessage(err), 'error'); }
    });
    $('#pwForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try { const r = await api('POST', '/api/auth/change-password', formData(e.target)); M.setSession(r); e.target.reset(); toast('Password changed', 'Other sessions were signed out.'); } catch (err) { toast('Could not change password', errorMessage(err), 'error'); }
    });
    $('#logoutAll').addEventListener('click', async () => { await api('POST', '/api/auth/logout-all'); await M.logout(); location.href = '/login'; });
  }

  /* ======================================================================
     Global click delegation
     ====================================================================== */
  document.addEventListener('click', async (e) => {
    const a = e.target.closest('[data-act]');
    try {
      if (a) {
        const id = Number(a.dataset.id);
        if (a.dataset.act === 'appt-view') await apptDetails(id);
        if (a.dataset.act === 'appt-update') apptUpdate(id);
        if (a.dataset.act === 'appt-cancel') apptCancel(id);
        if (a.dataset.act === 'patient-view') await patientRecords(id);
        return;
      }
      const dep = e.target.closest('[data-bk-dep]');
      if (dep) { book.dep = dep.dataset.bkDep ? Number(dep.dataset.bkDep) : null; book.doctor = null; renderBook(view()); return; }
      const doc = e.target.closest('[data-bk-doc]');
      if (doc) { book.doctor = book.doctors.find((d) => d.id === Number(doc.dataset.bkDoc)); book.date = null; book.selected = null; drawBookDoctors(); await loadBookSlots(); $('#bkPanel').scrollIntoView({ behavior: 'smooth' }); return; }
      const date = e.target.closest('[data-bk-date]');
      if (date) { book.date = date.dataset.bkDate; book.selected = null; await loadBookSlots(); return; }
      const slot = e.target.closest('[data-bk-slot]');
      if (slot && !slot.disabled) { book.selected = book.slots.find((s) => s.id === Number(slot.dataset.bkSlot)); drawBookSlots(); return; }
      if (e.target.closest('#bkConfirm') && book.selected) { confirmBooking(book.selected, book.doctor); return; }
      const tog = e.target.closest('[data-slot-toggle]');
      if (tog) { await api('PATCH', `/api/slots/${tog.dataset.slotToggle}`, { status: tog.dataset.to }); refreshCurrent(); return; }
      const del = e.target.closest('[data-slot-del]');
      if (del) { await api('DELETE', `/api/slots/${del.dataset.slotDel}`); toast('Slot removed', '', 'warning'); refreshCurrent(); }
    } catch (err) { toast('Action failed', errorMessage(err), 'error'); }
  });

  /* ======================================================================
     Boot
     ====================================================================== */
  function paintUser() {
    $('#sideAvatar').textContent = initials(user.name);
    $('#sideName').textContent = user.name;
    $('#sideRole').innerHTML = badge(user.role);
  }

  function setConn(on) {
    const c = $('#conn');
    c.classList.toggle('on', on);
    c.querySelector('span').textContent = on ? 'Live' : 'Reconnecting…';
  }

  async function boot() {
    user = await M.ensureSession();
    if (!user) { location.href = '/login'; return; }
    $('#boot').remove();
    $('#shell').classList.remove('hidden');
    $('#logoutBtn').innerHTML = icon('logout');
    $('#menuBtn').innerHTML = icon('menu');
    $('#menuBtn').addEventListener('click', () => $('#sidebar').classList.toggle('open'));
    $('#bellBtn').addEventListener('click', () => { location.hash = '#notifications'; });
    $('#logoutBtn').addEventListener('click', async () => { await M.logout(); location.href = '/login'; });
    paintUser();
    try { unread = (await api('GET', '/api/notifications')).unread; } catch { /* ignore */ }

    const liveHandlers = {
      notification: (n) => {
        unread++; renderNav();
        toast(n.title, n.body, n.type === 'warning' ? 'warning' : 'success');
        M.desktopNotify(n.title, n.body);
        if (current === 'notifications') refreshCurrent();
      },
      'session:revoked': async () => { toast('Signed out', 'Your session was ended by an administrator.', 'warning'); await M.logout(); setTimeout(() => { location.href = '/login'; }, 1500); },
      'permissions:changed': async () => { user = await M.ensureSession(); toast('Your access changed', 'Permissions were updated by the owner.', 'warning'); route(); },
      'audit:new': (rec) => {
        const feed = $('#liveFeed');
        if (feed) { feed.insertAdjacentHTML('afterbegin', feedItem({ ...rec, actor_name: rec.actor_id === user.id ? user.name : null, created_at: rec.ts })); while (feed.children.length > 15) feed.lastElementChild.remove(); }
        const body = $('#auditBody');
        if (body && current === 'audit' && !auditFilter.offset && !auditFilter.action && !auditFilter.status) body.insertAdjacentHTML('afterbegin', auditRow({ ...rec, created_at: rec.ts }));
      },
    };
    ['appointment:created', 'appointment:updated', 'stats:changed'].forEach((evt) => {
      liveHandlers[evt] = () => { const v = VIEWS.find((x) => x.id === current); if (v?.live?.includes(evt)) refreshCurrent(); };
    });
    M.realtime(liveHandlers, { auth: true, onStatus: setConn });
    // Public stream: slot availability for the booking view
    M.realtime({
      'slot:updated': (s) => { if (current === 'book' && book.doctor && s.doctor_id === book.doctor.id) { const l = book.slots.find((x) => x.id === s.id); if (l) { l.status = s.status; if (book.selected?.id === s.id && s.status !== 'available') { book.selected = null; toast('Slot just taken', 'Please choose another time.', 'warning'); } drawBookSlots(); } } },
      'slots:changed': () => { if (current === 'book' && book.doctor) loadBookSlots(); },
    });

    window.addEventListener('hashchange', route);
    route();
  }
  boot();
})();
