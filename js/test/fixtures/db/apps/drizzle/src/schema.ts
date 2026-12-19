import { pgTable, pgTableCreator, serial, text, integer } from 'drizzle-orm/pg-core';

const createTable = pgTableCreator((name) => `app_${name}`);

export const teams = pgTable('teams', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
});

export const members = createTable('members', {
  id: serial('id').primaryKey(),
  teamId: integer('team_id').references(() => teams.id, { onDelete: 'cascade' }),
});
