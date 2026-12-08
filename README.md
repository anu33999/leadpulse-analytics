# LeadPulse – Step 3: Analytics dashboard

The analytics layer of the real-estate automation:

```
① Lead capture (99acres, MagicBricks, Housing.com, Google Ads, FB/IG, website…)
        ↓
② AI automation (ChatbotX inbox + Gemini replies, scoring, handoff)
        ↓  POST /api/events
③ Analytics  ← this project
```

The layout follows Plausible's dashboard: a clickable KPI strip, one main graph with a dashed previous-period line, and bar lists you can click to filter. Every panel uses the same period and filters.

## Run

```bash
cd realestate-analytics
npm start            # or: node server.js   → http://localhost:4180
```

It needs Node 18 or newer and has **no dependencies**. Chart.js loads from cdnjs. On boot the server builds about 34k deterministic dummy leads covering 2 years.

## What's on the dashboard

| Section | Metrics |
|---|---|
| **KPI strip** (click one to graph it) | Total leads · Qualified · Site visits booked · Deals closed · AI first-response time · Human handoff rate · Gemini tokens · AI cost. Each one shows the change vs the previous period. |
| **Secondary stats** | Lead→qualified %, lead→deal %, closed GMV, AI resolution rate, human hours saved, CSAT |
| **Lead sources** | Sources / Campaigns / Channels, with lead count, qualification %, cost per lead (in tooltip) |
| **Conversion funnel** | Captured → AI replied → Engaged → Qualified → Visit booked → Visit done → Negotiation → Closed, with step conversion and change vs the previous period |
| **AI vs Human** | Median AI reply vs human pickup, speed-up factor, after-hours coverage, first-response-time distribution, message split, agent hours spent/saved, Gemini cost vs equivalent agent cost (ROI), outcomes and CSAT for AI only / AI→Human / Human only |
| **Gemini usage** | Total/input/output tokens, cost (USD + ₹), cost per lead / per qualified lead, tokens per conversation, stacked tokens-over-time chart, monthly budget burn and month-end projection, cost by feature (reply generation, scraper extraction, intent classification, scoring, handoff summary, RAG), cost by model |
| **Demand** | City / locality / language, property type / budget / intent, arrival heatmap (weekday × hour, IST), lead-score histogram and hot/warm/cold split with win rates |
| **Team & conversations** | Agent leaderboard (pickup time, visits, wins, win rate, GMV, CSAT), live activity feed (every 15s), what leads ask about, drop-off reasons |
| **Recent leads** | Searchable table with source, requirement, score, stage, handler, AI reply time, tokens and cost per lead |

The page also has period presets (Today → 12M), a compare toggle, filters stored in the URL so views can be shared, CSV export of the filtered leads, light and dark themes, and a mobile layout.

## Features adapted from Plausible's docs

| Plausible feature | In LeadPulse |
|---|---|
| Date picker + keyboard shortcuts | Realtime, Today, Yesterday, 7/28/30/91 days, Month to date, Last month, Year to date, 6/12 months, All time, custom range. Use ‹ › or ← → to step through periods. Press `?` for the full list. |
| Compare stats | Previous period, year over year, or a custom period. Choose match day of week or match exact date. While a period is still running, it's compared like-for-like (e.g. today so far vs yesterday up to the same time). |
| Graph interval | Minute, hour, day, week or month, depending on the range (⋮ menu or `I`) |
| Realtime dashboard | Last 30 minutes by minute, refreshes every 30s. Click the live-chats pill or press `R`. |
| Filters & segments | **＋ Filter** → pick a dimension, then is / is not / contains / does not contain, with a searchable multi-select. Click a pill to edit it. `Esc` clears all. **★ Save segment** saves the current filters for reuse. |
| Consolidated view | Project switcher in the top bar (`0` = all projects, `1–7` = one project) |
| Goals | Brochure downloaded, Price list requested, Call requested, Home loan enquiry, Site visit booked, Booking amount paid (with revenue). Click a goal to filter by it. |
| Funnels | Full sales, AI qualification, Site visit → deal (sequential) and Brochure → booking (flexible), with comparison values |
| Annotations | Right-click the main chart to add a note. ▲ markers show existing notes: hover to read, click to edit or delete. |
| Details view | **Details ↗** on any list opens a full table you can sort, search and download as CSV. Row tooltips show comparison values. |
| Metric definitions | Hover ⓘ on any KPI |
| Shared links & embed | Settings → Shared links. Read-only `/share/<token>` link, optional password (scrypt-hashed), optional lock to a segment. Links without a password can be embedded via `?embed=true&theme=light`. |
| Email / Slack reports | Settings → Reports. Weekly (Mon 09:00 IST) and monthly (1st). Preview the HTML email, or send to a Slack webhook. **Email delivery needs SMTP, which isn't wired up yet.** |
| Spike / drop notifications | Settings → Alerts. Lead spike, lead drop, slow AI replies, daily Gemini spend. Shown as banners and posted to Slack at most twice a day. |
| Stats API v2 | `POST /api/v2/query` (⋮ → Stats API shows a ready-to-run query for the current view) |
| Theme | System / light / dark |

**Main menu.** A sidebar on desktop (collapsible, `G`), or a ☰ drawer on mobile. It links to every section and highlights the one you're scrolled to. It also has entries for realtime, segments, shared links, reports, alerts, notes, CSV export, the Stats API and keyboard shortcuts.

### More endpoints

`GET /api/config` · `GET /api/values?key=city&q=pu` · `GET|POST /api/segments` · `PUT|DELETE /api/segments/:id` · `GET|POST /api/annotations` · `PUT|DELETE /api/annotations/:id` · `GET|POST /api/shared-links` · `DELETE /api/shared-links/:id` · `GET|PUT /api/settings` · `GET /api/alerts` · `GET /api/reports/preview?kind=weekly|monthly` · `POST /api/reports/send-test` · `POST /api/v2/query`

