import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('app_users', table => {
    table.uuid('id').primary();
    table.string('email');
    table.boolean('admin');
  });
  await knex.schema.createTable('app_sessions', table => {
    table.string('token').primary();
    table.uuid('user').references('id').inTable('app_users');
  });
}
