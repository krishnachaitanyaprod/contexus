import { createRoute } from '@hono/zod-openapi';
import { createRouter } from './lib';

const getAuthor = createRoute({ method: 'get', path: '/authors/{id}' });

export const authors = createRouter().openapi(getAuthor, c => c.json({}));
