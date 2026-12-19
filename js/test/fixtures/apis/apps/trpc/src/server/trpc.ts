import { initTRPC, TRPCError } from '@trpc/server';

const t = initTRPC.create();
const isAuthed = t.middleware(({ ctx, next }: any) => {
  if (!ctx.user) throw new TRPCError({ code: 'UNAUTHORIZED' });
  return next();
});

export const router = t.router;
export const publicProcedure = t.procedure;
export const authedProcedure = t.procedure.use(isAuthed);
