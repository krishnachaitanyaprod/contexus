const API = 'https://api.example.com';

export async function api(path: string, init: RequestInit = {}) {
  const res = await fetch(`${API}${path}`, { credentials: 'include', ...init });
  return res.json();
}

export const getProfile = () => api('/me');
export const saveProfile = (body: unknown) => api('/me', { method: 'PUT', body: JSON.stringify(body) });

class Http {
  base = '';
  request = ({ path, method, ...rest }: { path: string; method?: string; body?: string }) => fetch(`${this.base}${path}`, { method, ...rest });
}

export class Shipments extends Http {
  track = (id: string) => this.request({ path: `/shipments/${id}/track`, method: 'GET' });
  cancel = (id: string) => this.request({ path: `/shipments/${id}`, method: 'DELETE' });
}
