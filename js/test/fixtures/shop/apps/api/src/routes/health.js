const express = require('express');

module.exports = function healthRoutes() {
  const r = express.Router();
  r.get('/health', (req, res) => res.send('ok'));
  return r;
};
