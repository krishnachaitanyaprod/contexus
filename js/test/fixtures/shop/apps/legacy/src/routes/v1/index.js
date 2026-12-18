const express = require('express');
const userRoute = require('./user.route');
const statusRoute = require('./status.route');

const router = express.Router();

const defaultRoutes = [
  { path: '/users', route: userRoute },
  { path: '/status', route: statusRoute },
];

defaultRoutes.forEach((route) => {
  router.use(route.path, route.route);
});

module.exports = router;
