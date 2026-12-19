class NotesService {
  constructor({ models }) {
    this.models = models;
  }

  async removeAll(ids) {
    for (const id of ids) await this.models.Note.destroy({ id });
  }
}

module.exports = NotesService;
