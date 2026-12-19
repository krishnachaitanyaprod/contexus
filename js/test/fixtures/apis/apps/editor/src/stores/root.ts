import { defineStore } from 'pinia';

// The base address is only known when the page runs.
export const useRootStore = defineStore('root', () => ({ restApiContext: { baseUrl: window.BASE_PATH + 'rest' } }));
