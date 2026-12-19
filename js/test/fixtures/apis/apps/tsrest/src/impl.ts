import { tsr } from '@ts-rest/serverless/fetch';
import { contract } from './contract';

const withApiToken = (handler: (args: any) => Promise<unknown>) => async (args: any) => handler(args);

export const implementation = tsr.router(contract, {
  deleteDocument: withApiToken(async ({ params }) => {
    if (!params.id) throw new Error('Document not found');
    return { status: 200, body: params.id };
  }),
  getDocument: async ({ params }: any) => ({ status: 200, body: params.id }),
});
