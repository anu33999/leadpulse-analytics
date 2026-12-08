'use strict';
/**
 * Aggregation layer: turns raw lead records into everything the dashboard shows.
 * Pure functions over a time-sorted array, so it can later be swapped for SQL
 * (ClickHouse / Postgres) behind the same response shape.
 */
const K = require('./constants');
const C = require('./config');
const T = require('./time');

// ── Precompute per-lead token totals and cost (called once per lead on ingest) ──
function enrich(l) {
  let tin = 0, tout = 0, cost = 0;
  for (const [, m, i, o] of l.tok) {
    const p = C.pricing[K.MODELS[m]] || { in: 0, out: 0 };
    tin += i; tout += o; cost += (i * p.in + o * p.out) / 1e6;
  }
  l._tin = tin; l._tout = tout; l._cost = cost;
  return l;
}

// ── helpers ──
const median = (arr) => {
  if (!arr.length) return null;
  const s = Float64Array.from(arr).sort();
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const pct = (a, b) => (b ? (a / b) * 100 : null);
const round = (x, d = 1) => (x == null ? null : Math.round(x * 10 ** d) / 10 ** d);

function lowerBound(arr, t) {
  let lo = 0, hi = arr.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (arr[mid].t < t) lo = mid + 1; else hi = mid; }
  return lo;
}
const slice = (leads, from, to) => leads.slice(lowerBound(leads, from), lowerBound(leads, to));

const FILTER_KEYS = ['project', 'source', 'campaign', 'channel', 'city', 'locality', 'language', 'propertyType', 'intent', 'budget', 'temperature', 'handledBy', 'agent', 'topic', 'dropReason', 'goal'];
const OPS = ['is', 'is_not', 'contains', 'does_not_contain'];

/**
 * Filters are Plausible-style: [{ op, key, values[] }].
 * URL form: ?f=is,source,99acres|MagicBricks&f=is_not,city,Pune
 * Legacy form ?source=99acres is still accepted as "is".
 */
function parseFilters(sp) {
  const out = [];
  for (const raw of sp.getAll('f')) {
    const [op, key, ...rest] = raw.split(',');
    const values = rest.join(',').split('|').filter(Boolean);
    if (OPS.includes(op) && FILTER_KEYS.includes(key) && values.length) out.push({ op, key, values });
  }
  for (const k of FILTER_KEYS) { const v = sp.get(k); if (v) out.push({ op: 'is', key: k, values: [v] }); }
  return out;
}

const fieldOf = (l, key) => (key === 'goal' ? K.GOALS.filter((_, i) => l.goals & (1 << i)) : [String(l[key])]);

function matches(l, f) {
  const vals = fieldOf(l, f.key);
  const lc = f.values.map((v) => v.toLowerCase());
  switch (f.op) {
    case 'is': return vals.some((v) => f.values.includes(v));
    case 'is_not': return !vals.some((v) => f.values.includes(v));
    case 'contains': return vals.some((v) => lc.some((x) => v.toLowerCase().includes(x)));
    case 'does_not_contain': return !vals.some((v) => lc.some((x) => v.toLowerCase().includes(x)));
    default: return true;
  }
}

function applyFilters(rows, filters) {
  if (!filters || !filters.length) return rows;
  return rows.filter((l) => filters.every((f) => matches(l, f)));
}

// ── Period resolution (Plausible date picker + comparison options) ──
const PERIODS = {
  realtime: { label: 'Realtime', key: 'R' },
  today: { label: 'Today', key: 'D' },
  yesterday: { label: 'Yesterday', key: 'E' },
  '7d': { label: 'Last 7 days', key: 'W', days: 7 },
  '28d': { label: 'Last 28 days', key: 'F', days: 28 },
  '30d': { label: 'Last 30 days', key: 'T', days: 30 },
  '90d': { label: 'Last 91 days', key: 'N', days: 91 },
  mtd: { label: 'Month to date', key: 'M' },
  lastmonth: { label: 'Last month', key: 'P' },
  ytd: { label: 'Year to date', key: 'Y' },
  '6mo': { label: 'Last 6 months', key: 'S', days: 182 },
  '12mo': { label: 'Last 12 months', key: 'L', months: 12 },
  all: { label: 'All time', key: 'A' },
  custom: { label: 'Custom range', key: 'C' },
};
const INTERVALS = ['minute', 'hour', 'day', 'week', 'month'];
const STEP = { minute: T.MIN, hour: T.HOUR, day: T.DAY, week: 7 * T.DAY };

function nextBoundary(t, g) {
  return g === 'month' ? T.addMonths(T.startOfMonth(t), 1) : t + STEP[g];
}
function buildBuckets(from, to, g) {
  const b = [];
  let t = from;
  while (t < to && b.length < 1500) { const n = nextBoundary(t, g); b.push({ from: t, to: Math.min(n, to) }); t = n; }
  return b;
}

