'use strict';
const { tzOffsetMinutes } = require('./config');

const MIN = 60e3;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const OFF = tzOffsetMinutes * MIN;

// "Local" = business timezone (IST). We shift into UTC space and use getUTC*.
const local = (t) => new Date(t + OFF);
const localHour = (t) => local(t).getUTCHours();
const localDow = (t) => (local(t).getUTCDay() + 6) % 7; // 0 = Monday
const startOfDay = (t) => Math.floor((t + OFF) / DAY) * DAY - OFF;
const startOfMonth = (t) => {
  const d = local(t);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) - OFF;
};
const addMonths = (t, n) => {
  const d = local(t);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1) - OFF;
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function label(t, granularity) {
  const d = local(t);
  const dd = d.getUTCDate();
  const mm = MONTHS[d.getUTCMonth()];
  if (granularity === 'minute') return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
  if (granularity === 'hour') return `${String(d.getUTCHours()).padStart(2, '0')}:00`;
  if (granularity === 'month') return `${mm} ${String(d.getUTCFullYear()).slice(2)}`;
  return `${dd} ${mm}`;
}

module.exports = { MIN, HOUR, DAY, local, localHour, localDow, startOfDay, startOfMonth, addMonths, label, MONTHS, DAYS };
