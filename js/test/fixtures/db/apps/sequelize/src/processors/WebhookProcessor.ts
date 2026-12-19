import BaseProcessor, { ModelEvent } from './BaseProcessor';

export default class WebhookProcessor extends BaseProcessor {
  static applicableEvents = ['*'];

  async perform(event: ModelEvent) {
    await fetch('https://hooks.example.com/outline', { method: 'POST', body: JSON.stringify(event) });
  }
}
