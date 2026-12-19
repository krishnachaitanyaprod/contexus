import knex, { Knex } from 'knex';

export type Options = { knex?: Knex; accountability?: { user: string } };

/** Every collection's rows go through here: the subclass names the table. */
export class ItemsService {
  collection: string;
  knex: Knex;

  constructor(collection: string, options: Options = {}) {
    this.collection = collection;
    this.knex = options.knex ?? knex({ client: 'pg' });
  }

  async createOne(data: Record<string, unknown>) {
    const [id] = await this.knex.insert(data).into(this.collection).returning('id');
    return id;
  }

  async readOne(id: string) {
    return this.knex.select('*').from(this.collection).where({ id }).first();
  }

  async deleteOne(id: string) {
    await this.knex(this.collection).where({ id }).delete();
    return id;
  }
}