// "YYYY-MM-DD" in IST → ms at local midnight
const parseDate = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ''); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) - C.tzOffsetMinutes * T.MIN : null; };
const fmtDate = (t) => T.local(t).toISOString().slice(0, 10);
const shiftYears = (t, n) => { const d = T.local(t); return Date.UTC(d.getUTCFullYear() + n, d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes()) - C.tzOffsetMinutes * T.MIN; };

function allowedIntervals(len, period) {
  if (period === 'realtime') return ['minute'];
  const days = len / T.DAY;
  return INTERVALS.filter((g) => (g === 'minute' ? false : g === 'hour' ? days <= 7 : g === 'day' ? days >= 1 && days <= 400 : g === 'week' ? days >= 14 : days >= 60));
}
function defaultInterval(len, period) {
  if (period === 'realtime') return 'minute';
  const days = len / T.DAY;
  return days <= 2 ? 'hour' : days <= 92 ? 'day' : days <= 200 ? 'week' : 'month';
}

/**
 * opts: { period, from, to, interval, compare: off|previous|yoy|custom, compareFrom, compareTo, match: dow|date }
 */
function resolveRange(opts, now, dataStart) {
  let period = PERIODS[opts.period] ? opts.period : '30d';
  const p = PERIODS[period];
  const today = T.startOfDay(now);
  const som = T.startOfMonth(now);
  let from, to;
  switch (period) {
    case 'realtime': from = now - 30 * T.MIN; to = now + 1; break;
    case 'today': from = today; to = today + T.DAY; break;
    case 'yesterday': from = today - T.DAY; to = today; break;
    case 'mtd': from = som; to = today + T.DAY; break;
    case 'lastmonth': from = T.addMonths(som, -1); to = som; break;
    case 'ytd': { const d = T.local(now); from = Date.UTC(d.getUTCFullYear(), 0, 1) - C.tzOffsetMinutes * T.MIN; to = today + T.DAY; break; }
    case 'all': from = T.startOfDay(dataStart || now); to = today + T.DAY; break;
    case '12mo': from = T.addMonths(som, -11); to = T.addMonths(som, 1); break;
    case 'custom': {
      from = parseDate(opts.from); to = parseDate(opts.to);
      if (from == null || to == null) { period = '30d'; from = today - 29 * T.DAY; to = today + T.DAY; }
      else { if (to < from) [from, to] = [to, from]; to += T.DAY; }
      break;
    }
    default: from = today - (p.days - 1) * T.DAY; to = today + T.DAY;
  }
  const len = to - from;
  const allowed = allowedIntervals(len, period);
  const g = allowed.includes(opts.interval) ? opts.interval : defaultInterval(len, period);

  // comparison window
  let compare = ['previous', 'yoy', 'custom', 'off'].includes(opts.compare) ? opts.compare : 'previous';
  if (period === 'all') compare = 'off';
  if (period === 'ytd' && compare === 'previous') compare = 'yoy';
  const match = opts.match === 'date' ? 'date' : 'dow';
  let prevFrom, prevTo;
  if (compare === 'custom' && parseDate(opts.compareFrom) != null && parseDate(opts.compareTo) != null) {
    prevFrom = parseDate(opts.compareFrom); prevTo = parseDate(opts.compareTo) + T.DAY;
    if (prevTo < prevFrom) [prevFrom, prevTo] = [prevTo - T.DAY, prevFrom + T.DAY];
  } else if (compare === 'yoy') {
    if (match === 'dow') { prevFrom = from - 364 * T.DAY; prevTo = to - 364 * T.DAY; }
    else { prevFrom = shiftYears(from, -1); prevTo = shiftYears(to, -1); }
  } else {
    let shift = len;
    if (period === 'lastmonth' || period === '12mo') { prevFrom = T.addMonths(from, period === '12mo' ? -12 : -1); prevTo = from; shift = null; }
    else if (match === 'dow' && len >= 7 * T.DAY && len % (7 * T.DAY) !== 0) shift = Math.ceil(len / (7 * T.DAY)) * 7 * T.DAY;
    if (shift != null) { prevFrom = from - shift; prevTo = to - shift; }
  }
  // Like-for-like: if the current range is still running, clip the comparison to the same elapsed time.
  const elapsedEnd = compare !== 'custom' && to > now ? prevFrom + (now - from) : prevTo;

  return {
    period, label: period === 'custom' ? `${fmtDate(from)} → ${fmtDate(to - T.DAY)}` : p.label,
    g, intervals: allowed, from, to, len, compare, match,
    prevFrom, prevTo, prevEnd: Math.min(prevTo, elapsedEnd),
    buckets: buildBuckets(from, to, g), prevBuckets: buildBuckets(prevFrom, prevTo, g),
    fromDate: fmtDate(from), toDate: fmtDate(Math.min(to, now) - 1), prevFromDate: fmtDate(prevFrom), prevToDate: fmtDate(prevTo - 1),
  };
}

