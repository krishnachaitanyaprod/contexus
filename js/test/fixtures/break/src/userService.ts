import { prisma } from './db';
export async function deleteUser(id: number) {
  await prisma.session.deleteMany({ where: { id } });
  await prisma.user.delete({ where: { id } });
}
