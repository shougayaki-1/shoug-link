import type { ListLinks, ListItem, ListQuery } from '../../src/features/links/list/model.ts';

const queries: ListQuery[] = [];
const initial: ListItem = {
  id: 'one', title: '最初のリンク', description: null, status: 'active',
  shortUrl: 'https://short.test/one', destinationUrl: 'https://target.test/item?token=sample#private',
  etag: '"one"', revision: 1,
};

export const listFixture = { queries, created: false, finish: () => {} };
const id = '019c181a-0000-7000-8000-000000000099';
export const receipt = { id, revision: 1, etag: '"sl-' + id + '-v1"', slug: 'abc123', shortUrl: 'https://short.test/abc123' };
export const listLinks: ListLinks = async query => {
  queries.push(query);
  if (query.q === '失敗' && queries.filter(item => item.q === query.q).length === 1) {
    throw { status: 403, body: 'hidden sample' };
  }
  if (query.q === '遅い') await new Promise<void>(resolve => { listFixture.finish = resolve; });
  if (query.q === '空') return { items: [], nextCursor: null };
  const item = { ...initial, status: query.status ?? initial.status, title: query.q || initial.title };
  if (query.cursor) return {
    items: [{ ...item, title: '次のリンク', shortUrl: 'https://short.test/two', id: 'two' }],
    nextCursor: null,
  };
  if (listFixture.created && (!query.q || query.q === receipt.slug) && !query.status) return {
    items: [{ ...initial, ...receipt, title: '新しいリンク' }, item],
    nextCursor: null,
  };
  return { items: [item], nextCursor: 'synthetic-cursor' };
};
