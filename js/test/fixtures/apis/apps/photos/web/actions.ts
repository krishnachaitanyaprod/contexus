import { deletePhotosMutation } from './queries';

const executeMutation = async (make: () => { fn: (...a: any[]) => Promise<unknown> }, args: unknown[]) => make().fn(...args);

export const handleTrash = async (ids: string[]) => {
  await executeMutation(deletePhotosMutation, [{ photoBulkDeleteDto: { ids, force: false } }]);
};
