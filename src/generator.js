'use strict';
/**
 * Deterministic dummy-data generator.
 *
 * Produces lead records in exactly the shape that the Step-2 AI automation
 * (ChatbotX + Gemini) is expected to push into POST /api/events, so swapping
 * dummy data for real data is a data-source change, not a dashboard change.
 */
const K = require('./constants');
const { businessHours } = require('./config');
const { DAY, HOUR, MIN, startOfDay, localHour, local } = require('./time');

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeRng(seed) {
  const r = mulberry32(seed);
  const rng = {
    next: r,
    between: (a, b) => a + (b - a) * r(),
    int: (a, b) => Math.floor(a + (b - a + 1) * r()),
    chance: (p) => r() < p,
    pick: (arr) => arr[Math.floor(r() * arr.length)],
    // pairs: [[value, weight]] or objects with .w
    weighted(items) {
      const w = (it) => (Array.isArray(it) ? it[1] : it.w);
      const total = items.reduce((s, it) => s + w(it), 0);
      let x = r() * total;
      for (const it of items) { x -= w(it); if (x <= 0) return Array.isArray(it) ? it[0] : it; }
      const last = items[items.length - 1];
      return Array.isArray(last) ? last[0] : last;
    },
    normal() {
      let u = 0, v = 0;
      while (u === 0) u = r();
      while (v === 0) v = r();
      return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    },
    logNormal: (median, sigma) => median * Math.exp(sigma * rng.normal()),
  };
  return rng;
}

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

