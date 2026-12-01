# MediAccess — Project Document

**Hospital Management & Doctor Appointment Booking Platform**
Version 1.0 · December 2026

---

## 1. Project overview

MediAccess is a web-based hospital management system. It has three kinds of users, and each gets its own dashboard:

* **Customers / patients** use the public website to pick a **department**, then a **doctor**, then a free **time slot**, and book it. They can see and cancel their own bookings.
* **Doctors** publish their available time slots, see every **booking record** of the patients who booked them, open each patient's visit history, and record the outcome (completed / no-show) with clinical notes.
* **The owner** controls every **administrative operation** in the hospital: departments, doctor onboarding, users, **permissions for every role and user**, schedules, analytics, announcements and the security **audit log**.

After every successful booking, the **patient and the doctor are both notified** instantly, using only free channels.

### 1.1 Requirement checklist

| # | Requirement | Where it is built |
|---|---|---|
| 1 | Attractive website & dashboards for all roles | `public/index.html` (booking site), `public/login.html`, `public/app.html` (role dashboards) |
| 2 | Customers book listed time slots of multiple doctors by department | `routes/public.js`, `routes/appointments.js`, `public/js/home.js`, Book view in `app.js` |
| 3 | Doctors view patient booking records | `GET /api/appointments` (scoped), `GET /api/patients/:id` |
| 4 | Owner has all hospital administrative operations | `routes/admin.js`, `routes/schedule.js` |
| 5 | Authentication (Doctors, Customers, Owner) | `routes/auth.js`, `lib/crypto.js` |
| 6 | Authorization | `middleware/auth.js` → `authenticate`, `requirePermission` |
| 7 | RBAC | `roles`, `permissions`, `role_permissions` tables + `requirePermission()` |
| 8 | Permission management (by owner) | Permissions matrix page + per-user Allow/Deny overrides |
| 9 | Middleware & API security | `middleware/security.js`, `lib/validate.js`, `lib/http.js` |
| 10 | Data access control | Row-level SQL scoping in `routes/appointments.js`, `routes/schedule.js` |
| 11 | Infrastructure security | Dockerfile (non-root, read-only FS, dropped capabilities), HTTPS via Caddy, secrets via env |
| 12 | Audit & logging | `services/audit.js`, `audit_logs` table (append-only triggers), `logs/*.log` |
| 13 | Database (real time) | SQLite (WAL) + Server-Sent Events change feed (`services/realtime.js`) |
| 14 | Free notifications after booking | `services/notify.js` (in-app, desktop, email via SMTP, Telegram) |
| 15 | Deployment | `Dockerfile`, `docker-compose.yml`, `render.yaml`, VPS steps (§10) |

---

## 2. Technology stack — what was used and why

