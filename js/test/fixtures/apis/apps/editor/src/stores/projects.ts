import { client } from '../rest/client';

export async function archiveProject(id: string) {
  await client.post('/projects.archive', { id });
}
