/**
 * /agent endpoint may not point the bot at the host's own network.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkEndpointUrl, isPrivateAddress, urlForLog } from '../endpoint-guard.js';

const resolvesTo = (...ips) => async () => ips;

test('private, local and metadata addresses are refused for everyone but the owner', async () => {
  for (const url of ['https://127.0.0.1/v1', 'https://localhost/v1', 'https://169.254.169.254/latest', 'https://192.168.1.1/',
    'https://10.0.0.5/', 'https://172.20.0.1/', 'https://100.95.15.116/', 'https://[::1]/', 'https://[fd00::1]/', 'https://[::ffff:127.0.0.1]/', 'https://[::ffff:a9fe:a9fe]/', 'https://[::7f00:1]/']) {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
    const r = await checkEndpointUrl(url, { resolve: resolvesTo(host === 'localhost' ? '127.0.0.1' : host) });
    assert.equal(r.ok, false, url);
  }
});

test('a public name that resolves to a private address is refused (DNS tricks)', async () => {
  const r = await checkEndpointUrl('https://evil.example.com/v1', { resolve: resolvesTo('93.184.216.34', '10.0.0.1') });
  assert.equal(r.ok, false);
  assert.match(r.reason, /private or local/);
});

test('https to a public address is fine; http and credentials in the URL are not', async () => {
  assert.equal((await checkEndpointUrl('https://agents.example.com:8642/v1', { resolve: resolvesTo('93.184.216.34') })).ok, true);
  assert.equal((await checkEndpointUrl('http://agents.example.com/v1', { resolve: resolvesTo('93.184.216.34') })).ok, false);
  assert.equal((await checkEndpointUrl('https://u:p@agents.example.com/v1', { resolve: resolvesTo('93.184.216.34') })).ok, false);
  assert.equal((await checkEndpointUrl('not a url')).ok, false);
  assert.equal((await checkEndpointUrl('https://nowhere.invalid/', { resolve: async () => { throw new Error('ENOTFOUND'); } })).ok, false);
});

test('the bot owner may use a local agent server', async () => {
  assert.equal((await checkEndpointUrl('http://localhost:8642/v1', { isOwner: true })).ok, true);
  assert.equal((await checkEndpointUrl('file:///etc/passwd', { isOwner: true })).ok, false);
});

test('address classes', () => {
  for (const ip of ['0.0.0.0', '127.0.0.1', '10.1.2.3', '100.64.0.1', '169.254.1.1', '172.31.255.255', '192.168.0.1', '224.0.0.1', '::1', 'fe80::1', 'fc00::1', 'garbage']) assert.equal(isPrivateAddress(ip), true, ip);
  for (const ip of ['8.8.8.8', '93.184.216.34', '172.32.0.1', '100.128.0.1', '2606:4700::1111']) assert.equal(isPrivateAddress(ip), false, ip);
});

test('logs show scheme and host only', () => {
  assert.equal(urlForLog('https://user:secret@host.example:8642/v1?token=x'), 'https://host.example:8642');
});
