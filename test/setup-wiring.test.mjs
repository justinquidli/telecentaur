// How bot.js wires the guided setup (onboarding.js) into Telegram. bot.js
// connects on import, so the pieces are extracted from its source and run in
// a real Telegraf instance, behind the real access gate, with the Telegram API
// and the key checks stood in. No request leaves the test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Telegraf, Telegram } from 'telegraf';
import { message as messageFilter } from 'telegraf/filters';
import { createAccessGate, parseAllowedUsers, refusalText } from '../access-gate.js';
import { createKeySharing, SHAREABLE_PROVIDERS, relinkEndsShares, shareProviderName } from '../key-sharing.js';
import { createSetupFlow, createAutoPrompt, setupState, handoffText, WELCOME_INTRO } from '../onboarding.js';
import { sendGuardPrompt } from '../held-actions.js';

const SRC = readFileSync(new URL('../bot.js', import.meta.url), 'utf8');
const grab = (re, what) => {
  const m = SRC.match(re);
  if (!m) throw new Error(`Could not find ${what} in bot.js — was it renamed?`);
  return m[0];
};
const fn = (name) => grab(new RegExp(`^(?:async )?function ${name}\\b[\\s\\S]*?\\n}`, 'm'), name);
const constant = (name) => grab(new RegExp(`^const ${name} = [\\s\\S]*?;\\n`, 'm'), name);
const register = (re, what) => grab(re, what);

const GATE_SRC = [constant('BOT_COMMANDS'), constant('CLAIM_START_RE'), constant('STRANGER_KEY_RE'),
  fn('addressesBot'), fn('accessGateMiddleware')].join('\n');
const SETUP_SRC = [fn('setupFacts'), fn('canChatOn'), fn('saveSetupKey'), fn('tgButtons'), fn('offerSetup'),
  fn('takeSetupPaste'), fn('scrubCredentialMessage'), fn('mayUseHostKey')].join('\n');
const SETUP_COMMAND_SRC = register(/^tg\.command\('setup', [^\n]*\n/m, "tg.command('setup')");
const SETUP_ACTION_SRC = register(/^tg\.action\(\/\^setup:\/, [\s\S]*?\n\}\);\n/m, 'tg.action(/^setup:/)');

const ACCESS_REFUSAL = refusalText({ name: 'TeleCentaur', url: 'https://github.com/justinquidli/telecentaur#setup', minutes: 10 });
const BOT = { id: 999, is_bot: true, first_name: 'TeleCentaur', username: 'TestCentaurBot' };
const OWNER = 1, ALICE = 7, BOB = 8, STRANGER = 2, CLOSED = 9;
const KEY = 'qk_live_SECRET_abcdefghijklmnop';

let api = [];
Telegram.prototype.callApi = async function (method, payload) {
  api.push({ method, payload });
  if (method === 'sendMessage' && payload.chat_id === CLOSED) {
    const err = new Error('403: Forbidden: bot can\'t initiate conversation with a user');
    err.description = 'Forbidden: bot can\'t initiate conversation with a user';
    throw err;
  }
  return method === 'sendMessage' ? { message_id: 50, chat: { id: payload.chat_id }, date: 0, text: payload.text } : true;
};

