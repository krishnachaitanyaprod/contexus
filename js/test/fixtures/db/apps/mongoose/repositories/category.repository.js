const { BaseRepository } = require('./base.repository');
const Category = require('../models/Category');

class CategoryRepository extends BaseRepository {
  constructor() {
    super(Category);
  }

  async findByName(name) {
    return this.find({ name });
  }
}

module.exports = { CategoryRepository };
