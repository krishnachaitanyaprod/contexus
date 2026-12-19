import pluralize from 'pluralize';
import { lowerFirst } from 'lodash';
import { client } from '../../utils/ApiClient';

export enum RPCAction { Info = 'info', List = 'list', Delete = 'delete' }

export default abstract class Store<T extends { id: string }> {
  actions = [RPCAction.Info, RPCAction.List, RPCAction.Delete];
  apiEndpoint: string;

  constructor(model: { modelName: string }) {
    if (!this.apiEndpoint) this.apiEndpoint = pluralize(lowerFirst(model.modelName));
  }

  async delete(item: T) {
    if (!this.actions.includes(RPCAction.Delete)) {
      throw new Error('Cannot delete');
    }
    await client.post(`/${this.apiEndpoint}.delete`, { id: item.id });
  }

  async list() {
    await client.post(`/${this.apiEndpoint}.list`, {});
  }
}
