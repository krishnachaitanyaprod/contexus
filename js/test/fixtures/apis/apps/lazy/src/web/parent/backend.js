const express = require('../../shared/express');
const { BASE_API_PATH } = require('../../shared/paths');

module.exports = () => {
  const backendApp = express('backend');
  backendApp.lazyUse(BASE_API_PATH, require('../api'));
  return backendApp;
};
