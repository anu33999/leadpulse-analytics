'use strict';

/**
 * Business + pricing configuration. Everything that would differ between
 * environments (or that finance will want to tweak) lives here.
 */
module.exports = {
  // All bucketing (days, hours, heatmap) is done in IST regardless of server TZ.
  tzOffsetMinutes: 330,
  timezoneLabel: 'IST',

  // Gemini pricing, USD per 1M tokens. Update when Google changes list prices.
  pricing: {
    'gemini-2.5-flash': { in: 0.30, out: 2.50 },
    'gemini-2.5-pro': { in: 1.25, out: 10.0 },
    'text-embedding-004': { in: 0.15, out: 0 },
  },
  usdToInr: 84,

  // Used for "human time saved" and "equivalent human cost" estimates.
  humanMinutesPerMessage: 2.5,
  agentHourlyCostInr: 350,

  // Business hours used for after-hours coverage + human pickup modelling.
  businessHours: { start: 9, end: 20 },

  // Monthly Gemini budget (USD) for the burn-down / projection card.
  monthlyAiBudgetUsd: 40,

  // Optional shared secret for POST /api/events (set INGEST_TOKEN env var).
  ingestToken: process.env.INGEST_TOKEN || '',
};
