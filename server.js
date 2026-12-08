'use strict';
/**
 * Step 3 – Analytics API + dashboard server (zero dependencies).
 * See README.md for the full endpoint list.
 */
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { generate, normalizeLead } = require('./src/generator');
const A = require('./src/aggregate');
const K = require('./src/constants');
const T = require('./src/time');
const store = require('./src/store');
const report = require('./src/report');
const config = require('./src/config');
const pg = require('./src/db');
const chatbotx = require('./src/chatbotx');

const PORT = Number(process.env.PORT) || 4180;
const PUBLIC = path.join(__dirname, 'public');

const t0 = Date.now();
const feedUrl = process.env.LEADS_API_URL || (chatbotx.enabled ? 'chatbotx' : '');
let leads = feedUrl ? [] : generate({ now: Date.now() }).map(A.enrich);
let ingested = 0;
const db = store.load();
console.log(`Generated ${leads.length.toLocaleString()} dummy leads in ${Date.now() - t0}ms${pg.enabled ? ' · Postgres enabled' : ''}`);

// ── Sync with Postgres: real leads from Step 2 replace/extend the dummy set; config is re-read per request ──
let leadCursor = null;
let lastLeadSync = 0;
const byId = new Map(leads.map((l, i) => [l.id, i]));
function mergeLead(lead) {
  const i = byId.get(lead.id);
  if (i != null) { leads.splice(i, 1); }
  insertSorted(lead);
  byId.clear(); leads.forEach((l, j) => byId.set(l.id, j));
}
async function syncFromDb(force = false) {
  if (pg.enabled) await store.hydrate();
  if (feedUrl) return syncFeed();
  if (!pg.enabled) return;
  if (!force && Date.now() - lastLeadSync < 15e3) return;
  lastLeadSync = Date.now();
  const { rows, cursor } = await pg.leadsSince(leadCursor);
  leadCursor = cursor;
  for (const r of rows) mergeLead(A.enrich(normalizeLead(r, 0)));
  if (rows.length) console.log(`[db] synced ${rows.length} lead(s)`);
}

