import { OrderView } from '../../../components/OrderView';

export default function OrderPage({ params }: { params: { id: string } }) {
  return <OrderView id={params.id} />;
}
