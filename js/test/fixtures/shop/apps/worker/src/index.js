const fastify = require('fastify')();

fastify.get('/jobs', async () => []);
fastify.listen({ port: Number(process.env.WORKER_PORT) });