function makeLead(rng, t, now, seq) {
  const src = rng.weighted(K.SOURCES);
  let channel;
  if (src.name === 'Instagram') channel = rng.chance(0.75) ? 'Instagram DM' : 'WhatsApp';
  else if (src.name === 'Facebook Ads') channel = rng.weighted([['WhatsApp', 60], ['Messenger', 35], ['Email', 5]]);
  else if (src.name === 'Website form') channel = rng.weighted([['Web chat', 55], ['WhatsApp', 35], ['Email', 10]]);
  else channel = rng.weighted(K.CHANNELS.filter((c) => c[0] !== 'Instagram DM' && c[0] !== 'Messenger'));

  const campaigns = K.CAMPAIGNS[src.name];
  const campaign = campaigns ? rng.pick(campaigns) : '(direct)';

  const city = rng.weighted(K.CITIES);
  const locality = rng.pick(city.localities);
  const language = rng.weighted(city.langs);
  const ptype = rng.weighted(K.PROPERTY_TYPES);

  let intent = 'Buy';
  if (ptype.name === 'Plot' || ptype.name === 'Commercial') intent = rng.chance(0.45) ? 'Investment' : 'Buy';
  else if (ptype.name === 'Villa' || ptype.name === '4+ BHK') intent = rng.chance(0.15) ? 'Investment' : 'Buy';
  else intent = rng.weighted([['Buy', 66], ['Rent', 27], ['Investment', 7]]);
  const budget = intent === 'Rent' ? rng.weighted(K.RENT_BUDGETS) : rng.weighted(ptype.budgets);

  const premium = /2 – 5Cr|5Cr/.test(budget) ? 6 : 0;
  const score = Math.round(clamp(46 + src.quality * 28 + premium + rng.normal() * 17, 3, 99));
  const temperature = score >= 70 ? 'Hot' : score >= 40 ? 'Warm' : 'Cold';
  const ageDays = (now - t) / DAY;
  const q = score / 100;

  // ── Funnel progression (later stages need the lead to have aged) ──
  const invalid = rng.chance(src.invalid);
  let stage = 0;
  if (!invalid) stage = 1;
  if (stage >= 1 && ageDays > 0.002 && rng.chance(0.38 + 0.45 * q)) stage = 2;
  if (stage >= 2 && rng.chance(0.18 + 0.55 * q)) stage = 3;
  if (stage >= 3 && ageDays > 0.4 && rng.chance(0.28 + 0.42 * q)) stage = 4;

  // ── Who handled it ──
  let handledBy = 'ai';
  if (rng.chance(0.035)) handledBy = 'human';
  else if (stage >= 4 ? rng.chance(0.86) : stage === 3 ? rng.chance(0.3) : stage === 2 ? rng.chance(0.05) : false) handledBy = 'hybrid';
  const agentObj = handledBy !== 'ai' ? rng.weighted(K.AGENTS) : null;
  const skill = agentObj ? agentObj.skill : -0.04;

  if (stage >= 4 && ageDays > 1.5 && rng.chance(0.55 + 0.25 * q + skill)) stage = 5;
  if (stage >= 5 && ageDays > 3 && rng.chance(0.3 + 0.35 * q + skill)) stage = 6;
  if (stage >= 6 && ageDays > 5 && rng.chance(0.24 + 0.3 * q + skill * 1.5)) stage = 7;
  if (handledBy === 'human' && stage === 0) stage = 1; // a human at least called

  // ── Timings ──
  const hour = localHour(t);
  const inBusiness = hour >= businessHours.start && hour < businessHours.end;
  const aiFrtSec = handledBy !== 'human' && stage >= 1 ? +clamp(rng.logNormal(4.6, 0.5), 1.2, 75).toFixed(1) : null;
  let humanFrtSec = null;
  if (agentObj) {
    const base = inBusiness ? rng.logNormal(13 * 60, 0.85) : rng.logNormal(5 * 3600, 0.55);
    humanFrtSec = Math.round(clamp(base * agentObj.speed, 45, 30 * 3600));
  }

  // ── Message volumes ──
  let aiMessages = 0;
  if (handledBy !== 'human' && stage >= 1) {
    aiMessages = stage === 1 ? rng.int(1, 2) : rng.int(4, 9) + (stage >= 3 ? rng.int(2, 7) : 0);
  }
  let humanMessages = 0;
  if (agentObj) humanMessages = rng.int(3, 9) + (stage >= 5 ? rng.int(4, 14) : 0) + (handledBy === 'human' ? rng.int(4, 10) : 0);
  const inboundMessages = stage >= 2 ? Math.round((aiMessages + humanMessages) * rng.between(0.75, 1.0)) : 0;
  const humanMinutes = +(humanMessages * rng.between(2, 4.5)).toFixed(1);

  // ── Gemini token usage: [featureIdx, modelIdx, inputTokens, outputTokens] ──
  const tok = [[K.F.EXTRACT, 0, rng.int(700, 1400), rng.int(90, 180)]];
  if (aiMessages > 0) {
    const complex = score > 75 && rng.chance(0.3);
    let rin = 0, rout = 0;
    for (let k = 0; k < aiMessages; k++) { rin += 1400 + k * 260 + rng.int(0, 500); rout += rng.int(110, 290); }
    tok.push([K.F.REPLY, complex ? 1 : 0, rin, rout]);
    tok.push([K.F.INTENT, 0, (inboundMessages + 1) * rng.int(350, 480), (inboundMessages + 1) * rng.int(12, 30)]);
    tok.push([K.F.RAG, 2, aiMessages * rng.int(40, 90), 0]);
    if (stage >= 2) tok.push([K.F.SCORE, 0, rng.int(1100, 1600), rng.int(60, 110)]);
  }
  if (handledBy === 'hybrid') tok.push([K.F.SUMMARY, 1, rng.int(2800, 6500), rng.int(180, 320)]);

  const topic = rng.weighted(K.TOPICS[intent]);

  // ── Project (Plausible "site") ──
  const cityProject = K.PROJECTS.find((p) => p.city === city.name);
  const project = intent === 'Rent' || !cityProject || rng.chance(0.22) ? 'Resale & Rentals' : cityProject.name;

  // ── Goal conversions (bitmask over K.GOALS) ──
  let goals = 0;
  const g = (i) => { goals |= 1 << i; };
  if ((stage >= 2 && rng.chance(0.45)) || (stage === 1 && rng.chance(0.08))) g(0);
  if (stage >= 2 && rng.chance(0.3 + q * 0.25)) g(1);
  if (stage >= 3 && rng.chance(0.5)) g(2);
  if (intent === 'Buy' && stage >= 2 && rng.chance(0.18)) g(3);
  if (stage >= 4) g(4);
  if (stage >= 7) g(5);
  let dropReason = null;
  if (invalid) dropReason = 'Invalid number';
  else if (stage < 3 && ageDays > 2) dropReason = rng.weighted(K.DROP_REASONS);

  let csat = null;
  if (stage >= 2 && rng.chance(0.3)) {
    const mean = handledBy === 'ai' ? 4.15 : handledBy === 'hybrid' ? 4.45 : 3.95;
    csat = Math.round(clamp(mean + (agentObj ? agentObj.csat : 0) + rng.normal() * 0.75, 1, 5));
  }

  const dealValue = stage === 7 ? Math.round(K.BUDGET_VALUE[budget] * city.premium * rng.between(0.85, 1.12) * (intent === 'Rent' ? 11 : 1)) : 0;

  const first = rng.pick(K.FIRST_NAMES);
  const last = rng.pick(K.LAST_NAMES);
  const phone = `+91 ${rng.int(70, 99)}••• ••${String(rng.int(0, 999)).padStart(3, '0')}`;

  return {
    id: `L${String(seq).padStart(6, '0')}`,
    t,
    name: `${first} ${last}`,
    phone,
    project,
    source: src.name,
    campaign,
    channel,
    city: city.name,
    locality,
    language,
    propertyType: ptype.name,
    intent,
    budget,
    score,
    temperature,
    stage,
    handledBy,
    agent: agentObj ? agentObj.name : null,
    aiFrtSec,
    humanFrtSec,
    aiMessages,
    humanMessages,
    inboundMessages,
    humanMinutes,
    tok,
    topic,
    goals,
    dropReason,
    csat,
    dealValue,
    cpl: src.cpl,
    afterHours: !inBusiness,
  };
}

