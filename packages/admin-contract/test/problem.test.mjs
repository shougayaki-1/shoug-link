import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeAdminError } from '../dist/index.js';

const mediaType = 'application/problem+json';
const apiProblem = (status, fields = {}) => ({
  type: 'https://example.invalid/problem/example',
  title: 'Synthetic problem',
  status,
  code: 'synthetic-example',
  detail: 'Synthetic description',
  requestId: 'synthetic-request',
  ...fields,
});

test('preserves documented conflict and precondition statuses', () => {
  for (const status of [409, 412, 428]) {
    const problem = apiProblem(status);
    assert.deepEqual(
      decodeAdminError(status, 'Application/Problem+JSON; charset=utf-8', JSON.stringify(problem)),
      { kind: 'problem', status, problem },
    );
  }
});

test('tolerates non-JSON and unrelated JSON Access/WAF bodies without returning them', () => {
  for (const [status, contentType, body] of [
    [401, 'text/html; charset=utf-8', '<html>Sign in</html>'],
    [403, 'text/plain', 'Forbidden'],
    [429, null, 'Too many requests'],
    [503, 'application/json', JSON.stringify(apiProblem(503))],
  ]) {
    assert.deepEqual(decodeAdminError(status, contentType, body), {
      kind: 'unstructured-http-error', status,
    });
  }
});

test('rejects malformed JSON and wrong-shaped problem bodies without throwing', () => {
  for (const body of [
    '{', 'null', '[]', '{}',
    JSON.stringify(apiProblem(412, { requestId: null })),
    JSON.stringify(apiProblem(412, { status: '412' })),
    JSON.stringify(apiProblem(412, { code: undefined })),
  ]) {
    assert.deepEqual(decodeAdminError(412, mediaType, body), {
      kind: 'unstructured-http-error', status: 412,
    });
  }
});

test('does not let body status override the observed HTTP status', () => {
  assert.deepEqual(decodeAdminError(403, mediaType, JSON.stringify(apiProblem(409))), {
    kind: 'unstructured-http-error', status: 403,
  });
});

test('decodes the documented fields without forwarding unknown extensions', () => {
  const problem = apiProblem(422);
  const body = JSON.stringify({ ...problem, syntheticUnrecognizedExtension: 'omit' });
  assert.deepEqual(decodeAdminError(422, mediaType, body), { kind: 'problem', status: 422, problem });
});
