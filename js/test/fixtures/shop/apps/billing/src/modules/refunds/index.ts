import type { FastifyPluginAsync } from 'fastify';

const refunds: FastifyPluginAsync = async fastify => {
  fastify.post('/', async () => ({}));
};

export default refunds;
