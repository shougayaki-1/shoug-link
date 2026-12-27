import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspectOutboundChain } from '../dist/index.js';

const services = ['admin.example.org', 's.example.org'];
const page = 'https://www.example.com/a/b';
const unverified = { status: 'connection-unverified' };
const blocked = (reason, hop = 0) => ({ status: 'blocked', reason, hop });
const inspect = (value, locations = [], purpose = 'ogp') =>
  inspectOutboundChain(purpose, value, locations, services);

test('no purpose grants access, even for a valid DNS name and default port', () => {
  for (const purpose of ['ogp', 'health', 'webhook']) {
    assert.deepEqual(inspect('https://www.example.com:443/?private=fixture', [], purpose), unverified);
  }
  assert.deepEqual(inspect('http://www.example.com:80/', [page]), unverified);
  assert.deepEqual(inspect('https://notadmin.example.org/'), unverified);
});

test('missing or malformed protected domains cannot disable self-host checks', () => {
  for (const hosts of [[], [''], ['example.org.'], ['https://example.org'], ['Admin.example.org']]) {
    assert.deepEqual(inspectOutboundChain('health', page, [], hosts), blocked('configuration'));
  }
  assert.deepEqual(inspect(page, [], 'unknown'), blocked('configuration'));
});

test('reject ambiguous authorities, userinfo, controls, unsupported schemes and ports', () => {
  for (const value of [
    '/relative', '//www.example.com', 'https:///www.example.com', 'https://@www.example.com',
    'https://user:fixture@www.example.com', 'https://www.example.com:8080/',
    'https://www.example.com:/', 'https://www.example.com\\a',
    'https://www.example.com/\r\n', 'file:///fixture', 'data:,fixture',
    'https://[broken', page + 'a'.repeat(4096),
  ]) assert.deepEqual(inspect(value), blocked('invalid-url'));
});

test('reject literals, local names and protected hosts both initially and after redirects', () => {
  for (const host of [
    '127.0.0.1', '127.1', '2130706433', '[::1]', '[::ffff:127.0.0.1]', '169.254.169.254',
    '10.0.0.1', '192.0.2.1', '[2001:db8::1]', 'localhost', 'www.localhost',
    'metadata.google.internal', 'metadata', 'device.home.arpa', 'app.local', 'www.example.com.',
    'x.ADMIN.example.org', 'admin.example.org', 'admin。example.org', 's.example.org',
  ]) {
    assert.deepEqual(inspect('https://' + host), blocked('blocked-host'));
    assert.deepEqual(inspect(page, ['../first', '//' + host]), blocked('blocked-host', 2));
  }
});

test('relative redirects resolve against the preceding URL, strip fragments, and reject downgrade', () => {
  assert.deepEqual(inspect(page, ['../x/y', './z', './y#fragment']), blocked('loop', 3));
  assert.deepEqual(inspect(page, ['#fragment']), blocked('loop', 1));
  assert.deepEqual(inspect(page, ['http://example.org/']), blocked('downgrade', 1));
  assert.deepEqual(inspect(page, ['//user@example.org/']), blocked('invalid-url', 1));
  assert.deepEqual(inspect(page, ['https:admin.example.org']), blocked('invalid-url', 1));
});

test('no webhook redirects, at most five OGP and health redirects', () => {
  assert.deepEqual(inspect(page, ['/one'], 'webhook'), blocked('redirect-limit', 1));
  for (const purpose of ['health', 'ogp']) {
    const locations = ['/1', '/2', '/3', '/4', '/5'];
    assert.deepEqual(inspect(page, locations, purpose), unverified);
    assert.deepEqual(inspect(page, [...locations, '/6'], purpose), blocked('redirect-limit', 6));
  }
});
