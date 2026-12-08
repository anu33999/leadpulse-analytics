'use strict';
/**
 * Tiny JSON-file store for dashboard configuration: saved segments, chart
 * annotations, shared links, report + alert settings. Lead data is NOT kept
 * here (see README → Going to production).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DAY, startOfDay } = require('./time');
const pg = require('./db');

// Vercel's filesystem is read-only except /tmp (and /tmp is per-instance, not durable).
const FILE = process.env.STORE_FILE || (process.env.VERCEL ? '/tmp/leadpulse-store.json' : path.join(__dirname, '..', 'data', 'store.json'));

function seed(now) {
  const d = (daysAgo) => startOfDay(now) - daysAgo * DAY + 12 * 3600e3;
  return {
    segments: [
      { id: id(), name: 'Hot portal leads', filters: [{ op: 'is', key: 'source', values: ['99acres', 'MagicBricks', 'Housing.com'] }, { op: 'is', key: 'temperature', values: ['Hot'] }], createdAt: now },
      { id: id(), name: 'Paid ads (Google + Meta)', filters: [{ op: 'is', key: 'source', values: ['Google Ads', 'Facebook Ads', 'Instagram'] }], createdAt: now },
      { id: id(), name: 'Mumbai & Pune buyers', filters: [{ op: 'is', key: 'city', values: ['Mumbai', 'Pune'] }, { op: 'is', key: 'intent', values: ['Buy'] }], createdAt: now },
    ],
    annotations: [
      { id: id(), t: d(4), text: 'WhatsApp Business API outage (~2h)', createdAt: now },
      { id: id(), t: d(12), text: 'Hinglish reply prompt v2 deployed', createdAt: now },
      { id: id(), t: d(26), text: 'Weekend site-visit campaign live on Instagram', createdAt: now },
      { id: id(), t: d(47), text: 'Switched routine replies to gemini-2.5-flash', createdAt: now },
      { id: id(), t: d(70), text: 'Diwali offer: 0% stamp duty promo', createdAt: now },
    ],
    sharedLinks: [],
    reports: { weekly: true, monthly: false, recipients: [], slackWebhook: '', lastWeeklySent: null, lastMonthlySent: null },
    alerts: { enabled: true, leadSpikePerHour: 15, leadDrop12h: 15, aiFrtMaxSec: 12, dailyCostMaxUsd: 2.5, recipients: [] },
  };
}

function id() { return crypto.randomBytes(6).toString('hex'); }

let data = null;
function load(now = Date.now()) {
  if (data) return data;
  try {
    data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    const s = seed(now);
    for (const k of Object.keys(s)) if (data[k] == null) data[k] = s[k];
  } catch {
    data = seed(now);
    if (!pg.enabled) saveFile();
  }
  return data;
}

let timer = null;
function saveFile() {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(data, null, 2));
  } catch (e) { console.error('[store] could not persist:', e.message); }
}
// With a database: write-through (awaited by the caller, so serverless functions don't freeze mid-write).
function save() {
  if (pg.enabled) return pg.setKv('store', data);
  clearTimeout(timer);
  timer = setTimeout(saveFile, 50);
  return Promise.resolve();
}
// Pull the latest config from the database into the same in-memory object (other instances may have changed it).
async function hydrate(now = Date.now()) {
  load(now);
  if (!pg.enabled) return data;
  const remote = await pg.getKv('store');
  if (remote) { for (const k of Object.keys(data)) delete data[k]; Object.assign(data, seed(now), remote); }
  else await pg.setKv('store', data); // first run: persist the seed
  return data;
}

// ── password hashing for shared links ──
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `${salt}:${crypto.scryptSync(pw, salt, 32).toString('hex')}`;
}
function checkPassword(pw, stored) {
  if (!stored) return true;
  if (!pw) return false;
  const [salt, hash] = stored.split(':');
  const a = Buffer.from(hash, 'hex');
  const b = crypto.scryptSync(pw, salt, 32);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = { load, save, hydrate, id, hashPassword, checkPassword, token: () => crypto.randomBytes(18).toString('base64url') };
