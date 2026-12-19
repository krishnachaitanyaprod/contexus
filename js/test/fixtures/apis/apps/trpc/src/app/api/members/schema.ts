import { z } from 'zod';

export const createMemberSchema = z.object({
  email: z.string().email(),
  role: z.enum(['admin', 'member']),
});