// ── Core summariser: one pass, used for KPIs, per-bucket series and comparisons ──
function summarize(rows) {
  const s = {
    leads: rows.length, contacted: 0, engaged: 0, qualified: 0, visits: 0, visitsDone: 0, closed: 0,
    hybrid: 0, humanOnly: 0, aiOnlyEngaged: 0, tin: 0, tout: 0, cost: 0, aiMsgs: 0, humanMsgs: 0, inbound: 0,
    humanMinutes: 0, revenue: 0, spend: 0, csatSum: 0, csatN: 0, afterHours: 0, afterHoursFast: 0,
  };
  const aiFrt = [], humanFrt = [];
  for (const l of rows) {
    if (l.stage >= 1) s.contacted++;
    if (l.stage >= 2) s.engaged++;
    if (l.stage >= 3) s.qualified++;
    if (l.stage >= 4) s.visits++;
    if (l.stage >= 5) s.visitsDone++;
    if (l.stage >= 7) { s.closed++; s.revenue += l.dealValue; }
    if (l.handledBy === 'hybrid') s.hybrid++;
    if (l.handledBy === 'human') s.humanOnly++;
    if (l.handledBy === 'ai' && l.stage >= 2) s.aiOnlyEngaged++;
    s.tin += l._tin; s.tout += l._tout; s.cost += l._cost;
    s.aiMsgs += l.aiMessages; s.humanMsgs += l.humanMessages; s.inbound += l.inboundMessages;
    s.humanMinutes += l.humanMinutes; s.spend += l.cpl;
    if (l.csat != null) { s.csatSum += l.csat; s.csatN++; }
    if (l.aiFrtSec != null) aiFrt.push(l.aiFrtSec);
    if (l.humanFrtSec != null) humanFrt.push(l.humanFrtSec);
    if (l.afterHours) { s.afterHours++; if (l.aiFrtSec != null && l.aiFrtSec < 60) s.afterHoursFast++; }
  }
  s.aiFrt = median(aiFrt);
  s.humanFrt = median(humanFrt);
  s.tokens = s.tin + s.tout;
  s.handoffRate = pct(s.hybrid, s.contacted);
  s.qualRate = pct(s.qualified, s.leads);
  s.convRate = pct(s.closed, s.leads);
  s.csat = s.csatN ? s.csatSum / s.csatN : null;
  s.aiResolution = pct(s.aiOnlyEngaged, s.engaged);
  s.savedHours = (s.aiMsgs * C.humanMinutesPerMessage) / 60;
  s.humanHours = s.humanMinutes / 60;
  s.costPerLead = s.leads ? s.cost / s.leads : null;
  s.costPerQualified = s.qualified ? s.cost / s.qualified : null;
  s.afterHoursCoverage = pct(s.afterHoursFast, s.afterHours);
  s._aiFrtArr = aiFrt; s._humanFrtArr = humanFrt;
  return s;
}

// Metric registry: drives KPI tiles + main chart. `better` = which direction is good.
const METRICS = [
  { key: 'leads', label: 'Total leads', fmt: 'int', better: 'up', get: (s) => s.leads },
  { key: 'qualified', label: 'Qualified leads', fmt: 'int', better: 'up', get: (s) => s.qualified },
  { key: 'visits', label: 'Site visits booked', fmt: 'int', better: 'up', get: (s) => s.visits },
  { key: 'closed', label: 'Deals closed', fmt: 'int', better: 'up', get: (s) => s.closed },
  { key: 'aiFrt', label: 'AI first response', fmt: 'sec', better: 'down', get: (s) => s.aiFrt },
  { key: 'handoffRate', label: 'Human handoff rate', fmt: 'pct', better: 'neutral', get: (s) => s.handoffRate },
  { key: 'tokens', label: 'Gemini tokens', fmt: 'compact', better: 'neutral', get: (s) => s.tokens },
  { key: 'cost', label: 'AI cost', fmt: 'usd', better: 'down', get: (s) => s.cost },
];

function groupByBucket(rows, buckets) {
  const out = buckets.map(() => []);
  let i = 0;
  for (const l of rows) {
    while (i < buckets.length && l.t >= buckets[i].to) i++;
    if (i >= buckets.length) break;
    if (l.t >= buckets[i].from) out[i].push(l);
  }
  return out;
}

