import { initContract } from '@ts-rest/core';

const c = initContract();

export const contract = c.router({
  deleteDocument: { method: 'DELETE', path: '/api/v1/documents/:id', responses: {} },
  getDocument: { method: 'GET', path: '/api/v1/documents/:id', responses: {} },
});
