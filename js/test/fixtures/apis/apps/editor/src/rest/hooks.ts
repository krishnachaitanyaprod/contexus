import { client } from './client';

interface Described<T> { method?: string; path: string | ((input: T) => string) }

export function createMutation<T>(d: Described<T>) {
  return () => ({ mutate: (input: T) => client.fetch(typeof d.path === 'string' ? d.path : d.path(input), d.method ?? 'POST') });
}

export function createQuery(d: { path: string }) {
  return () => client.fetch(d.path, 'GET');
}
