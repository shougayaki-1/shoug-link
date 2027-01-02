import {z} from 'zod';

// Continuations carry only the public projection's ordering coordinate and
// a fingerprint of the selected tool/filters, never a grant or a raw URL.
export const mcpCursor=z.string().max(140).regex(/^(0|[1-9][0-9]{0,14})\.[a-f0-9-]{36}\.[a-f0-9]{64}$/);
export const mcpPageFields={more:z.boolean(),nextCursor:mcpCursor.optional()};
