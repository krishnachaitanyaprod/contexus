import { defineStore } from 'pinia';
import { makeRestApiRequest } from '../rest/utils';
import { useRootStore } from './root';

export const useWorkflowsStore = defineStore('workflows', () => {
  const rootStore = useRootStore();

  async function deleteWorkflow(id: string) {
    await makeRestApiRequest(rootStore.restApiContext, 'DELETE', `/workflows/${id}`);
  }

  return { deleteWorkflow };
});
