import { listFixture, listLinks } from './list.tsx';
import { internalCreate } from '../../src/features/links/quick-create/internal.ts';
import { createRoot } from 'react-dom/client';
import { AdminApp } from '../../src/AdminApp.tsx';
import type { CreateInput, CreateOutcome } from '../../src/features/links/quick-create/model.ts';

type FixtureState = { calls: CreateInput[]; clipboard: string | null };
const fixture: FixtureState = { calls: [], clipboard: null };

Object.defineProperty(window, 'quickCreateFixture', { value: fixture });

const scenario = new URLSearchParams(location.search).get('scenario');
const shortUrl = 'https://short.test/test-id';

async function createLink(input: CreateInput): Promise<CreateOutcome> {
  if (scenario === 'web') return internalCreate(input);
  fixture.calls.push(input);
  if (scenario === 'list') listFixture.created = true;
  if (scenario === 'slow') await new Promise(resolve => setTimeout(resolve, 180));
  if (scenario === 'unknown' && fixture.calls.length === 1) return { kind: 'unknown' };
  if (scenario === 'interleaved') {
    if (fixture.calls.length === 1) return { kind: 'unknown' };
    if (fixture.calls.length === 2) return { kind: 'rejected', reason: 'invalid' };
    // A distinct operation in the same import creates a different reservation.
    if (input.idempotencyKey !== fixture.calls[0]?.idempotencyKey) {
      const id = '019c181a-0000-7000-8000-000000000083';
      const another = { id, revision:1, etag:'"sl-'+id+'-v1"', slug:'abc083', shortUrl:'https://short.test/abc083' };
      return { kind:'created', ...another };
    }
  }
  if (scenario === 'malformed' && fixture.calls.length === 1) {
    return { kind: 'created', shortUrl: 'https://short.test/test-id?secret=synthetic' };
  }
  if (scenario === 'unknown-then-auth') {
    if (fixture.calls.length === 1) return { kind: 'unknown' };
    if (fixture.calls.length === 2) return { kind: 'rejected', reason: 'auth' };
  }
  if (scenario === 'forbidden') return { kind: 'rejected', reason: 'forbidden' };
  return { kind: 'created', shortUrl };
}

async function writeClipboard(text: string) {
  if (scenario === 'copy-denied') throw new Error('Synthetic clipboard refusal');
  fixture.clipboard = text;
}

const root = document.getElementById('root');
if (!root) throw new Error('Fixture root missing');
Object.defineProperty(window, 'listFixture', { value: listFixture });
createRoot(root).render(<AdminApp listLinks={scenario === 'list' ? listLinks : undefined} createLink={createLink} writeClipboard={writeClipboard} />);
