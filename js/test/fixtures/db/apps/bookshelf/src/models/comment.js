const bookshelf = require('../db');

const Comment = bookshelf.Model.extend({
  tableName: 'comments',
  onSaving(model) {
    model.set('edited', true);
  },
});

module.exports = { Comment: bookshelf.model('Comment', Comment) };
