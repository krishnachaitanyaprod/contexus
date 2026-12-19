import { OnJob } from './decorators';
import { env } from './env';
import { EventRepository, JobName, JobRepository } from './jobs';

export class PhotoService {
  constructor(private eventRepository: EventRepository, private jobRepository: JobRepository) {}

  async deleteAll(ids: string[], force: boolean) {
    await this.eventRepository.emit(force ? 'PhotoDeleteAll' : 'PhotoTrashAll', { ids });
    await this.jobRepository.queue({ name: JobName.PhotoOrphan, data: { ids } });
  }

  @OnJob({ name: JobName.PhotoDelete, queue: 'background' })
  async handlePhotoDeletion({ id }: { id: string }) {
    return `${env.PHOTO_BUCKET}/${id}`;
  }
}