function breakdown(rows, key, prevRows = [], limit = 60) {
  const prevCount = new Map();
  for (const l of prevRows) { const v = l[key]; if (v != null) prevCount.set(v, (prevCount.get(v) || 0) + 1); }
  const m = new Map();
  for (const l of rows) {
    const name = l[key];
    if (name == null) continue;
    let e = m.get(name);
    if (!e) { e = { name, leads: 0, qualified: 0, visits: 0, closed: 0, cost: 0, spend: 0, revenue: 0 }; m.set(name, e); }
    e.leads++;
    if (l.stage >= 3) e.qualified++;
    if (l.stage >= 4) e.visits++;
    if (l.stage >= 7) { e.closed++; e.revenue += l.dealValue; }
    e.cost += l._cost; e.spend += l.cpl;
  }
  return [...m.values()]
    .map((e) => ({ ...e, prevLeads: prevCount.get(e.name) || 0, qualRate: round(pct(e.qualified, e.leads)), convRate: round(pct(e.closed, e.leads), 2), cpl: e.leads ? Math.round(e.spend / e.leads) : 0, costPerQualified: e.qualified ? Math.round(e.spend / e.qualified) : null, cost: round(e.cost, 3) }))
    .sort((a, b) => b.leads - a.leads)
    .slice(0, limit);
}

const FRT_BUCKETS = [['< 10s', 0, 10], ['10–60s', 10, 60], ['1–5m', 60, 300], ['5–30m', 300, 1800], ['30m–2h', 1800, 7200], ['2–8h', 7200, 28800], ['> 8h', 28800, Infinity]];

function aiVsHuman(rows, s) {
  const dist = (arr) => {
    const c = FRT_BUCKETS.map(() => 0);
    for (const v of arr) { const i = FRT_BUCKETS.findIndex(([, a, b]) => v >= a && v < b); c[i]++; }
    return c.map((n) => round(pct(n, arr.length) || 0));
  };
  const handlers = ['ai', 'hybrid', 'human'].map((h) => {
    const r = rows.filter((l) => l.handledBy === h);
    const hs = summarize(r);
    return {
      key: h, label: K.HANDLERS[h], leads: hs.leads, share: round(pct(hs.leads, rows.length)),
      qualRate: round(hs.qualRate), visitRate: round(pct(hs.visits, hs.leads)), convRate: round(hs.convRate, 2),
      csat: round(hs.csat, 2), frt: h === 'human' ? hs.humanFrt : h === 'hybrid' ? hs.aiFrt : hs.aiFrt,
      humanPickup: hs.humanFrt,
    };
  });
  const aiCostInr = s.cost * C.usdToInr;
  const equivalentHumanCostInr = s.savedHours * C.agentHourlyCostInr;
  return {
    aiFrt: s.aiFrt, humanFrt: s.humanFrt, speedup: s.aiFrt && s.humanFrt ? Math.round(s.humanFrt / s.aiFrt) : null,
    messages: { ai: s.aiMsgs, human: s.humanMsgs, inbound: s.inbound, aiShare: round(pct(s.aiMsgs, s.aiMsgs + s.humanMsgs)) },
    hours: { human: round(s.humanHours), saved: round(s.savedHours), fteSaved: round(s.savedHours / 176, 2) },
    cost: { aiInr: Math.round(aiCostInr), humanEquivalentInr: Math.round(equivalentHumanCostInr), savingsInr: Math.round(equivalentHumanCostInr - aiCostInr), roi: aiCostInr ? round(equivalentHumanCostInr / aiCostInr, 0) : null },
    afterHours: { leads: s.afterHours, coverage: round(s.afterHoursCoverage), share: round(pct(s.afterHours, s.leads)) },
    aiResolution: round(s.aiResolution),
    frtBuckets: FRT_BUCKETS.map((b) => b[0]),
    frtDist: { ai: dist(s._aiFrtArr), human: dist(s._humanFrtArr) },
    handlers,
  };
}

