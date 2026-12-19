const express = require('express');
const rateLimit = require('express-rate-limit');
const lusca = require('lusca');
const userController = require('./controllers/user');
const notifier = require('./services/notifier');

const app = express();
app.get('/health', (req, res) => res.send('ok'));
const limiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 200 });
app.use(limiter);
app.use((req, res, next) => {
  if (req.path === '/upload') next();
  else lusca.csrf()(req, res, next);
});
app.use(lusca.xssProtection(true));
app.get('/join', userController.getJoin);
app.post('/join', userController.postJoin);
app.get('/profile', userController.getProfile);
app.get('/profile/unlink/:provider', userController.getUnlink);
app.post('/profile/delete', userController.postDeleteProfile);
app.post('/notify', async (req, res) => {
  await notifier.send(req.body.to);
  res.end();
});

module.exports = app;
