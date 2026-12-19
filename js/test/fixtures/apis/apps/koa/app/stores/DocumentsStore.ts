import Store from './base/Store';
import Document from '../models/Document';

export default class DocumentsStore extends Store<Document> {
  constructor() {
    super(Document);
  }

  async remove(item: Document) {
    await this.delete(item);
  }
}