function tokens(rows, groups, s, allLeads, now) {
  const byModel = K.MODELS.map((m) => ({ model: m, requests: 0, in: 0, out: 0, cost: 0 }));
  const byFeature = K.FEATURES.map((f) => ({ feature: f, requests: 0, in: 0, out: 0, cost: 0 }));
  for (const l of rows) {
    for (const [f, m, i, o] of l.tok) {
      const p = C.pricing[K.MODELS[m]];
      const c = (i * p.in + o * p.out) / 1e6;
      const bm = byModel[m]; bm.requests++; bm.in += i; bm.out += o; bm.cost += c;
      const bf = byFeature[f]; bf.requests++; bf.in += i; bf.out += o; bf.cost += c;
    }
  }
  const fix = (x) => ({ ...x, tokens: x.in + x.out, cost: round(x.cost, 2), costShare: round(pct(x.cost, s.cost)) });

  // Month-to-date budget is an account-level number → unfiltered.
  const som = T.startOfMonth(now);
  const mtdRows = slice(allLeads, som, now + 1);
  const mtd = mtdRows.reduce((a, l) => a + l._cost, 0);
  const daysIn = (T.addMonths(som, 1) - som) / T.DAY;
  const elapsed = Math.max((now - som) / T.DAY, 0.25);
  return {
    input: s.tin, output: s.tout, total: s.tokens,
    costUsd: round(s.cost, 2), costInr: Math.round(s.cost * C.usdToInr),
    costPerLeadInr: round((s.costPerLead || 0) * C.usdToInr, 2),
    costPerQualifiedInr: round((s.costPerQualified || 0) * C.usdToInr, 2),
    tokensPerConversation: s.contacted ? Math.round(s.tokens / s.contacted) : 0,
    outputRatio: round(pct(s.tout, s.tokens)),
    byModel: byModel.map(fix).filter((x) => x.requests),
    byFeature: byFeature.map(fix).sort((a, b) => b.cost - a.cost),
    series: { input: groups.map((g) => g.reduce((a, l) => a + l._tin, 0)), output: groups.map((g) => g.reduce((a, l) => a + l._tout, 0)) },
    budget: { monthlyUsd: C.monthlyAiBudgetUsd, mtdUsd: round(mtd, 2), projectedUsd: round((mtd / elapsed) * daysIn, 2), usedPct: round(pct(mtd, C.monthlyAiBudgetUsd)) },
    pricing: C.pricing,
  };
}

function agents(rows) {
  const m = new Map();
  for (const l of rows) {
    if (!l.agent) continue;
    let e = m.get(l.agent);
    if (!e) { e = { name: l.agent, leads: 0, msgs: 0, visits: 0, closed: 0, revenue: 0, csatSum: 0, csatN: 0, pickups: [], minutes: 0 }; m.set(l.agent, e); }
    e.leads++; e.msgs += l.humanMessages; e.minutes += l.humanMinutes;
    if (l.stage >= 4) e.visits++;
    if (l.stage >= 7) { e.closed++; e.revenue += l.dealValue; }
    if (l.csat != null) { e.csatSum += l.csat; e.csatN++; }
    if (l.humanFrtSec != null) e.pickups.push(l.humanFrtSec);
  }
  return [...m.values()].map((e) => ({
    name: e.name, leads: e.leads, msgs: e.msgs, visits: e.visits, closed: e.closed, revenue: e.revenue,
    winRate: round(pct(e.closed, e.leads)), csat: e.csatN ? round(e.csatSum / e.csatN, 2) : null,
    medianPickup: median(e.pickups), hours: round(e.minutes / 60),
  })).sort((a, b) => b.closed - a.closed || b.visits - a.visits);
}

function slimLead(l) {
  return {
    id: l.id, t: l.t, name: l.name, phone: l.phone, source: l.source, channel: l.channel, city: l.city, locality: l.locality,
    propertyType: l.propertyType, intent: l.intent, budget: l.budget, score: l.score, temperature: l.temperature,
    stage: K.FUNNEL[l.stage], stageIdx: l.stage, handledBy: l.handledBy, agent: l.agent, aiFrtSec: l.aiFrtSec,
    tokens: l._tin + l._tout, costInr: round(l._cost * C.usdToInr, 2), topic: l.topic, language: l.language,
  };
}

function goalsReport(rows, prevRows) {
  const count = (rs) => K.GOALS.map((_, i) => rs.reduce((a, l) => a + ((l.goals & (1 << i)) ? 1 : 0), 0));
  const cur = count(rows), prev = count(prevRows);
  return K.GOALS.map((name, i) => ({
    name, leads: cur[i], prevLeads: prev[i], convRate: round(pct(cur[i], rows.length)), prevConvRate: round(pct(prev[i], prevRows.length)),
    revenue: i === K.GOALS.length - 1 ? rows.reduce((a, l) => a + (l.goals & (1 << i) ? l.dealValue : 0), 0) : null,
  }));
}

function funnelReport(rows, prevRows, funnelId) {
  const f = K.FUNNELS.find((x) => x.id === funnelId) || K.FUNNELS[0];
  const run = (rs) => {
    if (f.type === 'flexible') {
      const first = rs.filter(f.steps[0].test);
      return f.steps.map((s, i) => (i === 0 ? first.length : first.filter(s.test).length));
    }
    let pool = rs;
    return f.steps.map((s) => { pool = pool.filter(s.test); return pool.length; });
  };
  const cur = run(rows), prev = run(prevRows);
  return {
    id: f.id, name: f.name, type: f.type,
    available: K.FUNNELS.map((x) => ({ id: x.id, name: x.name, type: x.type, steps: x.steps.length })),
    steps: f.steps.map((s, i) => ({ stage: s.name, count: cur[i], prev: prev[i] })),
    conversion: round(pct(cur[cur.length - 1], cur[0]), 2), prevConversion: round(pct(prev[prev.length - 1], prev[0]), 2),
  };
}