| Layer | Technology | Why it was chosen |
|---|---|---|
| Runtime | **Node.js 22.13+** | One language front to back; built-in modules cover HTTP, crypto, SQLite and tests, so the app has **zero runtime dependencies** (no supply-chain risk, nothing to break on install). |
| Web server | `node:http` + a small router (`server/lib/http.js`) | Full control of the middleware pipeline, body limits and error handling; easy to read for learning. |
| Database | **SQLite** through the built-in `node:sqlite` driver, **WAL** mode | Real ACID database in a single file. Transactions with `BEGIN IMMEDIATE` give safe concurrent booking. No database server to install or pay for. Can be swapped for PostgreSQL later (see §11). |
| Real-time | **Server-Sent Events (SSE)** | Native in every browser (`EventSource`), auto-reconnects, works through proxies, no WebSocket library needed. The server pushes every relevant database change. |
| Passwords | **scrypt** (`node:crypto`) with a 16-byte random salt | Memory-hard key derivation that resists GPU cracking. |
| Tokens | **JWT HS256** access tokens (15 min) + opaque **refresh tokens** (7 days, httpOnly cookie, stored as SHA-256 hashes, rotated on each use) | Short-lived stateless access, plus revocable long sessions. |
| Frontend | Plain **HTML + CSS + JavaScript** (no framework, no build step) | Loads fast, CSP-friendly (no inline scripts), easy to host anywhere. |
| UI design | Custom design system in `public/css/styles.css` (teal medical palette, cards, inline SVG icons) | Modern look with no external fonts or CDNs, so the strict CSP still works. |
| Email (free) | **nodemailer** (optional) + any SMTP: Gmail App Password, Brevo free tier… | Free. When not configured, emails go to `logs/outbox.log`, so the flow can be tested offline. |
| Chat alerts (free) | **Telegram Bot API** | Free and instant; each user saves their chat id in their Profile page. |
| Browser alerts (free) | **Web Notifications API** | Desktop pop-ups while the dashboard is open in another tab. |
| Tests | `node:test` (built-in) | 12 end-to-end tests, no test framework needed. |
| Packaging | **Docker** (node:22-alpine), **docker-compose**, **Caddy** for automatic HTTPS | Reproducible, hardened deployment. |
| Hosting options | Render (`render.yaml`), any VPS, any Docker host | Free/cheap options supported. |

---

## 3. Architecture

```mermaid
flowchart LR
  subgraph Browser
    A[Public booking site<br/>index.html] 
    B[Login / Register<br/>login.html]
    C[Role dashboards<br/>app.html]
  end
  subgraph Server[Node.js server]
    M1[Security headers + CORS] --> M2[Rate limiter] --> M3[JSON body parser<br/>100 KB cap]
    M3 --> R{Router}
    R --> AU[authenticate<br/>JWT + live user check]
    AU --> PG[requirePermission<br/>RBAC]
    PG --> H[Route handler<br/>validation + scoped SQL]
    H --> DB[(SQLite WAL)]
    H --> AL[Audit service]
    H --> NT[Notification service]
    H --> RT[Realtime hub - SSE]
  end
  A & B & C -- HTTPS JSON --> M1
  RT -- server-sent events --> A & C
  NT --> E[SMTP email]
  NT --> T[Telegram]
  AL --> DB
  AL --> F[logs/audit.log]
```

### 3.1 Folder structure

```
MediAccess/
├── server/
│   ├── index.js              # HTTP server, request pipeline, static files, startup
│   ├── config.js             # .env loader + validated config
│   ├── db.js                 # schema, RBAC catalogue, transactions
│   ├── seed.js               # owner bootstrap + demo data
│   ├── lib/
│   │   ├── http.js           # router, middleware chain, cookies, body parser, HttpError
│   │   ├── crypto.js         # scrypt, JWT sign/verify, random tokens
│   │   ├── validate.js       # whitelist schema validation
│   │   └── time.js           # hospital-local time helpers
│   ├── middleware/
│   │   ├── security.js       # CSP/HSTS/headers, CORS, rate limits, same-origin check
│   │   └── auth.js           # authenticate, requirePermission, effective permissions
│   ├── services/
│   │   ├── audit.js          # audit trail + access log, secret redaction
│   │   ├── notify.js         # in-app / email / Telegram notifications
│   │   └── realtime.js       # SSE hub + one-time stream tickets
│   └── routes/
│       ├── public.js         # catalogue, slots, health, realtime streams
│       ├── auth.js           # register, login, refresh, logout, profile, password
│       ├── appointments.js   # book, list (scoped), cancel, update
│       ├── schedule.js       # doctor slots + patient records
│       ├── admin.js          # stats, departments, doctors, users, permissions, audit, broadcast
│       └── notifications.js
├── public/                   # website + dashboards (HTML/CSS/JS)
├── tests/api.test.js         # end-to-end tests
├── docs/PROJECT_DOCUMENT.md  # this document
├── Dockerfile · docker-compose.yml · render.yaml · .env.example
```

---

## 4. Database design

