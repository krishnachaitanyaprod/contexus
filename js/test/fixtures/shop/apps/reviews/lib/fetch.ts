export async function request(method: string, url: string) {
  return fetch(url, { method }).then(res => res.json());
}

export async function httpDelete(path: string) {
  return request('DELETE', path);
}
