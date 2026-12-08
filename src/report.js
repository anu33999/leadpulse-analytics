'use strict';
/**
 * Weekly / monthly report (Plausible "email reports"): self-contained HTML with
 * inline styles so it renders in any mail client, plus a plain-text version
 * for Slack incoming webhooks.
 */
const { buildDashboard } = require('./aggregate');
const C = require('./config');

const nf = new Intl.NumberFormat('en-IN');
const int = (v) => (v == null ? '–' : nf.format(Math.round(v)));
const pctChange = (a, b) => (a == null || !b ? '' : `${a >= b ? '▲' : '▼'} ${Math.abs(((a - b) / b) * 100).toFixed(0)}%`);
const inr = (v) => (v >= 1e7 ? `₹${(v / 1e7).toFixed(2)} Cr` : v >= 1e5 ? `₹${(v / 1e5).toFixed(1)} L` : `₹${nf.format(Math.round(v || 0))}`);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function reportData(leads, kind = 'weekly', now = Date.now()) {
  const period = kind === 'monthly' ? 'lastmonth' : '7d';
  return buildDashboard(leads, { range: { period }, now });
}

function reportHtml(leads, kind = 'weekly', now = Date.now()) {
  const d = reportData(leads, kind, now);
  const k = d.kpis;
  const row = (label, cur, prev, fmt = int) => `<tr><td style="padding:8px 0;color:#52514e">${label}</td><td style="padding:8px 0;text-align:right;font-weight:700">${fmt(cur)}</td><td style="padding:8px 0 8px 12px;text-align:right;color:#7c7b76;font-size:12px">${pctChange(cur, prev)}</td></tr>`;
  const list = (items) => items.slice(0, 6).map((i) => `<tr><td style="padding:6px 0">${esc(i.name)}</td><td style="padding:6px 0;text-align:right;font-weight:600">${int(i.leads)}</td><td style="padding:6px 0 6px 12px;text-align:right;color:#7c7b76;font-size:12px">${i.qualRate ?? '–'}% qual</td></tr>`).join('');
  const a = d.aiVsHuman;
  return `<!doctype html><html><body style="margin:0;background:#f4f4f1;font-family:Inter,Segoe UI,Arial,sans-serif;color:#0b0b0b">
<div style="max-width:560px;margin:0 auto;padding:24px 16px">
  <div style="font-size:12px;color:#7c7b76;text-transform:uppercase;letter-spacing:.05em">${kind === 'monthly' ? 'Monthly' : 'Weekly'} report · ${esc(d.meta.fromDate)} → ${esc(d.meta.toDate)}</div>
  <h1 style="font-size:22px;margin:6px 0 18px">LeadPulse lead &amp; AI summary</h1>
  <div style="background:#fff;border:1px solid #e4e3de;border-radius:12px;padding:16px 20px;margin-bottom:14px">
    <table style="width:100%;border-collapse:collapse;font-size:14px">
      ${row('Total leads', k.leads.value, k.leads.prev)}
      ${row('Qualified leads', k.qualified.value, k.qualified.prev)}
      ${row('Site visits booked', k.visits.value, k.visits.prev)}
      ${row('Deals closed', k.closed.value, k.closed.prev)}
      ${row('Closed GMV', d.secondary.revenue, d.secondary.prevRevenue, inr)}
    </table>
  </div>
  <div style="background:#fff;border:1px solid #e4e3de;border-radius:12px;padding:16px 20px;margin-bottom:14px">
    <div style="font-weight:600;margin-bottom:6px">AI vs Human</div>
    <p style="margin:0 0 6px;font-size:14px">AI replied in a median <b>${a.aiFrt?.toFixed(1)}s</b> vs <b>${Math.round((a.humanFrt || 0) / 60)} min</b> for agents, and sent <b>${a.messages.aiShare}%</b> of all outbound messages.</p>
    <p style="margin:0;font-size:14px">Agent hours saved: <b>${int(a.hours.saved)} h</b> · Gemini cost <b>$${d.tokens.costUsd}</b> (${inr(d.tokens.costInr)}) · ${int(d.tokens.total)} tokens</p>
  </div>
  <div style="background:#fff;border:1px solid #e4e3de;border-radius:12px;padding:16px 20px;margin-bottom:14px">
    <div style="font-weight:600;margin-bottom:6px">Top sources</div>
    <table style="width:100%;border-collapse:collapse;font-size:14px">${list(d.breakdowns.source)}</table>
  </div>
  <div style="background:#fff;border:1px solid #e4e3de;border-radius:12px;padding:16px 20px">
    <div style="font-weight:600;margin-bottom:6px">Top projects</div>
    <table style="width:100%;border-collapse:collapse;font-size:14px">${list(d.breakdowns.project)}</table>
  </div>
  <p style="font-size:12px;color:#7c7b76;text-align:center;margin-top:18px">Times in ${C.timezoneLabel}. Change vs the previous period.</p>
</div></body></html>`;
}

function reportText(leads, kind = 'weekly', now = Date.now()) {
  const d = reportData(leads, kind, now);
  const k = d.kpis;
  const a = d.aiVsHuman;
  return [
    `*LeadPulse ${kind} report* (${d.meta.fromDate} → ${d.meta.toDate})`,
    `• Leads: *${int(k.leads.value)}* ${pctChange(k.leads.value, k.leads.prev)} · Qualified: *${int(k.qualified.value)}* · Visits: *${int(k.visits.value)}* · Deals: *${int(k.closed.value)}*`,
    `• AI first reply ${a.aiFrt?.toFixed(1)}s vs human ${Math.round((a.humanFrt || 0) / 60)}m · ${int(a.hours.saved)} agent hours saved`,
    `• Gemini: ${int(d.tokens.total)} tokens · $${d.tokens.costUsd}`,
    `• Top source: ${d.breakdowns.source[0]?.name} (${int(d.breakdowns.source[0]?.leads)} leads)`,
  ].join('\n');
}

async function postSlack(webhook, text) {
  if (!/^https:\/\/hooks\.slack\.com\//.test(webhook || '')) throw new Error('Slack webhook must start with https://hooks.slack.com/');
  const res = await fetch(webhook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
  if (!res.ok) throw new Error(`Slack responded ${res.status}`);
}

module.exports = { reportHtml, reportText, postSlack };
