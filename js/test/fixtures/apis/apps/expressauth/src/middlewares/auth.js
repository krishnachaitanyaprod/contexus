const passport = require('passport');

const auth = (...rights) => async (req, res, next) => {
  return new Promise((resolve, reject) => {
    passport.authenticate('jwt', { session: false }, (err, user) => (err || !user ? reject(new Error('Please authenticate')) : resolve(rights)))(req, res, next);
  })
    .then(() => next())
    .catch((err) => next(err));
};

module.exports = auth;
