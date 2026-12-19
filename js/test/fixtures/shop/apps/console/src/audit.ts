import createClient from 'openapi-fetch';

const api = createClient({ baseUrl: 'https://audit.internal' });

export function auditTrail(id: string) {
  return api.GET('/audit/{id}/events', { params: { path: { id } } });
}
