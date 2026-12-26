import { z } from 'zod';

// Import before constructing schemas in runtimes that prohibit generated code.
// Even a caught Function constructor probe triggers a browser CSP violation.
z.config({ jitless: true });
