const bookshelf = require('../db');

let Note;
Note = bookshelf.Model.extend(
  {
    tableName: 'notes',
    onDestroying(model) {
      return model.related('tags').detach();
    },
  },
  {
    destroy: async function destroy(options) {
      // Raw knex: the Comment model's hooks do not run for this.
      await bookshelf.knex('comments').where('note_id', options.id).update('note_id', null);
      return bookshelf.Model.destroy.call(this, options);
    },
  },
);

module.exports = { Note: bookshelf.model('Note', Note) };
