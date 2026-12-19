import axios from 'axios';
import type { AxiosRequestConfig, Method } from 'axios';

type RequestConfig = { method: Method; baseURL: string; endpoint: string; data?: unknown };

// The config is taken apart in the body, and the address handed on through two more helpers.
export async function requestResponse(config: RequestConfig) {
  const { method, baseURL, endpoint, data } = config;
  const options: AxiosRequestConfig = { method, url: endpoint, baseURL };
  if (data) options.data = data;
  return await axios.request(options);
}

export async function request(config: RequestConfig) {
  const response = await requestResponse(config);
  return response.data;
}

export async function makeRestApiRequest<T>(context: { baseUrl: string }, method: Method, endpoint: string, data?: unknown) {
  return (await request({ method, baseURL: context.baseUrl, endpoint, data })) as T;
}
