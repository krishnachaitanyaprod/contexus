export enum JobName {
  PhotoEmptyTrash = 'PhotoEmptyTrash',
  PhotoDelete = 'PhotoDelete',
  PhotoOrphan = 'PhotoOrphan',
}

export class JobRepository {
  async queue(item: { name: JobName; data: unknown }) { return item; }
  async queueAll(items: { name: JobName; data: unknown }[]) { return items; }
}

export class EventRepository {
  async emit(name: string, data: unknown) { return [name, data]; }
}
