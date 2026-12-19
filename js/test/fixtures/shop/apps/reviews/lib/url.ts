// More than one return: the reader cannot work out what comes in front of the path.
export function getApiUrl(url: string) {
  if (/^https?:\/\//.test(url)) return url;
  const base = process.env.NEXT_PUBLIC_API_URL || '/api';
  return `${base.replace(/\/+$/, '')}/${url.replace(/^\/+/, '')}`;
}
