import { useMutation } from '@apollo/client';
import { PURGE_OLD } from '../queries';

export function AdminPanel() {
  const [run] = useMutation(PURGE_OLD);
  return <button onClick={() => run()}>Purge old notes</button>;
}
