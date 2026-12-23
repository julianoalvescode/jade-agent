'use strict';
// Scheduled tasks: when is a schedule due, and when does it run next. Pure functions in LOCAL time (no Electron, no I/O).
// A schedule: { id, enabled, mode: 'days' | 'hours', days: [0..6] (0 = Sunday), time: 'HH:MM', everyHours, createdAt, lastRun: { at, ... } }.
// `now` is a Date and times are epoch milliseconds. A run is due when its latest slot is newer than the last run (or the
// creation), so a schedule that was missed while the app was closed runs once on start-up and never more than once.

const HOUR = 3600000;
const WEEK_DAYS = 7;

function parseTime(time) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(time));
  return m ? [Number(m[1]), Number(m[2])] : null;
}

/** The moment `time` on the local day of `date` (the Date constructor handles daylight saving). */
function slotOn(date, time) {
  const [h, m] = parseTime(time);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), h, m, 0, 0);
}

/** Last time this schedule ran, or when it was created: the reference every slot is compared with. */
function reference(s) {
  return Math.max(Number(s.createdAt) || 0, Number(s.lastRun && s.lastRun.at) || 0);
}

/** Newest slot at or before `now` (days mode) as epoch ms, or null. Looks back one week. */
function latestSlot(s, now) {
  for (let back = 0; back <= WEEK_DAYS; back += 1) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back);
    if (!s.days.includes(day.getDay())) continue;
    const at = slotOn(day, s.time).getTime();
    if (at <= now.getTime()) return at;
  }
  return null;
}

function isDue(s, now) {
  if (!s || !s.enabled) return false;
  const ref = reference(s);
  if (s.mode === 'hours') return ref + s.everyHours * HOUR <= now.getTime();
  const slot = latestSlot(s, now);
  return slot !== null && slot > ref;
}

/** Epoch ms of the next run: `now` when it is already due, null when the schedule is off. */
function nextRun(s, now) {
  if (!s || !s.enabled) return null;
  if (isDue(s, now)) return now.getTime();
  if (s.mode === 'hours') return reference(s) + s.everyHours * HOUR;
  for (let ahead = 0; ahead <= WEEK_DAYS; ahead += 1) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + ahead);
    if (!s.days.includes(day.getDay())) continue;
    const at = slotOn(day, s.time).getTime();
    if (at > now.getTime()) return at;
  }
  return null;
}

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** "Mon, Wed at 09:00", "Every weekday at 08:30", "Every 6 hours". */
function describe(s) {
  if (s.mode === 'hours') return s.everyHours === 1 ? 'Every hour' : `Every ${s.everyHours} hours`;
  const days = [...s.days].sort((a, b) => a - b);
  let label;
  if (days.length === 7) label = 'Every day';
  else if (days.join() === '1,2,3,4,5') label = 'Every weekday';
  else label = days.map((d) => DAY_NAMES[d]).join(', ');
  return `${label} at ${s.time}`;
}

module.exports = { HOUR, parseTime, slotOn, latestSlot, isDue, nextRun, describe, DAY_NAMES };