| Table | Purpose | Key columns |
|---|---|---|
| `roles` | owner, doctor, patient | `name`, `label` |
| `permissions` | 18 fine-grained permission keys | `key` (e.g. `appointments:read:assigned`), `category` |
| `role_permissions` | which role has which permission (**edited by the owner**) | `role_id`, `permission_id` |
| `user_permissions` | per-user **Allow / Deny** overrides | `user_id`, `permission_id`, `effect` |
| `users` | every account | `email` (unique), `password_hash`, `is_active`, `token_version`, `failed_logins`, `locked_until`, `telegram_chat_id` |
| `refresh_tokens` | sessions | `token_hash` (SHA-256), `expires_at`, `revoked` |
| `departments` | Cardiology, Neurology… | `name`, `icon`, `color`, `is_active` |
| `doctors` | doctor profile linked to a user | `user_id`, `department_id`, `fee`, `room`, `specialization` |
| `slots` | bookable time spots | `doctor_id`, `start_at`, `end_at`, `status` (available / booked / blocked), unique (`doctor_id`,`start_at`) |
| `appointments` | bookings | `ref` (MA-XXXXXXXX), `slot_id`, `doctor_id`, `patient_id`, `status`, `reason`, `doctor_notes` |
| `notifications` | in-app inbox | `user_id`, `title`, `body`, `type`, `is_read`, `channels` (delivery result) |
| `audit_logs` | security trail, **append-only** (DB triggers block UPDATE/DELETE) | `actor_id`, `action`, `status`, `ip`, `user_agent`, `meta` |

```mermaid
erDiagram
  roles ||--o{ users : has
  roles ||--o{ role_permissions : grants
  permissions ||--o{ role_permissions : in
  users ||--o{ user_permissions : overrides
  users ||--|| doctors : "is (if doctor)"
  departments ||--o{ doctors : employs
  doctors ||--o{ slots : publishes
  slots ||--o| appointments : "booked as"
  users ||--o{ appointments : "books (patient)"
  users ||--o{ notifications : receives
  users ||--o{ refresh_tokens : sessions
  users ||--o{ audit_logs : performs
```

**Real-time database:** SQLite runs in WAL mode (many readers + one writer, with a 5 s busy timeout). Every write that matters is followed by an SSE broadcast, so all open browsers see the new state within milliseconds, without polling.

---

## 5. Security design

### 5.1 Authentication

* **Register** (patients only, `POST /api/auth/register`): validated name/email/phone. The password policy is 8+ characters with upper case, lower case, a digit and a symbol. Passwords are stored as `scrypt$N$salt$hash`.
* **Doctor accounts** are created only by the owner (`POST /api/admin/doctors`). The **owner** account is created from `.env` on first start.
* **Login** (`POST /api/auth/login`) returns:
  * an **access token**: a JWT HS256 that lives 15 minutes and carries `sub`, `role`, `tv` (token version), `typ`, `jti`, `iss` and `exp`. It is kept in `sessionStorage` and sent as `Authorization: Bearer`.
  * a **refresh token**: 48 random bytes in an `HttpOnly; SameSite=Strict; Secure` cookie, limited to path `/api/auth`. Only its SHA-256 hash is stored.
* **Refresh rotation:** every refresh revokes the old token and issues a new one. If a revoked token is **reused**, that suggests theft, so **all** of that user's sessions are killed and the event is audited.
* **Brute-force defence:** after 5 wrong passwords the account is locked for 15 minutes (HTTP 423). Unknown emails take the same time to answer as known ones, which prevents user enumeration. There is also a separate rate limit of 10 requests per minute per IP on authentication routes.
* **Instant revocation:** each request re-loads the user. A deactivated account, a changed password, "sign out everywhere" or an owner revoking sessions all bump `token_version`, and existing JWTs stop working **immediately**.
* JWT verification rejects `alg:none` and algorithm confusion, and compares signatures in constant time.

