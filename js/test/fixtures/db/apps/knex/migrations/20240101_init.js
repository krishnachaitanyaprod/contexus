exports.up = async (knex) => {
  await knex.schema.createTable('projects', (t) => {
    t.increments('id');
    t.string('title').notNullable();
  });
  await knex.schema.createTable('tasks', (t) => {
    t.increments('id');
    t.integer('project_id').references('id').inTable('projects').onDelete('CASCADE');
  });
};
exports.down = async (knex) => { await knex.schema.dropTable('tasks'); await knex.schema.dropTable('projects'); };
