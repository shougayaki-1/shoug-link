import assert from 'node:assert/strict';

export const destination = 'https://away.test/article?keep=1#part';
export const primary = 'https://short.test/sample';
export const alias = 'https://alias.test/other';
export const submit = 'https://short.test/_/continue/sample';

export const seed = [
  `INSERT INTO domains VALUES
    ('one','short.test','active',1,1,1,1),
    ('two','alias.test','active',0,1,1,1)`,
  `INSERT INTO links
    (id,destination_url,title,status,redirect_status,is_favorite,query_policy,revision,created_at,updated_at)
    VALUES ('link','${destination}','Private title','active',302,0,'discard',1,1,1)`,
  `INSERT INTO public_urls VALUES
    ('first','link','one','sample',1,1,1,NULL),
    ('second','link','two','other',0,1,1,NULL)`,
  'INSERT INTO link_usage_limits VALUES (\'link\',10,0,0,1)',
];

export async function form(response) {
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(response.headers.get('Location'), null);
  const cookie = response.headers.get('Set-Cookie');
  assert.match(cookie, /^__Host-sl-confirm=[a-f0-9]{64}; Secure; HttpOnly; SameSite=Strict; Path=\/; Max-Age=300$/);
  const html = await response.text();
  assert.doesNotMatch(html, /away\.test|Private title|drop=|<script/i);
  const grant = /name="grant" value="([^"]+)"/.exec(html)?.[1];
  assert.ok(grant);
  return {
    method: 'POST',
    headers: { Cookie: cookie.split(';')[0], Origin: 'https://short.test', 'Sec-Fetch-Site': 'same-origin',
      'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant=' + grant,
  };
}

export async function race(issue, status, limit) {
  const responses = await Promise.all(Array.from({ length: 100 }, (_, i) => issue(i)));
  for (const response of responses) {
    assert.ok([status, 410].includes(response.status), 'Unexpected HTTP ' + response.status);
    assert.equal(response.headers.get('Location'), response.status === status ? destination : null);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    await response.text();
  }
  assert.equal(responses.filter(r => r.status === status).length, limit);
}
