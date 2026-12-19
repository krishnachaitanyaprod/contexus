import { trpc } from '../utils/trpc';

export function DeleteTeam({ id }: { id: string }) {
  const remove = trpc.team.delete.useMutation();
  return <button onClick={() => remove.mutate({ teamId: id })}>Delete</button>;
}
