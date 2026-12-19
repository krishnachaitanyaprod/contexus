import { OnEvent, OnJob } from './decorators';
import { JobName, JobRepository } from './jobs';

export class TrashService {
  constructor(private jobRepository: JobRepository) {}

  @OnEvent({ name: 'PhotoDeleteAll' })
  async onPhotosDelete({ ids }: { ids: string[] }) {
    await this.jobRepository.queue({ name: JobName.PhotoEmptyTrash, data: { ids } });
  }

  @OnJob({ name: JobName.PhotoEmptyTrash, queue: 'background' })
  async handleEmptyTrash({ ids }: { ids: string[] }) {
    await this.jobRepository.queueAll(ids.map((id) => ({ name: JobName.PhotoDelete, data: { id } })));
  }
}
