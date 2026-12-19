import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>) {
  await db.schema.createTable('labels')
    .addColumn('id', 'serial', (col) => col.primaryKey())
    .addColumn('task_id', 'integer', (col) => col.references('tasks.id').onDelete('cascade').notNull())
    .execute();
  await sql`CREATE TRIGGER labels_audit AFTER DELETE ON labels FOR EACH ROW EXECUTE FUNCTION audit_label()`.execute(db);
}
