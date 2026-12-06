import { z } from 'zod';

/**
 * Who a signed-in call acts for. A session stores it, so its schema is the
 * JSON form. It has no session id: signing out acts on the token at the edge.
 */
export const callerSchema = z.object({ userId: z.string().min(1) });

export type Caller = z.infer<typeof callerSchema>;
