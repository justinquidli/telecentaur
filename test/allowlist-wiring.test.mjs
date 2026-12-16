// TELEGRAM_ALLOWED_USERS covers everything a person can do with the bot:
// every command, chat, documents and buttons. bot.js connects on import, so
// the gate is extracted from its source and run in a real Telegraf instance
// in front of stand-in handlers for every command bot.js registers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Telegraf, Telegram } from 'telegraf';
import { message as messageFilter } from 'telegraf/filters';
import { createAccessGate, parseAllowedUsers, refusalText } from '../access-gate.js';

const SRC = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'bot.js'), 'utf8');
const grab = (re, what) => {
  const m = SRC.match(re);
  if (!m) throw new Error(`Could not find ${what} in bot.js — was it renamed?`);
  return m[0];
};
const fn = (name) => grab(new RegExp(`^(?:async )?function ${name}\\b[\\s\\S]*?\\n}`, 'm'), name);
const constant = (name) => grab(new RegExp(`^const ${name} = [\\s\\S]*?;\\n`, 'm'), name);

const GATE_SRC = [constant('BOT_COMMANDS'), constant('CLAIM_START_RE'), constant('STRANGER_KEY_RE'),
  fn('addressesBot'), fn('accessGateMiddleware')].join('\n');
const ACCESS_REFUSAL = refusalText({ name: 'TeleCentaur', url: 'https://github.com/justinquidli/telecentaur#setup', minutes: 10 });