function buildDashboard(allLeads, { range = {}, filters = [], funnel = 'sales', now = Date.now(), lockedFilters = [] } = {}) {
  const allFilters = [...lockedFilters, ...filters];
  const r = resolveRange(range, now, allLeads.length ? allLeads[0].t : now);
  const rows = applyFilters(slice(allLeads, r.from, Math.min(r.to, now + 1)), allFilters);
  const prevRows = r.compare === 'off' ? [] : applyFilters(slice(allLeads, r.prevFrom, r.prevEnd), allFilters);
  const s = summarize(rows);
  const ps = summarize(prevRows);

  const groups = groupByBucket(rows, r.buckets);
  const prevGroups = groupByBucket(prevRows, r.prevBuckets);
  const gs = groups.map((g, i) => (r.buckets[i].from > now ? null : summarize(g)));
  const pgs = prevGroups.map((g, i) => (r.prevBuckets[i].from >= r.prevEnd ? null : summarize(g)));

  const kpis = {};
  const series = {};
  for (const m of METRICS) {
    kpis[m.key] = { label: m.label, fmt: m.fmt, better: m.better, def: K.METRIC_DEFS[m.key], value: m.get(s), prev: r.compare === 'off' ? null : m.get(ps) };
    series[m.key] = { cur: gs.map((x) => (x ? m.get(x) : null)), prev: pgs.map((x) => (x ? m.get(x) : null)) };
  }

  const heatmap = Array.from({ length: 7 }, () => Array(24).fill(0));
  for (const l of rows) heatmap[T.localDow(l.t)][T.localHour(l.t)]++;

  const scoreHist = Array(10).fill(0);
  for (const l of rows) scoreHist[Math.min(9, Math.floor(l.score / 10))]++;

  const bd = {};
  for (const k of ['project', 'source', 'campaign', 'channel', 'city', 'locality', 'propertyType', 'intent', 'budget', 'language', 'topic', 'temperature', 'dropReason', 'agent']) bd[k] = breakdown(rows, k, prevRows);
  bd.budget.sort((a, b) => K.BUDGET_ORDER.indexOf(a.name) - K.BUDGET_ORDER.indexOf(b.name));
  bd.temperature.sort((a, b) => ['Hot', 'Warm', 'Cold'].indexOf(a.name) - ['Hot', 'Warm', 'Cold'].indexOf(b.name));

  return {
    meta: {
      period: r.period, label: r.label, granularity: r.g, intervals: r.intervals, compare: r.compare, match: r.match,
      from: r.from, to: Math.min(r.to, now), fromDate: r.fromDate, toDate: r.toDate,
      prevFrom: r.prevFrom, prevTo: r.prevTo, prevFromDate: r.prevFromDate, prevToDate: r.prevToDate,
      timezone: C.timezoneLabel, generatedAt: now, filters, lockedFilters, totalLeadsInDb: allLeads.length,
      dataStartDate: allLeads.length ? fmtDate(allLeads[0].t) : null,
      labels: r.buckets.map((b) => T.label(b.from, r.g)), prevLabels: r.prevBuckets.map((b) => T.label(b.from, r.g)),
      bucketStarts: r.buckets.map((b) => b.from), bucketEnds: r.buckets.map((b) => b.to),
    },
    kpis,
    series,
    secondary: {
      qualRate: round(s.qualRate), prevQualRate: round(ps.qualRate), convRate: round(s.convRate, 2), prevConvRate: round(ps.convRate, 2),
      csat: round(s.csat, 2), prevCsat: round(ps.csat, 2), revenue: s.revenue, prevRevenue: ps.revenue,
      savedHours: round(s.savedHours), prevSavedHours: round(ps.savedHours), aiResolution: round(s.aiResolution), prevAiResolution: round(ps.aiResolution),
      spend: s.spend, cplInr: s.leads ? Math.round(s.spend / s.leads) : 0,
    },
    funnel: funnelReport(rows, prevRows, funnel),
    goals: goalsReport(rows, prevRows),
    breakdowns: bd,
    aiVsHuman: aiVsHuman(rows, s),
    tokens: tokens(rows, groups, s, allLeads, now),
    agents: agents(rows),
    heatmap,
    scoreHist,
    recent: rows.slice(-40).reverse().map(slimLead),
  };
}

