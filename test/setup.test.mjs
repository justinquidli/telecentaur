// npm run setup: the pieces that decide what gets written and checked.
// Every network call is a fake fetch; nothing here reaches a real service.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  looksUnset, parseEnv, formatValue, planChanges, mergeEnv, sendersWithCode, allowListHas,
  checkTelegram, readUpdates, checkAnthropic, checkOpenAICompatible, checkGemini, checkNous,
  checkProvider, PROVIDERS, checkConnect, chainChoices,
} from '../scripts/setup.mjs';
import { CHAINS } from '../default-chain.js';

const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

test('env: placeholders and empty values count as unset; quotes and export are read', () => {
  assert.ok(looksUnset('your_telegram_bot_token_here'));
  assert.ok(looksUnset(''));
  assert.ok(looksUnset(undefined));
  assert.ok(!looksUnset('abc'));
  const env = parseEnv('TELEGRAM_TOKEN=your_telegram_bot_token_here\nBRAVE_SEARCH_API_KEY="brave"\n# c\nexport GEMINI_API_KEY=g\nSYSTEM_PROMPT=\'hi there\'\n');
  assert.equal(env.get('BRAVE_SEARCH_API_KEY'), 'brave');
  assert.equal(env.get('GEMINI_API_KEY'), 'g');
  assert.equal(env.get('SYSTEM_PROMPT'), 'hi there');
  assert.ok(!env.has('c'));
});