function makeBot({ allowed = '', enc = true, hostKeyUsers = [], hostKeys = { anthropic: 'host-anthropic' }, check = {} } = {}) {
  const db = new DatabaseSync(':memory:');
  const store = { connect: new Map(), bankr: new Map(), llm: new Map(), guard: new Map(), channel: new Map() };
  const gate = createAccessGate({ allowed: parseAllowedUsers(allowed, String(OWNER)) });
  const getOwnLlmKeyFor = (u, p) => store.llm.get(`${u}:${p}`) ?? null;
  const keySharing = createKeySharing({ db, getOwnKey: getOwnLlmKeyFor, allows: (id) => gate.allows(id) });
  const logs = [];
  const log = { log: (...a) => logs.push(a.join(' ')), warn: (...a) => logs.push(a.join(' ')), error: (...a) => logs.push(a.join(' ')) };
  const checked = [];
  let tg;
  const deps = {
    BOT_OWNER_ID: String(OWNER), QUIDLI_API_KEY: 'host-connect', BANKR_API_KEY: '', NOUS_MODEL: 'n/default:free',
    HOST_KEY_USERS: new Set(hostKeyUsers), HOST_KEY_PROVIDERS: new Set(['anthropic', 'gemini', 'openai', 'hermes']),
    SHAREABLE_PROVIDERS, keySharing, relinkEndsShares, shareProviderName, sendGuardPrompt,
    getUserApiKey: (u) => store.connect.get(String(u)) ?? null,
    setUserApiKey: (u, k) => store.connect.set(String(u), k),
    getUserBankrKey: (u) => store.bankr.get(String(u)) ?? null,
    setUserBankrKey: (u, k) => store.bankr.set(String(u), k),
    getOwnLlmKeyFor,
    getUserLlmKeyFor: (u, p) => keySharing.resolveKey(u, p),
    setUserLlmKey: (u, p, k, m) => store.llm.set(`${u}:${p}`, { apiKey: k, model: m }),
    getSendGuard: (u) => store.guard.get(String(u)) ?? null,
    claimSendGuardQuestion: (u) => store.guard.set(String(u), 'asked'),
    endKeyShares: () => '',
    getChannelProvider: (c) => store.channel.get(String(c)) ?? 'anthropic',
    setChannelProvider: (c, p) => store.channel.set(String(c), p),
    hostKeyFor: (p) => hostKeys[p] ?? null,
    shareName: (id) => `@user${id} (${id})`,
    setupState, handoffText, WELCOME_INTRO,
    autoSetupPrompt: createAutoPrompt({ db }),
    console: log,
    tg: { botInfo: BOT },
  };
  const setupFlow = createSetupFlow({
    platform: 'telegram', encKeyEnabled: () => enc, log,
    facts: (userId, c) => fns.setupFacts(userId, c?.from?.username),
    check: {
      connect: async (k) => { checked.push(['connect', k]); return check.connect ?? { ok: true, username: 'ana', smartSendWallet: '0xabc' }; },
      ai: async (p, k) => { checked.push([p, k]); return check.ai ?? { ok: true }; },
      bankr: async (k) => { checked.push(['bankr', k]); return check.bankr ?? { ok: true }; },
    },
    save: (...a) => fns.saveSetupKey(...a),
  });
  deps.setupFlow = setupFlow;
  const fns = new Function(...Object.keys(deps), `${SETUP_SRC}\nreturn { setupFacts, canChatOn, saveSetupKey, tgButtons, offerSetup, takeSetupPaste, scrubCredentialMessage };`)(...Object.values(deps));

  const { accessGateMiddleware } = new Function('accessGate', 'ACCESS_REFUSAL', 'tg', 'recordChatMember', 'checkWatchers',
    `${GATE_SRC}\nreturn { accessGateMiddleware };`)(gate, ACCESS_REFUSAL, { botInfo: BOT }, () => {}, async () => {});

  tg = new Telegraf('123:test');
  tg.botInfo = BOT;
  const handled = [];
  tg.use(accessGateMiddleware);
  new Function('tg', 'offerSetup', 'setupFlow', 'tgButtons', 'console', SETUP_COMMAND_SRC + SETUP_ACTION_SRC)(tg, fns.offerSetup, setupFlow, fns.tgButtons, log);
  tg.command('connect', () => { handled.push('/connect'); });
  // handleChatMessage's first steps, as bot.js has them (checked below).
  tg.on(messageFilter('text'), async (ctx) => {
    if (await fns.takeSetupPaste(ctx)) return;
    if (await fns.offerSetup(ctx, { auto: true })) return;
    handled.push(`chat:${ctx.message.text}`);
  });
  return { tg, handled, store, keySharing, logs, checked, fns, setupFlow };
}