// Distinct values for the filter picker (Plausible's searchable value list)
function filterValues(allLeads, key, q = '') {
  if (key === 'goal') return K.GOALS.filter((g) => g.toLowerCase().includes(q.toLowerCase())).map((name) => ({ name, leads: null }));
  if (!FILTER_KEYS.includes(key)) return [];
  const m = new Map();
  const recent = slice(allLeads, Date.now() - 365 * T.DAY, Date.now() + 1);
  for (const l of recent) { const v = l[key]; if (v != null) m.set(v, (m.get(v) || 0) + 1); }
  return [...m].filter(([v]) => String(v).toLowerCase().includes(q.toLowerCase())).sort((a, b) => b[1] - a[1]).slice(0, 100).map(([name, leads]) => ({ name, leads }));
}

// ── Realtime pulse: last 30 minutes ──
function realtime(allLeads, now = Date.now()) {
  const last30 = slice(allLeads, now - 30 * T.MIN, now + 1);
  const last2h = slice(allLeads, now - 2 * T.HOUR, now + 1);
  const minuteSeed = Math.floor(now / 60000);
  const active = last2h.filter((l) => l.stage >= 2).length + (minuteSeed % 4);
  const events = slice(allLeads, now - 6 * T.HOUR, now + 1).slice(-12).reverse().map((l) => ({
    t: l.t, id: l.id, name: l.name, source: l.source, channel: l.channel, city: l.city,
    text: l.handledBy === 'hybrid' ? `handed off to ${l.agent}` : l.stage >= 3 ? 'qualified by AI' : l.stage >= 2 ? 'chatting with AI' : l.stage === 1 ? 'AI sent first reply' : 'captured (invalid number)',
    aiFrtSec: l.aiFrtSec,
  }));
  return { activeConversations: active, leadsLast30m: last30.length, aiRepliesLast30m: last30.reduce((a, l) => a + l.aiMessages, 0), events, now };
}

// ── Alerts (Plausible "traffic spike / drop notifications", for leads + AI health) ──
function evaluateAlerts(allLeads, cfg, now = Date.now()) {
  if (!cfg || !cfg.enabled) return [];
  const out = [];
  const lastHour = slice(allLeads, now - T.HOUR, now + 1);
  const last12h = slice(allLeads, now - 12 * T.HOUR, now + 1);
  const last6h = summarize(slice(allLeads, now - 6 * T.HOUR, now + 1));
  const today = summarize(slice(allLeads, T.startOfDay(now), now + 1));
  if (cfg.leadSpikePerHour && lastHour.length >= cfg.leadSpikePerHour) out.push({ id: 'spike', level: 'info', title: 'Lead spike', text: `${lastHour.length} leads in the last hour (threshold ${cfg.leadSpikePerHour}).` });
  if (cfg.leadDrop12h && last12h.length < cfg.leadDrop12h) out.push({ id: 'drop', level: 'warning', title: 'Lead drop', text: `Only ${last12h.length} leads in the last 12 hours (threshold ${cfg.leadDrop12h}). Check portal and ad integrations.` });
  if (cfg.aiFrtMaxSec && last6h.aiFrt != null && last6h.aiFrt > cfg.aiFrtMaxSec) out.push({ id: 'frt', level: 'critical', title: 'AI replies are slow', text: `Median AI first response is ${last6h.aiFrt.toFixed(1)}s over the last 6h (limit ${cfg.aiFrtMaxSec}s).` });
  if (cfg.dailyCostMaxUsd && today.cost > cfg.dailyCostMaxUsd) out.push({ id: 'cost', level: 'warning', title: 'Gemini spend high', text: `$${today.cost.toFixed(2)} spent today (limit $${cfg.dailyCostMaxUsd}).` });
  return out;
}

// ── Stats API v2 (modelled on Plausible's POST /api/v2/query) ──
const QUERY_METRICS = {
  leads: (s) => s.leads, qualified: (s) => s.qualified, site_visits: (s) => s.visits, deals_closed: (s) => s.closed,
  qualification_rate: (s) => round(s.qualRate), conversion_rate: (s) => round(s.convRate, 2), ai_first_response_sec: (s) => s.aiFrt,
  human_pickup_sec: (s) => s.humanFrt, handoff_rate: (s) => round(s.handoffRate), tokens: (s) => s.tokens, input_tokens: (s) => s.tin,
  output_tokens: (s) => s.tout, ai_cost_usd: (s) => round(s.cost, 4), revenue_inr: (s) => s.revenue, csat: (s) => round(s.csat, 2),
  human_hours_saved: (s) => round(s.savedHours), ai_messages: (s) => s.aiMsgs, human_messages: (s) => s.humanMsgs,
};

