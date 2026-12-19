import { canDeleteReview, deleteReview } from '../../../../lib/reviews';

export async function DELETE(_req: Request, { params }: { params: { reviewId: string } }) {
  if (!(await canDeleteReview(params.reviewId))) return new Response(null, { status: 403 });
  await deleteReview(params.reviewId);
  return Response.json({ ok: true });
}