### 5.2 Authorization, RBAC & permission management

Each route declares the permission it needs:

```js
router.get('/api/admin/audit', authenticate, requirePermission('audit:read'), handler);
```

**Effective permissions** = permissions of the user's role **+** that user's "allow" overrides **−** that user's "deny" overrides.

| Permission | Owner | Doctor | Patient |
|---|:-:|:-:|:-:|
| appointments:book / read:own / cancel:own | | | ✔ |
| appointments:read:assigned / update:assigned | ✔ | ✔ | |
| appointments:read:all / manage:all | ✔ | | |
| patients:read:assigned | ✔ | ✔ | |
| patients:read:all | ✔ | | |
| slots:manage:own | ✔ | ✔ | |
| slots:manage:all | ✔ | | |
| departments / doctors / users / permissions : manage | ✔ | | |
| audit:read · stats:read · notifications:broadcast | ✔ | | |

**Permission management (owner):**
* The **Permissions** page shows a role × permission matrix with checkboxes. Saving calls `PUT /api/admin/roles/:role/permissions`.
* On the **Users & access** page, the **Permissions** button on each user sets Inherit / Allow / Deny per permission (`PUT /api/admin/users/:id/permissions`).
* Changes apply on the user's **next request**, and the affected browsers are told live (`permissions:changed`) so their menus redraw.
* **Lock-out protection:** the owner role can never lose `permissions:manage` or `users:manage`, and an owner cannot deny those permissions to themselves.
* Every change is audited with the exact permissions that were added and removed.

### 5.3 Data access control (row-level)

The UI only hides buttons. The **server** enforces data access in SQL:

| Caller | Appointments returned |
|---|---|
| has `appointments:read:all` | every row |
| has `appointments:read:assigned` | `WHERE a.doctor_id = <caller's doctor id>` |
| has `appointments:read:own` | `WHERE a.patient_id = <caller id>` |

* Asking for another user's record returns **404, not 403**, so the response does not reveal that the record exists.
* A doctor can open a patient's file only if that patient has booked them, and sees only the visits made with them. Each record view is audited (`patient.record_viewed`).
* Doctors can only change their own slots. Notifications can only be marked read by their owner (`WHERE user_id = ?`).
* The public API exposes **no personal data**: slot streams carry only id, time and status.

### 5.4 Middleware & API security

