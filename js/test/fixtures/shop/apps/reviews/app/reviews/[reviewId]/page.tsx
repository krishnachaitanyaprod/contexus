import { ReviewDeleteButton } from './ReviewDeleteButton';

export default function ReviewPage({ params }: { params: { reviewId: string } }) {
  return <ReviewDeleteButton reviewId={params.reviewId} />;
}
