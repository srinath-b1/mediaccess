# 🏥 MediAccess — Hospital Management & Appointment Booking

A real, working hospital platform with three role-based dashboards:

| Role | What they can do |
|---|---|
| **Patient / Customer** | Browse departments → doctors → live time slots and book; view / cancel own bookings; get notifications |
| **Doctor** | Publish time slots, see every booking assigned to them, open patient records, mark visits completed / no-show with notes |
| **Owner** | Everything administrative: analytics, departments, doctor onboarding, users, **permission management**, audit logs, schedules of any doctor, announcements |

Security: JWT + rotating refresh tokens, scrypt passwords, RBAC with owner-editable permissions, row-level data access, rate limiting, account lockout, CSP & security headers, append-only audit log.
Real time: Server-Sent Events push slot changes, bookings, notifications and audit events instantly.
Notifications (free): in-app + desktop notifications, email via any SMTP (Gmail / Brevo free), Telegram bot.

**Zero runtime dependencies** — it runs on Node.js 22.13+ alone (built-in `node:sqlite`, `node:crypto`, `node:http`). `nodemailer` is optional, only for real email delivery.

## Run locally (2 minutes)

```bash
cd MediAccess
cp .env.example .env          # optional — sensible defaults are built in
npm install                   # optional — only installs nodemailer for real emails
npm start                     # → http://localhost:4000
```

Demo data is seeded on first start:

| Role | Email | Password |
|---|---|---|
| Owner | `owner@mediaccess.local` | `Owner@12345` |
| Doctor | `ananya.rao@mediaccess.local` (and 7 more) | `Doctor@123` |
| Patient | `patient@mediaccess.local` | `Patient@123` |

Pages: `/` (public booking site) · `/login` · `/app` (dashboard for every role).

## Tests

```bash
npm test     # 12 end-to-end API tests: auth, RBAC, data isolation, double-booking race, lockout, audit immutability…
```

## Deploy

* **Oracle Cloud Always Free (recommended free + permanent data):** on the VM run `git clone <your repo> mediaccess && cd mediaccess && bash deploy/oracle-setup.sh`. Updates: `bash deploy/update.sh` · Backups: `bash deploy/backup.sh`.
* **Docker:** `docker compose up -d --build` (set `JWT_SECRET` in `.env`). Add HTTPS with `DOMAIN=your.domain docker compose --profile https up -d` (Caddy + free Let's Encrypt).
* **Render (free):** push to GitHub → New → Blueprint → it reads `render.yaml` (free plan: sleeps when idle, data resets on restart).
* **Any VPS:** `NODE_ENV=production JWT_SECRET=... npm start` behind Nginx/Caddy, with `pm2` or systemd.

Full architecture, security design and flows: **[docs/PROJECT_DOCUMENT.md](docs/PROJECT_DOCUMENT.md)**.
