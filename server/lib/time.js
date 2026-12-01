'use strict';
/** Slot times are stored as hospital-local "YYYY-MM-DDTHH:MM" strings (set TZ for the server). */
const pad = (n) => String(n).padStart(2, '0');
function toLocal(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
const nowLocal = () => toLocal(new Date());
const todayLocal = () => nowLocal().slice(0, 10);
function addMinutes(localStr, mins) {
  const [date, time] = localStr.split('T');
  const [y, m, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  return toLocal(new Date(y, m - 1, d, h, mi + mins));
}
function addDays(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return toLocal(new Date(y, m - 1, d + days)).slice(0, 10);
}
function pretty(localStr) {
  const [date, time] = localStr.split('T');
  const [y, m, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  return new Date(y, m - 1, d, h, mi).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}
module.exports = { toLocal, nowLocal, todayLocal, addMinutes, addDays, pretty };
