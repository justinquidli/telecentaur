// How bot.js uses key-sharing.js. bot.js connects on import, so the wiring is
// checked from source, and the conditional-drop picker runs with the real
// sharing store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createKeySharing } from '../key-sharing.js';
import { pickConditionModel } from '../condition-check.js';

const src = readFileSync(new URL('../bot.js', import.meta.url), 'utf8');
const handler = (name) => {
  const m = src.match(new RegExp(`^tg\\.command\\('${name}'[\\s\\S]*?\\n}\\);`, 'm'));
  if (!m) throw new Error(`no /${name} handler`);
  return m[0];
};

test('every model lookup goes through the resolver (own, then shared); the raw lookup is only for managing keys', () => {
  assert.match(src, /function getUserLlmKeyFor\(telegramId, provider\) \{\n {2}return keySharing\.resolveKey\(telegramId, provider\);\n\}/);
  assert.match(src, /createKeySharing\(\{ db, getOwnKey: getOwnLlmKeyFor, allows: \(id\) => accessGate\.allows\(id\) \}\)/);
  const ownUses = [...src.matchAll(/getOwnLlmKeyFor\(/g)].length;
  // its definition and /llm's "before" (plus the store above): nothing that runs a model
  assert.equal(ownUses, 2);
  assert.match(handler('llm'), /const before = getOwnLlmKeyFor\(ctx\.from\.id, provider\);/);
});

test('removing or replacing a key ends its shares', () => {
  assert.match(handler('llm'), /relinkEndsShares\(before, apiKey\) \? endKeyShares\(ctx\.from, provider, 'replaced'\)/);
  assert.match(handler('llm_remove'), /deleteUserLlmKey\(ctx\.from\.id, prov\);\n[\s\S]*endKeyShares\(ctx\.from, prov, 'removed'\)/);
});

test('share commands are DM-only and registered with the access gate', () => {
  for (const name of ['llm_share', 'llm_unshare', 'llm_shares']) {
    assert.match(handler(name), /if \(ctx\.chat\.type !== 'private'\) return;/);
    assert.match(src, new RegExp(`'${name}'`));
  }
  assert.match(handler('llm_share'), /botId: tg\.botInfo\?\.id/);
});

test('turns on a shared key are logged with the sharer, never the key', () => {
  assert.match(src, /usingKey\(senderId, getUserLlmKeyFor\(senderId, 'gemini'\), 'chat'\)/);
  assert.match(src, /usingKey\(senderId, getUserLlmKeyFor\(senderId, 'openai'\), 'chat'\)/);
  assert.match(src, /usingKey\(senderId, getUserLlmKeyFor\(senderId, 'hermes'\), 'chat'\)/);
  assert.match(src, /usingKey\(senderId, anthKey, 'chat'\)/);
  assert.match(src, /usingKey\(senderId, getUserLlmKeyFor\(senderId, agent\.provider\), `agent:/);
  assert.match(src, /usingKey\(userId, getUserLlmKeyFor\(userId, pick\.provider\), 'condition'\)/);
  // No log line in the sharing code prints a key.
  for (const m of src.matchAll(/console\.log\(`\[llm-share\][^\n]*/g)) assert.doesNotMatch(m[0], /apiKey|api_key/);
});

// Conditional drops pick with the same resolver as chat.
function store(allowed = null) {
  const db = new DatabaseSync(':memory:');
  const keys = new Map();
  const sharing = createKeySharing({
    db, getOwnKey: (u, p) => keys.get(`${u}:${p}`) ?? null, allows: (id) => !allowed || allowed.has(String(id)),
  });
  return { keys, sharing };
}
const pick = (sharing, userId, allowedHost) => pickConditionModel({
  userId, defaultProvider: 'anthropic',
  getUserKey: (u, p) => sharing.resolveKey(u, p),
  mayUseHostKey: () => allowedHost,
  hostKeyFor: (p) => (p === 'anthropic' ? 'HOST-KEY' : null),
});

test('conditional drops: a shared key is used; with none, the host key only if allowed', () => {
  const { keys, sharing } = store();
  assert.equal(pick(sharing, '2', false), null);
  assert.equal(pick(sharing, '2', true).source, 'host');
  keys.set('1:gemini', { apiKey: 'gem-1', model: 'gm' });
  sharing.share({ sharerId: '1', shareeId: '2', provider: 'gemini' });
  assert.deepEqual(pick(sharing, '2', false), { provider: 'gemini', apiKey: 'gem-1', model: null, source: 'own' });
});

test('conditional drops on a private bot: a refused sharee gets no shared key and no host key', () => {
  const { keys, sharing } = store(new Set(['1']));
  keys.set('1:anthropic', { apiKey: 'ant-1' });
  sharing.share({ sharerId: '1', shareeId: '2', provider: 'anthropic' });
  assert.equal(pick(sharing, '2', false), null);
});

// <who> → a Telegram ID: extracted from bot.js and run on a real chat_members table.
test('<who>: numeric ID, tapped mention, or an @username seen in exactly one person; never a display name', () => {
  const fnSrc = src.match(/^function resolveShareTarget\b[\s\S]*?\n}/m)[0];
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE chat_members (chat_id TEXT, user_id TEXT, username TEXT, last_seen INTEGER)');
  const add = (chat, id, name) => db.prepare('INSERT INTO chat_members VALUES (?, ?, ?, 0)').run(chat, id, name);
  add('g1', '5550001', 'alice'); add('g2', '5550001', 'alice'); // same person, two chats
  add('g1', '5550002', 'twins'); add('g2', '5550003', 'Twins');
  const resolveShareTarget = new Function('db', `${fnSrc}\nreturn resolveShareTarget;`)(db);
  const ctx = (entities = []) => ({ message: { entities } });
  assert.deepEqual(resolveShareTarget(ctx(), '5550009'), { id: '5550009' });
  assert.deepEqual(resolveShareTarget(ctx(), '@alice'), { id: '5550001' });
  assert.deepEqual(resolveShareTarget(ctx(), 'ALICE'), { id: '5550001' });
  assert.match(resolveShareTarget(ctx(), '@twins').error, /More than one person[\s\S]*numeric Telegram ID/);
  assert.match(resolveShareTarget(ctx(), '@nobody').error, /haven't seen @nobody[\s\S]*numeric Telegram ID/);
  assert.match(resolveShareTarget(ctx(), 'Alice Smith').error, /can't tell who/);
  assert.deepEqual(resolveShareTarget(ctx([{ type: 'text_mention', user: { id: 777000, is_bot: false } }]), 'Bob'), { id: '777000', isBot: false });
});
