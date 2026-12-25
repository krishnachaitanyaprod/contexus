import type { FastifyInstance } from 'fastify';
export default async function plugin(f: FastifyInstance) {
  f.get('/four', async () => 4);
}
