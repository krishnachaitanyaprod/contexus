import { Queue, Worker } from 'bullmq';
import { prisma } from './db';
export const mail = new Queue('mail');
export async function send() { await mail.add('welcome', { id: 1 }); }
new Worker('mail', async (job) => { await prisma.audit.create({ data: { id: 3 } }); });