let pendingFeed;
async function refreshFeed() {
  if (chatbotx.enabled && feedUrl === 'chatbotx') {
    const snapshot = (await chatbotx.fetchLeads()).map(row => A.enrich(normalizeLead(row, 0)));
    leads = snapshot.sort((a, b) => a.t - b.t);
    lastLeadSync = Date.now();
    return;
  }
  const headers = { Accept: 'application/json' };
  if (process.env.LEADS_API_TOKEN) headers.Authorization = 'Bearer ' + process.env.LEADS_API_TOKEN;
  const response = await fetch(feedUrl, { headers, redirect: 'error', signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error('Upstream request failed');
  const payload = await response.json();
  const rows = Array.isArray(payload) ? payload : payload?.leads;
  if (!Array.isArray(rows)) throw new Error('Expected a lead snapshot');
  const ids = new Set();
  const snapshot = rows.map(row => {
    if (!row?.id || ids.has(String(row.id)) || !(Number(row.t) > 0 || Number.isFinite(Date.parse(row.createdAt)))) {
      throw new Error('Expected unique lead IDs and valid creation timestamps');
    }
    ids.add(String(row.id));
    return A.enrich(normalizeLead(row, 0));
  });
  leads = snapshot.sort((a, b) => a.t - b.t);
  lastLeadSync = Date.now();
}

async function syncFeed() {
  if (Date.now() - lastLeadSync < 10000) return;
  pendingFeed ??= refreshFeed().catch(() => {
    throw new HttpError(503, 'Could not refresh the lead database API. Check its connection and response format.');
  }).finally(() => { pendingFeed = null; });
  await pendingFeed;
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.ico': 'image/x-icon' };

class HttpError extends Error { constructor(status, msg, extra = {}) { super(msg); this.status = status; this.extra = extra; } }

// ── Admin key: when ADMIN_KEY is set, anything that changes data needs X-Admin-Key ──
const ADMIN_KEY = feedUrl ? process.env.ADMIN_KEY || '' : '';
function requireAdmin(req) {
  if (!ADMIN_KEY) return;
  const got = Buffer.from(String(req.headers['x-admin-key'] || ''));
  const want = Buffer.from(ADMIN_KEY);
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) throw new HttpError(401, 'Admin key required', { adminRequired: true });
}

function send(res, status, body, type = 'application/json; charset=utf-8', extra = {}) {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function readBody(req, limit = 1e6) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new HttpError(413, 'Payload too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
async function readJson(req) {
  // Requiring JSON forces a CORS preflight for cross-site browsers, which we never approve.
  if (!/application\/json/.test(req.headers['content-type'] || '')) throw new HttpError(415, 'Content-Type must be application/json');
  try { return JSON.parse((await readBody(req)) || '{}'); } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(400, 'Invalid JSON'); }
}

const rangeOpts = (sp) => ({
  period: sp.get('period') || '30d', from: sp.get('from'), to: sp.get('to'), interval: sp.get('interval'),
  compare: sp.get('compare') || 'previous', compareFrom: sp.get('compare_from'), compareTo: sp.get('compare_to'), match: sp.get('match') || 'dow',
});

// ── shared links: ?auth=<token> gives read-only access, optionally locked to a segment ──
function resolveShare(sp, req) {
  const token = sp.get('auth');
  if (!token) return null;
  const link = db.sharedLinks.find((l) => l.token === token);
  if (!link) throw new HttpError(404, 'Shared link not found');
  if (link.passwordHash && !store.checkPassword(req.headers['x-share-password'] || '', link.passwordHash)) throw new HttpError(401, 'Password required');
  const seg = link.segmentId ? db.segments.find((s) => s.id === link.segmentId) : null;
  return { link, lockedFilters: seg ? seg.filters : [] };
}
const ownerOnly = (share, req) => { if (share) throw new HttpError(403, 'Shared links are read-only'); requireAdmin(req); };

function insertSorted(lead) {
  let i = leads.length;
  while (i > 0 && leads[i - 1].t > lead.t) i--;
  leads.splice(i, 0, lead);
}

async function handleIngest(req, res) {
  if (config.ingestToken && req.headers['x-ingest-token'] !== config.ingestToken) return send(res, 401, { error: 'Invalid ingest token' });
  const payload = await readJson(req);
  const items = Array.isArray(payload) ? payload : Array.isArray(payload.leads) ? payload.leads : [payload.lead || payload];
  const accepted = [];
  const batch = [];
  for (const item of items.slice(0, 1000)) {
    if (!item || typeof item !== 'object') continue;
    const lead = A.enrich(normalizeLead(item, ++ingested));
    batch.push(lead);
  }
  await pg.upsertLeads(batch); // durable first, then visible
  for (const lead of batch) { if (pg.enabled) mergeLead(lead); else { const i = leads.findIndex((l) => l.id === lead.id); if (i >= 0) leads.splice(i, 1); insertSorted(lead); } accepted.push(lead.id); }
  send(res, 202, { accepted: accepted.length, ids: accepted, persisted: pg.enabled });
}

const cleanFilters = (fs_) => (Array.isArray(fs_) ? fs_ : [])
  .filter((f) => f && ['is', 'is_not', 'contains', 'does_not_contain'].includes(f.op) && A.FILTER_KEYS.includes(f.key) && Array.isArray(f.values) && f.values.length)
  .map((f) => ({ op: f.op, key: f.key, values: f.values.map(String).slice(0, 50) }));
const text = (v, max) => String(v ?? '').trim().slice(0, max);

function publicSettings() {
  const { slackWebhook, ...reports } = db.reports;
  return { reports: { ...reports, slackWebhookSet: Boolean(slackWebhook) }, alerts: db.alerts };
}

function serveStatic(res, pathname) {
  const file = path.normalize(path.join(PUBLIC, pathname === '/' ? 'index.html' : pathname));
  if (!file.startsWith(PUBLIC)) return send(res, 403, 'Forbidden', 'text/plain');
  fs.readFile(file, (err, buf) => {
    if (err) return send(res, 404, 'Not found', 'text/plain');
    send(res, 200, buf, MIME[path.extname(file)] || 'application/octet-stream', { 'Cache-Control': 'no-cache' });
  });
}

async function route(req, res, u) {
  const sp = u.searchParams;
  const p = u.pathname;
  const m = req.method;
  if (feedUrl && p === '/api/events') throw new HttpError(405, 'Update leads through the configured source API');
  if (p.startsWith('/api/')) await syncFromDb();
  const now = Date.now();
  const share = p.startsWith('/api/') ? resolveShare(sp, req) : null;
  const locked = share ? share.lockedFilters : [];

  if (p === '/api/health') return send(res, 200, { ok: true, leads: leads.length, ingested, database: pg.enabled ? 'postgres' : 'none', uptimeSec: Math.round(process.uptime()) });

  if (p === '/api/config' && m === 'GET') {
    return send(res, 200, {
      periods: Object.entries(A.PERIODS).map(([id, v]) => ({ id, label: v.label, key: v.key })),
      filterKeys: A.FILTER_KEYS, goals: K.GOALS, projects: K.PROJECTS.map((x) => x.name),
      funnels: K.FUNNELS.map((f) => ({ id: f.id, name: f.name, type: f.type })), metricDefs: K.METRIC_DEFS,
      share: share ? { name: share.link.name, lockedFilters: locked } : null,
      leadSource: feedUrl ? 'api' : 'demo',
      adminRequired: Boolean(ADMIN_KEY),
    });
  }
  if (p === '/api/dashboard' && m === 'GET') {
    return send(res, 200, A.buildDashboard(leads, { range: rangeOpts(sp), filters: A.parseFilters(sp), funnel: sp.get('funnel') || 'sales', lockedFilters: locked, now }));
  }
  if (p === '/api/realtime' && m === 'GET') return send(res, 200, A.realtime(leads, now));
  if (p === '/api/values' && m === 'GET') return send(res, 200, A.filterValues(leads, sp.get('key'), sp.get('q') || ''));
  if (p === '/api/alerts' && m === 'GET') return send(res, 200, share ? [] : A.evaluateAlerts(leads, db.alerts, now));
  if (p === '/api/export.csv' && m === 'GET') {
    return send(res, 200, A.toCsv(leads, { range: rangeOpts(sp), filters: A.parseFilters(sp), lockedFilters: locked, now }), 'text/csv; charset=utf-8', { 'Content-Disposition': `attachment; filename="leads-${sp.get('period') || '30d'}.csv"` });
  }

  // ── segments ──
  if (p === '/api/segments' && m === 'GET') return send(res, 200, share ? [] : db.segments);
  if (p === '/api/segments' && m === 'POST') {
    ownerOnly(share, req);
    const b = await readJson(req);
    const seg = { id: store.id(), name: text(b.name, 60) || 'Untitled segment', filters: cleanFilters(b.filters), createdAt: now };
    if (!seg.filters.length) throw new HttpError(400, 'A segment needs at least one filter');
    db.segments.push(seg); await store.save();
    return send(res, 201, seg);
  }
  let mm;
  if ((mm = /^\/api\/segments\/([\w-]+)$/.exec(p))) {
    ownerOnly(share, req);
    const i = db.segments.findIndex((s) => s.id === mm[1]);
    if (i < 0) throw new HttpError(404, 'Segment not found');
    if (m === 'DELETE') { db.segments.splice(i, 1); await store.save(); return send(res, 204, ''); }
    if (m === 'PUT') {
      const b = await readJson(req);
      if (b.name != null) db.segments[i].name = text(b.name, 60) || db.segments[i].name;
      if (b.filters) db.segments[i].filters = cleanFilters(b.filters);
      await store.save(); return send(res, 200, db.segments[i]);
    }
  }

  // ── annotations ──
  if (p === '/api/annotations' && m === 'GET') return send(res, 200, db.annotations.slice().sort((a, b) => a.t - b.t));
  if (p === '/api/annotations' && m === 'POST') {
    ownerOnly(share, req);
    const b = await readJson(req);
    const t = Number(b.t);
    if (!Number.isFinite(t)) throw new HttpError(400, 'Annotation needs a timestamp');
    const note = text(b.text, 255);
    if (!note) throw new HttpError(400, 'Annotation text is required');
    if (db.annotations.length >= 500) throw new HttpError(400, 'Annotation limit (500) reached');
    const a = { id: store.id(), t, text: note, createdAt: now };
    db.annotations.push(a); await store.save();
    return send(res, 201, a);
  }
  if ((mm = /^\/api\/annotations\/([\w-]+)$/.exec(p))) {
    ownerOnly(share, req);
    const i = db.annotations.findIndex((a) => a.id === mm[1]);
    if (i < 0) throw new HttpError(404, 'Annotation not found');
    if (m === 'DELETE') { db.annotations.splice(i, 1); await store.save(); return send(res, 204, ''); }
    if (m === 'PUT') { const b = await readJson(req); db.annotations[i].text = text(b.text, 255) || db.annotations[i].text; await store.save(); return send(res, 200, db.annotations[i]); }
  }

  // ── shared links ──
  if (p === '/api/shared-links' && m === 'GET') { ownerOnly(share, req); return send(res, 200, db.sharedLinks.map(({ passwordHash, ...l }) => ({ ...l, hasPassword: Boolean(passwordHash) }))); }
  if (p === '/api/shared-links' && m === 'POST') {
    ownerOnly(share, req);
    const b = await readJson(req);
    if (b.segmentId && !db.segments.some((s) => s.id === b.segmentId)) throw new HttpError(400, 'Unknown segment');
    const link = { id: store.id(), name: text(b.name, 60) || 'Shared link', token: store.token(), segmentId: b.segmentId || null, passwordHash: b.password ? store.hashPassword(String(b.password)) : null, createdAt: now };
    db.sharedLinks.push(link); await store.save();
    const { passwordHash, ...out } = link;
    return send(res, 201, { ...out, hasPassword: Boolean(passwordHash) });
  }
  if ((mm = /^\/api\/shared-links\/([\w-]+)$/.exec(p)) && m === 'DELETE') {
    ownerOnly(share, req);
    const i = db.sharedLinks.findIndex((l) => l.id === mm[1]);
    if (i < 0) throw new HttpError(404, 'Shared link not found');
    db.sharedLinks.splice(i, 1); await store.save();
    return send(res, 204, '');
  }
  if ((mm = /^\/api\/share-info\/([\w-]+)$/.exec(p)) && m === 'GET') {
    const link = db.sharedLinks.find((l) => l.token === mm[1]);
    if (!link) throw new HttpError(404, 'Shared link not found');
    return send(res, 200, { name: link.name, needsPassword: Boolean(link.passwordHash) });
  }

  // ── settings: reports + alerts ──
  if (p === '/api/settings' && m === 'GET') { ownerOnly(share, req); return send(res, 200, publicSettings()); }
  if (p === '/api/settings' && m === 'PUT') {
    ownerOnly(share, req);
    const b = await readJson(req);
    const emails = (arr) => (Array.isArray(arr) ? arr.map((e) => text(e, 120)).filter((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)).slice(0, 50) : undefined);
    if (b.reports) {
      const r = b.reports;
      if (typeof r.weekly === 'boolean') db.reports.weekly = r.weekly;
      if (typeof r.monthly === 'boolean') db.reports.monthly = r.monthly;
      if (emails(r.recipients)) db.reports.recipients = emails(r.recipients);
      if (typeof r.slackWebhook === 'string') {
        if (r.slackWebhook && !/^https:\/\/hooks\.slack\.com\//.test(r.slackWebhook)) throw new HttpError(400, 'Slack webhook must start with https://hooks.slack.com/');
        db.reports.slackWebhook = r.slackWebhook.trim();
      }
    }
    if (b.alerts) {
      const al = b.alerts;
      if (typeof al.enabled === 'boolean') db.alerts.enabled = al.enabled;
      for (const k of ['leadSpikePerHour', 'leadDrop12h', 'aiFrtMaxSec', 'dailyCostMaxUsd']) if (al[k] != null && Number.isFinite(+al[k]) && +al[k] >= 0) db.alerts[k] = +al[k];
      if (emails(al.recipients)) db.alerts.recipients = emails(al.recipients);
    }
    await store.save();
    return send(res, 200, publicSettings());
  }
  if (p === '/api/reports/preview' && m === 'GET') {
    ownerOnly(share, req);
    return send(res, 200, report.reportHtml(leads, sp.get('kind') === 'monthly' ? 'monthly' : 'weekly', now), 'text/html; charset=utf-8');
  }
  if (p === '/api/reports/send-test' && m === 'POST') {
    ownerOnly(share, req);
    const b = await readJson(req);
    if (!db.reports.slackWebhook) throw new HttpError(400, 'Add a Slack webhook first. Email delivery needs SMTP, which is not configured yet.');
    await report.postSlack(db.reports.slackWebhook, report.reportText(leads, b.kind === 'monthly' ? 'monthly' : 'weekly', now));
    return send(res, 200, { ok: true, sentTo: 'slack' });
  }

  // ── Stats API v2 + ingest ──
  if (p === '/api/v2/query' && m === 'POST') {
    const b = await readJson(req);
    if (locked.length) b.filters = [...(b.filters || []), ...locked.map((f) => [f.op, f.key, f.values])];
    const out = A.query(leads, b, now);
    return send(res, out.error ? 400 : 200, out);
  }
  if (p === '/api/events' && m === 'POST') return handleIngest(req, res);

  if (p.startsWith('/api/')) throw new HttpError(404, 'Unknown endpoint');
  if (m !== 'GET') throw new HttpError(405, 'Method not allowed');
  if (/^\/share\/[\w-]+$/.test(p)) return serveStatic(res, '/index.html');
  return serveStatic(res, decodeURIComponent(p));
}

async function handler(req, res) {
  const u = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (req.method === 'OPTIONS') return send(res, 204, '');
    await route(req, res, u);
  } catch (err) {
    if (err instanceof HttpError) return send(res, err.status, { error: err.message, ...err.extra });
    console.error(err);
    send(res, 500, { error: 'Internal error' });
  }
}

// ── Scheduler: weekly (Mon 09:00 IST) / monthly (1st, 09:00) reports + alert pings to Slack ──
const alertLastSent = {};
async function tick() {
  const now = Date.now();
  const d = T.local(now);
  const hour = d.getUTCHours();
  const today = T.local(T.startOfDay(now)).toISOString().slice(0, 10);
  const r = db.reports;
  const deliver = async (kind) => {
    if (r.slackWebhook) await report.postSlack(r.slackWebhook, report.reportText(leads, kind, now));
    if (r.recipients.length) console.log(`[reports] ${kind} report due for ${r.recipients.length} email recipient(s) – configure SMTP to deliver`);
  };
  try {
    if (r.weekly && d.getUTCDay() === 1 && hour >= 9 && r.lastWeeklySent !== today) { await deliver('weekly'); r.lastWeeklySent = today; await store.save(); }
    if (r.monthly && d.getUTCDate() === 1 && hour >= 9 && r.lastMonthlySent !== today) { await deliver('monthly'); r.lastMonthlySent = today; await store.save(); }
    if (r.slackWebhook) {
      for (const a of A.evaluateAlerts(leads, db.alerts, now)) {
        if (now - (alertLastSent[a.id] || 0) < 12 * T.HOUR) continue; // at most twice a day per alert
        await report.postSlack(r.slackWebhook, `:rotating_light: *${a.title}* – ${a.text}`);
        alertLastSent[a.id] = now;
      }
    }
  } catch (e) { console.error('[scheduler]', e.message); }
}
// Default export is the request handler, which Vercel's Node runtime auto-detects for server.js.
module.exports = handler;
module.exports.handler = handler;

// Long-running mode (node server.js). On Vercel the exported `handler` is invoked per request
// and the scheduler is not started (use Vercel Cron for scheduled reports there).
if (require.main === module) {
  setInterval(tick, 10 * 60e3).unref();
  http.createServer(handler).listen(PORT, () => console.log(`LeadPulse analytics → http://localhost:${PORT}`));
}