| Control | Implementation |
|---|---|
| Security headers | CSP `default-src 'self'` (no inline scripts), `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, COOP/CORP, HSTS in production |
| CORS | Allow-list only (`CORS_ORIGINS`); same-origin by default |
| CSRF | Bearer tokens are not sent automatically; cookie endpoints (`/refresh`, `/logout`) require same-origin `Origin` + `SameSite=Strict` |
| Rate limiting | 300 req/min/IP globally, 10 req/min/IP on auth (configurable) |
| Input validation | Whitelist schemas: unknown fields dropped, types/lengths/patterns enforced, 422 with field errors |
| Injection | 100 % prepared statements with bound parameters; HTML escaped on output (XSS) |
| Payload abuse | 100 KB body cap (413), JSON-only (415), request/header timeouts |
| Error handling | Central handler; 500s never leak stack traces |
| Static files | Path-traversal guard, explicit MIME types |
| Realtime auth | JWT exchanged for a **single-use 30-second ticket**, so tokens never appear in URLs or logs |

### 5.5 Infrastructure security

* Production refuses to start without a strong `JWT_SECRET`. Secrets live only in environment variables, and `.env` is git-ignored and docker-ignored.
* Docker runs as the **non-root** `node` user with a **read-only root filesystem**, `cap_drop: ALL` and `no-new-privileges`. Only the data and log volumes are writable. A health check is built in.
* **HTTPS** is provided by Caddy, which gets free Let's Encrypt certificates automatically. HSTS is on in production, and the session cookie gets the `Secure` flag.
* `TRUST_PROXY=true` makes the logs and rate limits use the client's real IP behind a proxy.
* Graceful shutdown on SIGTERM. The SQLite file sits on a persistent volume, so you can back it up by copying `data/` (or use `sqlite3 .backup`).

### 5.6 Audit & logging

* **`audit_logs` table:** login success/failure/lockout, registration, refresh-token reuse, password change, logout-all, **access denied**, bookings, cancellations, status updates, slot changes, patient record views, department/doctor/user changes, **permission changes**, broadcasts.
* Each event stores the actor, role, action, result (success / failure / denied / blocked), entity, IP, user agent and JSON details. Passwords and tokens are **redacted automatically**.
* The table is **append-only**: database triggers reject any UPDATE or DELETE.
* **Files:** `logs/audit.log` holds the same events as JSON lines, ready for a SIEM. `logs/access.log` records every API request (method, path, status, ms, ip, user). `logs/outbox.log` holds email copies when SMTP is off.
* **Owner UI:** the **Audit logs** page has filters and paging, and new events stream in live. The Overview page shows a *Live activity* feed and *Security (24h)* counters: failed sign-ins, denied access and locked accounts.

---

## 6. Notifications (free of cost)

On every successful booking, `services/notify.js` sends one notification to the patient (**"Appointment confirmed"**) and one to the doctor (**"New patient booking"**) on all channels:

| Channel | Cost | How |
|---|---|---|
| In-app inbox + live toast | Free | Saved in `notifications`, pushed over SSE; bell badge updates live |
| Desktop pop-up | Free | Web Notifications API (user clicks "Enable desktop alerts") |
| Email | Free | SMTP via nodemailer: Gmail (App Password) or Brevo free tier; branded HTML template with ref, doctor, department, time, room |
| Telegram | Free | Telegram Bot API, if `TELEGRAM_BOT_TOKEN` is set and the user saved a chat id |

Delivery never blocks the booking response. It runs after the response is sent, and the result for each channel is stored and shown under the notification (for example "in-app: delivered · email: sent"). Cancellations, completed visits, welcome messages and owner announcements use the same pipeline.

**Gmail setup:** turn on 2-Step Verification, create an *App password*, then set `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=587`, `SMTP_USER=you@gmail.com`, `SMTP_PASS=<app password>` and run `npm install`.
**Telegram setup:** create a bot with @BotFather, put its token in `TELEGRAM_BOT_TOKEN`, and have each user press *Start* on the bot and paste their chat id (from @userinfobot) in *Profile*.

---

## 7. Application flows

### 7.1 Booking flow (customer)

```mermaid
sequenceDiagram
  participant P as Patient browser
  participant S as Server
  participant DB as SQLite
  participant D as Doctor browser
  P->>S: GET /api/public/departments, /doctors, /doctors/:id/slots
  S-->>P: catalogue + live slots
  P->>S: SSE /api/realtime/public (live slot changes)
  P->>S: POST /api/appointments {slot_id, reason}  (Bearer JWT)
  S->>S: authenticate → requirePermission('appointments:book') → validate
  S->>DB: BEGIN IMMEDIATE
  S->>DB: UPDATE slots SET status='booked' WHERE id=? AND status='available'
  alt 1 row changed
    S->>DB: INSERT appointment (ref MA-XXXX); COMMIT
    S-->>P: 201 Created + appointment
    S->>DB: audit 'appointment.booked'
    S-->>P: notification "Appointment confirmed" (SSE + email + Telegram)
    S-->>D: notification "New patient booking" (SSE + email + Telegram)
    S-->>P: broadcast slot:updated → slot turns grey for every visitor
  else 0 rows (someone was faster)
    S->>DB: ROLLBACK
    S-->>P: 409 "slot was just booked by someone else"
  end
