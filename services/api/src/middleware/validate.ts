import type { ZodType } from 'zod';
import { badRequest } from '../lib/errors';

/** Parses input with a Zod schema, turning failures into a 400 with field details. */
export function parse<T>(schema: ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    const details = result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
    const first = details[0];
    throw badRequest(first ? `${first.path || 'body'}: ${first.message}` : 'Invalid request', details);
  }
  return result.data;
}
