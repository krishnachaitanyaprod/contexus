import type { FastifyInstance } from 'fastify';

export default async function invoices(fastify: FastifyInstance) {
  fastify.get('/', { schema: {} }, async () => []);
  fastify.route({ method: ['PUT', 'PATCH'], url: '/:id', handler: updateInvoice });
}

async function updateInvoice() {
  return {};
}
