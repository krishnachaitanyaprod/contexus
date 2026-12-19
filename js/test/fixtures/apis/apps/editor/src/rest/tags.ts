import { createMutation, createQuery } from './hooks';

export const useBrowseTags = createQuery({ path: '/tags/' });
export const useAddTag = createMutation<{ name: string }>({ method: 'POST', path: () => '/tags/' });
export const useEditTag = createMutation<{ id: string }>({ method: 'PUT', path: ({ id }) => `/tags/${id}/` });
export const useDeleteTag = createMutation<string>({ method: 'DELETE', path: id => `/tags/${id}/` });
export const useMergeTag = createMutation<{ id: string }>({ method: 'POST', path: ({ id }) => `/tags/${id}/merge/` });
