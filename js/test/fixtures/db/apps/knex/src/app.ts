import express from 'express';
import knex from 'knex';
import { Kysely } from 'kysely';
import { TasksService } from './services/tasks';

const db = knex({ client: 'pg' });
const ky = new Kysely<any>({} as any);
const app = express();

app.delete('/projects/:id', async (req, res) => {
  await db('projects').where({ id: req.params.id }).del();
  res.sendStatus(204);
});
app.delete('/labels/:id', async (req, res) => {
  await ky.deleteFrom('labels').where('id', '=', req.params.id).execute();
  res.sendStatus(204);
});
app.get('/tasks', async (_req, res) => res.json(await db.select('*').from('tasks')));
app.post('/tasks', async (req, res) => {
  const service = new TasksService({ knex: db });
  res.json({ id: await service.createOne(req.body) });
});
app.delete('/tasks/:id', async (req, res) => {
  await new TasksService({ knex: db }).deleteOne(req.params.id);
  res.sendStatus(204);
});
// A check that writes: it runs before the route's own work.
async function auth(req: any, res: any, next: any) {
  const n = await db('sessions').where({ token: req.headers.authorization }).update({ last_seen: new Date() });
  if (!n) return res.sendStatus(401);
  next();
}
app.post('/projects/:id/archive', auth, async (req, res) => {
  await ky.updateTable('projects').set({ deleted_at: new Date() }).where('id', '=', req.params.id).execute();
  res.sendStatus(204);
});
app.post('/projects/:id/restore', async (req, res) => {
  await ky.updateTable('projects').set({ deleted_at: null }).where('id', '=', req.params.id).execute();
  res.sendStatus(204);
});
app.post('/projects/:id/toggle', async (req, res) => {
  await ky.updateTable('projects').set({ deleted_at: req.body.off ? new Date() : null }).where('id', '=', req.params.id).execute();
  res.sendStatus(204);
});
app.listen(3000);
