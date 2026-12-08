'use strict';
/**
 * Postgres persistence (Neon, via Vercel Marketplace). Enabled when DATABASE_URL is set;
 * otherwise the app runs on dummy data + data/store.json as before.
 *
 *   leads(id, t, data jsonb, updated_at)  – leads pushed by Step 2 (POST /api/events)
 *   kv(key, value jsonb)                  – dashboard config: segments, notes, shared links, reports, alerts
 */
const url = process.env.DATABASE_URL || process.env.POSTGRES_URL || '';
let sql = null;
if (url) {
  const { neon } = require('@neondatabase/serverless');
  sql = neon(url);
}

let initPromise = null;
function init() {
  if (!sql) return Promise.resolve(false);
  if (!initPromise) {
    initPromise = (async () => {
      await sql`CREATE TABLE IF NOT EXISTS leads (
        id text PRIMARY KEY, t bigint NOT NULL, data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())`;
      await sql`CREATE INDEX IF NOT EXISTS leads_t_idx ON leads (t)`;
      await sql`CREATE INDEX IF NOT EXISTS leads_updated_idx ON leads (updated_at)`;
      await sql`CREATE TABLE IF NOT EXISTS kv (key text PRIMARY KEY, value jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())`;
      return true;
    })().catch((e) => { initPromise = null; throw e; });
  }
  return initPromise;
}

const strip = (l) => { const o = {}; for (const k of Object.keys(l)) if (!k.startsWith('_')) o[k] = l[k]; return o; };

async function upsertLeads(leads) {
  if (!sql || !leads.length) return;
  await init();
  const ids = leads.map((l) => l.id);
  const ts = leads.map((l) => l.t);
  const data = leads.map((l) => JSON.stringify(strip(l)));
  await sql`INSERT INTO leads (id, t, data, updated_at)
    SELECT * , now() FROM unnest(${ids}::text[], ${ts}::bigint[], ${data}::jsonb[])
    ON CONFLICT (id) DO UPDATE SET t = EXCLUDED.t, data = EXCLUDED.data, updated_at = now()`;
}

// Leads changed since `since` (ISO string or null = all). Returns { rows, cursor }.
async function leadsSince(since) {
  if (!sql) return { rows: [], cursor: since };
  await init();
  const rows = since
    ? await sql`SELECT data, updated_at FROM leads WHERE updated_at > ${since} ORDER BY updated_at`
    : await sql`SELECT data, updated_at FROM leads ORDER BY updated_at`;
  const cursor = rows.length ? new Date(rows[rows.length - 1].updated_at).toISOString() : since;
  return { rows: rows.map((r) => r.data), cursor };
}

async function getKv(key) {
  if (!sql) return null;
  await init();
  const rows = await sql`SELECT value FROM kv WHERE key = ${key}`;
  return rows.length ? rows[0].value : null;
}
async function setKv(key, value) {
  if (!sql) return;
  await init();
  await sql`INSERT INTO kv (key, value, updated_at) VALUES (${key}, ${JSON.stringify(value)}::jsonb, now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
}

module.exports = { enabled: Boolean(sql), init, upsertLeads, leadsSince, getKv, setKv };
