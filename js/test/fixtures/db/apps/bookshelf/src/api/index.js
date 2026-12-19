const apiKit = require('api-kit');

module.exports = {
  get notes() {
    return apiKit.pipeline(require('./notes'));
  },
};
