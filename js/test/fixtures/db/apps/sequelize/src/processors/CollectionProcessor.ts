import BaseProcessor, { ModelEvent } from './BaseProcessor';
import Star from '../models/Star';
import Revision from '../models/Revision';

export default class CollectionProcessor extends BaseProcessor {
  static applicableEvents = ['collections.delete', 'collections.archive', 'collections.update'];

  async perform(event: ModelEvent) {
    switch (event.name) {
      case 'collections.delete':
        await Star.destroy({ where: { documentId: event.modelId } });
        break;
      case 'collections.archive':
      case 'collections.update':
        await Revision.destroy({ where: { documentId: event.modelId } });
        break;
    }
  }
}