```

Guards: the slot must be in the future, the doctor must be active, and the patient cannot already have an overlapping confirmed appointment. The conditional `UPDATE … WHERE status='available'` runs inside a write-locked transaction, which makes **double booking impossible**. This is proven by a test that books the same slot from two accounts at once.

**If the visitor is not signed in:** clicking *Book* saves the chosen slot, sends them to the login/register page, and after sign-in opens the dashboard with the confirmation dialog for that slot already showing.

### 7.2 Doctor flow
1. Sign in, then the **Overview** shows today's timeline, upcoming bookings, patient count and open slots.
2. **My schedule** → *Generate slots* (date range, hours, slot length, lunch break, skip Sundays). Overlapping or past slots are skipped, and patients see the new slots live. Free slots can be blocked or deleted; booked ones are protected.
3. **Appointments** (only their own) → *Update*: mark completed / no-show and add clinical notes. The patient is notified when the visit is completed.
4. **My patients** → open a record to see that patient's visit history with this doctor (the view is audited).
5. New bookings and cancellations arrive live as toasts, desktop alerts, email and Telegram.

### 7.3 Owner flow
1. **Overview:** KPIs (today's appointments, patients, doctors, revenue from completed visits, open slots, live users), 7-day booking trend, load by department, top doctors, security counters, live activity feed.
2. **Doctors:** onboard (creates the login + profile, then sends a welcome notification), edit, jump to that doctor's slots.
3. **Departments:** create, edit, activate or deactivate (inactive ones disappear from booking).
4. **Schedules:** manage any doctor's slots.
5. **Appointments / Patients:** the whole hospital; cancel or update any booking.
6. **Users & access:** search, activate/deactivate (kills sessions instantly), sign out from all devices, unlock locked accounts, per-user permission overrides.
7. **Permissions:** the RBAC matrix for all roles.
8. **Audit logs:** filter and page through events, with new ones streaming in live.
9. **Announcements:** broadcast to everyone, doctors only or patients only.

### 7.4 Request lifecycle (every API call)

```
Request → securityHeaders → CORS → rate limiter → JSON body parser
        → route match → authenticate (verify JWT, reload user, check token_version & is_active)
        → requirePermission(...) (RBAC; denial is audited)
        → handler: validate input → scoped SQL → transaction → audit → notify → realtime broadcast
        → JSON response → access log
