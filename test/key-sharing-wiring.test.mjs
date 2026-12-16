// How bot.js uses key-sharing.js. bot.js connects on import, so the wiring is
// checked from source, and the conditional-drop picker runs with the real
// sharing store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createKeySharing } from '../key-sharing.js';
import * as sharingLib from '../key-sharing.js';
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
  // its definition, /llm's "before", and /setup's checklist and "before": nothing that runs a model
  assert.equal(ownUses, 4);
  assert.match(src, /ownAi: SHAREABLE_PROVIDERS\.filter\(\(p\) => getOwnLlmKeyFor\(id, p\)\)/);
  assert.match(src, /const before = getOwnLlmKeyFor\(userId, provider\);\n[\s\S]{0,400}relinkEndsShares\(before, key\) \? endKeyShares\(from, provider, 'replaced'\)/);
  assert.match(handler('llm'), /const before = getOwnLlmKeyFor\(ctx\.from\.id, provider\);/);
});

test('removing or replacing a key ends its shares', () => {
  assert.match(handler('llm'), /relinkEndsShares\(before, apiKey\) \? endKeyShares\(ctx\.from, provider, 'replaced'\)/);
  assert.match(handler('llm_remove'), /deleteUserLlmKey\(ctx\.from\.id, prov\);\n[\s\S]*endKeyShares\(ctx\.from, prov, 'removed'\)/);
});

