import { useCallback } from 'react';
import { httpDelete } from './fetch';
import { getApiUrl } from './url';

export function useApi() {
  return {
    del: useCallback(async (url: string) => httpDelete(getApiUrl(url)), []),
  };
}
