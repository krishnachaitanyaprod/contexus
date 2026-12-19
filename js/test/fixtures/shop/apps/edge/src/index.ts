import { Hono } from 'hono';
import { books } from './books';
import { authors } from './authors';

const app = new Hono().basePath('/v1');
app.route('/books', books);
app.on(['PURGE', 'DELETE'], '/cache', c => c.text('ok'));
for (const r of [authors]) app.route('/', r);

export default app;
