/* LeadPulse – Step 3 analytics dashboard (vanilla JS + Chart.js)
 * Feature set modelled on Plausible: date picker + comparisons, graph interval,
 * realtime, filter builder with operators, saved segments, annotations, goals,
 * funnels, details views, keyboard shortcuts, shared links/embeds, reports, alerts,
 * plus a main menu (sidebar / mobile drawer). */
(() => {
  'use strict';

  // ───────────────────────── constants ─────────────────────────
  const DIMENSIONS = {
    project: 'Project', source: 'Source', campaign: 'Campaign', channel: 'Channel', city: 'City', locality: 'Locality', language: 'Language',
    propertyType: 'Property type', intent: 'Intent', budget: 'Budget', temperature: 'Temperature', goal: 'Goal', topic: 'Topic',
    dropReason: 'Drop reason', handledBy: 'Handled by', agent: 'Agent',
  };
  const DIM_GROUPS = [
    ['Acquisition', ['source', 'campaign', 'channel']],
    ['Location', ['project', 'city', 'locality', 'language']],
    ['Property', ['propertyType', 'intent', 'budget']],
    ['Lead', ['temperature', 'goal', 'topic', 'dropReason']],
    ['Team', ['handledBy', 'agent']],
  ];
  const OP_LABEL = { is: 'is', is_not: 'is not', contains: 'contains', does_not_contain: 'does not contain' };
  const HANDLER_LABEL = { ai: 'AI only', hybrid: 'AI → Human', human: 'Human only' };
  const PERIOD_LIST = [
    ['realtime', 'Realtime', 'R'], null, ['today', 'Today', 'D'], ['yesterday', 'Yesterday', 'E'], null,
    ['7d', 'Last 7 days', 'W'], ['28d', 'Last 28 days', 'F'], ['30d', 'Last 30 days', 'T'], ['90d', 'Last 91 days', 'N'], null,
    ['mtd', 'Month to date', 'M'], ['lastmonth', 'Last month', 'P'], null, ['ytd', 'Year to date', 'Y'], ['6mo', 'Last 6 months', 'S'], ['12mo', 'Last 12 months', 'L'], null,
    ['all', 'All time', 'A'],
  ];
  const PERIOD_BY_KEY = Object.fromEntries(PERIOD_LIST.filter(Boolean).map(([id, , k]) => [k.toLowerCase(), id]));

  // ───────────────────────── helpers ─────────────────────────
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  const ls = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
  };
  const ss = {
    get(k) { try { return sessionStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { sessionStorage.setItem(k, v); } catch { /* ignore */ } },
  };

  // ───────────────────────── state (mirrored in the URL) ─────────────────────────
  const qs = new URLSearchParams(location.search);
  const shareMatch = /^\/share\/([\w-]+)/.exec(location.pathname);
  const prefs = ls.get('lp-prefs', {});
  const state = {
    range: {
      period: qs.get('period') || '30d', from: qs.get('from'), to: qs.get('to'), interval: qs.get('interval'),
      compare: qs.get('compare') || prefs.compare || 'previous', compareFrom: qs.get('compare_from'), compareTo: qs.get('compare_to'),
      match: qs.get('match') || prefs.match || 'dow',
    },
    filters: parseUrlFilters(qs),
    metric: qs.get('metric') || 'leads',
    funnel: qs.get('funnel') || 'sales',
    tabs: { sources: 'source', locations: 'city', property: 'propertyType', topics: 'topic' },
    expanded: {},
    data: null,
    config: null,
    segments: [],
    annotations: [],
    activeSegment: null,
    share: shareMatch ? { token: shareMatch[1], password: ss.get('lp-share-pw-' + shareMatch[1]) || '' } : null,
  };
  if (state.share) document.documentElement.classList.add('readonly');

  function parseUrlFilters(sp) {
    const out = [];
    for (const raw of sp.getAll('f')) {
      const [op, key, ...rest] = raw.split(',');
      const values = rest.join(',').split('|').filter(Boolean);
      if (OP_LABEL[op] && DIMENSIONS[key] && values.length) out.push({ op, key, values });
    }
    return out;
  }
  const filterParam = (f) => `${f.op},${f.key},${f.values.join('|')}`;
  const compareOn = () => state.range.compare !== 'off' && state.data?.meta.compare !== 'off';

  function rangeParams() {
    const r = state.range;
    const p = new URLSearchParams({ period: r.period });
    if (r.period === 'custom') { p.set('from', r.from); p.set('to', r.to); }
    if (r.interval) p.set('interval', r.interval);
    if (r.compare !== 'previous') p.set('compare', r.compare);
    if (r.compare === 'custom') { p.set('compare_from', r.compareFrom); p.set('compare_to', r.compareTo); }
    if (r.match !== 'dow') p.set('match', r.match);
    for (const f of state.filters) p.append('f', filterParam(f));
    return p;
  }
  function apiUrl(path, params = new URLSearchParams()) {
    if (state.share) params.set('auth', state.share.token);
    const q = params.toString();
    return path + (q ? (path.includes('?') ? '&' : '?') + q : '');
  }
  async function api(path, { method = 'GET', body, params, retried = false } = {}) {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (state.share?.password) headers['X-Share-Password'] = state.share.password;
    const adminKey = ls.get('lp-admin-key', '');
    if (state.config?.adminRequired && adminKey && !state.share) headers['X-Admin-Key'] = adminKey;
    const res = await fetch(apiUrl(path, params ? new URLSearchParams(params) : undefined), { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    if (res.status === 204) return null;
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('json') ? await res.json() : await res.text();
    if (res.status === 401 && data?.adminRequired && !retried) {
      if (await askAdminKey(Boolean(adminKey))) return api(path, { method, body, params, retried: true });
    }
    if (!res.ok) { const e = new Error(data?.error || 'HTTP ' + res.status); e.status = res.status; throw e; }
    return data;
  }

  // Admin key (only when the server sets ADMIN_KEY): kept in this browser's localStorage
  function askAdminKey(wasWrong = false) {
    return new Promise((resolve) => {
      const body = openModal('Unlock editing', `<p class="small muted" style="margin-top:0">${wasWrong ? '<b style="color:var(--bad)">That key did not work.</b> ' : ''}Changing settings, segments, notes or shared links on this deployment needs the admin key. It is stored in this browser only.</p>
        <div class="field"><label>Admin key</label><input class="input" type="password" id="adminKey" autocomplete="off"></div>
        <div class="modal-actions"><button class="btn" data-close>Cancel</button><button class="btn primary" id="adminGo">Unlock</button></div>`);
      let done = false;
      const finish = (ok) => { if (done) return; done = true; obs.disconnect(); resolve(ok); };
      const obs = new MutationObserver(() => { if (modal.hidden) finish(false); });
      obs.observe(modal, { attributes: true, attributeFilter: ['hidden'] });
      const go = () => { const k = $('#adminKey', body).value.trim(); if (!k) return; ls.set('lp-admin-key', k); finish(true); closeModal(); };
      $('#adminGo', body).onclick = go;
      $('#adminKey', body).onkeydown = (e) => { if (e.key === 'Enter') go(); };
    });
  }
  async function openReportPreview(kind) {
    try {
      const html = await api('/api/reports/preview', { params: { kind } });
      const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
      window.open(url, '_blank', 'noopener');
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e) { toast(e.message, 'critical'); }
  }
  function syncUrl() {
    const p = rangeParams();
    if (state.metric !== 'leads') p.set('metric', state.metric);
    if (state.funnel !== 'sales') p.set('funnel', state.funnel);
    for (const k of ['embed', 'theme']) if (qs.get(k)) p.set(k, qs.get(k));
    history.replaceState(null, '', location.pathname + '?' + p.toString() + location.hash);
    ls.set('lp-prefs', { compare: state.range.compare === 'custom' ? 'previous' : state.range.compare, match: state.range.match });
  }

  // ───────────────────────── formatting ─────────────────────────
  const nfIN = new Intl.NumberFormat('en-IN');
  const fmt = {
    int: (v) => (v == null ? '–' : nfIN.format(Math.round(v))),
    compact: (v) => {
      if (v == null) return '–';
      const a = Math.abs(v);
      if (a >= 1e9) return (v / 1e9).toFixed(2) + 'B';
      if (a >= 1e6) return (v / 1e6).toFixed(a >= 1e8 ? 0 : 1) + 'M';
      if (a >= 1e3) return (v / 1e3).toFixed(a >= 1e5 ? 0 : 1) + 'k';
      return String(Math.round(v));
    },
    sec: (v) => {
      if (v == null) return '–';
      if (v < 60) return v.toFixed(v < 10 ? 1 : 0) + 's';
      if (v < 3600) return Math.round(v / 60) + 'm';
      return (v / 3600).toFixed(1) + 'h';
    },
    pct: (v, d = 1) => (v == null ? '–' : v.toFixed(d) + '%'),
    usd: (v) => (v == null ? '–' : '$' + (v >= 100 ? nfIN.format(Math.round(v)) : v.toFixed(2))),
    inr: (v) => {
      if (v == null) return '–';
      if (v >= 1e7) return '₹' + (v / 1e7).toFixed(2) + ' Cr';
      if (v >= 1e5) return '₹' + (v / 1e5).toFixed(1) + ' L';
      return '₹' + (v < 100 ? v.toFixed(2) : nfIN.format(Math.round(v)));
    },
    ago: (t) => {
      const s = (Date.now() - t) / 1000;
      if (s < 60) return 'just now';
      if (s < 3600) return Math.floor(s / 60) + 'm ago';
      if (s < 86400) return Math.floor(s / 3600) + 'h ago';
      return Math.floor(s / 86400) + 'd ago';
    },
    date: (iso) => { if (!iso) return ''; const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }); },
  };
  const fmtBy = (kind, v) => (fmt[kind] || fmt.int)(v);
  const pctChange = (cur, prev) => (cur == null || prev == null || prev === 0 ? null : ((cur - prev) / Math.abs(prev)) * 100);

  function delta(cur, prev, better = 'up') {
    if (!compareOn()) return '';
    const ch = pctChange(cur, prev);
    if (ch == null || !isFinite(ch)) return '';
    const up = ch >= 0;
    const cls = better === 'neutral' || Math.abs(ch) < 0.5 ? 'neutral' : (up === (better === 'up') ? 'good' : 'bad');
    return `<span class="delta ${cls}" title="vs comparison period">${up ? '↑' : '↓'} ${Math.abs(ch).toFixed(Math.abs(ch) < 10 ? 1 : 0)}%</span>`;
  }

  // ───────────────────────── tooltip ─────────────────────────
  const tip = $('#tip');
  function showTip(html, x, y) {
    tip.innerHTML = html;
    tip.classList.add('show');
    const r = tip.getBoundingClientRect();
    let tx = x + 12, ty = y + 14;
    if (tx + r.width > innerWidth - 8) tx = x - r.width - 12;
    if (ty + r.height > innerHeight - 8) ty = y - r.height - 12;
    tip.style.left = tx + 'px'; tip.style.top = ty + 'px';
  }
  const hideTip = () => tip.classList.remove('show');
  document.addEventListener('mousemove', (e) => {
    if (e.target.closest('#mainChart')) return;
    const el = e.target.closest('[data-tip]');
    if (!el) return hideTip();
    showTip(el.dataset.tip, e.clientX, e.clientY);
  });

  // ───────────────────────── menus + modals ─────────────────────────
  const menu = $('#menu');
  let menuAnchor = null;
  function openMenu(anchor, html, onClick) {
    if (menuAnchor === anchor && !menu.hidden) return closeMenu();
    menu.innerHTML = html;
    menu.hidden = false;
    menuAnchor = anchor;
    const r = anchor.getBoundingClientRect();
    const mw = menu.offsetWidth;
    let left = r.left;
    if (left + mw > innerWidth - 12) left = r.right - mw;
    menu.style.left = Math.max(12, left) + 'px';
    menu.style.top = r.bottom + 6 + 'px';
    menu.onclick = (e) => onClick(e);
  }
  function closeMenu() { menu.hidden = true; menuAnchor = null; }
  document.addEventListener('mousedown', (e) => { if (!menu.hidden && !menu.contains(e.target) && !(menuAnchor && menuAnchor.contains(e.target))) closeMenu(); });
  addEventListener('resize', closeMenu);

  const modal = $('#modal');
  function openModal(title, html, { wide = false } = {}) {
    closeMenu(); closeNav();
    $('#modalTitle').textContent = title;
    $('#modalBody').innerHTML = html;
    $('.modal', modal).classList.toggle('wide', wide);
    modal.hidden = false;
    const first = $('#modalBody input:not([type=checkbox]), #modalBody select, #modalBody textarea');
    if (first) setTimeout(() => first.focus(), 0);
    return $('#modalBody');
  }
  const closeModal = () => { modal.hidden = true; $('#modalBody').innerHTML = ''; };
  modal.addEventListener('mousedown', (e) => { if (e.target === modal || e.target.closest('[data-close]')) closeModal(); });

  function toast(msg, level = 'info') {
    const el = document.createElement('div');
    el.className = `alert ${level}`;
    el.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:90;max-width:360px;box-shadow:0 8px 24px rgba(0,0,0,.15)';
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 3500);
  }

  // ───────────────────────── main menu (sidebar / drawer) ─────────────────────────
  const ICON = {
    chart: 'M4 19V5M4 19h16M8 15l3-4 3 2 5-6',
    target: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0-5a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm0-3.5a.5.5 0 1 0 0-1 .5.5 0 0 0 0 1Z',
    funnel: 'M3 4h18l-7 8v6l-4 2v-8z',
    bot: 'M12 3v3M5 9h14v10H5zM9 13h.01M15 13h.01M9 17h6',
    coin: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM9 9.5c0-1 1.3-1.5 3-1.5s3 .7 3 1.7-1 1.3-3 1.6-3 .8-3 1.9 1.3 1.8 3 1.8 3-.6 3-1.5M12 6.5v1.5M12 16v1.5',
    home: 'M3 11.5 12 4l9 7.5V20H4v-8.5M9 20v-6h6v6',
    users: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM2 21v-1a6 6 0 0 1 12 0v1M16 3.1a4 4 0 0 1 0 7.8M22 21v-1a6 6 0 0 0-4-5.7',
    list: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
    live: 'M12 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2ZM8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8',
    link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
    mail: 'M3 5h18v14H3zM3 6l9 7 9-7',
    bell: 'M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10 21h4',
    star: 'm12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2-5.5-2.9-5.5 2.9 1-6.2L3 9.6l6.2-.9z',
    code: 'm8 8-5 4 5 4M16 8l5 4-5 4M14 4l-4 16',
    download: 'M12 3v12m0 0-4-4m4 4 4-4M5 21h14',
    key: 'M3 7h18v10H3zM7 11h.01M11 11h.01M15 11h.01M7 14h10',
    note: 'M5 3h10l4 4v14H5zM9 12h6M9 16h6',
    collapse: 'M15 6l-6 6 6 6',
  };
  const svg = (k) => `<svg viewBox="0 0 24 24" width="17" height="17"><path d="${ICON[k]}" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  const NAV = [
    ['Dashboard', [
      ['sec', 'overview', 'Overview', 'chart'], ['sec', 'sources', 'Sources & goals', 'target'], ['sec', 'funnel', 'Funnel', 'funnel'],
      ['sec', 'ai', 'AI vs Human', 'bot'], ['sec', 'gemini', 'Gemini usage', 'coin'], ['sec', 'demand', 'Demand', 'home'],
      ['sec', 'team', 'Team & conversations', 'users'], ['sec', 'leads', 'Recent leads', 'list'],
    ]],
    ['Views', [['act', 'realtime', 'Realtime', 'live', 'R'], ['act', 'segments', 'Saved segments', 'star']]],
    ['Share & automate', [
      ['act', 'links', 'Shared links & embed', 'link', null, true], ['act', 'reports', 'Email / Slack reports', 'mail', null, true],
      ['act', 'alerts', 'Alerts', 'bell', null, true], ['act', 'note', 'Add chart note', 'note', null, true],
    ]],
    ['Data', [['act', 'export', 'Export leads (CSV)', 'download'], ['act', 'api', 'Stats API', 'code'], ['act', 'shortcuts', 'Keyboard shortcuts', 'key', '?']]],
  ];
  function buildNav() {
    $('#sidenav').innerHTML = NAV.map(([h, items]) => {
      const rows = items.filter((it) => !(it[5] && state.share)).map(([type, id, label, icon, kbd]) =>
        type === 'sec'
          ? `<a class="ni" href="#sec-${id}" data-nav-sec="${id}">${svg(icon)}<span>${label}</span></a>`
          : `<button class="ni" data-nav-act="${id}">${svg(icon)}<span>${label}</span>${kbd ? `<kbd>${kbd}</kbd>` : ''}${id === 'segments' && state.segments.length ? `<span class="badge-n">${state.segments.length}</span>` : ''}</button>`).join('');
      return rows ? `<div class="nh">${h}</div>${rows}` : '';
    }).join('') + (state.config?.adminRequired && !state.share ? `<button class="ni" data-nav-act="adminkey">${svg('key')}<span>${ls.get('lp-admin-key', '') ? 'Change admin key' : 'Unlock editing'}</span></button>` : '') + `<div class="nh"></div><button class="ni" data-nav-act="collapse" title="Hide menu">${svg('collapse')}<span>Hide menu</span></button>`;
  }
  const isWide = () => matchMedia('(min-width: 1280px)').matches;
  function closeNav() { document.body.classList.remove('nav-open'); $('#navScrim').hidden = true; }
  function toggleNav() {
    if (isWide()) { document.body.classList.toggle('nav-collapsed'); ls.set('lp-nav-collapsed', document.body.classList.contains('nav-collapsed')); setTimeout(() => Object.values(charts).forEach((c) => c.resize()), 200); return; }
    const open = !document.body.classList.contains('nav-open');
    document.body.classList.toggle('nav-open', open);
    $('#navScrim').hidden = !open;
  }
  function navAction(id) {
    closeNav();
    if (id === 'collapse') return toggleNav();
    if (id === 'adminkey') return askAdminKey().then(buildNav);
    if (id === 'realtime') return setRange({ period: 'realtime' });
    if (id === 'segments') return state.share ? null : openSettings('segments');
    if (['links', 'reports', 'alerts'].includes(id)) return openSettings(id);
    if (id === 'note') return openAddNote(Date.now());
    if (id === 'export') { const a = document.createElement('a'); a.href = apiUrl('/api/export.csv', rangeParams()); a.download = ''; a.click(); return; }
    if (id === 'api') return openApiHelp();
    if (id === 'shortcuts') return openShortcuts();
  }
  // scroll-spy: highlight the section in view
  function initScrollSpy() {
    const secs = $$('.anchor');
    const io = new IntersectionObserver((entries) => {
      const vis = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
      if (!vis) return;
      const id = vis.target.id.replace('sec-', '');
      $$('[data-nav-sec]').forEach((a) => a.classList.toggle('on', a.dataset.navSec === id));
    }, { rootMargin: '-70px 0px -60% 0px' });
    secs.forEach((s) => io.observe(s));
  }

  // ───────────────────────── data loading ─────────────────────────
  let inflight = 0;
  async function load() {
    const id = ++inflight;
    $('#app').classList.add('loading');
    syncUrl();
    renderControls();
    try {
      const params = rangeParams();
      params.set('funnel', state.funnel);
      const data = await api('/api/dashboard', { params });
      if (id !== inflight) return;
      state.data = data;
      render();
    } catch (err) {
      if (err.status === 401 && state.share) return askSharePassword();
      console.error(err);
      $('#foot').innerHTML = `<span style="color:var(--bad)">Could not load data: ${esc(err.message)}</span>`;
    } finally {
      if (id === inflight) $('#app').classList.remove('loading');
    }
  }
  const setRange = (patch) => { Object.assign(state.range, patch); if (!('interval' in patch)) state.range.interval = null; load(); };
  function setFilters(filters) { state.filters = filters; state.activeSegment = matchSegment(); load(); }
  function addFilter(f) {
    const others = state.filters.filter((x) => !(x.key === f.key && x.op === f.op));
    const existing = state.filters.find((x) => x.key === f.key && x.op === f.op);
    if (existing && f.op === 'is') f = { ...f, values: [...new Set([...existing.values, ...f.values])] };
    setFilters([...others, f]);
  }
  const removeFilter = (i) => setFilters(state.filters.filter((_, j) => j !== i));
  function matchSegment() {
    const key = JSON.stringify(state.filters);
    return state.segments.find((s) => JSON.stringify(s.filters) === key) || null;
  }

  // ───────────────────────── controls: date, compare, options, filters ─────────────────────────
  function renderControls() {
    const r = state.range;
    const meta = state.data?.meta;
    const label = r.period === 'custom' && r.from ? `${fmt.date(r.from)} – ${fmt.date(r.to)}` : (PERIOD_LIST.find((p) => p && p[0] === r.period) || [, 'Last 30 days'])[1];
    $('#dateLabel').textContent = label;
    const noNav = r.period === 'realtime' || r.period === 'all';
    $('#prevPeriod').disabled = noNav;
    $('#nextPeriod').disabled = noNav || !meta || meta.to >= Date.now() - 60e3;
    $('#compareLabel').textContent = r.period === 'all' ? 'No comparison' : { off: 'No comparison', previous: 'vs previous period', yoy: 'vs year before', custom: 'vs custom period' }[r.compare];
    $('#compareBtn').classList.toggle('primary', r.compare !== 'off' && r.period !== 'all');

    const locked = state.data?.meta.lockedFilters || [];
    const pill = (f, i, lockedPill) => {
      const vals = f.values.map((v) => (f.key === 'handledBy' ? HANDLER_LABEL[v] || v : v));
      const valText = vals.length > 2 ? `${vals.slice(0, 2).join(', ')} +${vals.length - 2}` : vals.join(' or ');
      if (lockedPill) return `<span class="chip locked" title="Locked by the shared link">🔒 ${esc(DIMENSIONS[f.key])} <span class="op">${OP_LABEL[f.op]}</span> ${esc(valText)}</span>`;
      return `<span class="chip"><button class="pill-edit" data-edit-filter="${i}" title="Edit filter">${esc(DIMENSIONS[f.key])} <span class="op">${OP_LABEL[f.op]}</span> ${esc(valText)}</button><button data-remove-filter="${i}" aria-label="Remove filter">✕</button></span>`;
    };
    const seg = state.activeSegment;
    $('#filters').innerHTML =
      locked.map((f) => pill(f, -1, true)).join('') +
      (seg ? `<span class="segment-tag">Segment: <b>${esc(seg.name)}</b></span>` : '') +
      state.filters.map((f, i) => pill(f, i, false)).join('') +
      `<button class="chip-btn" id="addFilterBtn">＋ Filter</button>` +
      (state.filters.length && !state.share && !seg ? `<button class="chip-btn owner-only" id="saveSegmentBtn" title="Save as segment">★ Save segment</button>` : '') +
      (state.filters.length ? `<button class="chip-btn" id="clearFiltersBtn" title="Clear all filters (Esc)">Clear</button>` : '');

    const proj = state.filters.find((f) => f.key === 'project' && f.op === 'is' && f.values.length === 1);
    $('#projectLabel').textContent = proj ? proj.values[0] : 'All projects';
    $('#pageTitle').textContent = r.period === 'realtime' ? 'Realtime' : 'Lead performance';
  }

  function datePickerHtml() {
    const r = state.range;
    const today = state.data?.meta.toDate || new Date().toISOString().slice(0, 10);
    const items = PERIOD_LIST.map((p) => (p ? `<button class="mi ${r.period === p[0] ? 'on' : ''}" data-period="${p[0]}"><span>${p[1]}</span><kbd>${p[2]}</kbd></button>` : '<div class="sep"></div>')).join('');
    return items + `<div class="sep"></div><div class="mh">Custom range <kbd>C</kbd></div>
      <div class="mrow"><input class="input" type="date" id="customFrom" value="${esc(r.from || state.data?.meta.fromDate || today)}" max="${today}"><span class="muted">→</span><input class="input" type="date" id="customTo" value="${esc(r.to || today)}" max="${today}"></div>
      <div class="mrow"><button class="btn primary sm" data-apply-custom>Apply range</button></div>`;
  }
  function compareHtml() {
    const r = state.range;
    const m = state.data?.meta;
    const opt = (id, label) => `<button class="mi ${r.compare === id ? 'on' : ''}" data-compare="${id}"><span>${label}</span>${id === 'off' ? '<kbd>X</kbd>' : ''}</button>`;
    return opt('off', 'Disable comparison') + opt('previous', 'Previous period') + opt('yoy', 'Year over year') + opt('custom', 'Custom period') +
      `<div class="mrow"><input class="input" type="date" id="cmpFrom" value="${esc(r.compareFrom || m?.prevFromDate || '')}"><span class="muted">→</span><input class="input" type="date" id="cmpTo" value="${esc(r.compareTo || m?.prevToDate || '')}"><button class="btn sm" data-apply-cmp>Apply</button></div>
      <div class="sep"></div>
      <button class="mi ${r.match === 'dow' ? 'on' : ''}" data-match="dow"><span>Match day of week</span></button>
      <button class="mi ${r.match === 'date' ? 'on' : ''}" data-match="date"><span>Match exact date</span></button>
      ${m && m.compare !== 'off' ? `<div class="mh" style="text-transform:none;letter-spacing:0">Comparing with ${fmt.date(m.prevFromDate)} – ${fmt.date(m.prevToDate)}</div>` : ''}`;
  }
  function optionsHtml() {
    const m = state.data?.meta;
    const ints = (m?.intervals || []).map((g) => `<button class="mi ${m.granularity === g ? 'on' : ''}" data-interval="${g}"><span>${g[0].toUpperCase() + g.slice(1)}</span></button>`).join('');
    return `<div class="mh">Graph interval <kbd>I</kbd></div>${ints}<div class="sep"></div>
      <a class="mi" href="${esc(apiUrl('/api/export.csv', rangeParams()))}" download><span>Export leads (CSV)</span></a>
      <button class="mi" data-action="api"><span>Stats API</span></button>
      ${state.share ? '' : `<button class="mi" data-action="report-weekly"><span>Preview weekly report</span></button>
      <button class="mi" data-action="add-note"><span>Add chart note</span></button>`}
      <button class="mi" data-action="shortcuts"><span>Keyboard shortcuts</span><kbd>?</kbd></button>`;
  }
  function filterMenuHtml() {
    const groups = DIM_GROUPS.map(([g, keys]) => `<div class="mh">${g}</div>` + keys.map((k) => `<button class="mi" data-dim="${k}"><span>${DIMENSIONS[k]}</span></button>`).join('')).join('');
    const segs = state.segments.length && !state.share
      ? `<div class="sep"></div><div class="mh">Saved segments</div>` + state.segments.map((s) => `<button class="mi ${state.activeSegment?.id === s.id ? 'on' : ''}" data-segment="${s.id}"><span>★ ${esc(s.name)}</span><span class="x" data-del-segment="${s.id}" title="Delete segment">✕</span></button>`).join('')
      : '';
    return groups + segs;
  }

  async function openFilterModal(key, existingIndex = -1) {
    const ex = existingIndex >= 0 ? state.filters[existingIndex] : null;
    const op = ex?.op || 'is';
    const body = openModal(`Filter by ${DIMENSIONS[key]}`, `
      <div class="row-flex" style="margin-bottom:8px">
        <select class="select" id="fOp">${Object.entries(OP_LABEL).map(([k, v]) => `<option value="${k}" ${k === op ? 'selected' : ''}>${v}</option>`).join('')}</select>
        <input class="input" id="fSearch" placeholder="Search ${esc(DIMENSIONS[key].toLowerCase())}…" style="flex:1">
      </div>
      <div id="fTextWrap" class="field" hidden><label>Text to match</label><input class="input" id="fText" value="${esc(ex && /contain/.test(ex.op) ? ex.values.join(', ') : '')}" placeholder="e.g. bhk, pune"><span class="hint">Comma-separated. Case-insensitive.</span></div>
      <div class="value-list" id="fValues"><div class="muted small" style="padding:12px">Loading…</div></div>
      <div class="modal-actions"><button class="btn" data-close>Cancel</button><button class="btn primary" id="fApply">Apply filter</button></div>`);
    const selected = new Set(ex && !/contain/.test(ex.op) ? ex.values : []);
    const opSel = $('#fOp', body);
    const toggleMode = () => { const text = /contain/.test(opSel.value); $('#fTextWrap', body).hidden = !text; $('#fValues', body).hidden = text; $('#fSearch', body).hidden = text; };
    opSel.onchange = toggleMode; toggleMode();
    let timer;
    const loadValues = async () => {
      const list = await api('/api/values', { params: new URLSearchParams({ key, q: $('#fSearch', body).value }) });
      $('#fValues', body).innerHTML = list.length ? list.map((v) => `<label><input type="checkbox" value="${esc(v.name)}" ${selected.has(String(v.name)) ? 'checked' : ''}> ${esc(key === 'handledBy' ? HANDLER_LABEL[v.name] || v.name : v.name)}${v.leads != null ? `<span class="cnt">${fmt.int(v.leads)}</span>` : ''}</label>`).join('') : '<div class="muted small" style="padding:12px">No matches</div>';
    };
    $('#fSearch', body).oninput = () => { clearTimeout(timer); timer = setTimeout(loadValues, 150); };
    $('#fValues', body).onchange = (e) => { if (e.target.checked) selected.add(e.target.value); else selected.delete(e.target.value); };
    $('#fApply', body).onclick = () => {
      const o = opSel.value;
      const values = /contain/.test(o) ? $('#fText', body).value.split(',').map((s) => s.trim()).filter(Boolean) : [...selected];
      if (!values.length) return toast('Pick at least one value', 'warning');
      const f = { op: o, key, values };
      closeModal();
      if (existingIndex >= 0) { const next = state.filters.slice(); next[existingIndex] = f; setFilters(next); } else addFilter(f);
    };
    loadValues();
  }

  async function saveSegment() {
    const body = openModal('Save segment', `
      <div class="field"><label>Segment name</label><input class="input" id="segName" maxlength="60" placeholder="e.g. Hot Pune buyers"></div>
      <p class="small muted">${state.filters.map((f) => `${esc(DIMENSIONS[f.key])} ${OP_LABEL[f.op]} ${esc(f.values.join(' or '))}`).join(' · ')}</p>
      <p class="small muted">Segments are visible to everyone using this dashboard and can be used to lock shared links.</p>
      <div class="modal-actions"><button class="btn" data-close>Cancel</button><button class="btn primary" id="segSave">Save segment</button></div>`);
    $('#segSave', body).onclick = async () => {
      try {
        const seg = await api('/api/segments', { method: 'POST', body: { name: $('#segName', body).value, filters: state.filters } });
        state.segments.push(seg); state.activeSegment = seg;
        closeModal(); renderControls(); buildNav(); toast(`Saved segment “${seg.name}”`);
      } catch (e) { toast(e.message, 'critical'); }
    };
  }

  function shiftPeriod(dir) {
    const m = state.data?.meta;
    if (!m || state.range.period === 'realtime' || state.range.period === 'all') return;
    const toMs = (iso) => Date.parse(iso + 'T00:00:00Z');
    const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
    let from = toMs(m.fromDate), to = toMs(m.toDate);
    const p = state.range.period;
    if (['lastmonth', 'mtd', '12mo', 'ytd'].includes(p)) {
      const months = p === '12mo' || p === 'ytd' ? 12 : 1;
      const f = new Date(from); f.setUTCDate(1); f.setUTCMonth(f.getUTCMonth() + dir * months);
      const t = new Date(Date.UTC(f.getUTCFullYear(), f.getUTCMonth() + months, 0));
      from = f.getTime(); to = t.getTime();
    } else {
      const len = (to - from) / 864e5 + 1;
      from += dir * len * 864e5; to += dir * len * 864e5;
    }
    const today = toMs(new Date(Date.now() + 330 * 60e3).toISOString().slice(0, 10));
    if (from > today) return;
    setRange({ period: 'custom', from: iso(from), to: iso(Math.min(to, today)) });
  }

  // ───────────────────────── render: KPIs + main chart ─────────────────────────
  function renderKpis(d) {
    $('#kpis').innerHTML = Object.entries(d.kpis).map(([key, k]) => `
      <button class="kpi ${key === state.metric ? 'on' : ''}" data-metric="${key}">
        <div class="lbl" ${k.def ? `data-tip="${esc(k.def)}"` : ''}>${esc(k.label)}<span class="info">ⓘ</span></div>
        <div class="val">${fmtBy(k.fmt, k.value)}</div>
        <div class="prev">${compareOn() ? `${delta(k.value, k.prev, k.better)} <span>from ${fmtBy(k.fmt, k.prev)}</span>` : '&nbsp;'}</div>
      </button>`).join('');
  }

  const charts = {};
  function chartDefaults() {
    Chart.defaults.font.family = 'Inter, system-ui, sans-serif';
    Chart.defaults.font.size = 11.5;
    Chart.defaults.color = css('--muted');
    Chart.defaults.borderColor = css('--border');
  }
  const tooltipStyle = () => ({
    backgroundColor: css('--text'), titleColor: css('--surface'), bodyColor: css('--surface'), footerColor: css('--surface'),
    padding: 10, cornerRadius: 8, boxPadding: 4, usePointStyle: true, titleFont: { weight: '600' },
  });
  function makeChart(id, config) {
    if (charts[id]) charts[id].destroy();
    charts[id] = new Chart(document.getElementById(id), config);
    return charts[id];
  }
  const crosshair = {
    id: 'crosshair',
    afterDatasetsDraw(chart) {
      const a = chart.tooltip?.getActiveElements?.();
      if (!a || !a.length) return;
      const { ctx, chartArea } = chart;
      const x = a[0].element.x;
      ctx.save(); ctx.strokeStyle = css('--compare'); ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(x, chartArea.top); ctx.lineTo(x, chartArea.bottom); ctx.stroke(); ctx.restore();
    },
  };

  let noteMarkers = [];
  const annotationPlugin = {
    id: 'annotations',
    afterDraw(chart) {
      const m = state.data?.meta;
      noteMarkers = [];
      if (!m) return;
      const { ctx, chartArea, scales } = chart;
      const byIdx = new Map();
      for (const a of state.annotations) {
        const i = m.bucketStarts.findIndex((s, j) => a.t >= s && a.t < m.bucketEnds[j]);
        if (i < 0) continue;
        if (!byIdx.has(i)) byIdx.set(i, []);
        byIdx.get(i).push(a);
      }
      ctx.save();
      for (const [i, notes] of byIdx) {
        const x = scales.x.getPixelForValue(i);
        const y = chartArea.bottom;
        ctx.strokeStyle = css('--accent'); ctx.globalAlpha = 0.35; ctx.setLineDash([2, 3]); ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(x, chartArea.top); ctx.lineTo(x, y); ctx.stroke();
        ctx.globalAlpha = 1; ctx.setLineDash([]);
        ctx.fillStyle = css('--accent');
        ctx.beginPath(); ctx.moveTo(x, y - 9); ctx.lineTo(x - 6, y + 1); ctx.lineTo(x + 6, y + 1); ctx.closePath(); ctx.fill();
        noteMarkers.push({ x, y: y - 4, notes, index: i });
      }
      ctx.restore();
    },
  };
  function markerAt(canvas, e) {
    const r = canvas.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    return noteMarkers.find((mk) => Math.abs(mk.x - x) <= 9 && Math.abs(mk.y - y) <= 12);
  }

  function renderMainChart(d) {
    const k = d.kpis[state.metric] || d.kpis.leads;
    const s = d.series[state.metric] || d.series.leads;
    const m = d.meta;
    $('#mainTitle').textContent = k.label;
    $('#mainSub').textContent = `· ${m.label} · by ${m.granularity}`;
    $('#mainLegend').innerHTML = `<span><i style="background:var(--s1)"></i>${esc(m.fromDate === m.toDate ? fmt.date(m.fromDate) : `${fmt.date(m.fromDate)} – ${fmt.date(m.toDate)}`)}</span>` +
      (compareOn() ? `<span><i class="dash"></i>${esc(`${fmt.date(m.prevFromDate)} – ${fmt.date(m.prevToDate)}`)}</span>` : '');
    $('#noteHint').hidden = Boolean(state.share);
    const ctx = document.getElementById('mainChart').getContext('2d');
    const grad = ctx.createLinearGradient(0, 0, 0, 280);
    grad.addColorStop(0, css('--s1') + '33'); grad.addColorStop(1, css('--s1') + '00');
    const datasets = [{
      label: 'Current', data: s.cur, borderColor: css('--s1'), backgroundColor: grad, fill: true, borderWidth: 2, tension: 0.3,
      pointRadius: m.labels.length <= 2 ? 4 : 0, pointHoverRadius: 5, pointHoverBorderWidth: 2, pointHoverBorderColor: css('--surface'), pointBackgroundColor: css('--s1'), spanGaps: false,
    }];
    if (compareOn()) datasets.push({
      label: 'Comparison', data: s.prev.slice(0, m.labels.length), borderColor: css('--compare'), borderDash: [5, 4], borderWidth: 1.5, tension: 0.3,
      pointRadius: 0, pointHoverRadius: 4, pointBackgroundColor: css('--compare'), fill: false,
    });
    const chart = makeChart('mainChart', {
      type: 'line',
      data: { labels: m.labels, datasets },
      options: {
        maintainAspectRatio: false, animation: { duration: 250 },
        interaction: { mode: 'index', intersect: false },
        layout: { padding: { bottom: 4 } },
        scales: {
          x: { grid: { display: false }, ticks: { maxRotation: 0, autoSkipPadding: 18 } },
          y: { beginAtZero: true, grid: { color: css('--border') }, border: { display: false }, ticks: { maxTicksLimit: 5, callback: (v) => fmtBy(k.fmt === 'int' ? 'compact' : k.fmt, v) } },
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            ...tooltipStyle(),
            callbacks: {
              title: (items) => items.map((i) => (i.datasetIndex === 0 ? m.labels[i.dataIndex] : m.prevLabels[i.dataIndex])).filter(Boolean).join('  vs  '),
              label: (i) => ` ${i.datasetIndex === 0 ? m.labels[i.dataIndex] : m.prevLabels[i.dataIndex] || ''}: ${fmtBy(k.fmt, i.raw)}`,
              footer: (items) => {
                const out = [];
                if (items.length === 2) { const ch = pctChange(items[0].raw, items[1].raw); if (ch != null) out.push(`Change: ${ch >= 0 ? '+' : ''}${ch.toFixed(1)}%`); }
                const mk = noteMarkers.find((n) => n.index === items[0].dataIndex);
                if (mk) out.push(...mk.notes.map((n) => '▲ ' + n.text));
                return out;
              },
            },
          },
        },
      },
      plugins: [crosshair, annotationPlugin],
    });
    const canvas = chart.canvas;
    canvas.onmousemove = (e) => {
      const mk = markerAt(canvas, e);
      canvas.style.cursor = mk ? 'pointer' : 'default';
      if (mk) showTip(mk.notes.map((n) => `<b>${esc(new Date(n.t).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }))}</b> ${esc(n.text)}`).join('<br>'), e.clientX, e.clientY); else hideTip();
    };
    canvas.onmouseleave = hideTip;
    canvas.onclick = (e) => { const mk = markerAt(canvas, e); if (mk && !state.share) openNotesModal(mk.notes); };
    canvas.oncontextmenu = (e) => {
      if (state.share) return;
      e.preventDefault();
      const r = canvas.getBoundingClientRect();
      const idx = Math.round(chart.scales.x.getValueForPixel(e.clientX - r.left));
      const i = Math.max(0, Math.min(m.bucketStarts.length - 1, idx));
      openAddNote(m.bucketStarts[i] + Math.min(12 * 3600e3, (m.bucketEnds[i] - m.bucketStarts[i]) / 2));
    };
  }

  function openAddNote(t) {
    const local = new Date(t + 330 * 60e3).toISOString().slice(0, 10);
    const body = openModal('Add chart note', `
      <div class="field"><label>Date</label><input class="input" type="date" id="noteDate" value="${local}"></div>
      <div class="field"><label>Note</label><input class="input" id="noteText" maxlength="255" placeholder="e.g. Diwali campaign live, new Gemini prompt deployed"><span class="hint">Up to 255 characters. Notes are visible to everyone, including shared-link viewers.</span></div>
      <div class="modal-actions"><button class="btn" data-close>Cancel</button><button class="btn primary" id="noteSave">Add note</button></div>`);
    setTimeout(() => $('#noteText', body)?.focus(), 0);
    $('#noteSave', body).onclick = async () => {
      const ts = Date.parse($('#noteDate', body).value + 'T12:00:00+05:30');
      try {
        const a = await api('/api/annotations', { method: 'POST', body: { t: ts, text: $('#noteText', body).value } });
        state.annotations.push(a); closeModal(); renderMainChart(state.data); toast('Note added');
      } catch (e) { toast(e.message, 'critical'); }
    };
  }
  function openNotesModal(notes) {
    const body = openModal('Chart notes', notes.map((n) => `
      <div class="kv"><span class="k"><b>${esc(new Date(n.t).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }))}</b> · ${esc(n.text)}</span>
      <span class="row-flex"><button class="btn sm" data-edit-note="${n.id}">Edit</button><button class="btn sm danger" data-del-note="${n.id}">Delete</button></span></div>`).join(''));
    body.onclick = async (e) => {
      const del = e.target.closest('[data-del-note]');
      const ed = e.target.closest('[data-edit-note]');
      try {
        if (del) {
          await api('/api/annotations/' + del.dataset.delNote, { method: 'DELETE' });
          state.annotations = state.annotations.filter((a) => a.id !== del.dataset.delNote);
          closeModal(); renderMainChart(state.data); toast('Note deleted');
        } else if (ed) {
          const a = state.annotations.find((x) => x.id === ed.dataset.editNote);
          const txt = window.prompt('Edit note', a.text);
          if (txt == null) return;
          Object.assign(a, await api('/api/annotations/' + a.id, { method: 'PUT', body: { text: txt } }));
          closeModal(); renderMainChart(state.data);
        }
      } catch (err) { toast(err.message, 'critical'); }
    };
  }

  function renderSecondary(d) {
    const s = d.secondary;
    const items = [
      ['Lead → qualified', fmt.pct(s.qualRate), delta(s.qualRate, s.prevQualRate), 'share of leads AI qualified'],
      ['Lead → deal', fmt.pct(s.convRate, 2), delta(s.convRate, s.prevConvRate), 'end-to-end conversion'],
      ['Closed GMV', fmt.inr(s.revenue), delta(s.revenue, s.prevRevenue), 'property value of won deals'],
      ['AI resolution rate', fmt.pct(s.aiResolution), delta(s.aiResolution, s.prevAiResolution), 'engaged leads AI handled alone'],
      ['Human hours saved', fmt.int(s.savedHours) + ' h', delta(s.savedHours, s.prevSavedHours), 'AI replies × avg agent time'],
      ['Customer CSAT', s.csat == null ? '–' : s.csat.toFixed(2) + ' / 5', delta(s.csat, s.prevCsat), 'post-chat survey'],
    ];
    $('#secondary').innerHTML = items.map(([l, v, dl, sub]) => `<div class="stat"><div class="lbl">${l}</div><div class="val">${v}</div><div class="sub">${dl || ''} ${sub}</div></div>`).join('');
  }

  // ───────────────────────── bar lists + details view ─────────────────────────
  const LISTS = {
    sources: { tabs: [['source', 'Sources'], ['campaign', 'Campaigns'], ['channel', 'Channels']], sec: ['qualRate', 'Qual %', (v) => fmt.pct(v, 0)] },
    locations: { tabs: [['city', 'City'], ['locality', 'Locality'], ['project', 'Project'], ['language', 'Language']], sec: ['qualRate', 'Qual %', (v) => fmt.pct(v, 0)] },
    property: { tabs: [['propertyType', 'Type'], ['budget', 'Budget'], ['intent', 'Intent']], sec: ['visits', 'Visits', fmt.int] },
    topics: { tabs: [['topic', 'Topics'], ['language', 'Languages']], sec: ['qualRate', 'Qual %', (v) => fmt.pct(v, 0)] },
  };
  const isFilterable = (key) => !state.filters.some((f) => f.key === key && f.op === 'is') && !(state.data?.meta.lockedFilters || []).some((f) => f.key === key && f.op === 'is');

  function rowTip(i, total) {
    let html = `<b>${esc(i.name)}</b><br>${fmt.int(i.leads)} leads (${fmt.pct((i.leads / total) * 100)})`;
    if (compareOn() && i.prevLeads != null) { const ch = pctChange(i.leads, i.prevLeads); html += `<br>Comparison: ${fmt.int(i.prevLeads)}${ch != null ? ` (${ch >= 0 ? '+' : ''}${ch.toFixed(0)}%)` : ''}`; }
    if (i.qualified != null) html += `<br>${fmt.int(i.qualified)} qualified · ${fmt.int(i.visits)} visits · ${fmt.int(i.closed)} closed`;
    if (i.cpl) html += `<br>Cost per lead ${fmt.inr(i.cpl)}`;
    return html;
  }

  function barList(items, { key, sec, limit = 8, listId, filterable = true, label = 'Name', details = true }) {
    if (!items.length) return '<div class="muted small" style="padding:24px 0;text-align:center">No data for this selection</div>';
    const max = Math.max(...items.map((i) => i.leads), 1);
    const shown = state.expanded[listId] ? items : items.slice(0, limit);
    const total = items.reduce((a, i) => a + i.leads, 0) || 1;
    const rows = shown.map((i) => `<div class="row ${filterable ? '' : 'nofilter'}" ${filterable ? `data-filter="${key}" data-value="${esc(i.name)}"` : ''} data-tip="${esc(rowTip(i, total))}">
        <div class="bar" style="width:${Math.max(1.5, (i.leads / max) * 100)}%"></div>
        <span class="name">${esc(key === 'handledBy' ? HANDLER_LABEL[i.name] : i.name)}</span><span class="num">${fmt.int(i.leads)}</span><span class="sec">${sec[2](i[sec[0]], i)}</span></div>`).join('');
    const more = items.length > limit ? `<button class="more" data-expand="${listId}">${state.expanded[listId] ? 'Show less' : `Show all ${items.length}`}</button>` : '';
    const det = details ? `<button class="more" data-details="${key}">Details ↗</button>` : '';
    return `<div class="list-head"><span>${label}</span><span>Leads</span><span>${sec[1]}</span></div>${rows}<div class="list-actions">${more}${det}</div>`;
  }

  function renderList(name) {
    const cfg = LISTS[name];
    const tabEl = document.querySelector(`.tabs[data-list="${name}"]`);
    const active = state.tabs[name];
    tabEl.innerHTML = cfg.tabs.map(([k, l]) => `<button data-tab="${name}" data-key="${k}" class="${k === active ? 'on' : ''}">${l}</button>`).join('');
    const items = state.data.breakdowns[active] || [];
    const label = cfg.tabs.find((t) => t[0] === active)[1];
    $('#list-' + name).innerHTML = barList(items, { key: active, sec: cfg.sec, listId: name + active, label: label.replace(/s$/, ''), filterable: isFilterable(active) });
  }

  function openDetails(key) {
    const items = state.data.breakdowns[key] || [];
    const cmp = compareOn();
    const cols = [
      ['name', DIMENSIONS[key] || key, (v) => esc(key === 'handledBy' ? HANDLER_LABEL[v] : v)],
      ['leads', 'Leads', fmt.int],
      ...(cmp ? [['prevLeads', 'Comparison', fmt.int], ['_chg', 'Change', (v) => (v == null ? '–' : `${v >= 0 ? '+' : ''}${v.toFixed(0)}%`)]] : []),
      ['qualified', 'Qualified', fmt.int], ['qualRate', 'Qual %', (v) => fmt.pct(v, 1)], ['visits', 'Visits', fmt.int],
      ['closed', 'Closed', fmt.int], ['convRate', 'Conv %', (v) => fmt.pct(v, 2)], ['cpl', 'CPL', fmt.inr], ['costPerQualified', 'Cost / qualified', fmt.inr],
      ['revenue', 'GMV', fmt.inr], ['cost', 'AI cost', fmt.usd],
    ];
    const rows = items.map((i) => ({ ...i, _chg: pctChange(i.leads, i.prevLeads) }));
    let sortKey = 'leads', dir = -1, q = '';
    const body = openModal(`${DIMENSIONS[key] || key} · ${state.data.meta.label}`, `
      <div class="row-flex" style="margin-bottom:10px"><input class="input" id="detSearch" placeholder="Search…" style="flex:1"><button class="btn sm" id="detCsv">Download CSV</button></div>
      <div class="table-wrap" style="max-height:60vh"><table class="table details-table" id="detTable"></table></div>`, { wide: true });
    const val = (r) => r[sortKey] ?? -Infinity;
    const draw = () => {
      const list = rows.filter((r) => String(r.name).toLowerCase().includes(q)).sort((a, b) => dir * (val(a) > val(b) ? 1 : val(a) < val(b) ? -1 : 0));
      $('#detTable', body).innerHTML = `<thead><tr>${cols.map(([k, l], ci) => `<th class="th-sort ${ci ? 'r' : ''}" data-sort="${k}">${l}${sortKey === k ? (dir < 0 ? ' ↓' : ' ↑') : ''}</th>`).join('')}</tr></thead>
        <tbody>${list.map((r) => `<tr ${isFilterable(key) ? `data-filter="${key}" data-value="${esc(r.name)}" style="cursor:pointer"` : ''}>${cols.map(([k, , f], ci) => `<td class="${ci ? 'r' : ''}">${f(r[k])}</td>`).join('')}</tr>`).join('')}</tbody>`;
    };
    draw();
    $('#detSearch', body).oninput = (e) => { q = e.target.value.toLowerCase(); draw(); };
    $('#detTable', body).addEventListener('click', (e) => {
      const th = e.target.closest('[data-sort]');
      if (th) { if (sortKey === th.dataset.sort) dir = -dir; else { sortKey = th.dataset.sort; dir = -1; } draw(); e.stopPropagation(); }
    });
    $('#detCsv', body).onclick = () => {
      const lines = [cols.map((c) => c[1]), ...rows.map((r) => cols.map(([k]) => r[k] ?? ''))].map((l) => l.map((v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v)).join(','));
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' }));
      a.download = `${key}-${state.data.meta.fromDate}_${state.data.meta.toDate}.csv`;
      a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };
  }

  // ───────────────────────── goals + funnel ─────────────────────────
  function renderGoals(d) {
    const max = Math.max(...d.goals.map((g) => g.leads), 1);
    const filterable = isFilterable('goal');
    $('#goals').innerHTML = `<div class="list-head"><span>Goal</span><span>Leads</span><span>CR</span></div>` + d.goals.map((g) => {
      const tipHtml = `<b>${esc(g.name)}</b><br>${fmt.int(g.leads)} leads converted (${fmt.pct(g.convRate)} of all leads)` + (compareOn() ? `<br>Comparison: ${fmt.int(g.prevLeads)} (${fmt.pct(g.prevConvRate)})` : '') + (g.revenue ? `<br>Revenue: ${fmt.inr(g.revenue)}` : '');
      return `<div class="row ${filterable ? '' : 'nofilter'}" ${filterable ? `data-filter="goal" data-value="${esc(g.name)}"` : ''} data-tip="${esc(tipHtml)}">
        <div class="bar" style="width:${Math.max(1.5, (g.leads / max) * 100)}%"></div>
        <span class="name">${esc(g.name)}${g.revenue ? ` <span class="muted small">· ${fmt.inr(g.revenue)}</span>` : ''}</span><span class="num">${fmt.int(g.leads)}</span><span class="sec">${fmt.pct(g.convRate)}</span></div>`;
    }).join('');
  }

  function renderFunnel(d) {
    const f = d.funnel;
    $('#funnelSelect').innerHTML = f.available.map((x) => `<option value="${x.id}" ${x.id === f.id ? 'selected' : ''}>${esc(x.name)} (${x.steps} steps)</option>`).join('');
    const top = f.steps[0].count || 1;
    $('#funnel').innerHTML = f.steps.map((s, i) => {
      const w = (s.count / top) * 100;
      const prevCount = i > 0 ? f.steps[i - 1].count : 0;
      const step = i > 0 && prevCount ? (s.count / prevCount) * 100 : null;
      const tipHtml = `<b>${esc(s.stage)}</b><br>${fmt.int(s.count)} leads · ${fmt.pct(w)} of step 1` + (step != null ? `<br>${fmt.pct(step)} from previous step · ${fmt.int(prevCount - s.count)} dropped` : '') + (compareOn() ? `<br>Comparison: ${fmt.int(s.prev)}` : '');
      return (i > 0 ? `<div class="f-step">↳ ${fmt.pct(step, 0)} continue · ${fmt.int(prevCount - s.count)} dropped</div>` : '') +
        `<div class="f-row" data-tip="${esc(tipHtml)}"><span class="f-name">${esc(s.stage)}</span>
          <div class="f-track"><div class="f-fill" style="width:${Math.max(w, 0.6)}%"></div><span class="f-fill-label">${fmt.int(s.count)}</span></div>
          <span class="f-pct"><b>${fmt.pct(w, w < 10 ? 1 : 0)}</b>${compareOn() ? delta(s.count, s.prev) : ''}</span></div>`;
    }).join('');
    $('#funnelNote').innerHTML = `${f.type === 'flexible' ? 'Flexible: only first + last steps required' : 'Sequential'} · overall <b>${fmt.pct(f.conversion, 2)}</b>${compareOn() ? ` ${delta(f.conversion, f.prevConversion)}` : ''}`;
  }

  // ───────────────────────── AI vs human ─────────────────────────
  function renderAiVsHuman(d) {
    const a = d.aiVsHuman;
    $('#speed').innerHTML = `
      <div class="vs">
        <div class="side"><div class="who"><i style="background:var(--s1)"></i>AI agent</div><div class="big">${fmt.sec(a.aiFrt)}</div><div class="small muted">median first reply</div></div>
        <div class="x">vs</div>
        <div class="side"><div class="who"><i style="background:var(--s2)"></i>Human</div><div class="big">${fmt.sec(a.humanFrt)}</div><div class="small muted">median pickup</div></div>
      </div>
      <div class="callout">AI replies <b>${a.speedup ? fmt.int(a.speedup) + '× faster' : '–'}</b> and answered <b>${fmt.pct(a.afterHours.coverage, 0)}</b> of the ${fmt.int(a.afterHours.leads)} after-hours leads (${fmt.pct(a.afterHours.share, 0)} of all leads) in under a minute.</div>`;
    $('#frtLegend').innerHTML = '<span><i style="background:var(--s1)"></i>AI first reply</span><span><i style="background:var(--s2)"></i>Human pickup</span>';
    makeChart('frtChart', {
      type: 'bar',
      data: {
        labels: a.frtBuckets,
        datasets: [
          { label: 'AI first reply', data: a.frtDist.ai, backgroundColor: css('--s1'), borderRadius: 4, borderSkipped: 'bottom', barPercentage: 0.85, categoryPercentage: 0.7 },
          { label: 'Human pickup', data: a.frtDist.human, backgroundColor: css('--s2'), borderRadius: 4, borderSkipped: 'bottom', barPercentage: 0.85, categoryPercentage: 0.7 },
        ],
      },
      options: {
        maintainAspectRatio: false, animation: { duration: 250 },
        interaction: { mode: 'index', intersect: false },
        scales: { x: { grid: { display: false } }, y: { beginAtZero: true, max: 100, border: { display: false }, ticks: { callback: (v) => v + '%', maxTicksLimit: 5 } } },
        plugins: { legend: { display: false }, tooltip: { ...tooltipStyle(), callbacks: { label: (i) => ` ${i.dataset.label}: ${fmt.pct(i.raw)} of conversations` } } },
      },
    });
    $('#workload').innerHTML = `
      <div class="small muted">Outbound messages</div>
      <div class="split"><div style="width:${a.messages.aiShare || 0}%;background:var(--s1)"></div><div style="flex:1;background:var(--s2)"></div></div>
      <div class="split-legend"><span><b>${fmt.int(a.messages.ai)}</b> by AI (${fmt.pct(a.messages.aiShare, 0)})</span><span><b>${fmt.int(a.messages.human)}</b> by humans</span></div>
      <div style="margin-top:10px">
        <div class="kv"><span class="k">Inbound messages from leads</span><span class="v">${fmt.int(a.messages.inbound)}</span></div>
        <div class="kv"><span class="k">Agent hours spent in chat</span><span class="v">${fmt.int(a.hours.human)} h</span></div>
        <div class="kv"><span class="k">Agent hours saved by AI</span><span class="v">${fmt.int(a.hours.saved)} h <span class="muted small">≈ ${a.hours.fteSaved} FTE-months</span></span></div>
        <div class="kv"><span class="k">Gemini cost</span><span class="v">${fmt.inr(a.cost.aiInr)}</span></div>
        <div class="kv"><span class="k">Same work at agent cost</span><span class="v">${fmt.inr(a.cost.humanEquivalentInr)}</span></div>
        <div class="kv"><span class="k">Net saving</span><span class="v" style="color:var(--good)">${fmt.inr(a.cost.savingsInr)} <span class="small">(${a.cost.roi ?? '–'}× ROI)</span></span></div>
      </div>`;
    const dot = { ai: 'var(--s1)', hybrid: 'var(--accent)', human: 'var(--s2)' };
    $('#handlers').innerHTML = `<div class="table-wrap"><table class="table">
      <thead><tr><th>Handled by</th><th class="r">Leads</th><th class="r">Qualified</th><th class="r">Visit</th><th class="r">Won</th><th class="r">CSAT</th></tr></thead>
      <tbody>${a.handlers.map((h) => `<tr ${isFilterable('handledBy') ? `data-filter="handledBy" data-value="${h.key}" style="cursor:pointer"` : ''}>
        <td><span class="badge"><i style="background:${dot[h.key]}"></i>${h.label}</span></td>
        <td class="r">${fmt.int(h.leads)} <span class="sub">${fmt.pct(h.share, 0)}</span></td>
        <td class="r">${fmt.pct(h.qualRate, 0)}</td><td class="r">${fmt.pct(h.visitRate, 0)}</td><td class="r">${fmt.pct(h.convRate, 1)}</td>
        <td class="r">${h.csat ?? '–'}</td></tr>`).join('')}</tbody></table></div>
      <p class="small muted" style="margin:12px 0 0">AI handles the volume; hot leads get handed to humans after qualification, which is why “AI → Human” shows the highest win rate. AI resolution rate: <b>${fmt.pct(a.aiResolution, 0)}</b> of engaged leads.</p>`;
  }

  // ───────────────────────── tokens ─────────────────────────
  function renderTokens(d) {
    const t = d.tokens;
    $('#tokenStats').innerHTML = [
      ['Total tokens', fmt.compact(t.total), `${fmt.compact(t.input)} in · ${fmt.compact(t.output)} out`],
      ['Gemini cost', fmt.usd(t.costUsd), fmt.inr(t.costInr)],
      ['Cost per lead', fmt.inr(t.costPerLeadInr), 'AI only, all features'],
      ['Cost per qualified lead', fmt.inr(t.costPerQualifiedInr), 'AI only'],
      ['Tokens / conversation', fmt.compact(t.tokensPerConversation), 'avg per contacted lead'],
      ['Output share', fmt.pct(t.outputRatio), 'output is ~8× pricier'],
    ].map(([l, v, s]) => `<div class="stat"><div class="lbl">${l}</div><div class="val">${v}</div><div class="sub">${s}</div></div>`).join('');
    $('#tokLegend').innerHTML = '<span><i style="background:var(--s1)"></i>Input tokens</span><span><i style="background:var(--s3)"></i>Output tokens</span>';
    makeChart('tokChart', {
      type: 'bar',
      data: {
        labels: d.meta.labels,
        datasets: [
          { label: 'Input tokens', data: t.series.input, backgroundColor: css('--s1'), borderColor: css('--surface'), borderWidth: { top: 2 }, borderSkipped: 'bottom', stack: 't' },
          { label: 'Output tokens', data: t.series.output, backgroundColor: css('--s3'), borderRadius: { topLeft: 4, topRight: 4 }, borderSkipped: 'bottom', stack: 't' },
        ],
      },
      options: {
        maintainAspectRatio: false, animation: { duration: 250 },
        interaction: { mode: 'index', intersect: false },
        datasets: { bar: { barPercentage: 0.8, categoryPercentage: 0.85 } },
        scales: { x: { stacked: true, grid: { display: false }, ticks: { maxRotation: 0, autoSkipPadding: 14 } }, y: { stacked: true, beginAtZero: true, border: { display: false }, ticks: { maxTicksLimit: 5, callback: (v) => fmt.compact(v) } } },
        plugins: {
          legend: { display: false },
          tooltip: { ...tooltipStyle(), callbacks: { label: (i) => ` ${i.dataset.label}: ${fmt.compact(i.raw)}`, footer: (items) => 'Total: ' + fmt.compact(items.reduce((a, i) => a + i.raw, 0)) } },
        },
      },
    });
    const b = t.budget;
    const projPct = Math.min(100, (b.projectedUsd / b.monthlyUsd) * 100);
    const over = b.projectedUsd > b.monthlyUsd;
    $('#budget').innerHTML = `
      <div class="budget-big">${fmt.usd(b.mtdUsd)} <span class="muted" style="font-size:14px;font-weight:500">of ${fmt.usd(b.monthlyUsd)}</span></div>
      <div class="gauge" data-tip="${esc(`Spent ${fmt.pct(b.usedPct)} · projected ${fmt.usd(b.projectedUsd)} by month end`)}"><div class="used" style="width:${Math.min(100, b.usedPct)}%"></div><div class="proj" style="left:calc(${projPct}% - 1px)"></div></div>
      <div class="small muted">${fmt.pct(b.usedPct, 0)} used month-to-date · marker = projected</div>
      <div style="margin-top:14px">
        <div class="kv"><span class="k">Projected month end</span><span class="v" style="color:${over ? 'var(--bad)' : 'var(--good)'}">${over ? '▲ ' : '✓ '}${fmt.usd(b.projectedUsd)}</span></div>
        ${Object.entries(t.pricing).map(([m, p]) => `<div class="kv"><span class="k">${m}</span><span class="v small">$${p.in} in · $${p.out} out <span class="muted">/ 1M</span></span></div>`).join('')}
      </div>`;
    const maxF = Math.max(...t.byFeature.map((f) => f.cost), 0.0001);
    $('#features').innerHTML = `<div class="list-head"><span>Feature</span><span>Cost</span><span>Share</span></div>` + t.byFeature.map((f) =>
      `<div class="row nofilter" data-tip="${esc(`<b>${f.feature}</b><br>${fmt.int(f.requests)} calls<br>${fmt.compact(f.in)} input · ${fmt.compact(f.out)} output tokens`)}">
        <div class="bar" style="width:${Math.max(1.5, (f.cost / maxF) * 100)}%"></div>
        <span class="name">${esc(f.feature)}</span><span class="num">${fmt.usd(f.cost)}</span><span class="sec">${fmt.pct(f.costShare, 0)}</span></div>`).join('');
    $('#models').innerHTML = `<div class="table-wrap"><table class="table">
      <thead><tr><th>Model</th><th class="r">Calls</th><th class="r">Input</th><th class="r">Output</th><th class="r">Cost</th><th class="r">Share</th></tr></thead>
      <tbody>${t.byModel.map((m) => `<tr><td><b>${m.model}</b></td><td class="r">${fmt.int(m.requests)}</td><td class="r">${fmt.compact(m.in)}</td><td class="r">${fmt.compact(m.out)}</td><td class="r">${fmt.usd(m.cost)}</td><td class="r">${fmt.pct(m.costShare, 0)}</td></tr>`).join('')}</tbody></table></div>
      <p class="small muted" style="margin:12px 0 0">Flash handles routine replies; Pro is reserved for complex high-score conversations and human-handoff summaries. Pricing lives in <code>src/config.js</code>.</p>`;
  }

  // ───────────────────────── heatmap + quality ─────────────────────────
  function renderHeatmap(d) {
    const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const max = Math.max(1, ...d.heatmap.flat());
    const step = (v) => (v === 0 ? 0 : Math.min(7, 1 + Math.floor((v / max) * 6.999)));
    let html = '<span></span>' + Array.from({ length: 24 }, (_, h) => `<span class="hh">${h % 3 === 0 ? h : ''}</span>`).join('');
    d.heatmap.forEach((row, di) => {
      html += `<span class="hl">${days[di]}</span>` + row.map((v, h) => `<span class="hm" style="background:var(--seq-${step(v)})" data-tip="${days[di]} ${String(h).padStart(2, '0')}:00–${String(h + 1).padStart(2, '0')}:00<br><b>${fmt.int(v)}</b> leads"></span>`).join('');
    });
    $('#heatmap').innerHTML = html;
    const scale = document.getElementById('hmScale') || Object.assign(document.createElement('div'), { id: 'hmScale', className: 'hm-scale' });
    scale.innerHTML = 'Fewer ' + [1, 2, 3, 4, 5, 6, 7].map((i) => `<span style="background:var(--seq-${i})"></span>`).join('') + ' More';
    $('#heatmap').after(scale);
    $('#tzNote').textContent = `lead arrivals by hour · ${d.meta.timezone}`;
  }

  function renderQuality(d) {
    const temps = d.breakdowns.temperature;
    const total = temps.reduce((a, t) => a + t.leads, 0) || 1;
    const col = { Hot: 'var(--s8)', Warm: 'var(--s4)', Cold: 'var(--s1)' };
    $('#qualLegend').innerHTML = Object.entries(col).map(([k, c]) => `<span><i style="background:${c}"></i>${k}</span>`).join('');
    const filterable = isFilterable('temperature');
    $('#tempBar').innerHTML = `<div class="split" style="height:14px">${temps.map((t) => `<div style="width:${(t.leads / total) * 100}%;background:${col[t.name]};${filterable ? 'cursor:pointer' : ''}" ${filterable ? `data-filter="temperature" data-value="${t.name}"` : ''} data-tip="${esc(`<b>${t.name}</b> · ${fmt.int(t.leads)} leads (${fmt.pct((t.leads / total) * 100)})<br>${fmt.pct(t.convRate, 1)} close rate`)}"></div>`).join('')}</div>
      <div class="split-legend">${temps.map((t) => `<span><b>${fmt.pct((t.leads / total) * 100, 0)}</b> ${t.name.toLowerCase()} · ${fmt.pct(t.convRate, 1)} win</span>`).join('')}</div>`;
    makeChart('scoreChart', {
      type: 'bar',
      data: { labels: d.scoreHist.map((_, i) => `${i * 10}–${i * 10 + 9}`), datasets: [{ label: 'Leads', data: d.scoreHist, backgroundColor: d.scoreHist.map((_, i) => css(i >= 7 ? '--s8' : i >= 4 ? '--s4' : '--s1')), borderRadius: 4, borderSkipped: 'bottom', barPercentage: 0.92, categoryPercentage: 0.95 }] },
      options: {
        maintainAspectRatio: false, animation: { duration: 250 },
        scales: { x: { grid: { display: false }, title: { display: true, text: 'AI lead score' } }, y: { beginAtZero: true, border: { display: false }, ticks: { maxTicksLimit: 4, callback: (v) => fmt.compact(v) } } },
        plugins: { legend: { display: false }, tooltip: { ...tooltipStyle(), callbacks: { title: (i) => 'Score ' + i[0].label, label: (i) => ` ${fmt.int(i.raw)} leads` } } },
      },
    });
  }

  // ───────────────────────── agents, insights, leads ─────────────────────────
  function renderAgents(d) {
    const filterable = isFilterable('agent');
    $('#agents').innerHTML = `<thead><tr><th>Agent</th><th class="r">Leads</th><th class="r">Pickup</th><th class="r">Msgs</th><th class="r">Visits</th><th class="r">Won</th><th class="r">Win rate</th><th class="r">GMV</th><th class="r">CSAT</th></tr></thead>
      <tbody>${d.agents.length ? d.agents.map((a, i) => `<tr ${filterable ? `data-filter="agent" data-value="${esc(a.name)}" style="cursor:pointer"` : ''}>
        <td><span class="rank">${i + 1}</span>${esc(a.name)}</td><td class="r">${fmt.int(a.leads)}</td><td class="r">${fmt.sec(a.medianPickup)}</td><td class="r">${fmt.int(a.msgs)}</td>
        <td class="r">${fmt.int(a.visits)}</td><td class="r"><b>${fmt.int(a.closed)}</b></td><td class="r">${fmt.pct(a.winRate)}</td><td class="r">${fmt.inr(a.revenue)}</td><td class="r">${a.csat ?? '–'}</td></tr>`).join('')
      : '<tr><td colspan="9" class="muted" style="text-align:center;padding:24px">No human handoffs in this selection</td></tr>'}</tbody>`;
  }

  function renderInsights(d) {
    renderList('topics');
    const drops = d.breakdowns.dropReason;
    const total = Math.max(1, drops.reduce((a, x) => a + x.leads, 0));
    $('#list-drop').innerHTML = barList(drops, { key: 'dropReason', sec: ['leads', '% lost', (v) => fmt.pct((v / total) * 100, 0)], listId: 'drop', label: 'Reason', filterable: isFilterable('dropReason') });
  }

  const STAGE_COLOR = ['--muted', '--seq-3', '--seq-4', '--seq-5', '--accent', '--accent', '--s4', '--good'];
  let recent = [];
  function renderLeads() {
    const q = ($('#leadSearch').value || '').toLowerCase();
    const rows = recent.filter((l) => !q || [l.name, l.city, l.locality, l.source, l.channel, l.propertyType, l.stage, l.agent].join(' ').toLowerCase().includes(q));
    const scoreBg = (s) => (s >= 70 ? 'color-mix(in srgb, var(--s8) 18%, transparent)' : s >= 40 ? 'color-mix(in srgb, var(--s4) 20%, transparent)' : 'color-mix(in srgb, var(--s1) 16%, transparent)');
    $('#leads').innerHTML = `<thead><tr><th>Received</th><th>Lead</th><th>Source</th><th>Location</th><th>Requirement</th><th class="r">Score</th><th>Stage</th><th>Handled by</th><th class="r">AI reply</th><th class="r">Tokens</th><th class="r">AI cost</th></tr></thead>
      <tbody>${rows.length ? rows.map((l) => `<tr>
        <td><span title="${new Date(l.t).toLocaleString()}">${fmt.ago(l.t)}</span></td>
        <td><b>${esc(l.name)}</b><div class="sub">${esc(l.phone)} · ${esc(l.language)}</div></td>
        <td>${esc(l.source)}<div class="sub">${esc(l.channel)}</div></td>
        <td>${esc(l.locality)}<div class="sub">${esc(l.city)}</div></td>
        <td>${esc(l.propertyType)} · ${esc(l.intent)}<div class="sub">${esc(l.budget)} · ${esc(l.topic)}</div></td>
        <td class="r"><span class="score" style="background:${scoreBg(l.score)}">${l.score}</span></td>
        <td><span class="badge"><i style="background:var(${STAGE_COLOR[l.stageIdx]})"></i>${esc(l.stage)}</span></td>
        <td>${HANDLER_LABEL[l.handledBy]}${l.agent ? `<div class="sub">${esc(l.agent)}</div>` : ''}</td>
        <td class="r">${fmt.sec(l.aiFrtSec)}</td><td class="r">${fmt.compact(l.tokens)}</td><td class="r">₹${l.costInr.toFixed(2)}</td></tr>`).join('')
      : '<tr><td colspan="11" class="muted" style="text-align:center;padding:24px">No leads match</td></tr>'}</tbody>`;
  }

  // ───────────────────────── realtime + alerts ─────────────────────────
  async function pollRealtime() {
    try {
      const r = await api('/api/realtime');
      $('#liveCount').textContent = r.activeConversations;
      $('#livePill').title = `${r.activeConversations} active conversations · ${r.leadsLast30m} new leads and ${r.aiRepliesLast30m} AI replies in the last 30 min. Click for realtime (R).`;
      const initials = (n) => n.split(' ').map((x) => x[0]).join('').slice(0, 2);
      $('#live').innerHTML = r.events.map((e) => `<div class="ev"><div class="av">${esc(initials(e.name))}</div>
        <div><b>${esc(e.name)}</b> ${esc(e.text)}<div class="meta">${esc(e.source)} · ${esc(e.channel)} · ${esc(e.city)} · ${fmt.ago(e.t)}${e.aiFrtSec ? ` · replied in ${fmt.sec(e.aiFrtSec)}` : ''}</div></div></div>`).join('') || '<div class="muted small">No activity in the last 6 hours</div>';
    } catch { /* keep last state */ }
  }
  const dismissed = new Set(JSON.parse(ss.get('lp-dismissed') || '[]'));
  async function loadAlerts() {
    if (state.share) return;
    try {
      const list = (await api('/api/alerts')).filter((a) => !dismissed.has(a.id));
      $('#alerts').innerHTML = list.map((a) => `<div class="alert ${a.level}"><span><b>${esc(a.title)}</b>${esc(a.text)}</span><button class="close" data-dismiss="${a.id}" aria-label="Dismiss">✕</button></div>`).join('');
    } catch { /* ignore */ }
  }

  // ───────────────────────── settings: shared links, reports, alerts, segments ─────────────────────────
  async function openSettings(tab = 'links') {
    if (state.share) return;
    if (state.config?.adminRequired && !ls.get('lp-admin-key', '') && !(await askAdminKey())) return;
    const body = openModal('Settings', `<div class="mtabs">
      <button data-stab="links" class="${tab === 'links' ? 'on' : ''}">Shared links</button>
      <button data-stab="reports" class="${tab === 'reports' ? 'on' : ''}">Reports</button>
      <button data-stab="alerts" class="${tab === 'alerts' ? 'on' : ''}">Alerts</button>
      <button data-stab="segments" class="${tab === 'segments' ? 'on' : ''}">Segments</button></div><div id="stabBody"><div class="muted small">Loading…</div></div>`, { wide: true });
    body.querySelector('.mtabs').onclick = (e) => { const b = e.target.closest('[data-stab]'); if (b) openSettings(b.dataset.stab); };
    const host = $('#stabBody', body);
    try {
      if (tab === 'links') await renderLinksTab(host);
      if (tab === 'reports' || tab === 'alerts') await renderReportsTab(host, tab);
      if (tab === 'segments') renderSegmentsTab(host);
    } catch (e) { host.innerHTML = `<div class="alert critical">${esc(e.message)}</div>`; }
  }

  async function renderLinksTab(host) {
    const links = await api('/api/shared-links');
    const base = location.origin + '/share/';
    host.innerHTML = `
      <p class="small muted" style="margin-top:0">Shared links give read-only access without an account. Lock a link to a saved segment to share only part of your data (for example, one project with its developer). Links without a password can be embedded in another site.</p>
      ${links.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Name</th><th>Segment</th><th>Password</th><th></th></tr></thead><tbody>
        ${links.map((l) => `<tr><td><b>${esc(l.name)}</b><div class="sub">${esc(base + l.token)}</div></td><td>${esc(state.segments.find((s) => s.id === l.segmentId)?.name || '–')}</td><td>${l.hasPassword ? '🔒 yes' : 'no'}</td>
        <td class="r"><span class="row-flex" style="justify-content:flex-end"><button class="btn sm" data-copy="${esc(base + l.token)}">Copy link</button>${l.hasPassword ? '' : `<button class="btn sm" data-embed="${esc(base + l.token)}">Embed code</button>`}<button class="btn sm danger" data-del-link="${l.id}">Delete</button></span></td></tr>`).join('')}
      </tbody></table></div>` : '<p class="muted small">No shared links yet.</p>'}
      <div id="embedOut"></div>
      <h3 style="font-size:14px;margin:18px 0 10px">New shared link</h3>
      <div class="grid-3" style="margin-top:0">
        <div class="field"><label>Name (only you see this)</label><input class="input" id="slName" placeholder="e.g. Skyline developer view"></div>
        <div class="field"><label>Limit to segment</label><select class="select" id="slSeg"><option value="">All data</option>${state.segments.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></div>
        <div class="field"><label>Password (optional)</label><input class="input" id="slPw" type="password" autocomplete="new-password" placeholder="Leave blank for none"><span class="hint">Can't be changed later.</span></div>
      </div>
      <div class="modal-actions"><button class="btn primary" id="slCreate">Create shared link</button></div>`;
    host.onclick = async (e) => {
      const t = e.target;
      try {
        if (t.closest('#slCreate')) {
          await api('/api/shared-links', { method: 'POST', body: { name: $('#slName', host).value, segmentId: $('#slSeg', host).value || null, password: $('#slPw', host).value || undefined } });
          toast('Shared link created'); renderLinksTab(host);
        } else if (t.dataset.copy) {
          try { await navigator.clipboard.writeText(t.dataset.copy); toast('Link copied'); } catch { window.prompt('Copy this link', t.dataset.copy); }
        } else if (t.dataset.embed) {
          const code = `<iframe src="${t.dataset.embed}?embed=true&theme=light" scrolling="no" frameborder="0" loading="lazy" style="width:1px;min-width:100%;height:2400px;"></iframe>`;
          $('#embedOut', host).innerHTML = `<div class="field" style="margin-top:12px"><label>Embed code (theme=light|dark, any period/filter params also work)</label><div class="code">${esc(code)}</div></div>`;
        } else if (t.dataset.delLink) {
          if (!window.confirm('Delete this shared link? Anyone using it will lose access.')) return;
          await api('/api/shared-links/' + t.dataset.delLink, { method: 'DELETE' });
          toast('Shared link deleted'); renderLinksTab(host);
        }
      } catch (err) { toast(err.message, 'critical'); }
    };
  }

  async function renderReportsTab(host, tab) {
    const s = await api('/api/settings');
    if (tab === 'reports') {
      const r = s.reports;
      host.innerHTML = `
        <p class="small muted" style="margin-top:0">Weekly reports go out on Mondays at 09:00 IST and cover the last 7 days. Monthly reports go out on the 1st and cover the previous month. Slack delivery works now. Email delivery needs SMTP to be configured on the server.</p>
        <label class="toggle" style="margin-bottom:8px"><input type="checkbox" id="rWeekly" ${r.weekly ? 'checked' : ''}> <span>Weekly report</span></label><br>
        <label class="toggle" style="margin-bottom:14px"><input type="checkbox" id="rMonthly" ${r.monthly ? 'checked' : ''}> <span>Monthly report</span></label>
        <div class="field"><label>Email recipients</label><input class="input" id="rRecipients" value="${esc(r.recipients.join(', '))}" placeholder="sales@yourfirm.in, owner@yourfirm.in"><span class="hint">Comma-separated</span></div>
        <div class="field"><label>Slack incoming webhook ${r.slackWebhookSet ? '<span class="muted">(set, leave blank to keep)</span>' : ''}</label><input class="input" id="rSlack" type="password" placeholder="https://hooks.slack.com/services/…"><span class="hint">Also used for alert notifications. ${r.slackWebhookSet ? '<a href="#" id="rClearSlack">Remove webhook</a>' : ''}</span></div>
        <div class="modal-actions">
          <button class="btn" data-preview="weekly">Preview weekly</button>
          <button class="btn" data-preview="monthly">Preview monthly</button>
          <button class="btn" id="rTest">Send test to Slack</button>
          <button class="btn primary" id="rSave">Save</button>
        </div>`;
      host.onclick = async (e) => {
        try {
          const pv = e.target.closest('[data-preview]');
          if (pv) return openReportPreview(pv.dataset.preview);
          if (e.target.closest('#rSave')) {
            const reports = { weekly: $('#rWeekly', host).checked, monthly: $('#rMonthly', host).checked, recipients: $('#rRecipients', host).value.split(',').map((x) => x.trim()).filter(Boolean) };
            if ($('#rSlack', host).value.trim()) reports.slackWebhook = $('#rSlack', host).value.trim();
            await api('/api/settings', { method: 'PUT', body: { reports } }); toast('Report settings saved'); renderReportsTab(host, 'reports');
          } else if (e.target.closest('#rClearSlack')) {
            e.preventDefault(); await api('/api/settings', { method: 'PUT', body: { reports: { slackWebhook: '' } } }); toast('Webhook removed'); renderReportsTab(host, 'reports');
          } else if (e.target.closest('#rTest')) {
            await api('/api/reports/send-test', { method: 'POST', body: { kind: 'weekly' } }); toast('Test report sent to Slack');
          }
        } catch (err) { toast(err.message, 'critical'); }
      };
    } else {
      const a = s.alerts;
      host.innerHTML = `
        <p class="small muted" style="margin-top:0">These work like Plausible's traffic spike and drop notifications, but for leads and AI health. Active alerts show at the top of the dashboard. If a Slack webhook is set, they're also posted there, at most twice a day per alert.</p>
        <label class="toggle" style="margin-bottom:14px"><input type="checkbox" id="aOn" ${a.enabled ? 'checked' : ''}> <span>Alerts enabled</span></label>
        <div class="grid-2" style="margin-top:0">
          <div class="field"><label>Lead spike: leads in the last hour ≥</label><input class="input" type="number" min="0" id="aSpike" value="${a.leadSpikePerHour}"></div>
          <div class="field"><label>Lead drop: leads in the last 12h &lt;</label><input class="input" type="number" min="0" id="aDrop" value="${a.leadDrop12h}"></div>
          <div class="field"><label>Slow AI: median first reply (6h) &gt; seconds</label><input class="input" type="number" min="0" step="0.5" id="aFrt" value="${a.aiFrtMaxSec}"></div>
          <div class="field"><label>Gemini spend today &gt; USD</label><input class="input" type="number" min="0" step="0.1" id="aCost" value="${a.dailyCostMaxUsd}"></div>
        </div>
        <div class="field"><label>Email recipients</label><input class="input" id="aRecipients" value="${esc(a.recipients.join(', '))}" placeholder="ops@yourfirm.in"></div>
        <div class="modal-actions"><button class="btn primary" id="aSave">Save</button></div>`;
      host.onclick = async (e) => {
        if (!e.target.closest('#aSave')) return;
        try {
          await api('/api/settings', { method: 'PUT', body: { alerts: { enabled: $('#aOn', host).checked, leadSpikePerHour: $('#aSpike', host).value, leadDrop12h: $('#aDrop', host).value, aiFrtMaxSec: $('#aFrt', host).value, dailyCostMaxUsd: $('#aCost', host).value, recipients: $('#aRecipients', host).value.split(',').map((x) => x.trim()).filter(Boolean) } } });
          toast('Alert settings saved'); dismissed.clear(); ss.set('lp-dismissed', '[]'); loadAlerts();
        } catch (err) { toast(err.message, 'critical'); }
      };
    }
  }

  function renderSegmentsTab(host) {
    host.innerHTML = state.segments.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Segment</th><th>Filters</th><th></th></tr></thead><tbody>
      ${state.segments.map((s) => `<tr><td><b>${esc(s.name)}</b></td><td class="sub" style="white-space:normal">${s.filters.map((f) => `${esc(DIMENSIONS[f.key])} ${OP_LABEL[f.op]} ${esc(f.values.join(' or '))}`).join(' · ')}</td>
      <td class="r"><span class="row-flex" style="justify-content:flex-end"><button class="btn sm" data-open-seg="${s.id}">Open</button><button class="btn sm" data-rename-seg="${s.id}">Rename</button><button class="btn sm danger" data-del-seg="${s.id}">Delete</button></span></td></tr>`).join('')}
      </tbody></table></div>` : '<p class="muted small">No segments yet. Add filters, then click “★ Save segment”.</p>';
    host.onclick = async (e) => {
      const t = e.target;
      try {
        if (t.dataset.openSeg) { const s = state.segments.find((x) => x.id === t.dataset.openSeg); closeModal(); setFilters(s.filters.map((f) => ({ ...f }))); }
        if (t.dataset.renameSeg) {
          const s = state.segments.find((x) => x.id === t.dataset.renameSeg);
          const name = window.prompt('Segment name', s.name);
          if (!name) return;
          Object.assign(s, await api('/api/segments/' + s.id, { method: 'PUT', body: { name } })); renderSegmentsTab(host); renderControls();
        }
        if (t.dataset.delSeg) { await deleteSegment(t.dataset.delSeg); renderSegmentsTab(host); }
      } catch (err) { toast(err.message, 'critical'); }
    };
  }
  async function deleteSegment(id) {
    const s = state.segments.find((x) => x.id === id);
    if (!window.confirm(`Delete segment “${s.name}”? Shared links locked to it will show all data.`)) return;
    await api('/api/segments/' + id, { method: 'DELETE' });
    state.segments = state.segments.filter((x) => x.id !== id);
    state.activeSegment = matchSegment(); renderControls(); buildNav(); toast('Segment deleted');
  }

  function openShortcuts() {
    const rows = [...PERIOD_LIST.filter(Boolean).map(([, l, k]) => [k, l]), ['C', 'Custom range'], ['←', 'Previous period'], ['→', 'Next period'], ['X', 'Toggle comparison'], ['I', 'Graph interval / options'], ['G', 'Main menu'], ['0', 'All projects'], ['1–7', 'Switch project'], ['Esc', 'Clear filters / close'], ['/', 'Search recent leads'], ['?', 'This help']];
    openModal('Keyboard shortcuts', `<div class="kbd-grid">${rows.map(([k, l]) => `<div><span>${esc(l)}</span><kbd>${esc(k)}</kbd></div>`).join('')}</div>`);
  }

  function openApiHelp() {
    const sample = { metrics: ['leads', 'qualified', 'ai_cost_usd'], date_range: state.range.period === 'custom' ? [state.range.from, state.range.to] : state.range.period, dimensions: ['source'], filters: state.filters.map((f) => [f.op, f.key, f.values]), limit: 10 };
    const curl = `curl -X POST ${location.origin}/api/v2/query \\\n  -H 'Content-Type: application/json' \\\n  -d '${JSON.stringify(sample)}'`;
    const body = openModal('Stats API', `
      <p class="small muted" style="margin-top:0">This works like Plausible's Stats API v2 and uses the same filters as the dashboard. Use it for Looker Studio, Google Sheets scripts or your CRM. The query below matches your current view.</p>
      <div class="code">${esc(curl)}</div>
      <p class="small"><b>Metrics:</b> leads, qualified, site_visits, deals_closed, qualification_rate, conversion_rate, ai_first_response_sec, human_pickup_sec, handoff_rate, tokens, input_tokens, output_tokens, ai_cost_usd, revenue_inr, csat, human_hours_saved, ai_messages, human_messages</p>
      <p class="small"><b>Dimensions:</b> ${Object.keys(DIMENSIONS).join(', ')}, time:hour, time:day, time:week, time:month</p>
      <div class="modal-actions"><button class="btn primary" id="apiRun">Run this query</button></div><div id="apiOut"></div>`);
    $('#apiRun', body).onclick = async () => {
      try { const out = await api('/api/v2/query', { method: 'POST', body: sample }); $('#apiOut', body).innerHTML = `<div class="code" style="margin-top:12px;max-height:260px;overflow:auto">${esc(JSON.stringify(out, null, 2))}</div>`; } catch (e) { toast(e.message, 'critical'); }
    };
  }

  async function askSharePassword() {
    const body = openModal('Password required', `<p class="small muted" style="margin-top:0">This shared dashboard is password protected.</p>
      <div class="field"><label>Password</label><input class="input" type="password" id="spw" autocomplete="current-password"></div>
      <div class="modal-actions"><button class="btn primary" id="spwGo">View dashboard</button></div>`);
    const go = () => { state.share.password = $('#spw', body).value; ss.set('lp-share-pw-' + state.share.token, state.share.password); closeModal(); init(); };
    $('#spwGo', body).onclick = go;
    $('#spw', body).onkeydown = (e) => { if (e.key === 'Enter') go(); };
  }

  // ───────────────────────── theme ─────────────────────────
  const THEME_ICON = {
    system: '<svg viewBox="0 0 24 24" width="18" height="18"><rect x="3" y="4" width="18" height="13" rx="2" stroke="currentColor" stroke-width="1.8" fill="none"/><path d="M8 21h8M12 17v4" stroke="currentColor" stroke-width="1.8"/></svg>',
    light: '<svg viewBox="0 0 24 24" width="18" height="18"><circle cx="12" cy="12" r="4.5" fill="currentColor"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" stroke="currentColor" stroke-width="1.8"/></svg>',
    dark: '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" fill="currentColor"/></svg>',
  };
  const currentTheme = () => document.documentElement.dataset.theme || 'system';
  function paintThemeBtn() { const t = currentTheme(); $('#themeBtn').innerHTML = THEME_ICON[t]; $('#themeBtn').title = `Theme: ${t} (click to change)`; }

  // ───────────────────────── master render ─────────────────────────
  function render() {
    const d = state.data;
    if (!d) return;
    chartDefaults();
    renderControls();
    renderKpis(d);
    renderMainChart(d);
    renderSecondary(d);
    renderList('sources');
    renderGoals(d);
    renderFunnel(d);
    renderAiVsHuman(d);
    renderTokens(d);
    renderList('locations');
    renderList('property');
    renderHeatmap(d);
    renderQuality(d);
    renderAgents(d);
    renderInsights(d);
    recent = d.recent;
    renderLeads();
    $('#foot').innerHTML = `Showing ${fmt.int(d.kpis.leads.value)} of ${fmt.int(d.meta.totalLeadsInDb)} leads · ${esc(d.meta.label)} · ${d.meta.timezone} · <b>${state.config?.leadSource === 'api' ? 'Live database API' : 'Demo data'}</b> · updated ${new Date(d.meta.generatedAt).toLocaleTimeString()} · press <kbd>?</kbd> for shortcuts`;
  }

  // ───────────────────────── events ─────────────────────────
  document.addEventListener('click', (e) => {
    const t = e.target;
    if (t.closest('#navToggle')) return toggleNav();
    if (t.closest('#navScrim')) return closeNav();
    const na = t.closest('[data-nav-act]');
    if (na) return navAction(na.dataset.navAct);
    if (t.closest('[data-nav-sec]')) { if (!isWide()) closeNav(); return; }
    if (t.closest('#dateBtn')) return openMenu($('#dateBtn'), datePickerHtml(), onDateMenu);
    if (t.closest('#compareBtn')) return openMenu($('#compareBtn'), compareHtml(), onCompareMenu);
    if (t.closest('#optionsBtn')) return openMenu($('#optionsBtn'), optionsHtml(), onOptionsMenu);
    if (t.closest('#addFilterBtn')) return openMenu($('#addFilterBtn'), filterMenuHtml(), onFilterMenu);
    if (t.closest('#projectBtn')) return openMenu($('#projectBtn'), projectMenuHtml(), onProjectMenu);
    if (t.closest('#prevPeriod')) return shiftPeriod(-1);
    if (t.closest('#nextPeriod')) return shiftPeriod(1);
    if (t.closest('#livePill')) return setRange({ period: 'realtime' });
    if (t.closest('#settingsBtn')) return openSettings();
    if (t.closest('#saveSegmentBtn')) return saveSegment();
    if (t.closest('#clearFiltersBtn')) return setFilters([]);
    if (t.closest('#themeBtn')) {
      const order = ['system', 'light', 'dark'];
      const next = order[(order.indexOf(currentTheme()) + 1) % 3];
      if (next === 'system') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = next;
      try { if (next === 'system') localStorage.removeItem('lp-theme'); else localStorage.setItem('lp-theme', next); } catch { /* ignore */ }
      paintThemeBtn(); return render();
    }
    const dis = t.closest('[data-dismiss]');
    if (dis) { dismissed.add(dis.dataset.dismiss); ss.set('lp-dismissed', JSON.stringify([...dismissed])); return dis.closest('.alert').remove(); }
    const ef = t.closest('[data-edit-filter]');
    if (ef) { const i = +ef.dataset.editFilter; return openFilterModal(state.filters[i].key, i); }
    const rf = t.closest('[data-remove-filter]');
    if (rf) return removeFilter(+rf.dataset.removeFilter);
    if (t.closest('.menu') || t.closest('.modal-head')) return;
    const kpi = t.closest('[data-metric]');
    if (kpi) { state.metric = kpi.dataset.metric; syncUrl(); renderKpis(state.data); renderMainChart(state.data); return; }
    const tab = t.closest('[data-tab]');
    if (tab) { state.tabs[tab.dataset.tab] = tab.dataset.key; return renderList(tab.dataset.tab); }
    const ex = t.closest('[data-expand]');
    if (ex) { state.expanded[ex.dataset.expand] = !state.expanded[ex.dataset.expand]; return render(); }
    const det = t.closest('[data-details]');
    if (det) return openDetails(det.dataset.details);
    const f = t.closest('[data-filter]');
    if (f) { hideTip(); if (!modal.hidden) closeModal(); return addFilter({ op: 'is', key: f.dataset.filter, values: [f.dataset.value] }); }
  });

  function onDateMenu(e) {
    const p = e.target.closest('[data-period]');
    if (p) { closeMenu(); return setRange({ period: p.dataset.period, from: null, to: null }); }
    if (e.target.closest('[data-apply-custom]')) {
      const from = $('#customFrom').value, to = $('#customTo').value;
      if (!from || !to) return;
      closeMenu(); setRange({ period: 'custom', from, to });
    }
  }
  function onCompareMenu(e) {
    const applyCustom = () => { const from = $('#cmpFrom').value, to = $('#cmpTo').value; if (!from || !to) return; closeMenu(); setRange({ compare: 'custom', compareFrom: from, compareTo: to, interval: state.range.interval }); };
    const c = e.target.closest('[data-compare]');
    if (c) { if (c.dataset.compare === 'custom') return applyCustom(); closeMenu(); return setRange({ compare: c.dataset.compare, interval: state.range.interval }); }
    if (e.target.closest('[data-apply-cmp]')) return applyCustom();
    const m = e.target.closest('[data-match]');
    if (m) { closeMenu(); return setRange({ match: m.dataset.match, interval: state.range.interval }); }
  }
  function onOptionsMenu(e) {
    const g = e.target.closest('[data-interval]');
    if (g) { closeMenu(); return setRange({ interval: g.dataset.interval }); }
    const a = e.target.closest('[data-action]');
    if (!a) { if (e.target.closest('a')) closeMenu(); return; }
    closeMenu();
    if (a.dataset.action === 'shortcuts') openShortcuts();
    if (a.dataset.action === 'api') openApiHelp();
    if (a.dataset.action === 'report-weekly') openReportPreview('weekly');
    if (a.dataset.action === 'add-note') openAddNote(Date.now());
  }
  function onFilterMenu(e) {
    const del = e.target.closest('[data-del-segment]');
    if (del) { e.stopPropagation(); closeMenu(); return deleteSegment(del.dataset.delSegment); }
    const seg = e.target.closest('[data-segment]');
    if (seg) { const s = state.segments.find((x) => x.id === seg.dataset.segment); closeMenu(); return setFilters(s.filters.map((f) => ({ ...f }))); }
    const dim = e.target.closest('[data-dim]');
    if (dim) { closeMenu(); return openFilterModal(dim.dataset.dim); }
  }
  function projectMenuHtml() {
    const cur = state.filters.find((f) => f.key === 'project' && f.op === 'is' && f.values.length === 1)?.values[0];
    const counts = Object.fromEntries((state.data?.breakdowns.project || []).map((p) => [p.name, p.leads]));
    const projects = state.config?.projects || [];
    return `<button class="mi ${!cur ? 'on' : ''}" data-project=""><span>All projects <span class="muted small">(consolidated)</span></span><kbd>0</kbd></button><div class="sep"></div>` +
      projects.map((p, i) => `<button class="mi ${cur === p ? 'on' : ''}" data-project="${esc(p)}"><span>${esc(p)}${counts[p] != null ? ` <span class="muted small">${fmt.int(counts[p])}</span>` : ''}</span><kbd>${i + 1}</kbd></button>`).join('');
  }
  function setProject(name) {
    const rest = state.filters.filter((f) => f.key !== 'project');
    setFilters(name ? [{ op: 'is', key: 'project', values: [name] }, ...rest] : rest);
  }
  function onProjectMenu(e) { const p = e.target.closest('[data-project]'); if (p) { closeMenu(); setProject(p.dataset.project); } }

  $('#funnelSelect').addEventListener('change', (e) => { state.funnel = e.target.value; load(); });
  $('#leadSearch').addEventListener('input', renderLeads);
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (!document.documentElement.dataset.theme) render(); });

  document.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
    if (e.key === 'Escape') {
      if (!modal.hidden) return closeModal();
      if (!menu.hidden) return closeMenu();
      if (document.body.classList.contains('nav-open')) return closeNav();
      if (!typing && state.filters.length) return setFilters([]);
      return;
    }
    if (typing || !modal.hidden) return;
    const k = e.key.toLowerCase();
    if (k === '?') return openShortcuts();
    if (k === 'g') return toggleNav();
    if (k === '/') { e.preventDefault(); $('#leadSearch').focus(); $('#leadSearch').scrollIntoView({ block: 'center' }); return; }
    if (k === 'arrowleft') return shiftPeriod(-1);
    if (k === 'arrowright') return shiftPeriod(1);
    if (k === 'x') return setRange({ compare: state.range.compare === 'off' ? 'previous' : 'off', interval: state.range.interval });
    if (k === 'i') return openMenu($('#optionsBtn'), optionsHtml(), onOptionsMenu);
    if (k === 'c') return openMenu($('#dateBtn'), datePickerHtml(), onDateMenu);
    if (/^[0-9]$/.test(k)) { const projects = state.config?.projects || []; if (k === '0') return setProject(''); const p = projects[+k - 1]; if (p) setProject(p); return; }
    if (PERIOD_BY_KEY[k]) return setRange({ period: PERIOD_BY_KEY[k], from: null, to: null });
  });

  // ───────────────────────── boot ─────────────────────────
  let timers = [];
  async function init() {
    paintThemeBtn();
    if (ls.get('lp-nav-collapsed', false)) document.body.classList.add('nav-collapsed');
    buildNav();
    try {
      state.config = await api('/api/config');
    } catch (e) {
      if (e.status === 401 && state.share) return askSharePassword();
      if (e.status === 404 && state.share) { $('#app').innerHTML = '<div class="card" style="text-align:center;padding:48px">This shared link does not exist or was deleted.</div>'; return; }
    }
    if (state.config?.share) {
      $('#shareBanner').hidden = false;
      $('#shareBanner').innerHTML = `You're viewing <b>${esc(state.config.share.name)}</b>, a read-only shared dashboard${state.config.share.lockedFilters.length ? ', limited to a segment' : ''}.`;
    }
    const [segs, notes] = await Promise.all([state.share ? [] : api('/api/segments').catch(() => []), api('/api/annotations').catch(() => [])]);
    state.segments = segs; state.annotations = notes;
    state.activeSegment = matchSegment();
    buildNav();
    await load();
    initScrollSpy();
    if (location.hash) document.querySelector(location.hash)?.scrollIntoView();
    pollRealtime();
    loadAlerts();
    timers.forEach(clearInterval);
    timers = [
      setInterval(pollRealtime, 15000),
      setInterval(loadAlerts, 120000),
      setInterval(() => { if (!document.hidden && (state.config?.leadSource === 'api' || ['realtime', 'today'].includes(state.range.period))) load(); }, 30000),
    ];
  }
  init();
})();
