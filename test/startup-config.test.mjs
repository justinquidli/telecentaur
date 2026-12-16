/**
 * Any AI provider, not just Anthropic: the startup config check, and the
 * places that used the host Anthropic client when there may be none.
 *
 * bot.js connects to Telegram on import, so (as in agents.test.mjs) the
 * functions under test are extracted from its source.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const SRC = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'bot.js'), 'utf8');
const grab = (name) => {
  const m = SRC.match(new RegExp(`^(?:async )?function ${name}[\\s\\S]*?\\n}`, 'm'));
  if (!m) throw new Error(`Could not find function ${name} in bot.js — was it renamed?`);
  return m[0];
};
const build = (body, ret, args = {}) =>
  new Function(...Object.keys(args), `${body}\nreturn ${ret};`)(...Object.values(args));

const check = build(grab('startupConfigProblem'), 'startupConfigProblem');

test('startup: a non-Anthropic provider key alone is enough', () => {
  assert.equal(check({ TELEGRAM_TOKEN: 't', DEFAULT_LLM_PROVIDER: 'openai', OPENAI_API_KEY: 'sk' }), null);
  assert.equal(check({ TELEGRAM_TOKEN: 't', DEFAULT_LLM_PROVIDER: 'gemini', GEMINI_API_KEY: 'g' }), null);
  assert.equal(check({ TELEGRAM_TOKEN: 't', DEFAULT_LLM_PROVIDER: 'hermes', NOUS_API_KEY: 'n' }), null);
  assert.equal(check({ TELEGRAM_TOKEN: 't', ANTHROPIC_API_KEY: 'a' }), null, 'anthropic is still the default');
});

test('startup: a missing key gives one line that names it and points at npm run setup', () => {
  const one = check({ TELEGRAM_TOKEN: 't', DEFAULT_LLM_PROVIDER: 'openai', ANTHROPIC_API_KEY: 'a' });
  assert.equal(one, 'OPENAI_API_KEY is not set. Run `npm run setup` to set the bot up.');
  assert.ok(!one.includes('\n'));
  assert.equal(check({}), 'TELEGRAM_TOKEN and ANTHROPIC_API_KEY are not set. Run `npm run setup` to set the bot up.');
  assert.match(check({ TELEGRAM_TOKEN: 'your_telegram_bot_token_here', ANTHROPIC_API_KEY: 'a' }), /^TELEGRAM_TOKEN is not set/, 'placeholders count as unset');
  assert.match(check({ TELEGRAM_TOKEN: 't', DEFAULT_LLM_PROVIDER: 'nous', NOUS_API_KEY: 'n' }), /"nous".*anthropic, openai, gemini or hermes.*npm run setup/);
});

test('startup: the check runs before anything else and exits instead of throwing', () => {
  assert.doesNotMatch(SRC, /throw new Error\('(TELEGRAM_TOKEN|ANTHROPIC_API_KEY) is required'\)/);
  const block = SRC.match(/const problem = startupConfigProblem\(process\.env\);[\s\S]*?\n}/)?.[0];
  assert.ok(block, 'startup check block');
  assert.match(block, /console\.error\(/);
  assert.match(block, /process\.exit\(1\)/);
  assert.ok(SRC.indexOf('startupConfigProblem(process.env)') < SRC.indexOf('new Telegraf('), 'before the bot logs in');
  // .env.example placeholders are cleared before the config is read.
  assert.ok(SRC.indexOf("delete process.env[k]") < SRC.indexOf('} = process.env;'));
});

test('host Anthropic client is null without a key, and is never built from undefined', () => {
  assert.match(SRC, /const anthropic = ANTHROPIC_API_KEY \? new Anthropic\(\{ apiKey: ANTHROPIC_API_KEY, \.\.\.LLM_TIMEOUT \}\) : null;/);
});

test('no host Anthropic key: getAnthropicClient says what to do; a user key still works', () => {
  class Anthropic { constructor(o) { this.key = o.apiKey; } }
  const get = (anthropic, DEFAULT_LLM_PROVIDER = 'gemini') =>
    build(grab('getAnthropicClient'), 'getAnthropicClient', { Anthropic, LLM_TIMEOUT: {}, anthropic, DEFAULT_LLM_PROVIDER });
  assert.equal(get(null)('user-key').key, 'user-key');
  assert.throws(() => get(null)(null), (err) => err.code === 'NO_HOST_KEY'
    && /no Claude key/.test(err.message) && /\/llm anthropic <key>/.test(err.message) && /switch to gemini/.test(err.message));
  assert.throws(() => get(null, 'hermes')(null), /switch to nous/, 'Nous is called nous to users');
  const host = { host: true };
  assert.equal(get(host)(null), host);

  // What the user sees is that message, not "Anthropic error: ...".
  const friendly = build(grab('friendlyProviderError'), 'friendlyProviderError');
  let err;
  try { get(null)(null); } catch (e) { err = e; }
  assert.equal(friendly('anthropic', err), `⚠️ ${err.message}`);
});

test('no host Anthropic key: conditional drops are refused up front, and a pending one fails cleanly', async () => {
  // Refused when scheduled, before anything is stored.
  const handler = SRC.match(/if \(name === 'conditional_drop'\) \{[\s\S]*?\n {2}\}/)?.[0];
  assert.ok(handler);
  assert.ok(handler.indexOf('if (!anthropic) return JSON.stringify') < handler.indexOf('INSERT INTO scheduled_drops'));

  // One stored before the key was removed: it fails with a message, no crash, no send.
  const sent = [];
  let dropped = false;
  const job = { id: 'j', sender_id: '1', chat_id: '5', drop_input: JSON.stringify({ condition: 'it rains', dropParams: { recipients: ['a'] } }) };
  const db = { prepare: () => ({ get: () => job, run: () => {} }) };
  const run = build(grab('executeConditionalDrop'), 'executeConditionalDrop', {
    db, anthropic: null, CLAUDE_MODEL: 'm', braveSearch: async () => ({}),
    tg: { telegram: { sendMessage: async (chat, text) => { sent.push([chat, text]); } } },
    BOT_OWNER_ID: '1', getUserApiKey: () => null, QUIDLI_API_KEY: 'q',
    quidliDrop: async () => { dropped = true; return {}; },
    console: { error: () => {}, log: () => {} },
  });
  await run('j');
  assert.equal(dropped, false);
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], '5');
  assert.match(sent[0][1], /Conditional drop failed: this bot has no ANTHROPIC_API_KEY/);
});

test('no host Anthropic key: "switch to claude" needs a key of the user\'s own', () => {
  assert.match(SRC, /switchTarget === 'anthropic' && !ANTHROPIC_API_KEY\s*\n\s*&& !getUserLlmKeyFor\(senderId, 'anthropic'\) && !getUserLlmKeyFor\(senderId, 'openrouter'\)/);
});

test('host-key gate is unchanged: owner/allowlist only, for the four host providers', () => {
  assert.match(SRC, /const HOST_KEY_PROVIDERS = new Set\(\['anthropic', 'gemini', 'openai', 'hermes'\]\);/);
  const may = build(grab('mayUseHostKey'), 'mayUseHostKey', { BOT_OWNER_ID: '1', HOST_KEY_USERS: new Set(['alice']) });
  assert.equal(may('1'), true);
  assert.equal(may('2', 'alice'), true);
  assert.equal(may('2', 'bob'), false);
  assert.match(SRC, /if \(HOST_KEY_PROVIDERS\.has\(activeProvider\)\s*\n\s*&& !mayUseHostKey\(senderId, username\)\s*\n\s*&& !hasOwnKeyForProvider\)/);
});
