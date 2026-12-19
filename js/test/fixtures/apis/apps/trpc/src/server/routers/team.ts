import { TRPCError } from '@trpc/server';
import { prisma } from '../db';
import { authedProcedure, publicProcedure, router } from '../trpc';

export const deleteTeamRoute = authedProcedure.mutation(async ({ input }: any) => {
  if (!input.teamId) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid team ID' });
  return prisma.team.delete({ where: { id: input.teamId } });
});

export const teamRouter = router({
  delete: deleteTeamRoute,
  member: {
    list: publicProcedure.query(async () => prisma.member.findMany()),
  },
});