let nextId = 1;
const user = (id) => ({ id, is_bot: false, first_name: `u${id}`, username: `user${id}` });
const chat = (dm, from) => (dm ? { id: from, type: 'private' } : { id: -100, type: 'supergroup', title: 'G' });
function text(from, t, { dm = true } = {}) {
  const cmd = t.match(/^\/\S+/);
  return { update_id: nextId++, message: { message_id: nextId, date: 0, chat: chat(dm, from), from: user(from), text: t,
    ...(cmd ? { entities: [{ type: 'bot_command', offset: 0, length: cmd[0].length }] } : {}) } };
}
const tap = (from, data, { dm = true } = {}) => ({ update_id: nextId++, callback_query: { id: `cb${nextId}`, from: user(from), chat_instance: 'x', data,
  message: { message_id: 40, date: 0, chat: chat(dm, from), from: BOT, text: 'checklist' } } });
const sent = (chatId) => api.filter((c) => c.method === 'sendMessage' && (chatId === undefined || c.payload.chat_id === chatId));
const shown = () => api.filter((c) => ['sendMessage', 'editMessageText'].includes(c.method)).map((c) => c.payload.text).join('\n---\n');
const buttonsOf = (call) => (call?.payload.reply_markup?.inline_keyboard ?? []).flat().map((b) => b.callback_data);

// ─── Source wiring ───────────────────────────────────────────────────────────

