'use strict';
// Vercel serverless entry: every /api/* request (and /share/*) is handled by the same router as server.js.
module.exports = require('../server').handler;
