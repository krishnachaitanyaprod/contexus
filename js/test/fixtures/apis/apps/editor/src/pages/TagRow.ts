import { useDeleteTag } from '../rest/tags';

export function TagRow(id: string) {
  const { mutate } = useDeleteTag();
  return { remove: () => mutate(id) };
}
