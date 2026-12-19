const express = require('express');

// The app's own wrapper: every call makes a new app, with a way to mount a part only when it is first used.
module.exports = (name) => {
  const app = express();
  app.set('name', name);
  app.lazyUse = function lazyUse(mountPath, requireFn) {
    app.use(mountPath, (req, res, next) => requireFn()(req, res, next));
  };
  return app;
};

module.exports.Router = (name) => {
  const router = express.Router();
  return router;
};
