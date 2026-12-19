import type { Knex } from 'knex';
import { ItemsService } from './items';

async function validateRemainingAdmins(knex: Knex, keys: string[]): Promise<void> {
  const left = await knex('app_users').where('admin', true).whereNotIn('id', keys).count();
  if (!left) throw new Error('Cannot remove the last admin user');
}

export class UsersService extends ItemsService {
  constructor(knex: Knex) {
    super('app_users', knex);
  }

  override async deleteMany(keys: string[]): Promise<string[]> {
    await validateRemainingAdmins(this.knex, keys);
    await this.knex('app_sessions').whereIn('user', keys).delete();
    return super.deleteMany(keys);
  }
}

export class NotesService extends ItemsService {
  constructor(knex: Knex) {
    super('app_notes', knex);
  }

  override async deleteMany(keys: string[]): Promise<string[]> {
    await this.knex('app_notes').whereIn('id', keys).update({ archived: true });
    return keys;
  }
}
