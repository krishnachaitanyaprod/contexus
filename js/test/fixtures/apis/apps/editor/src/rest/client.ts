const retry = (go: (url: string, init: RequestInit) => Promise<Response>) => (url: string, init: RequestInit) => go(url, init).catch(() => go(url, init));

class ApiClient {
  base = '/api/v2';

  fetch = async (path: string, method: string, data?: object) => {
    const send = (input: string, init: RequestInit) => fetch(input, init);
    let url: string;
    if (path.startsWith('http')) url = path;
    else url = this.base + path;
    const res = await retry(send)(url, { method, body: data ? JSON.stringify(data) : undefined });
    return res.json();
  };

  post = (path: string, data?: object) => this.fetch(path, 'POST', data);
  get = (path: string) => this.fetch(path, 'GET');
}

export const client = new ApiClient();