test('env merge: changes keys in place, keeps comments, order and everything else', () => {
  const before = [
    '# my notes',
    'TELEGRAM_TOKEN=your_telegram_bot_token_here',
    'ANTHROPIC_API_KEY=sk-old',
    '# DEFAULT_CHAIN=base',
    'MAX_THING=7',
    '',
  ].join('\n');
  const out = mergeEnv(before, { TELEGRAM_TOKEN: '1:abc', DEFAULT_CHAIN: 'solana', BOT_OWNER_ID: '42', OPENAI_API_KEY: '', NOUS_MODEL: undefined });
  const lines = out.split('\n');
  assert.equal(lines[0], '# my notes');
  assert.equal(lines[1], 'TELEGRAM_TOKEN=1:abc', 'placeholder replaced on its own line');
  assert.equal(lines[2], 'ANTHROPIC_API_KEY=sk-old', 'untouched');
  assert.equal(lines[3], 'DEFAULT_CHAIN=solana', 'commented-out key is set where it was');
  assert.equal(lines[4], 'MAX_THING=7');
  assert.match(out, /# Added by `npm run setup`\nBOT_OWNER_ID=42\n$/);
  assert.ok(!/OPENAI_API_KEY/.test(out), 'empty values are never written');
  assert.equal(mergeEnv(out, { TELEGRAM_TOKEN: '1:abc' }), out, 'running it again changes nothing');
  const env = parseEnv(out);
  assert.equal(env.get('ANTHROPIC_API_KEY'), 'sk-old');
  assert.equal(env.get('BOT_OWNER_ID'), '42');
});

test('env merge: a fresh file, and values that need quoting', () => {
  assert.equal(mergeEnv('', { TELEGRAM_TOKEN: '1:a' }), '# Added by `npm run setup`\nTELEGRAM_TOKEN=1:a\n');
  assert.equal(formatValue('plain-value_1:2'), 'plain-value_1:2');
  assert.equal(formatValue('a b#c'), '"a b#c"');
  assert.equal(parseEnv(mergeEnv('', { X: 'a b#c' })).get('X'), 'a b#c');
});

test('plan: what is new, what would be replaced (and asked about), what is the same', () => {
  const existing = parseEnv('TELEGRAM_TOKEN=1:a\nANTHROPIC_API_KEY=your_anthropic_api_key_here\nBOT_OWNER_ID=5\nDEFAULT_CHAIN=base\n');
  const plan = planChanges(existing, { TELEGRAM_TOKEN: '1:a', ANTHROPIC_API_KEY: 'sk', BOT_OWNER_ID: '6', DEFAULT_CHAIN: 'base', QUIDLI_API_KEY: 'q', NOUS_MODEL: undefined });
  assert.deepEqual(plan, { add: ['ANTHROPIC_API_KEY', 'QUIDLI_API_KEY'], replace: ['BOT_OWNER_ID'], same: ['TELEGRAM_TOKEN', 'DEFAULT_CHAIN'] });
});

test('owner: only the private sender who carries the code, once each', () => {
  const msg = (id, text, extra = {}) => ({ update_id: id, message: { chat: { type: 'private' }, from: { id, username: `u${id}`, first_name: 'N' }, text, ...extra } });
  const updates = [
    msg(1, '/start'),
    msg(2, '/start c0de'),
    { update_id: 3, message: { chat: { type: 'group' }, from: { id: 3 }, text: '/start c0de' } },
    msg(4, '/start c0de', { from: { id: 4, is_bot: true } }),
    msg(2, 'c0de again'),
    { update_id: 9, callback_query: {} },
  ];
  assert.deepEqual(sendersWithCode(updates, 'c0de'), [{ id: '2', username: 'u2', name: 'N' }]);
  assert.deepEqual(sendersWithCode([], 'c0de'), []);
  assert.ok(allowListHas('1, 42 ,7', 42));
  assert.ok(!allowListHas('142', '42'));
  assert.ok(!allowListHas('', '42'));
});

test('telegram check: shows the bot; a bad token says where to get a new one', async () => {
  let url;
  const good = await checkTelegram('123:AbC-d_e', async (u) => { url = u; return reply(200, { ok: true, result: { id: 123, username: 'my_bot', first_name: 'My Bot', can_join_groups: true } }); });
  assert.equal(url, 'https://api.telegram.org/bot123:AbC-d_e/getMe');
  assert.deepEqual(good, { ok: true, id: '123', username: 'my_bot', name: 'My Bot', canJoinGroups: true });
  assert.match((await checkTelegram('123:x', async () => reply(401, { ok: false }))).why, /BotFather/);
  assert.match((await checkTelegram('123:x', async () => reply(404, { ok: false }))).why, /rejected/);
  const junk = await checkTelegram('not a token/../x', async () => { throw new Error('no call expected'); });
  assert.equal(junk.ok, false);
  assert.match(junk.why, /doesn't look like a bot token/);
});

test('reading updates: offset is passed; a running bot or webhook is a conflict, not a crash', async () => {
  let url;
  const r = await readUpdates('1:a', { offset: 10, timeout: 20 }, async (u) => { url = new URL(u); return reply(200, { ok: true, result: [{ update_id: 10 }] }); });
  assert.deepEqual(r, { ok: true, updates: [{ update_id: 10 }] });
  assert.equal(url.pathname, '/bot1:a/getUpdates');
  assert.equal(url.searchParams.get('offset'), '10');
  assert.equal(url.searchParams.get('timeout'), '20');
  assert.equal(url.searchParams.get('allowed_updates'), null, 'never changes what the bot itself receives');
  const running = await readUpdates('1:a', {}, async () => reply(409, { description: 'Conflict: terminated by other getUpdates request' }));
  assert.equal(running.conflict, true);
  assert.match(running.why, /already running/);
  assert.match((await readUpdates('1:a', {}, async () => reply(409, { description: "Conflict: can't use getUpdates method while webhook is active" }))).why, /webhook/);
});

test('anthropic check: one-token request; bad key, no credit, busy', async () => {
  let sent;
  assert.equal((await checkAnthropic('k', undefined, async (url, init) => { sent = { url, body: JSON.parse(init.body) }; return reply(200, {}); })).ok, true);
  assert.match(sent.url, /\/v1\/messages$/, 'a real request, not a model listing');
  assert.equal(sent.body.max_tokens, 1);
  assert.match((await checkAnthropic('k', undefined, async () => reply(401, { error: { message: 'invalid x-api-key' } }))).why, /rejected/);
  const broke = await checkAnthropic('k', undefined, async () => reply(400, { error: { message: 'Your credit balance is too low to access the Anthropic API.' } }));
  assert.equal(broke.noCredit, true);
  assert.match(broke.why, /no credit.*billing/);
  assert.deepEqual(await checkAnthropic('k', undefined, async () => reply(529, {})), { ok: true, busy: true });
  assert.match((await checkAnthropic('k', 'claude-x', async () => reply(403, { error: { message: 'no access' } }))).why, /can't use claude-x/);
});

test('providers: the four DEFAULT_LLM_PROVIDER values, Anthropic first and recommended', () => {
  assert.deepEqual(PROVIDERS.map((p) => p.id), ['anthropic', 'openai', 'gemini', 'hermes']);
  assert.deepEqual(PROVIDERS.map((p) => p.env), ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'NOUS_API_KEY']);
  assert.match(PROVIDERS[0].label, /recommended/);
});

test('OpenAI-compatible check: one-token request; bad key, no credit, wrong model, busy', async () => {
  const cfg = { baseURL: 'https://x/v1', key: 'k', model: 'm', billing: 'https://bill' };
  let sent;
  assert.deepEqual(await checkOpenAICompatible(cfg, async (url, init) => { sent = { url, init }; return reply(200, {}); }), { ok: true });
  assert.equal(sent.url, 'https://x/v1/chat/completions');
  assert.equal(sent.init.headers.authorization, 'Bearer k');
  assert.equal(JSON.parse(sent.init.body).max_tokens, 1);
  assert.match((await checkOpenAICompatible(cfg, async () => reply(401, { error: { message: 'bad' } }))).why, /rejected/);
  const broke = await checkOpenAICompatible(cfg, async () => reply(429, { error: { code: 'insufficient_quota', message: 'You exceeded your current quota' } }));
  assert.equal(broke.noCredit, true);
  assert.match(broke.why, /https:\/\/bill/);
  assert.match((await checkOpenAICompatible(cfg, async () => reply(404, { error: { code: 'model_not_found', message: 'nope' } }))).why, /can't use m/);
  assert.deepEqual(await checkOpenAICompatible(cfg, async () => reply(429, { error: { message: 'Rate limit reached' } })), { ok: true, busy: true });
});

test('Gemini check: picks a Flash model the key can use, then tries it', async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push([init.method ?? 'GET', url]);
    if (!init.method) return reply(200, { models: [
      { name: 'models/gemini-2.5-pro', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-3.0-flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
    ] });
    return reply(200, {});
  };
  assert.deepEqual(await checkGemini('K', undefined, fetchImpl), { ok: true, model: 'gemini-3.0-flash', busy: false });
  assert.match(calls[1][1], /models\/gemini-3\.0-flash:generateContent/);
  assert.equal((await checkGemini('K', 'gemini-2.5-pro', fetchImpl)).model, 'gemini-2.5-pro', 'a model already set is kept');
  assert.match((await checkGemini('K', undefined, async () => reply(400, {}))).why, /rejected/);
  assert.match((await checkGemini('K', undefined, async () => reply(200, { models: [] }))).why, /no Gemini model/);
});

test('Nous check: uses a live free model that answers a tool call, skipping ones that fail', async () => {
  const tried = [];
  const f = async (url, init = {}) => {
    if (!init.method) return reply(200, { data: [
      { id: 'x/no-tools:free', supported_parameters: [] },
      { id: 'y/broken:free', supported_parameters: ['tools'] },
      { id: 'z/works:free', supported_parameters: ['tools'] },
    ] });
    const { model, tools } = JSON.parse(init.body);
    tried.push(model);
    assert.ok(tools?.length, 'probes with a tool');
    return model === 'z/works:free' ? reply(200, { choices: [{ message: {} }] }) : reply(400, { message: 'missing tags' });
  };
  assert.deepEqual(await checkNous('k', 'retired/model:free', f), { ok: true, model: 'z/works:free' });
  assert.deepEqual(tried, ['y/broken:free', 'z/works:free']);
  assert.match((await checkNous('k', undefined, async (u, i = {}) => (i.method ? reply(401, {}) : reply(200, { data: [{ id: 'z/w:free', supported_parameters: ['tools'] }] })))).why, /rejected/);
  assert.match((await checkNous('k', undefined, async () => reply(200, { data: [] }))).why, /no free model/);
});

test('checkProvider routes each provider to its API and uses the configured model', async () => {
  const seen = [];
  const bodies = [];
  const f = async (url, init = {}) => {
    seen.push(new URL(url).host);
    if (init.body) bodies.push(JSON.parse(init.body));
    return reply(200, {
      models: [{ name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] }],
      data: [{ id: 'a/b:free', supported_parameters: ['tools'] }],
      choices: [{ message: {} }],
    });
  };
  for (const id of ['anthropic', 'openai', 'hermes', 'gemini']) assert.equal((await checkProvider(id, 'k', { CLAUDE_MODEL: 'claude-custom' }, f)).ok, true, id);
  assert.deepEqual([...new Set(seen)], ['api.anthropic.com', 'api.openai.com', 'inference-api.nousresearch.com', 'generativelanguage.googleapis.com']);
  assert.equal(bodies[0].model, 'claude-custom');
  assert.equal(bodies[1].model, 'gpt-4o');
  assert.equal((await checkProvider('nope', 'k', {}, f)).ok, false);
});

test('connect check: account, Agent wallet, low gas off Base', async () => {
  const tools = { connect_me: { profile: { username: 'ana' } }, connect_drop_balance: { walletAddress: '0xabc' } };
  const mcp = async (url, init) => {
    const { params } = JSON.parse(init.body);
    assert.equal(init.headers['x-api-key'], 'k');
    return reply(200, { result: { content: [{ type: 'text', text: JSON.stringify(tools[params.name]) }] } });
  };
  assert.deepEqual(await checkConnect('k', mcp), { ok: true, username: 'ana', smartSendWallet: '0xabc', lowGas: false });
  assert.match((await checkConnect('k', async () => reply(401, {}))).why, /connect\.quidli\.xyz\/payouts/);
  const noSmartSend = async (url, init) => {
    const { params } = JSON.parse(init.body);
    if (params.name === 'connect_drop_balance') return reply(200, { result: { isError: true, content: [{ type: 'text', text: 'Smart Send not enabled' }] } });
    return mcp(url, init);
  };
  assert.equal((await checkConnect('k', noSmartSend)).smartSendWallet, null);

  const withSol = (lamports) => async (url, init) => {
    const { params } = JSON.parse(init.body);
    const data = params.name === 'connect_me' ? { profile: { username: 'ana' } } : { walletAddress: 'So1', assets: [{ type: 'native', balanceInWei: lamports }] };
    return reply(200, { result: { content: [{ type: 'text', text: JSON.stringify(data) }] } });
  };
  assert.equal((await checkConnect('k', withSol('48593'), CHAINS.solana)).lowGas, true);
  assert.equal((await checkConnect('k', withSol('48593121'), CHAINS.solana)).lowGas, false);
  assert.equal((await checkConnect('k', withSol('0'), CHAINS.base)).lowGas, false, 'Base gas is sponsored');
});

test('chains offered: the ones Connect sends on, Base first; every known chain if Connect is down', async () => {
  const tool = (data) => async () => reply(200, { result: { content: [{ type: 'text', text: JSON.stringify(data) }] } });
  const choices = await chainChoices('k', tool({ chains: [{ chainId: 137, features: { drop: true } }, { chainId: 8453, features: { drop: true } }, { chainId: 4801, isTestnet: true }, { chainId: 42220, features: { drop: false } }] }));
  assert.deepEqual(choices.map((c) => c.slug), ['base', 'polygon']);
  const offline = await chainChoices('k', async () => reply(500, {}));
  assert.equal(offline[0].slug, 'base');
  assert.equal(offline.length, Object.keys(CHAINS).length);
});

test('a new .env starts from .env.example: placeholders and the chosen key are filled in place', async () => {
  const { readFileSync } = await import('node:fs');
  const example = readFileSync(new URL('../.env.example', import.meta.url), 'utf8');
  const ex = parseEnv(example);
  for (const k of ['TELEGRAM_TOKEN', 'DEFAULT_LLM_PROVIDER', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'NOUS_API_KEY', 'QUIDLI_API_KEY', 'MASTER_ENCRYPTION_KEY', 'BOT_OWNER_ID', 'TELEGRAM_ALLOWED_USERS']) {
    assert.ok(ex.has(k), `.env.example has ${k}`);
  }
  assert.equal(ex.get('DEFAULT_LLM_PROVIDER'), 'anthropic');
  assert.ok(looksUnset(ex.get('ANTHROPIC_API_KEY')), 'no AI key is pre-filled');
  const out = mergeEnv(example, { TELEGRAM_TOKEN: '1:a', DEFAULT_LLM_PROVIDER: 'openai', OPENAI_API_KEY: 'sk-o', BOT_OWNER_ID: '42', TELEGRAM_ALLOWED_USERS: '42' });
  const env = parseEnv(out);
  assert.equal(env.get('TELEGRAM_TOKEN'), '1:a');
  assert.equal(env.get('DEFAULT_LLM_PROVIDER'), 'openai');
  assert.equal(env.get('OPENAI_API_KEY'), 'sk-o');
  assert.equal(env.get('TELEGRAM_ALLOWED_USERS'), '42');
  assert.ok(!out.includes('# Added by'), 'every key already had a line');
  assert.equal(out.split('\n').length, example.split('\n').length, 'nothing added or lost');
});

test('Nous check: the bot\'s default, upstage/solar-mini-4-5:free, is tried before other free models', async () => {
  const { DEFAULT_NOUS_MODEL } = await import('../scripts/setup.mjs');
  assert.equal(DEFAULT_NOUS_MODEL, 'upstage/solar-mini-4-5:free');
  const botSrc = (await import('node:fs')).readFileSync(new URL('../bot.js', import.meta.url), 'utf8');
  assert.match(botSrc, /NOUS_MODEL = 'upstage\/solar-mini-4-5:free'/, 'bot.js and setup agree on the default');
  assert.doesNotMatch(botSrc, /hy4-flash/, 'the removed model is gone');
  const tried = [];
  const f = async (url, init = {}) => {
    if (!init.method) return reply(200, { data: [
      { id: 'a/other:free', supported_parameters: ['tools'] },
      { id: DEFAULT_NOUS_MODEL, supported_parameters: ['tools'] },
    ] });
    tried.push(JSON.parse(init.body).model);
    return reply(200, { choices: [{ message: {} }] });
  };
  assert.deepEqual(await checkNous('k', undefined, f), { ok: true, model: DEFAULT_NOUS_MODEL });
  assert.deepEqual(await checkNous('k', 'tencent/hy4-flash:free', f), { ok: true, model: DEFAULT_NOUS_MODEL }, 'a retired model in .env falls back to the default first');
  assert.deepEqual(tried, [DEFAULT_NOUS_MODEL, DEFAULT_NOUS_MODEL]);
});

test('setup tells the owner in Telegram once it has seen their tap', async () => {
  const { tellOwner, OWNER_FOUND_TEXT } = await import('../scripts/setup.mjs');
  let call;
  const ok = await tellOwner('T', 42, async (url, init) => { call = { url, body: JSON.parse(init.body) }; return { ok: true }; });
  assert.equal(ok, true);
  assert.match(call.url, /\/botT\/sendMessage$/);
  assert.deepEqual(call.body, { chat_id: 42, text: OWNER_FOUND_TEXT });
});
