import { Hono } from 'hono';

export const books = new Hono()
  .get('/', c => c.json([]))
  .post('/', c => c.json({}, 201))
  .get('/:id', c => c.json({}));