Dashboard and Stats API filters use Plausible's format: `?f=is,source,99acres|MagicBricks&f=is_not,city,Pune`, and `"filters": [["is","city",["Pune"]]]` in the API.

With DATABASE_URL configured, Postgres stores settings, segments, notes and shared links. Local runs without a database use data/store.json for settings.

```bash
curl -X POST http://localhost:4180/api/v2/query -H 'Content-Type: application/json' \
  -d '{"metrics":["leads","qualified","ai_cost_usd"],"date_range":"30d","dimensions":["source"],"filters":[["is","city",["Pune"]]]}'
```

## API

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/dashboard?period=30d&source=99acres&city=Pune` | Full dashboard payload. Filters: `source, campaign, channel, city, locality, language, propertyType, intent, budget, temperature, handledBy, agent, topic, dropReason` |
| GET | `/api/realtime` | Active conversations plus the latest events |
| GET | `/api/export.csv?period=…&…` | Filtered lead export |
| POST | `/api/events` | **Ingest from Step 2** |
| GET | `/api/health` | Liveness check and lead count |

### Connecting Step 2 (ChatbotX + Gemini)

Send a webhook or HTTP action from the ChatbotX flow (or your Gemini worker) each time a lead is created or updated. Records are **upserted by `id`**, so send the same id again whenever the stage, messages or token counts change.

```bash
curl -X POST http://localhost:4180/api/events \
  -H 'Content-Type: application/json' \
  -H 'X-Ingest-Token: $INGEST_TOKEN' \
  -d '{
    "lead": {
      "id": "cbx_contact_123",
      "createdAt": "2026-12-08T10:15:00+05:30",
      "name": "Rohan Kulkarni",
      "source": "99acres", "campaign": "Featured listing", "channel": "WhatsApp",
      "city": "Pune", "locality": "Baner", "language": "English",
      "propertyType": "2 BHK", "intent": "Buy", "budget": "₹50L – 1Cr",
      "score": 78, "stage": 4, "handledBy": "hybrid", "agent": "Priya Sharma",
      "aiFrtSec": 4.2, "humanFrtSec": 840,
      "aiMessages": 9, "humanMessages": 5, "inboundMessages": 12, "humanMinutes": 14,
      "topic": "Site visit booking", "csat": 5,
      "tokens": [
        { "feature": "Reply generation", "model": "gemini-2.5-flash", "input": 18400, "output": 1900 },
        { "feature": "Handoff summary",  "model": "gemini-2.5-pro",   "input": 4200,  "output": 260 }
      ]
    }
  }'
```

* `stage`: 0 captured · 1 AI replied · 2 engaged · 3 qualified · 4 visit booked · 5 visit done · 6 negotiation · 7 closed
* `handledBy`: `ai` | `hybrid` (AI then human) | `human`
* Token counts come from Gemini's `usageMetadata.promptTokenCount` / `candidatesTokenCount`
* You can also post an array, or `{ "leads": [...] }`
* If the `INGEST_TOKEN` env var is set, requests must send it in `X-Ingest-Token`

## Project layout

```
server.js            HTTP server: static files + JSON API (no deps)
src/config.js        Gemini pricing, ₹ rate, agent cost, budget, business hours, timezone
src/constants.js     Sources, cities, property types, agents, funnel stages, features
src/generator.js     Deterministic dummy-data generator + payload normaliser for /api/events
src/aggregate.js     All metric calculations (pure functions; swap for SQL later)
src/time.js          IST-aware bucketing helpers
public/              index.html · styles.css · app.js (vanilla JS + Chart.js)
```

## Going to production

1. **Storage.** The current Neon Postgres database is for demo use. Configure your production database when it is available.
2. **Turn off dummy data.** Remove the `generate()` call in `server.js` once real events are flowing.
3. **Auth.** Put the dashboard behind a login, and set `INGEST_TOKEN`.
4. **Pricing.** Check the Gemini prices in `src/config.js` against Google's current list.

## Deploying to Vercel

The repo deploys to Vercel as-is. Vercel detects `server.js` and runs its exported request handler as a Node function. That handler serves the API, `/share/*` and the static files in `public/`.

Set these environment variables in Vercel (Project → Settings → Environment Variables):

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Postgres connection string for the current environment. The demo uses Neon. |
| `ADMIN_KEY` | Protects dashboard editing when the live lead API is configured. In demo mode anyone with the dashboard URL can edit. |
| `INGEST_TOKEN` | Step 2 must send this as `X-Ingest-Token` when posting to `/api/events` |

Limits on Vercel's serverless platform:
- Generated demo leads are rebuilt on cold start. Postgres persists ingested leads and saved settings across restarts when DATABASE_URL is configured.
- The built-in weekly/monthly report scheduler only runs with `node server.js`. On Vercel, use a Vercel Cron job.

## Live lead database API

Set `LEADS_API_URL` in the server environment to an HTTPS endpoint returning a complete JSON snapshot as an array or as `{"leads":[...]}`. Each lead needs a unique string ID and either an ISO timestamp in `createdAt` or epoch milliseconds in `t`. Other fields follow the Step 2 lead format above. Set `LEADS_API_TOKEN` for bearer authentication and redeploy. Keep credentials server-side.

When enabled, this endpoint supplies all dashboard leads. Each successful snapshot replaces the previous one, including deletions. Active dashboard views refresh every 30 seconds. The server reuses successful reads for 15 seconds per instance. A failed refresh returns HTTP 503. Neon continues to store dashboard settings. Leave the URL unset for the demo.
