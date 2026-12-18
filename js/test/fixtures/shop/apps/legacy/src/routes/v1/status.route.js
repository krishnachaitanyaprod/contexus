const express = require('express');

module.exports = express.Router().get('/', (req, res) => res.json({ ok: true }));
