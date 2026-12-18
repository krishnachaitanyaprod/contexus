import { useEffect, useState } from 'react';

export function OrderView({ id }: { id: string }) {
  const [order, setOrder] = useState(null);
  useEffect(() => {
    fetch(`/api/orders/${id}`).then(r => r.json()).then(setOrder);
  }, [id]);
  return <div>{JSON.stringify(order)}</div>;
}
