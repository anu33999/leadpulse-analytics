'use strict';
/**
 * ChatbotX live source (zero dependencies).
 * Pulls contacts through ChatbotX's MCP endpoint and maps them to LeadPulse leads.
 * Env (server-side only): CHATBOTX_API_KEY, CHATBOTX_WORKSPACE_ID, optional CHATBOTX_MCP_URL.
 */
const KEY = process.env.CHATBOTX_API_KEY || '';
const WS = process.env.CHATBOTX_WORKSPACE_ID || '';
const URL_ = process.env.CHATBOTX_MCP_URL || 'https://app.chatbotx.io/mcp/messages';
const enabled = Boolean(KEY && WS);

const CHANNELS = { instagram: 'Instagram', whatsapp: 'WhatsApp', facebook: 'Facebook', messenger: 'Messenger', telegram: 'Telegram', email: 'Email', sms: 'SMS', web: 'Website', livechat: 'Website' };
const cap = (s) => CHANNELS[String(s || '').toLowerCase()] || (s ? String(s)[0].toUpperCase() + String(s).slice(1) : 'Unknown');

const headers = (extra = {}) => ({
  'Content-Type': 'application/json',
  Accept: 'application/json, text/event-stream',
  Authorization: 'Bearer ' + KEY,
  'x-workspace-id': WS,
  ...extra,
});

async function rpc(session, body) {
  const res = await fetch(URL_, { method: 'POST', headers: headers(session ? { 'mcp-session-id': session } : {}), body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error('ChatbotX HTTP ' + res.status);
  const txt = await res.text();
  const line = txt.split('\n').find((l) => l.startsWith('data: '));
  const msg = JSON.parse(line ? line.slice(6) : txt || '{}');
  return { res, msg };
}

async function openSession() {
  const { res, msg } = await rpc(null, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'leadpulse', version: '1' } } });
  if (msg.error) throw new Error('ChatbotX init failed');
  const session = res.headers.get('mcp-session-id');
  await rpc(session, { jsonrpc: '2.0', method: 'notifications/initialized' }).catch(() => {});
  return session;
}

async function callTool(session, name, args) {
  const { msg } = await rpc(session, { jsonrpc: '2.0', id: Date.now(), method: 'tools/call', params: { name, arguments: args } });
  if (msg.error || msg.result?.isError) throw new Error('ChatbotX tool error');
  return JSON.parse(msg.result.content[0].text);
}

function toLead(c) {
  const ci = (c.contactInboxes || [])[0] || {};
  const conv = c.conversation || {};
  const adminReplied = Boolean(conv.adminRepliedAt);
  const contactReplied = Boolean(conv.contactRepliedAt);
  const channel = cap(ci.channel || ci.inbox?.channel);
  return {
    id: 'cbx_' + c.id,
    createdAt: c.createdAt,
    name: c.fullName || c.firstName || ci.sourceUsername || 'Unknown',
    phone: c.phoneNumber || '',
    source: channel,
    campaign: ci.source || '(direct)',
    channel,
    city: c.city || 'Unknown',
    language: c.locale || 'English',
    stage: adminReplied && contactReplied ? 2 : conv.botEnabled && contactReplied ? 1 : 0,
    handledBy: adminReplied ? (conv.botEnabled === false ? 'human' : 'hybrid') : 'ai',
    agent: conv.assignedUser?.fullName || conv.assignedUser?.name || null,
    inboundMessages: contactReplied ? 1 : 0,
    topic: (c.tags || [])[0]?.name || 'Other',
  };
}

async function fetchLeads() {
  const session = await openSession();
  const out = [];
  for (let page = 1; page <= 200; page++) {
    const r = await callTool(session, 'contacts_list', { page, perPage: 100, sort: [{ id: 'createdAt', desc: false }] });
    out.push(...(r.data || []).map(toLead));
    if (page >= (r.pageCount || 1)) break;
  }
  return out;
}

module.exports = { enabled, fetchLeads, toLead };
