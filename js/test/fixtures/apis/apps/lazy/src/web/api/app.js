const express = require('../../shared/express');

module.exports = function setupApiApp() {
  const apiApp = express('api');
  apiApp.lazyUse('/admin/', require('./admin/app'));
  return apiApp;
};
