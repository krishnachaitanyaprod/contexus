import { useApi } from '../../../lib/useApi';

export function ReviewDeleteButton({ reviewId }: { reviewId: string }) {
  const { del } = useApi();
  return <button onClick={() => del(`/reviews/${reviewId}`)}>Delete</button>;
}
