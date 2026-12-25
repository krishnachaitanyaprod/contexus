import { EventEmitter } from 'node:events';
import { prisma } from './db';
const bus = new EventEmitter();
export function emit(name: string, payload?: unknown) { bus.emit(name, payload); }
export function on(name: string, h: (p: unknown) => void) { bus.on(name, h); }
on('order.placed', async (p) => { await prisma.audit.create({ data: { id: 1 } }); });