function query(allLeads, body, now = Date.now()) {
  const errors = [];
  const metrics = Array.isArray(body.metrics) && body.metrics.length ? body.metrics : ['leads'];
  for (const m of metrics) if (!QUERY_METRICS[m]) errors.push(`Unknown metric "${m}"`);
  const dims = Array.isArray(body.dimensions) ? body.dimensions : [];
  for (const d of dims) if (!FILTER_KEYS.includes(d) && !/^time:(hour|day|week|month)$/.test(d)) errors.push(`Unknown dimension "${d}"`);
  const filters = (Array.isArray(body.filters) ? body.filters : []).map((f) => ({ op: f[0], key: f[1], values: [].concat(f[2] || []) }));
  for (const f of filters) if (!OPS.includes(f.op) || !FILTER_KEYS.includes(f.key)) errors.push(`Invalid filter ${JSON.stringify([f.op, f.key])}`);
  if (errors.length) return { error: errors.join('; ') };

  const dr = body.date_range || '30d';
  const range = Array.isArray(dr) ? { period: 'custom', from: dr[0], to: dr[1] } : { period: dr === 'day' ? 'today' : dr };
  const r = resolveRange(range, now, allLeads.length ? allLeads[0].t : now);
  const rows = applyFilters(slice(allLeads, r.from, Math.min(r.to, now + 1)), filters);

  const keyOf = (l) => dims.map((d) => {
    if (d.startsWith('time:')) { const g = d.slice(5); const b = buildBuckets(r.from, r.to, g); const i = b.findIndex((x) => l.t >= x.from && l.t < x.to); return i >= 0 ? fmtDate(b[i].from) + (g === 'hour' ? ` ${String(T.localHour(b[i].from)).padStart(2, '0')}:00` : '') : null; }
    if (d === 'goal') return K.GOALS.filter((_, i) => l.goals & (1 << i)).join(' + ') || '(none)';
    return l[d] == null ? '(none)' : String(l[d]);
  });
  const groups = new Map();
  for (const l of rows) { const k = keyOf(l); const id = JSON.stringify(k); if (!groups.has(id)) groups.set(id, { dims: k, rows: [] }); groups.get(id).rows.push(l); }
  if (!dims.length) groups.set('[]', { dims: [], rows });
  let results = [...groups.values()].map((g) => { const s = summarize(g.rows); return { dimensions: g.dims, metrics: metrics.map((m) => QUERY_METRICS[m](s)) }; });
  const [ob, dir] = (Array.isArray(body.order_by) && body.order_by[0]) || [metrics[0], 'desc'];
  const oi = metrics.indexOf(ob);
  if (dims.some((d) => d.startsWith('time:')) && oi < 0) results.sort((a, b) => String(a.dimensions[0]).localeCompare(String(b.dimensions[0])));
  else if (oi >= 0) results.sort((a, b) => (dir === 'asc' ? 1 : -1) * ((a.metrics[oi] ?? -Infinity) - (b.metrics[oi] ?? -Infinity)));
  const limit = Math.min(Number(body.limit) || 1000, 10000);
  return {
    results: results.slice(0, limit),
    meta: { total_rows: results.length, date_range: [r.fromDate, r.toDate], timezone: C.timezoneLabel },
    query: { metrics, dimensions: dims, filters: filters.map((f) => [f.op, f.key, f.values]), date_range: dr },
  };
}

function toCsv(allLeads, { range = {}, filters = [], lockedFilters = [], now = Date.now() } = {}) {
  const r = resolveRange(range, now, allLeads.length ? allLeads[0].t : now);
  const rows = applyFilters(slice(allLeads, r.from, Math.min(r.to, now + 1)), [...lockedFilters, ...filters]);
  const cols = ['id', 'created_at', 'name', 'project', 'source', 'campaign', 'channel', 'city', 'locality', 'language', 'propertyType', 'intent', 'budget', 'score', 'temperature', 'stage', 'goals', 'handledBy', 'agent', 'aiFrtSec', 'humanFrtSec', 'aiMessages', 'humanMessages', 'tokens', 'aiCostUsd', 'topic', 'dropReason', 'csat', 'dealValue'];
  const esc = (v) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const lines = [cols.join(',')];
  for (const l of rows) {
    const rec = { ...l, created_at: new Date(l.t).toISOString(), stage: K.FUNNEL[l.stage], goals: K.GOALS.filter((_, i) => l.goals & (1 << i)).join('; '), tokens: l._tin + l._tout, aiCostUsd: l._cost.toFixed(5) };
    lines.push(cols.map((c) => esc(rec[c])).join(','));
  }
  return lines.join('\n');
}

module.exports = { enrich, buildDashboard, realtime, toCsv, query, filterValues, evaluateAlerts, summarize, slice, parseFilters, resolveRange, FILTER_KEYS, PERIODS, QUERY_METRICS };