test('share commands and the stop button are registered', () => {
  assert.match(src, /^tg\.command\('llm_share', handleLlmShare\);$/m);
  assert.match(src, /^tg\.command\('llm_unshare', handleLlmUnshare\);$/m);
  assert.match(src, /^tg\.command\('llm_shares', handleLlmShares\);$/m);
  assert.match(src, /^tg\.action\(\/\^llmunshare:/m);
  // A share link is redeemed from /start, in a private chat only, and is not
  // exempt from the access gate the way a claim link is.
  assert.match(src, /if \(payload\.startsWith\('share_'\) && ctx\.chat\.type === 'private'\) return redeemShareLink\(ctx, payload\.slice\('share_'\.length\)\);/);
  assert.doesNotMatch(src.match(/^const CLAIM_START_RE = .*$/m)[0], /share/);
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

// ── The handlers, run: extracted from bot.js with a fake Telegram ───────────

const grabFn = (name) => {
  const m = src.match(new RegExp(`^(?:async )?function ${name}\\b[\\s\\S]*?\\n}`, 'm'));
  if (!m) throw new Error(`no ${name} in bot.js`);
  return m[0];
};
const grabConst = (name) => {
  const m = src.match(new RegExp(`^const ${name} =\\s[\\s\\S]*?;\\n`, 'm'));
  if (!m) throw new Error(`no const ${name} in bot.js`);
  return m[0];
};
const FNS = ['commandArg', 'shareName', 'personLabel', 'resolveShareTarget', 'repliedToUser', 'dmAboutShare', 'endKeyShares',
  'shareListReply', 'shareLinkUrl', 'handleLlmShare', 'stopSharing', 'handleLlmUnshare', 'handleLlmShares',
  'handleUnshareButton', 'redeemShareLink'];
const CONSTS = ['SHARE_USAGE', 'SHARE_NOT_SHAREABLE', 'personShort', 'SHARE_REFUSAL'];

const ME = 5550001, BOB = 5550002, CAROL = 5550003, STRANGER = 5550004, BOT = 999;
const SECRET = 'sk-ant-me-SECRET-000000000000000000';
const user = (id, username) => ({ id, is_bot: id === BOT, first_name: `U${id}`, ...(username ? { username } : {}) });

function harness({ allowed = null } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE chat_members (chat_id TEXT, user_id TEXT, username TEXT, last_seen INTEGER)');
  for (const [id, n] of [[ME, 'me'], [BOB, 'bob'], [CAROL, 'carol']]) db.prepare('INSERT INTO chat_members VALUES (?, ?, ?, 0)').run('g', String(id), n);
  // A first name stored in the username column: never used to pick anyone.
  db.prepare('INSERT INTO chat_members VALUES (?, ?, ?, 0)').run('g', String(CAROL), 'bobby_first_name');
  const keys = new Map([[`${ME}:anthropic`, { apiKey: SECRET, model: null }]]);
  const allows = (id) => !allowed || allowed.has(Number(id));
  const keySharing = sharingLib.createKeySharing({ db, getOwnKey: (u, p) => keys.get(`${u}:${p}`) ?? null, allows });
  const dms = [];
  const logs = [];
  const tg = { botInfo: { id: BOT, username: 'TestCentaurBot' }, telegram: { sendMessage: async (id, t) => { dms.push([String(id), t]); } } };
  const fns = new Function('db', 'keySharing', 'tg', 'accessGate', 'ACCESS_REFUSAL', 'console', ...Object.keys(sharingLib),
    `${CONSTS.map(grabConst).join('\n')}\n${FNS.map(grabFn).join('\n')}\nreturn { ${FNS.join(', ')} };`)(
    db, keySharing, tg, { allows }, 'PRIVATE-COPY-REFUSAL', { log: (l) => logs.push(l), error: () => {} }, ...Object.values(sharingLib));
  const out = [];
  const ctx = ({ from = user(ME, 'me'), text, group = false, replyTo = null, entities = [], match = null }) => ({
    chat: { id: group ? -100 : from.id, type: group ? 'supergroup' : 'private' },
    from,
    match,
    message: text == null ? undefined : { text, entities, ...(replyTo ? { reply_to_message: { message_id: 1, from: replyTo, text: 'hi' } } : {}) },
    reply: async (t, extra) => { out.push({ to: from.id, text: t, extra }); },
    answerCbQuery: async (t) => { out.push({ cb: t }); },
    editMessageText: async (t, extra) => { out.push({ edit: t, extra }); },
  });
  const run = async (fn, c) => { out.length = 0; await fns[fn](ctx(c)); await new Promise((r) => setImmediate(r)); return [...out]; };
  return { db, keys, keySharing, dms, logs, fns, run };
}

const linkCode = (text) => text.match(/https:\/\/t\.me\/TestCentaurBot\?start=share_([A-Za-z0-9_-]+)/)?.[1];

test('link: /llm_share <provider> in a DM gives a one-time link; tapping it shares with the tapper', async () => {
  const h = harness();
  const [r] = await h.run('handleLlmShare', { text: '/llm_share anthropic' });
  const code = linkCode(r.text);
  assert.ok(code, r.text);
  assert.match(r.text, /Forward this link to the person/);
  // Stored hashed, never as the code.
  assert.ok(!JSON.stringify(h.db.prepare('SELECT * FROM llm_share_links').all()).includes(code));

  await h.fns.redeemShareLink({ from: user(BOB, 'bob'), reply: async (t) => { h.dms.push(['reply', t]); } }, code);
  await new Promise((r2) => setImmediate(r2));
  assert.equal(h.keySharing.resolveKey(BOB, 'anthropic').sharedFrom, String(ME));
  assert.match(h.dms.find(([to]) => to === String(ME))[1], /@bob \(5550002\) accepted your anthropic key/);
  assert.ok(h.dms.some(([to, t]) => to === 'reply' && /shared their anthropic key with you\. Your chats on anthropic now use it/.test(t)));
});

test('link: used, expired-or-unknown, self and no-key taps are refused', async () => {
  const h = harness();
  const code = linkCode((await h.run('handleLlmShare', { text: '/llm_share anthropic' }))[0].text);
  const tap = async (from, c = code) => {
    const replies = [];
    await h.fns.redeemShareLink({ from, reply: async (t) => { replies.push(t); } }, c);
    return replies.join('\n');
  };
  assert.match(await tap(user(ME, 'me')), /your own share link/);
  assert.match(await tap(user(BOB, 'bob')), /shared their anthropic key with you/);
  assert.match(await tap(user(CAROL, 'carol')), /already been used/);
  assert.match(await tap(user(CAROL, 'carol'), 'NotARealCodeAtAll1234'), /isn't valid/);
  assert.equal(h.keySharing.resolveKey(CAROL, 'anthropic'), null);
  // No key: no link at all.
  assert.match((await h.run('handleLlmShare', { text: '/llm_share gemini' }))[0].text, /haven't linked a gemini key/);
  // Key removed after the link was made.
  const code2 = linkCode((await h.run('handleLlmShare', { text: '/llm_share anthropic' }))[0].text);
  h.keys.delete(`${ME}:anthropic`);
  assert.match(await tap(user(CAROL, 'carol'), code2), /no longer has that key/);
});

test('link: someone the access gate refuses gets the private-copy refusal and nothing is created', async () => {
  const h = harness({ allowed: new Set([ME, BOB]) });
  const code = linkCode((await h.run('handleLlmShare', { text: '/llm_share anthropic' }))[0].text);
  const replies = [];
  await h.fns.redeemShareLink({ from: user(STRANGER, 'stranger'), reply: async (t) => { replies.push(t); } }, code);
  assert.deepEqual(replies, ['PRIVATE-COPY-REFUSAL']);
  assert.deepEqual(h.keySharing.given(ME), []);
});

test('group: /llm_share <provider> as a reply shares with the replied-to author', async () => {
  const h = harness();
  const [r] = await h.run('handleLlmShare', { text: '/llm_share anthropic', group: true, replyTo: user(BOB, 'bob') });
  assert.equal(r.text, '✅ Shared your anthropic key with @bob. Stop any time: DM me /llm_unshare');
  assert.equal(h.keySharing.resolveKey(BOB, 'anthropic').sharedFrom, String(ME));
  assert.ok(h.dms.some(([to, t]) => to === String(BOB) && /shared their anthropic AI key with you/.test(t)));
  // Unshare, the same way.
  const [u] = await h.run('handleLlmUnshare', { text: '/llm_unshare anthropic', group: true, replyTo: user(BOB, 'bob') });
  assert.equal(u.text, '🗑️ Stopped sharing your anthropic key with @bob.');
  assert.equal(h.keySharing.resolveKey(BOB, 'anthropic'), null);
});

test('group: without a reply, to a bot, to yourself, or to a forum topic header, nothing is shared', async () => {
  const h = harness();
  assert.match((await h.run('handleLlmShare', { text: '/llm_share anthropic', group: true }))[0].text, /Reply to their message/);
  assert.match((await h.run('handleLlmShare', { text: '/llm_share anthropic', group: true, replyTo: user(BOT, 'TestCentaurBot') }))[0].text, /bot/);
  assert.match((await h.run('handleLlmShare', { text: '/llm_share anthropic', group: true, replyTo: user(ME, 'me') }))[0].text, /That's you/);
  assert.equal(h.fns.repliedToUser({ reply_to_message: { from: user(BOB), forum_topic_created: { name: 't' } } }), null);
  assert.match((await h.run('handleLlmShare', { text: '/llm_share minds', group: true, replyTo: user(BOB, 'bob') }))[0].text, /can't be shared/);
  assert.deepEqual(h.keySharing.given(ME), []);
});

test('DM: a numeric ID works; @usernames are never looked up', async () => {
  const h = harness();
  assert.match((await h.run('handleLlmShare', { text: `/llm_share anthropic ${BOB}` }))[0].text, /Shared your anthropic key with @bob \(5550002\)/);
  for (const name of ['@bob', 'bob', '@bobby_first_name', 'Bob Smith']) {
    assert.match((await h.run('handleLlmShare', { text: `/llm_share anthropic ${name}` }))[0].text, /can't share by name/);
  }
  assert.deepEqual(h.keySharing.given(ME).map((g) => g.shareeId), [String(BOB)]);
  assert.doesNotMatch(grabFn('resolveShareTarget'), /chat_members|findUserIdByUsername/);
  // A tapped mention carries a verified ID.
  assert.deepEqual(h.fns.resolveShareTarget({ message: { entities: [{ type: 'text_mention', user: { id: 777000, is_bot: false } }] } }, 'Bob'),
    { id: '777000', isBot: false });
});

test('/llm_shares lists both directions with a stop button per share; the button only stops the presser\'s own', async () => {
  const h = harness();
  h.keys.set(`${CAROL}:hermes`, { apiKey: 'nous-carol-SECRET' });
  await h.run('handleLlmShare', { text: `/llm_share anthropic ${BOB}` });
  h.keySharing.share({ sharerId: CAROL, shareeId: ME, provider: 'hermes' });
  const [list] = await h.run('handleLlmShares', { text: '/llm_shares' });
  assert.match(list.text, /You share your key with:\n• anthropic: @bob \(5550002\)/);
  assert.match(list.text, /Shared with you:\n• nous: @carol \(5550003\)/);
  const btn = list.extra.reply_markup.inline_keyboard[0][0];
  assert.equal(btn.text, 'Stop sharing anthropic with @bob (5550002)');
  assert.equal(btn.callback_data, `llmunshare:anthropic:${BOB}`);
  // /llm_unshare with nothing named shows the same list.
  assert.deepEqual((await h.run('handleLlmUnshare', { text: '/llm_unshare' }))[0].extra, list.extra);

  // Someone else pressing a forged button can't stop my share.
  await h.run('handleUnshareButton', { from: user(CAROL, 'carol'), match: [null, 'anthropic', String(BOB)] });
  assert.equal(h.keySharing.resolveKey(BOB, 'anthropic').sharedFrom, String(ME));
  const out = await h.run('handleUnshareButton', { match: [null, 'anthropic', String(BOB)] });
  assert.equal(out[0].cb, 'Stopped');
  assert.match(out[1].edit, /You don't share any of your keys/);
  assert.equal(h.keySharing.resolveKey(BOB, 'anthropic'), null);
  // In a group, the list isn't posted.
  assert.match((await h.run('handleLlmShares', { text: '/llm_shares', group: true }))[0].text, /DM me \/llm_shares/);
});

test('no key material in any reply, DM, button or log', async () => {
  const h = harness();
  const all = [];
  const code = linkCode((await h.run('handleLlmShare', { text: '/llm_share anthropic' }))[0].text);
  await h.fns.redeemShareLink({ from: user(BOB, 'bob'), reply: async (t) => { all.push(t); } }, code);
  all.push(...(await h.run('handleLlmShares', { text: '/llm_shares' })).map((o) => JSON.stringify(o)));
  all.push(...(await h.run('handleLlmShare', { text: '/llm_share anthropic', group: true, replyTo: user(CAROL, 'carol') })).map((o) => o.text));
  for (const s of [...all, ...h.dms.map((d) => d[1]), ...h.logs]) assert.ok(!s.includes('SECRET'), s);
});