function generate({ now = Date.now(), days = 730, seed = 1186 } = {}) {
  const rng = makeRng(seed);
  const leads = [];
  let seq = 1;
  const firstDay = startOfDay(now) - (days - 1) * DAY;
  const wf = [0.95, 0.92, 0.93, 0.95, 1.0, 1.25, 1.3]; // Mon..Sun, weekends spike
  for (let d = 0; d < days; d++) {
    const dayStart = firstDay + d * DAY;
    const ld = local(dayStart);
    const dow = (ld.getUTCDay() + 6) % 7;
    const month = ld.getUTCMonth();
    const growth = 0.4 + 0.6 * (d / days) ** 1.2;
    const festive = month === 9 || month === 10 ? 1.22 : month === 2 ? 1.1 : month === 6 ? 0.85 : 1; // Diwali / FY-end / monsoon
    const count = Math.round(64 * growth * wf[dow] * festive * rng.between(0.8, 1.2));
    for (let i = 0; i < count; i++) {
      const hour = rng.weighted(K.HOUR_WEIGHTS.map((w, h) => [h, w]));
      const t = dayStart + hour * HOUR + Math.floor(rng.next() * HOUR);
      if (t > now) continue;
      leads.push(makeLead(rng, t, now, seq++));
    }
  }
  leads.sort((a, b) => a.t - b.t);
  return leads;
}

/**
 * Normalise a lead pushed by the Step-2 automation. Unknown/missing fields get
 * safe defaults so a partial payload never breaks aggregation.
 */
function normalizeLead(input, seq) {
  const n = (v, d = 0) => (Number.isFinite(+v) ? +v : d);
  const score = clamp(n(input.score, 50), 0, 100);
  const tok = Array.isArray(input.tok)
    ? input.tok
    : Array.isArray(input.tokens)
      ? input.tokens.map((x) => [Math.max(0, K.FEATURES.indexOf(x.feature)), Math.max(0, K.MODELS.indexOf(x.model)), n(x.input), n(x.output)])
      : [];
  return {
    id: String(input.id || `X${String(seq).padStart(6, '0')}`),
    t: input.t ? n(input.t) : input.createdAt ? Date.parse(input.createdAt) || Date.now() : Date.now(),
    name: String(input.name || 'Unknown'),
    phone: String(input.phone || ''),
    project: String(input.project || 'Resale & Rentals'),
    source: String(input.source || 'Unknown'),
    campaign: String(input.campaign || '(direct)'),
    channel: String(input.channel || 'WhatsApp'),
    city: String(input.city || 'Unknown'),
    locality: String(input.locality || 'Unknown'),
    language: String(input.language || 'English'),
    propertyType: String(input.propertyType || 'Unknown'),
    intent: String(input.intent || 'Buy'),
    budget: String(input.budget || 'Unknown'),
    score,
    temperature: score >= 70 ? 'Hot' : score >= 40 ? 'Warm' : 'Cold',
    stage: clamp(Math.round(n(input.stage, 0)), 0, K.FUNNEL.length - 1),
    handledBy: ['ai', 'hybrid', 'human'].includes(input.handledBy) ? input.handledBy : 'ai',
    agent: input.agent || null,
    aiFrtSec: input.aiFrtSec == null ? null : n(input.aiFrtSec),
    humanFrtSec: input.humanFrtSec == null ? null : n(input.humanFrtSec),
    aiMessages: n(input.aiMessages),
    humanMessages: n(input.humanMessages),
    inboundMessages: n(input.inboundMessages),
    humanMinutes: n(input.humanMinutes),
    tok,
    topic: String(input.topic || 'Other'),
    goals: Array.isArray(input.goals) ? input.goals.reduce((m, gname) => { const i = K.GOALS.indexOf(gname); return i >= 0 ? m | (1 << i) : m; }, 0) : n(input.goals),
    dropReason: input.dropReason || null,
    csat: input.csat == null ? null : clamp(Math.round(n(input.csat)), 1, 5),
    dealValue: n(input.dealValue),
    cpl: n(input.cpl),
    afterHours: Boolean(input.afterHours),
  };
}

module.exports = { generate, normalizeLead, makeRng };
