import Fastify from 'fastify';
const f = Fastify();
f.get('/f/one', async () => 1);
f.register(import('./fplugin'), { prefix: '/f/ext' });
f.listen({ port: 3001 });
