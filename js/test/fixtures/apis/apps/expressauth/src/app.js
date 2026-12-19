const express = require('express');
const passport = require('passport');
const { Strategy: LocalStrategy } = require('passport-local');
const { jwtStrategy } = require('./config/passport');
const routes = require('./routes');

const app = express();
passport.use('jwt', jwtStrategy);
passport.use(new LocalStrategy({ usernameField: 'email' }, function checkPassword(email, password, done) {
  if (!password) return done(null, false);
  return done(null, { email });
}));
app.use('/v1', routes);

module.exports = app;