Errors at any step → central error handler → safe JSON error {error, details?}
```

---

## 8. API reference (summary)

| Method & path | Permission | Purpose |
|---|---|---|
| `GET /api/health` | public | Health check |
| `GET /api/public/info · departments · doctors?department_id=` | public | Catalogue |
| `GET /api/public/doctors/:id/slots?date=` | public | Slots for a day + 3-week availability |
| `GET /api/realtime/public` | public | SSE: slot changes |
| `POST /api/realtime/ticket` → `GET /api/realtime/stream?ticket=` | signed-in | SSE: personal events |
| `POST /api/auth/register · login · refresh · logout · logout-all · change-password` | — | Authentication |
| `GET/PATCH /api/auth/me` | signed-in | Profile |
| `POST /api/appointments` | appointments:book | Book a slot |
| `GET /api/appointments[?when&status&date&q]` · `GET /api/appointments/:id` | read:all / assigned / own | Scoped records |
| `PATCH /api/appointments/:id/cancel` | cancel:own / update:assigned / manage:all | Cancel and free the slot |
| `PATCH /api/appointments/:id` | update:assigned / manage:all | Status + notes |
| `GET /api/slots` · `POST /api/slots/generate` · `PATCH/DELETE /api/slots/:id` | slots:manage:own / all | Schedules |
| `GET /api/patients` · `GET /api/patients/:id` | patients:read:assigned / all | Patient records |
| `GET /api/admin/stats` | stats:read | Analytics |
| `GET/POST/PUT /api/admin/departments` | departments:manage | Departments |
| `GET/POST/PUT /api/admin/doctors` | doctors:manage | Doctors |
| `GET /api/admin/users` · `PATCH …/status` · `POST …/revoke-sessions` · `POST …/unlock` | users:manage | Users |
| `GET /api/admin/permissions` · `PUT /api/admin/roles/:role/permissions` · `GET/PUT /api/admin/users/:id/permissions` | permissions:manage | Permission management |
| `GET /api/admin/audit` | audit:read | Audit log |
| `POST /api/admin/broadcast` | notifications:broadcast | Announcements |
| `GET /api/notifications` · `PATCH …/:id/read` · `POST …/read-all` | signed-in | Inbox |

---

## 9. Testing

`npm test` runs 12 end-to-end tests against a temporary database:

1. Health check returns the security headers
2. All three roles sign in and get the correct permissions
3. Wrong password, missing token and forged `alg:none` token are rejected
4. Invalid input returns 422 with errors for each field
5. Patient and doctor get 403 on owner APIs
6. **Concurrency:** two patients book the same slot at once; exactly one gets 201, the other 409. Notifications are created, and the losing patient cannot read the winner's booking (404)
7. A doctor sees only their own appointments, a patient only their own, and a doctor cannot delete another doctor's slot
8. The owner revokes the patient role's booking permission, booking is denied at once, and the owner cannot strip their own protected permissions
9. Deactivating a user kills their live token
10. The account locks after 5 failed logins (423)
11. The audit log records denied access and cannot be updated or deleted
12. Path traversal on static files is blocked

All 12 tests pass. The UI flows were also checked in a real Chrome browser: landing → login → booking; live slot update on another visitor's page; doctor notification and status update; owner onboarding a doctor, generating slots and editing permissions. No console errors.

---

## 10. Deployment

### 10.1 Local
```bash
npm start            # http://localhost:4000  (Node 22.13+)
```

### 10.2 Docker (any server)
```bash
cp .env.example .env
# set JWT_SECRET (node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"),
# OWNER_EMAIL, OWNER_PASSWORD, SEED_DEMO=false for real use, SMTP_* for email
docker compose up -d --build                         # http://SERVER:4000
DOMAIN=hospital.example.com docker compose --profile https up -d   # automatic HTTPS
```
Data is kept in the `mediaccess-data` volume. Back it up with `docker cp mediaccess:/app/data ./backup`.

### 10.3 Render
Push the folder to GitHub, then go to Render → **New → Blueprint** and pick the repo. `render.yaml` builds the Dockerfile, generates `JWT_SECRET`, mounts a persistent disk at `/app/data` and uses `/api/health`. Set `OWNER_EMAIL` and `OWNER_PASSWORD` in the dashboard.

### 10.4 Plain VPS (Ubuntu)
```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt install -y nodejs
git clone <repo> /opt/mediaccess && cd /opt/mediaccess && cp .env.example .env && nano .env
npm install --omit=dev
sudo npm i -g pm2 && pm2 start "npm start" --name mediaccess && pm2 save && pm2 startup
# Put Caddy or Nginx in front for HTTPS:  caddy reverse-proxy --from your.domain --to :4000
```

### 10.5 Production checklist
- [ ] `NODE_ENV=production` and a strong `JWT_SECRET`
- [ ] Change `OWNER_PASSWORD`; `SEED_DEMO=false`
- [ ] HTTPS in front (Caddy/Nginx) and `TRUST_PROXY=true`
- [ ] `TZ` set to the hospital's time zone
- [ ] SMTP configured, so emails actually send
- [ ] Back up `data/` daily and ship `logs/audit.log` off the box

---

## 11. Future enhancements
* PostgreSQL adapter (the SQL is standard; swap `db.js`) plus `LISTEN/NOTIFY` for multi-instance real time
* Two-factor login (TOTP) for owner and doctor accounts
* Online payments for the consultation fee, PDF prescriptions, appointment reminders the day before (a scheduled job)
* Billing, pharmacy, lab reports and bed management modules
* PWA/mobile app using the same API
