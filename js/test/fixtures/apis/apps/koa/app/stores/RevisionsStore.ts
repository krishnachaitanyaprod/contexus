import Store, { RPCAction } from './base/Store';
import Revision from '../models/Revision';

export default class RevisionsStore extends Store<Revision> {
  actions = [RPCAction.List];

  constructor() {
    super(Revision);
  }
}
