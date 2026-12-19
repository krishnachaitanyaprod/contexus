class ApiClient {
  baseUrl = '/api';

  async post(path: string, data: object) {
    return fetch(this.baseUrl + path, { method: 'POST', body: JSON.stringify(data) });
  }
}

export const client = new ApiClient();
