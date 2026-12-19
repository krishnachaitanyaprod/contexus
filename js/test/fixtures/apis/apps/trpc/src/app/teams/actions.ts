'use server';
import { prisma } from '../../server/db';
import { requireSession } from '../../lib/session';
import { ensureInviteLink } from '../../lib/invites';

export async function leaveTeam(teamId: string) {
  const userId = await requireSession();
  await ensureInviteLink(teamId);
  await removeMember(teamId, userId);
}

async function removeMember(teamId: string, userId: string) {
  await prisma.member.deleteMany({ where: { teamId, id: userId } });
}
