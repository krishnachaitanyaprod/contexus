import Fastify from 'fastify';
import AutoLoad from '@fastify/autoload';
import { join } from 'node:path';
import invoices from './routes/invoices';

const app = Fastify({ logger: true });

app.register(invoices, { prefix: '/invoices' });
app.register(async api => {
  api.get('/status', async () => ({ ok: true }));
}, { prefix: '/internal' });
app.register(AutoLoad, { dir: join(__dirname, 'modules'), options: { prefix: '/v2' } });

app.listen({ port: 3000 });