test('bot.js: setup sits behind the gate, and handleChatMessage takes a pasted key first, then the first-time prompt, then the host-key error', () => {
  const gateAt = SRC.indexOf('\ntg.use(accessGateMiddleware);');
  assert.ok(gateAt > 0);
  assert.ok(SRC.indexOf("tg.command('setup'") > gateAt);
  assert.ok(SRC.indexOf('tg.action(/^setup:/') > gateAt);
  const chat = fn('handleChatMessage');
  assert.match(chat, /^async function handleChatMessage\(ctx\) \{\n[^\n]*\n {2}if \(await takeSetupPaste\(ctx\)\) return;/);
  const auto = chat.indexOf('await offerSetup(ctx, { auto: true })');
  assert.ok(auto > 0 && auto < chat.indexOf('if (HOST_KEY_PROVIDERS.has(activeProvider)'));
  assert.match(SRC, /'llm_share', 'llm_unshare', 'llm_shares', 'setup',/);
  assert.match(SRC, /\{ command: 'setup', description: /);
  // Plain /start in a DM shows the checklist; the group link lands on /start setup.
  assert.match(SRC, /if \(payload === 'setup' && ctx\.chat\.type === 'private'\) return offerSetup\(ctx\);/);
  assert.match(SRC, /if \(ctx\.chat\.type !== 'private'\) return welcome;\n {4}await welcome\.catch\(\(\) => \{\}\);\n {4}return offerSetup\(ctx\);/);
});

test('bot.js: the checks use the bot\'s own models, and the store is the one /connect, /llm and /bankr use', () => {
  assert.match(SRC, /checkAiKey\(provider, key, \{ anthropic: CLAUDE_MODEL, openai: OPENAI_MODEL, gemini: GEMINI_MODEL, hermes: NOUS_MODEL \}\)/);
  const save = fn('saveSetupKey');
  assert.match(save, /setUserApiKey\(userId, key\)/);
  assert.match(save, /setUserBankrKey\(userId, key\)/);
  assert.match(save, /setUserLlmKey\(userId, provider, key,/);
  assert.match(SRC, /encKeyEnabled: \(\) => encKey,/);
});

// ─── Running it ──────────────────────────────────────────────────────────────

test('/setup in a DM shows the checklist with a button for each missing item', async () => {
  const { tg } = makeBot();
  api = [];
  await tg.handleUpdate(text(ALICE, '/setup'));
  const [msg] = sent(ALICE);
  assert.match(msg.payload.text, /❌ Connect: not linked/);
  assert.match(msg.payload.text, /❌ AI: not set up/);
  assert.deepEqual(buttonsOf(msg), ['setup:connect', 'setup:ai', 'setup:bankr']);
});

test('checklist states from the real lookups: own key, shared key, host-allowed, owner', async () => {
  const { tg, store, keySharing, fns } = makeBot({ hostKeyUsers: ['user8'] });
  // Alice: her own Gemini key and Connect.
  store.llm.set(`${ALICE}:gemini`, { apiKey: 'g', model: null });
  store.connect.set(String(ALICE), 'c');
  let s = setupState(fns.setupFacts(ALICE, 'user7'));
  assert.deepEqual([s.connect, s.ai.kind, s.ai.providers], ['linked', 'own', ['gemini']]);
  // Stranger-free share: Alice shares Gemini with 3.
  keySharing.share({ sharerId: String(ALICE), shareeId: '3', provider: 'gemini' });
  s = setupState(fns.setupFacts(3, 'user3'));
  assert.deepEqual([s.ai.kind, s.ai.provider, s.ai.from], ['shared', 'gemini', `@user${ALICE} (${ALICE})`]);
  // Bob is on HOST_KEY_ALLOWED_USERS: the bot's AI.
  assert.equal(setupState(fns.setupFacts(BOB, 'user8')).ai.kind, 'host');
  // Same handle missing: nothing.
  assert.equal(setupState(fns.setupFacts(BOB, 'someoneelse')).ai.kind, 'missing');
  // The owner: the bot's Connect key and AI.
  s = setupState(fns.setupFacts(OWNER, 'owner'));
  assert.deepEqual([s.connect, s.ai.kind], ['host', 'host']);
  api = [];
  await tg.handleUpdate(text(3, '/setup'));
  assert.match(sent(3)[0].payload.text, /✅ AI: Gemini, shared by @user7 \(7\)/);
});

test('host-allowed with no host key configured is not "uses this bot\'s AI"', () => {
  const { fns } = makeBot({ hostKeyUsers: ['user8'], hostKeys: {} });
  assert.equal(setupState(fns.setupFacts(BOB, 'user8')).ai.kind, 'missing');
});

test('Link Connect → paste → deleted, checked, stored, checklist updated', async () => {
  const { tg, store, checked, logs } = makeBot();
  api = [];
  await tg.handleUpdate(tap(ALICE, 'setup:connect'));
  const edit = api.find((c) => c.method === 'editMessageText');
  assert.match(edit.payload.text, /connect\.quidli\.xyz\/payouts[\s\S]*Enable API access[\s\S]*Enable payouts[\s\S]*Agent wallet[\s\S]*Then paste your key here/);
  assert.deepEqual(buttonsOf(edit), ['setup:cancel']);
  api = [];
  await tg.handleUpdate(text(ALICE, KEY));
  const del = api.findIndex((c) => c.method === 'deleteMessage');
  assert.ok(del >= 0, 'the pasted key was deleted');
  assert.equal(api[del].payload.chat_id, ALICE);
  assert.deepEqual(checked, [['connect', KEY]]);
  assert.equal(store.connect.get(String(ALICE)), KEY);
  const replies = sent(ALICE).map((c) => c.payload.text);
  assert.match(replies[0], /✅ Connect linked \(ana\)[\s\S]*I deleted your message[\s\S]*✅ Connect: linked/);
  assert.match(replies[1], /guardrail|confirm/i, 'the /connect guardrail question follows on first setup');
  assert.ok(!shown().includes(KEY) && !logs.join('\n').includes(KEY), 'no key in replies or logs');
});

test('Pick an AI → Nous Portal → paste → stored; a DM on an AI they can\'t use moves to it', async () => {
  const { tg, store } = makeBot({ check: { ai: { ok: true, model: 'n/other:free' } } });
  api = [];
  await tg.handleUpdate(tap(ALICE, 'setup:ai'));
  assert.deepEqual(buttonsOf(api.find((c) => c.method === 'editMessageText')),
    ['setup:ai:anthropic', 'setup:ai:openai', 'setup:ai:gemini', 'setup:ai:hermes', 'setup:ai:openrouter', 'setup:show']);
  await tg.handleUpdate(tap(ALICE, 'setup:ai:hermes'));
  api = [];
  await tg.handleUpdate(text(ALICE, 'sk-nous-0123456789abcdefXYZ'));
  assert.deepEqual(store.llm.get(`${ALICE}:hermes`), { apiKey: 'sk-nous-0123456789abcdefXYZ', model: 'n/other:free' });
  assert.equal(store.channel.get(String(ALICE)), 'hermes');
  const reply = sent(ALICE)[0].payload.text;
  assert.match(reply, /Your Nous Portal key works[\s\S]*\/llm_share nous[\s\S]*This chat now runs on it/);
  assert.ok(!reply.includes('sk-nous'));
});

test('an invalid key: says why, stays waiting, nothing stored, still deleted', async () => {
  const { tg, store, setupFlow } = makeBot({ check: { connect: { ok: false, why: 'Connect rejected this key.' } } });
  await tg.handleUpdate(tap(ALICE, 'setup:connect'));
  api = [];
  await tg.handleUpdate(text(ALICE, KEY));
  assert.ok(api.some((c) => c.method === 'deleteMessage'));
  assert.match(sent(ALICE)[0].payload.text, /That key didn't work\. Connect rejected this key\./);
  assert.equal(store.connect.size, 0);
  assert.equal(setupFlow.isWaiting(ALICE), true);
});

test('Cancel → nothing saved, and the next message is ordinary chat', async () => {
  const { tg, store, handled } = makeBot();
  store.connect.set(String(ALICE), 'already'); // not a newcomer, so no automatic prompt
  await tg.handleUpdate(tap(ALICE, 'setup:bankr'));
  await tg.handleUpdate(tap(ALICE, 'setup:cancel'));
  api = [];
  await tg.handleUpdate(text(ALICE, 'what is my balance'));
  assert.deepEqual(handled, ['chat:what is my balance']);
  assert.equal(store.bankr.size, 0);
  assert.ok(!api.some((c) => c.method === 'deleteMessage'));
});

test('a command while waiting still runs; the wait goes on', async () => {
  const { tg, handled, setupFlow } = makeBot();
  await tg.handleUpdate(tap(ALICE, 'setup:connect'));
  await tg.handleUpdate(text(ALICE, '/connect'));
  assert.deepEqual(handled, ['/connect']);
  assert.equal(setupFlow.isWaiting(ALICE), true);
});

test('someone else\'s wait is never used: Bob\'s DM is his own chat', async () => {
  const { tg, store, handled } = makeBot();
  store.connect.set(String(BOB), 'bobs'); // Bob isn't a newcomer
  await tg.handleUpdate(tap(ALICE, 'setup:connect'));
  api = [];
  await tg.handleUpdate(text(BOB, KEY));
  assert.deepEqual(handled, [`chat:${KEY}`]);
  assert.equal(store.connect.get(String(ALICE)), undefined);
  assert.ok(!api.some((c) => c.method === 'deleteMessage'));
});

test('a key in a group is never taken as the paste, even while waiting', async () => {
  const { tg, store } = makeBot();
  store.connect.set(String(ALICE), 'old');
  await tg.handleUpdate(tap(ALICE, 'setup:bankr'));
  await tg.handleUpdate(text(ALICE, `@TestCentaurBot ${KEY}`, { dm: false }));
  assert.equal(store.bankr.size, 0);
});

test('first time: a newcomer\'s DM gets the checklist instead of the error, once a day', async () => {
  const { tg, handled } = makeBot();
  api = [];
  await tg.handleUpdate(text(ALICE, 'send 5 usdc to @bob'));
  assert.deepEqual(handled, []);
  const [msg] = sent(ALICE);
  assert.ok(msg.payload.text.startsWith('Hi! Before I can help'));
  assert.deepEqual(buttonsOf(msg), ['setup:connect', 'setup:ai', 'setup:bankr']);
  api = [];
  await tg.handleUpdate(text(ALICE, 'hello?'));
  assert.deepEqual(handled, ['chat:hello?'], 'second time the same day: the usual path (and its error)');
  assert.equal(sent(ALICE).length, 0);
});

test('first time in a group: one line there, the checklist in the DM', async () => {
  const { tg } = makeBot();
  api = [];
  await tg.handleUpdate(text(ALICE, '@TestCentaurBot send 5 usdc to @bob', { dm: false }));
  assert.equal(sent(-100)[0].payload.text, 'I\'ve DMed you a quick setup.');
  assert.match(sent(ALICE)[0].payload.text, /❌ Connect: not linked/);
});

test('first time in a group, DM not possible yet: a link that opens the setup', async () => {
  const { tg } = makeBot();
  api = [];
  await tg.handleUpdate(text(CLOSED, '@TestCentaurBot hi', { dm: false }));
  assert.match(sent(-100).at(-1).payload.text, /https:\/\/t\.me\/TestCentaurBot\?start=setup/);
});

test('someone with anything set up is never prompted automatically', async () => {
  for (const setup of [(s) => s.connect.set(String(ALICE), 'c'), (s) => s.bankr.set(String(ALICE), 'b'), (s) => s.llm.set(`${ALICE}:openai`, { apiKey: 'o' })]) {
    const { tg, handled, store } = makeBot();
    setup(store);
    await tg.handleUpdate(text(ALICE, 'hi'));
    assert.deepEqual(handled, ['chat:hi']);
  }
  const { tg, handled } = makeBot({ hostKeyUsers: ['user8'] });
  await tg.handleUpdate(text(BOB, 'hi'));
  assert.deepEqual(handled, ['chat:hi'], 'host-allowed has a usable AI');
});

test('access gate first: a stranger never sees the checklist, by command, button, chat or paste', async () => {
  const { tg, handled, store } = makeBot({ allowed: String(OWNER) });
  api = [];
  await tg.handleUpdate(text(STRANGER, '/setup'));
  await tg.handleUpdate(text(STRANGER, 'hello'));
  await tg.handleUpdate(tap(STRANGER, 'setup:connect'));
  await tg.handleUpdate(text(STRANGER, KEY));
  assert.deepEqual(handled, []);
  assert.ok(!shown().includes('Connect: not linked'), 'no checklist');
  assert.ok(!shown().includes('paste your key here'));
  assert.equal(store.connect.size, 0);
  const answer = api.find((c) => c.method === 'answerCallbackQuery');
  assert.equal(answer.payload.text, ACCESS_REFUSAL);
});

test('no MASTER_ENCRYPTION_KEY: the button refuses, nothing is stored', async () => {
  const { tg, store } = makeBot({ enc: false });
  api = [];
  await tg.handleUpdate(tap(ALICE, 'setup:connect'));
  assert.match(api.find((c) => c.method === 'editMessageText').payload.text, /MASTER_ENCRYPTION_KEY/);
  await tg.handleUpdate(text(ALICE, KEY));
  assert.equal(store.connect.size, 0);
});

test('buttons tapped outside a DM do nothing but say where setup happens', async () => {
  const { tg, setupFlow } = makeBot();
  api = [];
  await tg.handleUpdate(tap(ALICE, 'setup:connect', { dm: false }));
  assert.equal(setupFlow.isWaiting(ALICE), false);
  assert.match(api.find((c) => c.method === 'answerCallbackQuery').payload.text, /private chat/);
});
