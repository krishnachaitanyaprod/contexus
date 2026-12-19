// Every repository holds its model, given by the class that extends it.
class BaseRepository {
  constructor(model) {
    this._model = model;
  }

  async find(query) {
    return this._model.find(query);
  }

  async delete(query) {
    return this._model.deleteMany(query);
  }
}

module.exports = { BaseRepository };