// Every command name bot.js registers: tg.command('x' | ['x', 'y']) and tg.start.
const REGISTERED = [
  ...[...SRC.matchAll(/^tg\.command\((\[[^\]]*\]|'[^']*')/gm)]
    .flatMap((m) => [...m[1].matchAll(/'([^']+)'/g)].map((n) => n[1])),
  ...(/^tg\.start\(/m.test(SRC) ? ['start'] : []),
];

const BOT = { id: 999, is_bot: true, first_name: 'TeleCentaur', username: 'TestCentaurBot' };
const OWNER = 1;
const STRANGER = 2;

let apiCalls = [];
Telegram.prototype.callApi = async function (method, payload) {
  apiCalls.push({ method, payload });
  return method === 'sendMessage' ? { message_id: 1, chat: { id: payload.chat_id }, date: 0 } : true;
};

function makeBot(allowedRaw) {
  const handled = [];
  const watcherChecks = [];
  const recorded = [];
  const gate = createAccessGate({ allowed: parseAllowedUsers(allowedRaw, '') });
  const { accessGateMiddleware, BOT_COMMANDS } = new Function(
    'accessGate', 'ACCESS_REFUSAL', 'tg', 'recordChatMember', 'checkWatchers',
    `${GATE_SRC}\nreturn { accessGateMiddleware, BOT_COMMANDS };`,
  )(gate, ACCESS_REFUSAL, { botInfo: BOT },
    (chatId, userId) => recorded.push({ chatId, userId }),
    async (chatId, userId, _u, text) => { watcherChecks.push({ chatId, userId, text }); });

  const bot = new Telegraf('123:test');
  bot.botInfo = BOT;
  bot.use(accessGateMiddleware);
  for (const name of REGISTERED.filter((n) => n !== 'start')) bot.command(name, () => { handled.push(`/${name}`); });
  bot.start(() => { handled.push('/start'); });
  bot.action(/^agentnew:([a-z0-9_]{1,32}):([a-z]+)$/, () => { handled.push('button'); });
  bot.on(messageFilter('text'), () => { handled.push('text'); });
  bot.on(messageFilter('document'), () => { handled.push('document'); });
  bot.on(messageFilter('new_chat_members'), () => { handled.push('join'); });
  return { bot, handled, watcherChecks, recorded, BOT_COMMANDS };
}

let nextId = 1;
const user = (id) => ({ id, is_bot: false, first_name: `u${id}`, username: `user${id}` });
const chat = (dm, from) => (dm ? { id: from, type: 'private' } : { id: -100, type: 'supergroup', title: 'G' });
function textUpdate(from, text, { dm = true, replyToBot = false } = {}) {
  const cmd = text.match(/^\/\S+/);
  return {
    update_id: nextId++,
    message: {
      message_id: nextId, date: 0, chat: chat(dm, from), from: user(from), text,
      ...(cmd ? { entities: [{ type: 'bot_command', offset: 0, length: cmd[0].length }] } : {}),
      ...(replyToBot ? { reply_to_message: { message_id: 5, date: 0, chat: chat(dm, from), from: BOT, text: 'hi' } } : {}),
    },
  };
}
const docUpdate = (from, caption, dm = true) => ({
  update_id: nextId++,
  message: { message_id: nextId, date: 0, chat: chat(dm, from), from: user(from), caption,
    document: { file_id: 'f', file_unique_id: 'u', file_name: 'a.pdf', mime_type: 'application/pdf' } },
});
const buttonUpdate = (from) => ({
  update_id: nextId++,
  callback_query: { id: 'cb1', from: user(from), chat_instance: 'x', data: 'agentnew:tim:openai',
    message: { message_id: 3, date: 0, chat: chat(true, from), from: BOT, text: 'pick' } },
});
const refusals = () => apiCalls.filter((c) => c.method === 'sendMessage' && c.payload.text === ACCESS_REFUSAL);

test('the gate is registered before every handler', () => {
  const use = SRC.indexOf('\ntg.use(accessGateMiddleware);');
  assert.ok(use > 0, 'tg.use(accessGateMiddleware) is missing');
  const first = SRC.search(/^tg\.(command|action|on|start|help|hears|settings|use|inlineQuery)\(/m);
  assert.equal(first, use + 1, 'something is registered on tg before the access gate');
  assert.equal((SRC.match(/^tg\.use\(/gm) ?? []).length, 1);
});

test('BOT_COMMANDS lists exactly the commands bot.js registers', () => {
  const { BOT_COMMANDS } = makeBot('');
  assert.deepEqual([...BOT_COMMANDS].sort(), [...new Set(REGISTERED)].sort());
  assert.ok(REGISTERED.length >= 16);
});

test('no handler in bot.js checks the allowlist on its own any more', () => {
  assert.doesNotMatch(SRC, /not authorized to use this bot/);
  assert.doesNotMatch(SRC, /ALLOWED_USERS\.has\(/);
});

test('allowlist set: a stranger is refused on every command, in a DM and in a group', async () => {
  for (const name of new Set(REGISTERED)) {
    for (const dm of [true, false]) {
      const { bot, handled } = makeBot(String(OWNER));
      apiCalls = [];
      await bot.handleUpdate(textUpdate(STRANGER, `/${name}${dm ? '' : '@TestCentaurBot'} somekey`, { dm }));
      assert.deepEqual(handled, [], `/${name} reached its handler (dm=${dm})`);
      assert.equal(refusals().length, 1, `/${name} got no refusal (dm=${dm})`);
    }
  }
});

test('allowlist set: a stranger is refused on chat, PDFs, mentions, replies and buttons', async () => {
  const cases = [
    ['DM text', textUpdate(STRANGER, 'send 5 usdc to @bob')],
    ['DM pdf', docUpdate(STRANGER, 'summarise this')],
    ['group mention', textUpdate(STRANGER, '@TestCentaurBot send 5 usdc to @bob', { dm: false })],
    ['group reply to bot', textUpdate(STRANGER, 'do it', { dm: false, replyToBot: true })],
    ['group pdf with mention', docUpdate(STRANGER, '@TestCentaurBot read this', false)],
  ];
  for (const [what, update] of cases) {
    const { bot, handled } = makeBot(String(OWNER));
    apiCalls = [];
    await bot.handleUpdate(update);
    assert.deepEqual(handled, [], `${what} reached a handler`);
    assert.equal(refusals().length, 1, `${what} got no refusal`);
  }
  const { bot, handled } = makeBot(String(OWNER));
  apiCalls = [];
  await bot.handleUpdate(buttonUpdate(STRANGER));
  assert.deepEqual(handled, [], 'the agentnew button ran');
  const answer = apiCalls.find((c) => c.method === 'answerCallbackQuery');
  assert.equal(answer?.payload.text, ACCESS_REFUSAL);
  assert.equal(answer?.payload.show_alert, true);
  assert.ok(ACCESS_REFUSAL.length <= 200, 'Telegram caps callback answers at 200 characters');
});

test('allowlist set: a stranger in a group is told once an hour, and never when not addressing the bot', async () => {
  const { bot, handled } = makeBot(String(OWNER));
  apiCalls = [];
  await bot.handleUpdate(textUpdate(STRANGER, 'gm everyone', { dm: false }));
  await bot.handleUpdate(textUpdate(STRANGER, '/connect@OtherBot', { dm: false }));
  await bot.handleUpdate(textUpdate(STRANGER, '/someotherbotcommand', { dm: false }));
  assert.equal(refusals().length, 0, 'a message not for this bot got a refusal');
  await bot.handleUpdate(textUpdate(STRANGER, '@TestCentaurBot hi', { dm: false }));
  await bot.handleUpdate(textUpdate(STRANGER, '/balance', { dm: false }));
  await bot.handleUpdate(textUpdate(STRANGER, '@TestCentaurBot hello?', { dm: false }));
  assert.equal(refusals().length, 1, 'refused more than once within the hour in a group');
  await bot.handleUpdate(textUpdate(STRANGER, 'hi'));
  await bot.handleUpdate(textUpdate(STRANGER, 'hi again'));
  assert.equal(refusals().length, 3, 'a DM is always answered');
  assert.deepEqual(handled, []);
});

test('allowlist set: a stranger can still win a watcher, be counted as a member, join, and claim a drop', async () => {
  const { bot, handled, watcherChecks, recorded } = makeBot(String(OWNER));
  apiCalls = [];
  await bot.handleUpdate(textUpdate(STRANGER, 'Moon soon', { dm: false }));
  await bot.handleUpdate(textUpdate(STRANGER, '@TestCentaurBot moon soon', { dm: false }));
  assert.deepEqual(watcherChecks.map((w) => [w.userId, w.text]), [['2', 'Moon soon'], ['2', '@TestCentaurBot moon soon']]);
  assert.ok(recorded.some((r) => r.chatId === -100 && r.userId === '2'));
  await bot.handleUpdate({ update_id: nextId++, message: { message_id: 9, date: 0, chat: chat(false, STRANGER), from: user(STRANGER), new_chat_members: [user(3)] } });
  await bot.handleUpdate(textUpdate(STRANGER, '/start claim_3f2a1b9c-aaaa-bbbb-cccc-1234567890ab'));
  assert.deepEqual(handled, ['join', '/start']);
  // Plain /start is still refused.
  await bot.handleUpdate(textUpdate(STRANGER, '/start'));
  assert.deepEqual(handled, ['join', '/start']);
});

test('allowlist set: a stranger tapping a key share link is refused like any stranger; no handler runs', async () => {
  const { bot, handled } = makeBot(String(OWNER));
  apiCalls = [];
  await bot.handleUpdate(textUpdate(STRANGER, '/start share_AbCdEfGhIjKlMnOpQrStUvWx'));
  assert.deepEqual(handled, []);
  assert.deepEqual(apiCalls.filter((c) => c.method === 'sendMessage').map((c) => c.payload.text), [ACCESS_REFUSAL]);
  // The owner's tap reaches /start, where the link is redeemed.
  await bot.handleUpdate(textUpdate(OWNER, '/start share_AbCdEfGhIjKlMnOpQrStUvWx'));
  assert.deepEqual(handled, ['/start']);
});

test('allowlist set: a stranger\'s key command is deleted, not kept in the chat', async () => {
  const { bot } = makeBot(String(OWNER));
  apiCalls = [];
  await bot.handleUpdate(textUpdate(STRANGER, '/connect qk_live_abcdefghijklmnopqrstuvwxyz'));
  assert.ok(apiCalls.some((c) => c.method === 'deleteMessage'));
});

test('allowlist set: people on it get every command, chat, PDF and button', async () => {
  const { bot, handled } = makeBot(`${OWNER}, 7`);
  apiCalls = [];
  for (const name of new Set(REGISTERED)) await bot.handleUpdate(textUpdate(7, `/${name}`));
  await bot.handleUpdate(textUpdate(7, 'hi'));
  await bot.handleUpdate(docUpdate(7, 'read this'));
  await bot.handleUpdate(buttonUpdate(7));
  assert.deepEqual(handled, [...[...new Set(REGISTERED)].map((n) => `/${n}`), 'text', 'document', 'button']);
  assert.equal(refusals().length, 0);
});

test('allowlist empty: everyone gets every command, chat, PDF and button', async () => {
  const { bot, handled } = makeBot('');
  apiCalls = [];
  for (const name of new Set(REGISTERED)) await bot.handleUpdate(textUpdate(STRANGER, `/${name}`));
  await bot.handleUpdate(textUpdate(STRANGER, '@TestCentaurBot hi', { dm: false }));
  await bot.handleUpdate(docUpdate(STRANGER, 'read this'));
  await bot.handleUpdate(buttonUpdate(STRANGER));
  assert.deepEqual(handled, [...[...new Set(REGISTERED)].map((n) => `/${n}`), 'text', 'document', 'button']);
  assert.equal(refusals().length, 0);
});

test('bot.js builds the gate from TELEGRAM_ALLOWED_USERS with the owner, and the right refusal', () => {
  assert.match(SRC, /createAccessGate\(\{ allowed: parseAllowedUsers\(TELEGRAM_ALLOWED_USERS, BOT_OWNER_ID\) \}\)/);
  assert.match(SRC, /refusalText\(\{ name: 'TeleCentaur', url: 'https:\/\/github\.com\/justinquidli\/telecentaur#setup', minutes: 10 \}\)/);
});
