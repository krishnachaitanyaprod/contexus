import { cookies } from 'next/headers';

export async function requireSession(): Promise<string> {
  const id = (await cookies()).get('session')?.value;
  if (!id) throw new Error('Not signed in');
  return id;
}
