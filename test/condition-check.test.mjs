/**
 * Conditional drops are checked on the scheduler's own AI key, never the
 * host's unless mayUseHostKey allows it. The evaluator runs on fake clients;
 * the bot.js wiring is extracted from source (bot.js connects on import).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { evaluateCondition, pickConditionModel, parseConditionResult, CONDITION_MAX_ROUNDS } from '../condition-check.js';

// ─── Evaluator ───────────────────────────────────────────────────────────────

const searches = [];
const search = async (q) => { searches.push(q); return [{ title: 'r', url: 'https://x', description: `about ${q}` }]; };

// Fake clients: each returns the queued responses in order and records requests.
function fakeAnthropic(responses) {
  const requests = [];
  return { requests, client: { messages: { create: async (req) => { requests.push(structuredClone(req)); return responses.shift(); } } } };
}
function fakeOpenAI(responses) {
  const requests = [];
  return { requests, client: { chat: { completions: { create: async (req) => { requests.push(structuredClone(req)); return responses.shift(); } } } } };
}
function fakeGemini(responses) {
  const requests = [];
  return { requests, client: { models: { generateContent: async (req) => { requests.push(structuredClone(req)); return responses.shift(); } } } };
}

const aText = (t) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: t }] });
const aTool = (q) => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'tu1', name: 'web_search', input: { query: q } }] });
const oText = (t) => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: t } }] });
const oTool = (q) => ({ choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'web_search', arguments: JSON.stringify({ query: q }) } }] } }] });
const gText = (t) => ({ candidates: [{ content: { role: 'model', parts: [{ text: t }] } }] });
const gTool = (q) => ({ candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'web_search', args: { query: q } } }] } }] });

test('evaluator: true and false answers, on all three client kinds', async () => {
  for (const [kind, fake, text] of [['anthropic', fakeAnthropic, aText], ['openai', fakeOpenAI, oText], ['gemini', fakeGemini, gText]]) {
    const yes = fake([text('{"result": true}')]);
    assert.equal(await evaluateCondition({ condition: 'c', llm: { kind, client: yes.client, model: 'm' }, search }), true, kind);
    const no = fake([text('Checked. {"result": false}')]);
    assert.equal(await evaluateCondition({ condition: 'c', llm: { kind, client: no.client, model: 'm' }, search }), false, kind);
    const junk = fake([text('I am not sure')]);
    assert.equal(await evaluateCondition({ condition: 'c', llm: { kind, client: junk.client, model: 'm' }, search }), false, `${kind}: unreadable → false`);
    assert.equal(yes.requests[0].model, 'm');
  }
});

test('evaluator: same prompt as before', async () => {
  const f = fakeAnthropic([aText('{"result": true}')]);
  const now = new Date('2026-06-27T22:30:00Z');
  await evaluateCondition({ condition: 'BTC above 100k', now, llm: { kind: 'anthropic', client: f.client, model: 'm' }, search });
  assert.equal(f.requests[0].messages[0].content,
    `Evaluate this condition as true or false via web search.\nCurrent time: ${now.toUTCString()}\nCondition: "BTC above 100k"\nRespond ONLY with JSON: {"result": true} or {"result": false}`);
  assert.equal(f.requests[0].tools[0].name, 'web_search');
});

test('evaluator: Anthropic tool round-trip feeds search results back', async () => {
  searches.length = 0;
  const f = fakeAnthropic([aTool('who won'), aText('{"result": true}')]);
  assert.equal(await evaluateCondition({ condition: 'c', llm: { kind: 'anthropic', client: f.client, model: 'm' }, search }), true);
  assert.deepEqual(searches, ['who won']);
  const second = f.requests[1].messages;
  assert.equal(second[1].role, 'assistant');
  assert.equal(second[2].content[0].type, 'tool_result');
  assert.equal(second[2].content[0].tool_use_id, 'tu1');
  assert.match(second[2].content[0].content, /about who won/);
});

test('evaluator: OpenAI-compatible tool round-trip feeds search results back', async () => {
  searches.length = 0;
  const f = fakeOpenAI([oTool('score'), oText('{"result": false}')]);
  assert.equal(await evaluateCondition({ condition: 'c', llm: { kind: 'openai', client: f.client, model: 'm' }, search }), false);
  assert.deepEqual(searches, ['score']);
  assert.equal(f.requests[0].tools[0].function.name, 'web_search');
  const msgs = f.requests[1].messages;
  assert.equal(msgs[1].tool_calls[0].id, 'c1');
  assert.equal(msgs[2].role, 'tool');
  assert.equal(msgs[2].tool_call_id, 'c1');
  assert.match(msgs[2].content, /about score/);
});

test('evaluator: Gemini tool round-trip, tools passed in config', async () => {
  searches.length = 0;
  const f = fakeGemini([gTool('rain'), gText('{"result": true}')]);
  assert.equal(await evaluateCondition({ condition: 'c', llm: { kind: 'gemini', client: f.client, model: 'm' }, search }), true);
  assert.deepEqual(searches, ['rain']);
  assert.equal(f.requests[0].config.tools[0].functionDeclarations[0].name, 'web_search');
  const contents = f.requests[1].contents;
  assert.equal(contents[1].role, 'model');
  assert.match(contents[2].parts[0].functionResponse.response.result, /about rain/);
});

test('evaluator: stops after 5 model calls, answering false', async () => {
  const f = fakeOpenAI(Array.from({ length: 10 }, () => oTool('again')));
  assert.equal(await evaluateCondition({ condition: 'c', llm: { kind: 'openai', client: f.client, model: 'm' }, search }), false);
  assert.equal(f.requests.length, CONDITION_MAX_ROUNDS);
  assert.equal(CONDITION_MAX_ROUNDS, 5);
});

test('evaluator: only web_search runs; a truncated OpenAI tool call is not acted on', async () => {
  searches.length = 0;
  const other = fakeAnthropic([{ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'x', name: 'connect_drop', input: {} }] }, aText('{"result": false}')]);
  await evaluateCondition({ condition: 'c', llm: { kind: 'anthropic', client: other.client, model: 'm' }, search });
  assert.deepEqual(searches, []);
  assert.match(other.requests[1].messages[2].content[0].content, /Unknown tool/);

  const cut = oTool('x');
  cut.choices[0].finish_reason = 'length';
  const f = fakeOpenAI([cut]);
  assert.equal(await evaluateCondition({ condition: 'c', llm: { kind: 'openai', client: f.client, model: 'm' }, search }), false);
  assert.deepEqual(searches, []);
});

test('parseConditionResult', () => {
  assert.equal(parseConditionResult('{"result": true}'), true);
  assert.equal(parseConditionResult('```json\n{"result":false}\n```'), false);
  assert.equal(parseConditionResult(null), false);
});

// ─── Key selection ───────────────────────────────────────────────────────────

const HOST = { anthropic: 'host-anth', openai: 'host-oai', gemini: 'host-gem', hermes: 'host-nous' };
function selector({ ownKeys = {}, allowed = new Set(['owner']), allowedNames = new Set(), host = HOST } = {}) {
  const mayCalls = [];
  return {
    mayCalls,
    pick: (userId, username, extra = {}) => pickConditionModel({
      userId, username, defaultProvider: 'anthropic',
      getUserKey: (id, p) => (ownKeys[id]?.[p] ? { apiKey: ownKeys[id][p], model: null } : null),
      mayUseHostKey: (id, name) => { mayCalls.push([id, name]); return allowed.has(String(id)) || (!!name && allowedNames.has(name)); },
      hostKeyFor: (p) => host[p] ?? null,
      modelFor: (p, stored) => stored || `default-${p}`,
      ...extra,
    }),
  };
}

test('keys: a user who may not use host keys and has none of their own is refused', () => {
  const { pick } = selector();
  assert.equal(pick('stranger', 'stranger'), null);
  assert.equal(pick('stranger', null, { activeProvider: 'anthropic' }), null);
});

test('keys: a user who may not use host keys runs on their own key, never a host one', () => {
  const { pick } = selector({ ownKeys: { u: { gemini: 'own-gem' } } });
  const p = pick('u', 'u');
  assert.deepEqual(p, { provider: 'gemini', apiKey: 'own-gem', model: 'default-gemini', source: 'own' });
  // Any of the linkable providers counts, OpenRouter and Nous included.
  assert.equal(selector({ ownKeys: { u: { openrouter: 'or' } } }).pick('u').apiKey, 'or');
  assert.equal(selector({ ownKeys: { u: { hermes: 'nous' } } }).pick('u').provider, 'hermes');
});

test('keys: the chat\'s active provider goes first among own keys', () => {
  const { pick } = selector({ ownKeys: { u: { anthropic: 'own-anth', openai: 'own-oai' } } });
  assert.equal(pick('u', 'u').provider, 'anthropic');
  assert.equal(pick('u', 'u', { activeProvider: 'openai' }).apiKey, 'own-oai');
  assert.equal(pick('u', 'u', { activeProvider: 'minds' }).provider, 'anthropic', 'minds is not a model the bot drives');
});

test('keys: an allowed user runs on the bot\'s default provider host key', () => {
  const owner = selector().pick('owner', null);
  assert.deepEqual(owner, { provider: 'anthropic', apiKey: 'host-anth', model: 'default-anthropic', source: 'host' });
  const byName = selector({ allowedNames: new Set(['alice']) }).pick('7', 'alice');
  assert.equal(byName.source, 'host');
  // Default provider unset on the host: another host key, own keys first.
  const noDefault = selector({ host: { openai: 'host-oai' }, ownKeys: { owner: { gemini: 'own-gem' } } }).pick('owner');
  assert.equal(noDefault.apiKey, 'own-gem');
  assert.equal(selector({ host: { openai: 'host-oai' } }).pick('owner').apiKey, 'host-oai');
});

test('keys: an old job without a stored username is checked by ID alone', () => {
  const { pick, mayCalls } = selector({ allowedNames: new Set(['alice']) });
  assert.equal(pick('7', null), null, 'allowed only by name: with no name stored, no host key');
  assert.deepEqual(mayCalls.at(-1), ['7', null]);
  assert.equal(pick('owner', undefined).source, 'host', 'allowed by ID still works');
});

// ─── bot.js wiring ───────────────────────────────────────────────────────────

const SRC = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'bot.js'), 'utf8');
const grab = (name) => {
  const m = SRC.match(new RegExp(`^(?:async )?function ${name}[\\s\\S]*?\\n}`, 'm'));
  if (!m) throw new Error(`Could not find function ${name} in bot.js — was it renamed?`);
  return m[0];
};
const build = (body, ret, args = {}) =>
  new Function(...Object.keys(args), `${body}\nreturn ${ret};`)(...Object.values(args));

// The real conditionModelFor and mayUseHostKey, over stub key stores.
function wiredSelector({ ownKeys = {}, allowedUsers = [] } = {}) {
  const mayUseHostKey = build(grab('mayUseHostKey'), 'mayUseHostKey', { BOT_OWNER_ID: 'owner', HOST_KEY_USERS: new Set(allowedUsers) });
  return build(grab('conditionModelFor'), 'conditionModelFor', {
    pickConditionModel, mayUseHostKey, DEFAULT_LLM_PROVIDER: 'anthropic',
    getChannelProvider: () => 'anthropic',
    getUserLlmKeyFor: (id, p) => (ownKeys[id]?.[p] ? { provider: p, apiKey: ownKeys[id][p], model: null } : null),
    hostKeyFor: (p) => HOST[p] ?? null,
    defaultModelForProvider: (p) => `default-${p}`,
    usingKey: (_id, key) => key,
  });
}

function runConditional({ stored, senderId = 'u', select }) {
  const sent = [];
  const used = [];
  let dropped = false;
  const job = { id: 'j', sender_id: senderId, chat_id: '5', drop_input: JSON.stringify(stored) };
  const run = build(grab('executeConditionalDrop'), 'executeConditionalDrop', {
    db: { prepare: () => ({ get: () => job, run: () => {} }) },
    conditionModelFor: select,
    NO_CONDITION_MODEL: 'Link one with /llm.',
    conditionLlm: async (pick) => { used.push(pick); return { kind: 'fake' }; },
    evaluateCondition: async () => true,
    braveSearch: async () => [],
    tg: { telegram: { sendMessage: async (chat, text) => { sent.push([chat, text]); } } },
    BOT_OWNER_ID: 'owner', getUserApiKey: () => 'quidli', QUIDLI_API_KEY: 'q',
    quidliDrop: async () => { dropped = true; return {}; },
    console: { error: () => {}, log: () => {}, warn: () => {} },
  });
  return { go: () => run('j'), sent, used, dropped: () => dropped };
}

const conditional = { type: 'conditional', condition: 'it rains', dropParams: { recipients: ['a'] } };

test('execution: no usable model → cancelled with a message, nothing checked, nothing sent', async () => {
  const r = runConditional({ stored: { ...conditional, schedulerUsername: 'stranger' }, senderId: 'stranger', select: wiredSelector() });
  await r.go();
  assert.equal(r.used.length, 0, 'no model call, host or otherwise');
  assert.equal(r.dropped(), false);
  assert.equal(r.sent.length, 1);
  assert.equal(r.sent[0][0], '5');
  assert.match(r.sent[0][1], /cancelled.*it rains[\s\S]*\/llm/);
});

test('execution: own key used for a user not allowed host keys', async () => {
  const r = runConditional({ stored: { ...conditional, schedulerUsername: 'u' }, select: wiredSelector({ ownKeys: { u: { openai: 'own' } } }) });
  await r.go();
  assert.deepEqual(r.used.map((p) => [p.provider, p.apiKey, p.source]), [['openai', 'own', 'own']]);
  assert.equal(r.dropped(), true);
});

test('execution: allowed users get the host key; the stored username is what\'s checked', async () => {
  const select = wiredSelector({ allowedUsers: ['alice'] });
  const r = runConditional({ stored: { ...conditional, schedulerUsername: 'alice' }, senderId: '7', select });
  await r.go();
  assert.equal(r.used[0].source, 'host');

  // Old job with no username: works by ID (the owner), refused for name-only allowlisting.
  const owner = runConditional({ stored: conditional, senderId: 'owner', select });
  await owner.go();
  assert.equal(owner.used[0].apiKey, 'host-anth');
  const old = runConditional({ stored: conditional, senderId: '7', select });
  await old.go();
  assert.equal(old.used.length, 0);
  assert.match(old.sent[0][1], /cancelled/);
});

test('scheduling: username is stored, and both callers pass it', () => {
  const handler = SRC.match(/if \(name === 'conditional_drop'\) \{[\s\S]*?\n {2}\}/)?.[0];
  assert.match(handler, /schedulerUsername: senderUsername \?\? null/);
  assert.match(handler, /NO_CONDITION_MODEL \+ ' Nothing was scheduled\.'/);
  assert.match(SRC, /senderUsername: msg\.from\.username \?\? null/);
  assert.match(SRC, /senderUsername: ctx\.from\.username \?\? null/);
});

test('scheduling: refused for a user with no usable model, before anything is stored', async () => {
  const handler = SRC.match(/if \(name === 'conditional_drop'\) \{[\s\S]*?\n {2}\}/)[0];
  const writes = [];
  const run = new Function('BOT_OWNER_ID', 'QUIDLI_API_KEY', 'conditionModelFor', 'NO_CONDITION_MODEL', 'db', 'crypto', 'executeConditionalDrop', 'setLongTimeout',
    `return async (name, input, { senderId, senderUsername = null, senderApiKey, currentChatId }) => { ${handler} };`)(
    'owner', 'q', wiredSelector(), 'Link one with /llm.', { prepare: () => ({ run: (...a) => writes.push(a) }) }, { randomUUID: () => 'id' }, () => {}, () => {});
  const input = { condition: 'c', checkAt: '2030-01-01T00:00:00Z', recipients: ['a'], amountInWeiPerRecipient: '1', tokenContract: '0x' };
  const out = JSON.parse(await run('conditional_drop', input, { senderId: 'stranger', senderUsername: 'stranger', senderApiKey: 'k', currentChatId: 5 }));
  assert.match(out.error, /\/llm[\s\S]*Nothing was scheduled/);
  assert.equal(writes.length, 0);

  const ok = JSON.parse(await run('conditional_drop', input, { senderId: 'owner', senderUsername: 'boss', senderApiKey: null, currentChatId: 5 }));
  assert.equal(ok.success, true);
  assert.equal(JSON.parse(writes[0][3]).schedulerUsername, 'boss');
});
