import { prisma } from '../server/db';

export async function ensureInviteLink(teamId: string) {
  const found = await prisma.invite.findFirst({ where: { teamId } });
  return found ?? prisma.invite.create({ data: { id: crypto.randomUUID(), teamId } });
}
