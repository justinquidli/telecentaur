import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../bot.js', import.meta.url), 'utf8');

test('host-key checks use the real @handle, never the display-name fallback', () => {
  assert.match(src, /const handle = msg\.from\.username \?\? null;/);
  assert.doesNotMatch(src, /[^n] mayUseHostKey\(senderId, username\)/);
});

test('drop timers use setLongTimeout, not setTimeout', () => {
  assert.doesNotMatch(src, /setTimeout\(\(\) => execute(Scheduled|Conditional)Drop/);
});
