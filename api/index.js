// Vercel entry: every /api request and /healthz runs the same Express app Render and `npm start` use.
module.exports = require('../server/app').app;
