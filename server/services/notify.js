'use strict';
/**
 * Notification service - every channel is free of cost:
 *  1. In-app notification (stored in DB + pushed live over SSE)      always on
 *  2. Browser/desktop notification (Web Notifications API, client)  always on
 *  3. Email through any SMTP account (e.g. Gmail app password, Brevo free tier)
 *  4. Telegram bot message (free Bot API) when the user saved a chat id
 * When SMTP is not configured, emails are written to logs/outbox.log so the
 * flow is fully testable offline.
 */
const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const { db } = require('../db');
const realtime = require('./realtime');

let transporter = null;
let transporterTried = false;
async function getTransporter() {
  if (transporterTried) return transporter;
  transporterTried = true;
  if (!config.smtp.host || !config.smtp.user) return null;
  try {
    const nodemailer = require('nodemailer'); // optional dependency
    transporter = nodemailer.createTransport({
      host: config.smtp.host,
      port: config.smtp.port,
      secure: config.smtp.secure,
      auth: { user: config.smtp.user, pass: config.smtp.pass },
    });
    await transporter.verify();
    console.log('[notify] SMTP transport ready');
  } catch (e) {
    console.warn('[notify] SMTP unavailable, falling back to outbox log:', e.message);
    transporter = null;
  }
  return transporter;
}

const outboxFile = path.join(config.logDir, 'outbox.log');

async function sendEmail(to, subject, html) {
  const t = await getTransporter();
  if (!t) {
    fs.appendFileSync(outboxFile, JSON.stringify({ ts: new Date().toISOString(), to, subject, html }) + '\n');
    return 'outbox';
  }
  await t.sendMail({ from: config.smtp.from, to, subject, html });
  return 'sent';
}

async function sendTelegram(chatId, text) {
  if (!config.telegramBotToken || !chatId) return 'skipped';
  const res = await fetch(`https://api.telegram.org/bot${config.telegramBotToken}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML' }),
  });
  return res.ok ? 'sent' : `failed:${res.status}`;
}

const insertNotif = db.prepare('INSERT INTO notifications (user_id, title, body, type) VALUES (?, ?, ?, ?)');
const updateChannels = db.prepare('UPDATE notifications SET channels = ? WHERE id = ?');
const getUser = db.prepare('SELECT id, name, email, telegram_chat_id FROM users WHERE id = ?');

function emailTemplate(title, lines) {
  const rows = lines.map(([k, v]) => `<tr><td style="padding:6px 12px;color:#64748b">${k}</td><td style="padding:6px 12px;font-weight:600;color:#0f172a">${v}</td></tr>`).join('');
  return `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:560px;margin:auto;border:1px solid #e2e8f0;border-radius:14px;overflow:hidden">
  <div style="background:linear-gradient(135deg,#0f766e,#0ea5a4);color:#fff;padding:20px 24px"><div style="font-size:13px;opacity:.85">${config.hospitalName}</div><div style="font-size:20px;font-weight:700;margin-top:4px">${title}</div></div>
  <table style="width:100%;border-collapse:collapse;margin:12px 0">${rows}</table>
  <div style="padding:14px 24px;font-size:12px;color:#94a3b8;border-top:1px solid #e2e8f0">This is an automated message from ${config.hospitalName}. Please do not reply.</div></div>`;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/**
 * Create a notification for a user and deliver it on every channel.
 * Delivery to external channels is async and never blocks the API response.
 */
function notify(userId, { title, body, type = 'info', emailLines = null }) {
  const r = insertNotif.run(userId, title, body, type);
  const id = Number(r.lastInsertRowid);
  const notification = { id, title, body, type, is_read: 0, created_at: new Date().toISOString() };
  realtime.toUser(userId, 'notification', notification);

  setImmediate(async () => {
    const user = getUser.get(userId);
    if (!user) return;
    const channels = { in_app: 'delivered' };
    try {
      const html = emailTemplate(esc(title), emailLines ? emailLines.map(([k, v]) => [esc(k), esc(v)]) : [['Message', esc(body)]]);
      channels.email = await sendEmail(user.email, `${title} - ${config.hospitalName}`, html);
    } catch (e) { channels.email = 'failed'; console.warn('[notify] email failed', e.message); }
    try {
      channels.telegram = await sendTelegram(user.telegram_chat_id, `<b>${esc(title)}</b>\n${esc(body)}`);
    } catch (e) { channels.telegram = 'failed'; }
    updateChannels.run(JSON.stringify(channels), id);
  });
  return notification;
}

module.exports = { notify, sendEmail };
