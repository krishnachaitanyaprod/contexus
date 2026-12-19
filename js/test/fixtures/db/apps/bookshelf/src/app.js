const express = require('express');
const { http } = require('api-kit');
const api = require('./api');

const app = express();
const router = express.Router();
router.delete('/notes/:id', http(api.notes.destroy));
app.use('/api', router);

module.exports = app;
