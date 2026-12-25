import express from 'express';
import { prisma } from './db';
import { emit } from './events';
const app = express();
app.delete('/admin/users/:id', async (req, res) => {
  const { deleteUser } = await import('./userService');
  await deleteUser(Number(req.params.id));
  res.sendStatus(204);
});
app.post('/orders', async (req, res) => {
  await prisma.order.create({ data: { id: 1 } });
  emit('order.placed', { id: 1 });
  res.sendStatus(201);
});
const sales = (req: any, res: any) => res.json([]);
const rebuild = (req: any, res: any) => res.json([]);
const table = [
  { method: 'get', path: '/reports/sales', h: sales },
  { method: 'post', path: '/reports/rebuild', h: rebuild },
] as const;
for (const t of table) app[t.method](t.path, t.h);
for (const m of ['put', 'patch'] as const) app[m](`/settings/${m}`, (req, res) => res.json({}));
app.post('/refunds', async (req, res) => {
  const tbl = 'order' as const;
  await prisma[tbl].update({ where: { id: 1 }, data: {} });
  await prisma['refund'].create({ data: { id: 2 } });
  res.sendStatus(201);
});
app.listen(3000);
app.put('/admin/users/:id', async (req, res) => {
  const m = await import('./userService');
  await m.deleteUser(1);
  import('./userService').then(x => x.deleteUser(2));
  res.end();
});
