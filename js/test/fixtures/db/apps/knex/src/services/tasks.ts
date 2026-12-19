import { ItemsService, Options } from './items';

export class TasksService extends ItemsService {
  constructor(options: Options) {
    super('tasks', options);
  }
}
