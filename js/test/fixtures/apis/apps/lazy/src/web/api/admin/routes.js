const express = require('../../../shared/express');
const api = require('../../../endpoints');
const { http, authAdmin } = require('../../../endpoints/framework');

module.exports = function apiRoutes() {
  const router = express.Router('admin api');
  router.get('/posts/:id', authAdmin, http(api.posts.read));
  router.delete('/posts/:id', authAdmin, http(api.posts.destroy));
  router.post('/uploads', authAdmin, saveUpload);
  return router;
};

function saveUpload(req, res) {
  const text = req.body.toString('utf8');
  res.json({ size: text.length });
}
