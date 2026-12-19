import { prisma } from './prisma';

export async function canDeleteReview(reviewId: string) {
  const review = await prisma.review.findUnique({ where: { id: reviewId } });
  return !!review;
}

export async function deleteReview(reviewId: string) {
  await prisma.reviewVote.deleteMany({ where: { reviewId } });
  if (process.env.KEEP_DELETED) return prisma.review.update({ where: { id: reviewId }, data: { deleted: true } });
  return prisma.review.delete({ where: { id: reviewId } });
}

export async function closeShop(shopId: string) {
  const reviews = await prisma.review.findMany({ where: { shopId } });
  for (const r of reviews) await deleteReview(r.id);
}
