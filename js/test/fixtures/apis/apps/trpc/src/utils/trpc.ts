import { createTRPCReact, httpBatchLink } from '@trpc/react-query';
import type { AppRouter } from '../server/root';

export const trpc = createTRPCReact<AppRouter>();
export const links = [httpBatchLink({ url: '/api/trpc' })];
