import type { Knex } from 'knex';

export class ItemsService {
  collection: string;
  knex: Knex;

  constructor(collection: string, knex: Knex) {
    this.collection = collection;
    this.knex = knex;
  }

  async deleteOne(key: string): Promise<string> {
    await this.deleteMany([key]);
    return key;
  }

  async deleteMany(keys: string[]): Promise<string[]> {
    await this.knex.transaction(async trx => {
      await trx(this.collection).whereIn('id', keys).delete();
    });
    return keys;
  }
}
