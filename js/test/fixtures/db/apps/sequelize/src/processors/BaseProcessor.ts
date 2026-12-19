export interface ModelEvent { name: string; modelId: string }

export default abstract class BaseProcessor {
  // The events a processor is given.
  static applicableEvents: string[] = [];

  abstract perform(event: ModelEvent): Promise<void>;
}
