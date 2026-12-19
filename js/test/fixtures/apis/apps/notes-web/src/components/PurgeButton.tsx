import { usePurgeNotesMutation } from '../generated/graphql';

export function PurgeButton() {
  const [purge] = usePurgeNotesMutation();
  return <button onClick={() => purge()}>Purge</button>;
}
