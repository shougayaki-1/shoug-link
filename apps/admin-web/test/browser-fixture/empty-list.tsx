import { createRoot } from 'react-dom/client';
import { AdminApp } from '../../src/AdminApp.tsx';
import type { ListQuery, ListLinks } from '../../src/features/links/list/model.ts';
import type { CreateLink } from '../../src/features/links/quick-create/model.ts';

const queries: ListQuery[] = [];
const fixture = { queries, createCalls: 0 };
Object.defineProperty(window, 'emptyListFixture', { value: fixture });
const listLinks: ListLinks = async query => {
  queries.push(query);
  if (query.q === 'failure') throw new Error('synthetic list read failed');
  if (query.q === 'pagination' && !query.cursor) return { items: [{ id: 'synthetic-one', title: 'サンプル', description: null, status: 'active',
    shortUrl: 'https://short.test/one', destinationUrl: 'https://example.test/one', revision: 1, etag: '"sample-one"' }], nextCursor: 'synthetic-page-two' };
  return { items: [], nextCursor: null };
};
const createLink: CreateLink = async () => {
  fixture.createCalls += 1;
  throw new Error('unexpected creation in a read-only journey');
};
const root = document.getElementById('root');
if (!root) throw Error('Fixture root missing');
createRoot(root).render(<AdminApp listLinks={listLinks} createLink={createLink} />);
