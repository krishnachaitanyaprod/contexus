import Router from 'koa-router';
import { Pool } from 'pg';
import Document from './models/Document';
import Star from './models/Star';
import Collection from './models/Collection';

const pool = new Pool();
const router = new Router();

router.post('/documents.delete', async (ctx) => {
  const doc = await Document.findByPk(ctx.request.body.id);
  await remove(doc!);
  await pool.query('DELETE FROM search_index WHERE document_id = $1', [ctx.request.body.id]);
  ctx.body = { ok: true };
});

router.post('/stars.delete', async (ctx) => {
  await Star.destroy({ where: { id: ctx.request.body.id } });
  ctx.body = { ok: true };
});

router.post('/collections.delete', async (ctx) => {
  const collection = await Collection.findByPkWithCtx(ctx.request.body.id);
  if (!collection) throw new Error('No such collection');
  await collection.destroyWithCtx(ctx);
  ctx.body = { ok: true };
});

router.post('/collections.archive', async (ctx) => {
  const collection = await Collection.findByPkWithCtx(ctx.request.body.id);
  if (!collection) throw new Error('No such collection');
  collection.name = 'archived';
  await collection.saveWithCtx(ctx, { name: 'archive' });
  ctx.body = { ok: true };
});

router.post('/collections.touch', async (ctx) => {
  const collection = await Collection.findByPkWithCtx(ctx.request.body.id);
  await collection!.save();
  ctx.body = { ok: true };
});

async function remove(document: Document) {
  await document.destroy();
}

export default router;
