const models = require('../models');

const controller = {
  docName: 'notes',
  destroy: {
    statusCode: 204,
    permissions: true,
    async query(frame) {
      return models.Note.destroy({ id: frame.options.id, require: true });
    },
  },
};

module.exports = controller;
