#!/usr/bin/env node
// npm run setup: gets a new TeleCentaur running with as few steps as possible.
//
// The only thing it can't do for you is create the Telegram bot (that happens
// in a chat with @BotFather). Everything else is checked or filled in here:
// the bot token, an AI key for any supported provider, the Quidli Connect key,
// your Telegram user ID, and the encryption key.
//
// Keys go into .env on this machine only. Nothing is sent anywhere except to
// the service each key belongs to (Telegram, your AI provider, Quidli Connect),
// to check it.
//
// Already running the bot? Setup reads your .env first, keeps every value you
// don't change, and asks before replacing one. MASTER_ENCRYPTION_KEY is never
// replaced: a new one would make every key your users linked unreadable.

import { createInterface } from 'node:readline/promises';
import { nousUserTag } from '../nous-tags.js';
import { existsSync, readFileSync, writeFileSync, copyFileSync, chmodSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { CHAINS, findChain, gasNote } from '../default-chain.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENV_PATH = join(ROOT, '.env');
const TELEGRAM_API = 'https://api.telegram.org';
const CONNECT_MCP = 'https://mcp.connect.quid.li/';

// ─── Pure helpers (tested) ────────────────────────────────────────────────────

export const looksUnset = (v) => !v || /^your_.*_here$/.test(String(v).trim());

export function parseEnv(text) {
  const out = new Map();
  for (const line of String(text ?? '').split('\n')) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (m) out.set(m[1], m[2].trim().replace(/^(['"])(.*)\1$/, '$2'));
  }
  return out;
}

// Values with spaces, quotes or # are quoted so dotenv reads them back as-is.
export function formatValue(v) {
  const s = String(v);
  return /[\s#"'\\]/.test(s) ? `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"` : s;
}

/**
 * Which of `values` would add a setting, replace one, or leave it as it is.
 * A placeholder (your_..._here) or an empty value counts as not set.
 */
export function planChanges(existing, values) {
  const plan = { add: [], replace: [], same: [] };
  for (const [k, v] of Object.entries(values)) {
    if (v === undefined || v === null || v === '') continue;
    const was = existing.get(k);
    if (looksUnset(was)) plan.add.push(k);
    else if (String(was) === String(v)) plan.same.push(k);
    else plan.replace.push(k);
  }
  return plan;
}

/**
 * Writes `values` into an existing .env text without disturbing anything else:
 * comments, order and every other setting stay as they were. A key already in
 * the file is changed on its own line; one that's only there commented out
 * (# KEY=...) is uncommented in place; anything else is added at the end.
 * Empty values are skipped, never written over a real one.
 */
export function mergeEnv(text, values) {
  const lines = String(text ?? '').split('\n');
  if (lines.length && lines.at(-1) === '') lines.pop();
  const todo = new Map(Object.entries(values).filter(([, v]) => v !== undefined && v !== null && v !== ''));
  const set = (re) => {
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(re);
      if (m && todo.has(m[1])) {
        lines[i] = `${m[1]}=${formatValue(todo.get(m[1]))}`;
        todo.delete(m[1]);
      }
    }
  };
  set(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=/);
  set(/^\s*#\s*([A-Z0-9_]+)\s*=/);
  if (todo.size) {
    if (lines.length) lines.push('');
    lines.push('# Added by `npm run setup`');
    for (const [k, v] of todo) lines.push(`${k}=${formatValue(v)}`);
  }
  return `${lines.join('\n')}\n`;
}

/**
 * People who sent the bot a private message carrying `code` (the deep-link
 * /start parameter), oldest first, one entry per person. The code keeps a
 * stranger who happens to message a new bot from being taken for its owner.
 */
export function sendersWithCode(updates, code) {
  const seen = new Map();
  for (const u of updates ?? []) {
    const m = u?.message;
    if (!m || m.chat?.type !== 'private' || !m.from || m.from.is_bot) continue;
    if (!String(m.text ?? '').includes(code)) continue;
    if (!seen.has(m.from.id)) seen.set(m.from.id, { id: String(m.from.id), username: m.from.username ?? null, name: m.from.first_name ?? '' });
  }
  return [...seen.values()];
}

/** Whether an existing TELEGRAM_ALLOWED_USERS already lets this ID in. */
export function allowListHas(list, id) {
  return String(list ?? '').split(',').map((s) => s.trim()).includes(String(id));
}

// ─── Checks against each service ──────────────────────────────────────────────

export async function checkTelegram(token, fetchImpl = fetch) {
  // Tokens look like 123456:ABC-xyz. Anything else would put junk in the URL.
  if (!/^\d+:[A-Za-z0-9_-]+$/.test(token)) {
    return { ok: false, why: 'That doesn\'t look like a bot token. It looks like 123456789:AA... and comes from @BotFather.' };
  }
  const res = await fetchImpl(`${TELEGRAM_API}/bot${token}/getMe`);
  if (res.status === 401 || res.status === 404) {
    return { ok: false, why: 'Telegram rejected this token. In @BotFather send /mybots, pick the bot, then API Token, and copy it again.' };
  }
  if (!res.ok) return { ok: false, why: `Telegram answered ${res.status}. Try again in a minute.` };
  const body = await res.json();
  if (!body?.ok || !body.result) return { ok: false, why: 'Telegram did not return the bot. Try again in a minute.' };
  const r = body.result;
  return { ok: true, id: String(r.id), username: r.username, name: r.first_name, canJoinGroups: r.can_join_groups !== false };
}

/**
 * One read of the bot's pending messages. 409 means another program is
 * reading them (the bot already running, or a webhook).
 */
export async function readUpdates(token, { offset, timeout = 0 } = {}, fetchImpl = fetch) {
  // No allowed_updates here: Telegram remembers it for later calls, the bot's included.
  const q = new URLSearchParams({ timeout: String(timeout) });
  if (offset !== undefined) q.set('offset', String(offset));
  const res = await fetchImpl(`${TELEGRAM_API}/bot${token}/getUpdates?${q}`);
  if (res.status === 409) {
    let msg = '';
    try { msg = String((await res.json())?.description ?? ''); } catch { /* no body */ }
    return { ok: false, conflict: true, why: /webhook/i.test(msg)
      ? 'This bot has a webhook set, so setup can\'t read its messages.'
      : 'Another copy of this bot is reading its messages (is it already running?).' };
  }
  if (!res.ok) return { ok: false, why: `Telegram answered ${res.status}.` };
  const body = await res.json();
  return { ok: true, updates: body?.result ?? [] };
}

// A real one-token request with the bot's default model, not just a key lookup:
// listing models works on an account with no credit, and the bot would then
// fail on its first message. Costs a fraction of a cent.
export const CHECK_MODEL = 'claude-sonnet-4-6';
export async function checkAnthropic(key, model = CHECK_MODEL, fetchImpl = fetch) {
  const res = await fetchImpl('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model, max_tokens: 1, messages: [{ role: 'user', content: 'hi' }] }),
  });
  if (res.ok) return { ok: true };
  let msg = '';
  try { msg = String((await res.json())?.error?.message ?? ''); } catch { /* no body */ }
  if (res.status === 401) return { ok: false, why: 'Anthropic rejected this key.' };
  if (/credit balance/i.test(msg)) {
    return { ok: false, noCredit: true, why: 'This key works, but the account has no credit. Add some at https://console.anthropic.com/settings/billing' };
  }
  if (res.status === 403 || res.status === 404) return { ok: false, why: `This key can't use ${model}. ${msg}`.trim() };
  if (res.status === 429 || res.status === 529) return { ok: true, busy: true }; // the key is fine; Anthropic is busy
  return { ok: false, why: `Anthropic answered ${res.status}${msg ? `: ${msg}` : ''}. Try again in a minute.` };
}

// OpenAI and Nous Portal speak the same API.
export async function checkOpenAICompatible({ baseURL, key, model, billing }, fetchImpl = fetch) {
  const res = await fetchImpl(`${baseURL}/chat/completions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model, max_tokens: 1, messages: [{ role: 'user', content: 'hi' }] }),
  });
  if (res.ok) return { ok: true };
  let err = {};
  try { err = (await res.json())?.error ?? {}; } catch { /* no body */ }
  const msg = String(err.message ?? '');
  if (res.status === 401) return { ok: false, why: 'This key was rejected.' };
  if (err.code === 'insufficient_quota' || /quota|credit|billing|balance/i.test(msg)) {
    return { ok: false, noCredit: true, why: `This key works, but the account has no credit. Add some at ${billing}` };
  }
  if (res.status === 404 || err.code === 'model_not_found') return { ok: false, why: `This key can't use ${model}. ${msg}`.trim() };
  if (res.status === 429 || res.status >= 500) return { ok: true, busy: true };
  return { ok: false, why: `The provider answered ${res.status}${msg ? `: ${msg}` : ''}.` };
}

// Gemini: list the models this key can use, pick a Flash model, then make a
// one-token request with it (that is where a missing quota shows up).
export async function checkGemini(key, preferred, fetchImpl = fetch) {
  const base = 'https://generativelanguage.googleapis.com/v1beta';
  const list = await fetchImpl(`${base}/models?key=${encodeURIComponent(key)}&pageSize=200`);
  if (list.status === 400 || list.status === 401 || list.status === 403) return { ok: false, why: 'Google rejected this key.' };
  if (!list.ok) return { ok: false, why: `Google answered ${list.status}. Try again in a minute.` };
  const names = ((await list.json()).models ?? [])
    .filter((m) => (m.supportedGenerationMethods ?? []).includes('generateContent'))
    .map((m) => String(m.name).replace(/^models\//, ''));
  const model = [preferred, 'gemini-2.5-flash'].find((m) => m && names.includes(m))
    ?? names.find((n) => /^gemini-[\d.]+-flash$/.test(n)) ?? names.find((n) => /flash/.test(n));
  if (!model) return { ok: false, why: 'This key has no Gemini model it can use.' };
  const res = await fetchImpl(`${base}/models/${model}:generateContent?key=${encodeURIComponent(key)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ contents: [{ parts: [{ text: 'hi' }] }], generationConfig: { maxOutputTokens: 1 } }),
  });
  if (res.ok || res.status === 429 || res.status >= 500) return { ok: true, model, busy: !res.ok };
  let msg = '';
  try { msg = String((await res.json())?.error?.message ?? ''); } catch { /* no body */ }
  return { ok: false, why: `Google answered ${res.status}${msg ? `: ${msg}` : ''}.` };
}

// Nous Portal retires free models without notice, so setup reads the live list
// and uses the first model that both exists and answers a tool call (the bot
// can't look anyone up or send without tools).
const NOUS = 'https://inference-api.nousresearch.com/v1';
const TOOL_PROBE = [{ type: 'function', function: { name: 'ping', description: 'Reply with ok', parameters: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] } } }];
// The bot's default (NOUS_MODEL in bot.js). Tried right after the model in
// .env, so an old retired choice falls back to it before any other free model.
export const DEFAULT_NOUS_MODEL = 'upstage/solar-mini-4-5:free';
export async function checkNous(key, preferred, fetchImpl = fetch) {
  const list = await fetchImpl(`${NOUS}/models`);
  if (!list.ok) return { ok: false, why: `Nous Portal answered ${list.status}. Try again in a minute.` };
  const models = (await list.json()).data ?? [];
  const toolCapable = (m) => (m.supported_parameters ?? []).includes('tools');
  const ids = new Set(models.map((m) => m.id));
  const candidates = [
    ...[preferred, DEFAULT_NOUS_MODEL].filter((id) => id && ids.has(id)),
    ...models.filter((m) => m.id.endsWith(':free') && toolCapable(m)).map((m) => m.id),
  ].filter((id, i, a) => a.indexOf(id) === i);
  if (!candidates.length) return { ok: false, why: 'Nous Portal lists no free model that supports tools right now. Set NOUS_MODEL to a paid one in .env.' };
  for (const model of candidates) {
    const res = await fetchImpl(`${NOUS}/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model, max_tokens: 50, messages: [{ role: 'user', content: 'Call ping.' }], tools: TOOL_PROBE, tags: [nousUserTag(key)] }),
    });
    if (res.status === 401) return { ok: false, why: 'This key was rejected.' };
    let body = {};
    try { body = await res.json(); } catch { /* no body */ }
    const msg = String(body?.error?.message ?? body?.message ?? '');
    if (/quota|credit|balance/i.test(msg)) return { ok: false, noCredit: true, why: 'This key works, but the account has no credit. Add some at https://portal.nousresearch.com' };
    if (res.ok && body.choices) return { ok: true, model };
  }
  return { ok: false, why: `None of these models answered a tool call: ${candidates.join(', ')}. Try again later, or set NOUS_MODEL in .env.` };
}

// The providers the bot can run on by default. The ids are DEFAULT_LLM_PROVIDER
// values; Nous Portal's is still 'hermes'.
export const PROVIDERS = [
  { id: 'anthropic', label: 'Anthropic (Claude), recommended: TeleCentaur is tuned for it', env: 'ANTHROPIC_API_KEY', keyName: 'Anthropic API key', where: 'https://console.anthropic.com/settings/keys' },
  { id: 'openai', label: 'OpenAI', env: 'OPENAI_API_KEY', keyName: 'OpenAI API key', where: 'https://platform.openai.com/api-keys' },
  { id: 'gemini', label: 'Google Gemini', env: 'GEMINI_API_KEY', keyName: 'Gemini API key', where: 'https://aistudio.google.com/apikey' },
  { id: 'hermes', label: 'Nous Portal (has a free tier)', env: 'NOUS_API_KEY', keyName: 'Nous Portal API key', where: 'https://portal.nousresearch.com' },
];

/** Checks a key for the chosen provider. Gemini and Nous also return the model to use. */
export async function checkProvider(id, key, env = {}, fetchImpl = fetch) {
  if (id === 'anthropic') return checkAnthropic(key, env.CLAUDE_MODEL || CHECK_MODEL, fetchImpl);
  if (id === 'openai') return checkOpenAICompatible({ baseURL: 'https://api.openai.com/v1', key, model: env.OPENAI_MODEL || 'gpt-4o', billing: 'https://platform.openai.com/settings/organization/billing' }, fetchImpl);
  if (id === 'hermes') return checkNous(key, env.NOUS_MODEL, fetchImpl);
  if (id === 'gemini') return checkGemini(key, env.GEMINI_MODEL, fetchImpl);
  return { ok: false, why: `unknown provider ${id}` };
}

async function connectTool(key, name, args, fetchImpl) {
  const res = await fetchImpl(CONNECT_MCP, {
    method: 'POST',
    headers: { 'x-api-key': key, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  if (res.status === 401 || res.status === 403) return { ok: false, auth: true };
  if (!res.ok) return { ok: false, why: `Connect answered ${res.status}` };
  const body = await res.json();
  const text = (body.result?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  if (body.error || body.result?.isError) return { ok: false, why: body.error?.message ?? text.slice(0, 200) };
  try { return { ok: true, data: JSON.parse(text) }; } catch { return { ok: true, data: null }; }
}

// Solana sends cost the sender a small fee, and paying a token to someone for
// the first time opens their token account (about 0.002 SOL). Below this, warn.
export const MIN_SOL_LAMPORTS = 10_000_000n; // 0.01 SOL

export async function checkConnect(key, fetchImpl = fetch, chain = CHAINS.base) {
  const me = await connectTool(key, 'connect_me', {}, fetchImpl);
  if (me.auth) return { ok: false, why: 'Connect rejected this key. Create one at https://connect.quid.li (API keys).' };
  if (!me.ok) return { ok: false, why: me.why ?? 'Connect did not answer. Try again in a minute.' };
  const bal = await connectTool(key, 'connect_drop_balance', { chainId: chain.id }, fetchImpl);
  const native = bal.ok ? (bal.data?.assets ?? []).find((a) => a.type === 'native') : null;
  let lowGas = false;
  try {
    const have = BigInt(native?.balanceInWei ?? 0);
    lowGas = !chain.sponsored && bal.ok && (chain.id === CHAINS.solana.id ? have < MIN_SOL_LAMPORTS : have === 0n);
  } catch { lowGas = true; }
  return {
    ok: true,
    username: me.data?.profile?.username ?? null,
    smartSendWallet: bal.ok ? (bal.data?.walletAddress ?? null) : null,
    lowGas,
  };
}

// The chains to offer: the known chains that Connect sends on right now,
// Base first. If Connect can't be asked, all of them.
export async function chainChoices(key, fetchImpl = fetch) {
  const all = Object.entries(CHAINS).map(([slug, c]) => ({ slug, ...c }));
  const r = await connectTool(key, 'connect_get_chains', {}, fetchImpl).catch(() => ({ ok: false }));
  const live = r.ok && Array.isArray(r.data?.chains) ? r.data.chains.filter((c) => !c.isTestnet && c.features?.drop !== false).map((c) => Number(c.chainId)) : null;
  return live?.length ? all.filter((c) => live.includes(c.id)) : all;
}

// ─── The wizard ───────────────────────────────────────────────────────────────

const b = (s) => `\x1b[1m${s}\x1b[0m`;
const ok = (s) => console.log(`  \x1b[32m✓\x1b[0m ${s}`);
const bad = (s) => console.log(`  \x1b[31m✗\x1b[0m ${s}`);

// One question per readline interface, closed right after, so nothing is left
// listening to stdin while a key is typed.
async function ask(q, def = '') {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return (await rl.question(`${q}${def ? ` [${def}]` : ''}: `)).trim() || def; }
  finally { rl.close(); }
}

async function yes(q, def = true) {
  const a = (await ask(`${q} (${def ? 'Y/n' : 'y/N'})`)).toLowerCase();
  return a ? a.startsWith('y') : def;
}

// Keys are read in raw mode: the label stays on screen and each character shows
// as a dot, so a paste visibly lands. Without a terminal (piped input) it falls
// back to a plain line read.
export function readHidden(prompt, { input = process.stdin, output = process.stdout } = {}) {
  if (!input.isTTY) return ask(prompt);
  output.write(`${prompt}: `);
  return new Promise((resolve) => {
    let buf = '';
    const done = () => {
      input.off('data', onData);
      input.setRawMode(false);
      input.pause();
      output.write('\n');
      resolve(buf.trim());
    };
    const onData = (chunk) => {
      for (const ch of chunk.toString('utf8')) {
        if (ch === '\r' || ch === '\n') return done();
        if (ch === '\u0003') { output.write('\n'); process.exit(130); }
        if (ch === '\u007f' || ch === '\b') {
          if (buf) { buf = buf.slice(0, -1); output.write('\b \b'); }
          continue;
        }
        if (ch < ' ') continue;
        buf += ch;
        output.write('•');
      }
    };
    input.setRawMode(true);
    input.resume();
    input.on('data', onData);
  });
}

async function askSecret(q, current) {
  const hint = looksUnset(current) ? '' : ` [Enter keeps …${String(current).slice(-4)}]`;
  const a = await readHidden(`${q}${hint}`);
  return a || (looksUnset(current) ? '' : current);
}

// Waits for the person to open the bot with the deep link and returns who they
// are. Long-polls for up to about five minutes. null if nobody came, or if
// another program is reading the bot's messages.
async function findOwner(token, username) {
  const code = randomBytes(4).toString('hex');
  // Skip anything that was waiting before this run, so only a fresh /start counts.
  const first = await readUpdates(token);
  if (!first.ok) { bad(first.why); return null; }
  let offset = first.updates.length ? first.updates.at(-1).update_id + 1 : undefined;
  console.log(`  Open this link in Telegram and press ${b('Start')}:\n\n    https://t.me/${username}?start=${code}\n`);
  process.stdout.write('  Waiting for your message');
  for (let i = 0; i < 15; i++) {
    const r = await readUpdates(token, { offset, timeout: 20 });
    if (!r.ok) { process.stdout.write('\n'); bad(r.why); return null; }
    if (r.updates.length) offset = r.updates.at(-1).update_id + 1;
    const found = sendersWithCode(r.updates, code);
    if (found.length) {
      process.stdout.write('\n');
      // Mark the message as read, so the bot doesn't answer it when it starts.
      await readUpdates(token, { offset }).catch(() => {});
      return found[0];
    }
    process.stdout.write('.');
  }
  process.stdout.write('\n');
  bad('No message arrived.');
  return null;
}

async function main() {
  const [major] = process.versions.node.split('.').map(Number);
  if (major < 22) { console.error(`TeleCentaur needs Node 22 or newer (this is ${process.versions.node}).`); process.exit(1); }

  const hadEnv = existsSync(ENV_PATH);
  // A new .env starts as a copy of .env.example, so every option stays documented.
  const examplePath = join(ROOT, '.env.example');
  const envText = hadEnv ? readFileSync(ENV_PATH, 'utf8') : existsSync(examplePath) ? readFileSync(examplePath, 'utf8') : '';
  const existing = hadEnv ? parseEnv(envText) : new Map();
  const v = {};

  console.log(`\n${b('TeleCentaur setup')}  (about 5 minutes)\n`);
  if (hadEnv) console.log('  Found your .env. Press Enter at any key to keep what is there; nothing is replaced without asking.\n');

  // 1. Telegram
  console.log(`${b('1/4 Telegram bot')}`);
  console.log('  In Telegram, message @BotFather (https://t.me/BotFather), send /newbot and');
  console.log('  follow the prompts. It gives you a token like 123456789:AA...\n');
  let tg;
  for (;;) {
    v.TELEGRAM_TOKEN = await askSecret('  Bot token', existing.get('TELEGRAM_TOKEN'));
    if (!v.TELEGRAM_TOKEN) continue;
    tg = await checkTelegram(v.TELEGRAM_TOKEN);
    if (tg.ok) break;
    bad(tg.why);
  }
  ok(`Bot @${tg.username} (${tg.name})`);

  // 2. AI provider
  console.log(`\n${b('2/4 AI provider')}`);
  console.log('  The bot runs on one of these by default. You can add the others later in .env.');
  PROVIDERS.forEach((p, i) => console.log(`    ${i + 1}. ${p.label}`));
  const was = PROVIDERS.findIndex((p) => p.id === existing.get('DEFAULT_LLM_PROVIDER'));
  const pick = Number(await ask('  Which one?', String(was >= 0 ? was + 1 : 1)));
  const prov = PROVIDERS[Math.max(1, Math.min(PROVIDERS.length, pick || 1)) - 1];
  v.DEFAULT_LLM_PROVIDER = prov.id;
  console.log(`  Get a key at ${prov.where}\n`);
  for (;;) {
    v[prov.env] = await askSecret(`  ${prov.keyName}`, existing.get(prov.env));
    if (!v[prov.env]) continue;
    const env = Object.fromEntries(existing);
    let r = await checkProvider(prov.id, v[prov.env], env);
    // No credit: keep the key, wait for the top-up, check again.
    while (r.noCredit) {
      bad(r.why);
      await ask('  Press Enter once credit is added');
      r = await checkProvider(prov.id, v[prov.env], env);
    }
    if (r.ok) {
      if (r.model && prov.id === 'gemini') v.GEMINI_MODEL = r.model;
      if (r.model && prov.id === 'hermes') v.NOUS_MODEL = r.model;
      ok(r.busy ? 'Key works (the provider is busy right now, which is fine)' : `Key works${r.model ? ` with ${r.model}` : ''}`);
      break;
    }
    bad(r.why);
  }

  // 3. Connect
  console.log(`\n${b('3/4 Quidli Connect')}`);
  console.log('  Sign in at https://connect.quid.li, create an API key, and turn on Smart Send.\n');
  for (;;) {
    v.QUIDLI_API_KEY = await askSecret('  Connect API key', existing.get('QUIDLI_API_KEY'));
    if (!v.QUIDLI_API_KEY) continue;
    const me = await checkConnect(v.QUIDLI_API_KEY);
    if (!me.ok) { bad(me.why); continue; }
    ok(`Connected as ${me.username ?? 'your account'}`);

    console.log('\n  Which chain should the bot use when someone doesn\'t name one?');
    console.log('  Pick the one most of your sends will be on. People can still name any chain in a request.');
    const choices = await chainChoices(v.QUIDLI_API_KEY);
    choices.forEach((c, i) => console.log(`    ${i + 1}. ${c.name}${c.sponsored ? ' (gas is sponsored)' : ` (sender pays gas in ${c.native})`}`));
    const wasChain = choices.findIndex((c) => c.id === findChain(existing.get('DEFAULT_CHAIN'))?.id);
    const pickChain = Number(await ask('  Which one?', String(wasChain >= 0 ? wasChain + 1 : 1)));
    const picked = choices[Math.max(1, Math.min(choices.length, pickChain || 1)) - 1];
    const chain = CHAINS[picked.slug];
    v.DEFAULT_CHAIN = picked.slug;

    const r = chain.sponsored ? me : await checkConnect(v.QUIDLI_API_KEY, fetch, chain);
    if (!r.smartSendWallet) { bad('Smart Send looks off. Turn it on at https://connect.quid.li → Smart Send before the bot sends anything.'); break; }
    if (chain.sponsored) ok(`Sends come from ${r.smartSendWallet}. Fund it with what you'll send (gas is sponsored on Base).`);
    else {
      ok(`Sends come from ${r.smartSendWallet} on ${chain.name}. Fund it with what you'll send.`);
      if (r.lowGas) bad(chain.id === CHAINS.solana.id
        ? 'It has under 0.01 SOL. Add some: each send costs a small fee, and paying someone a token for the first time costs about 0.002 SOL.'
        : `It has no ${chain.native}. ${gasNote(chain)}`);
    }
    break;
  }

  // 4. You
  console.log(`\n${b('4/4 Your Telegram account')}`);
  console.log('  The owner can use the bot\'s own AI and Connect keys. Everyone else brings their own.');
  const oldOwner = looksUnset(existing.get('BOT_OWNER_ID')) ? null : existing.get('BOT_OWNER_ID');
  let owner = null;
  if (oldOwner && await yes(`  BOT_OWNER_ID is ${oldOwner}. Keep it?`)) {
    v.BOT_OWNER_ID = oldOwner;
  } else {
    owner = await findOwner(v.TELEGRAM_TOKEN, tg.username);
    if (owner) {
      ok(`You are ${owner.username ? `@${owner.username}` : owner.name} (ID ${owner.id})`);
      v.BOT_OWNER_ID = owner.id;
    } else {
      console.log('  Type your Telegram user ID instead (message @userinfobot to see it), or press Enter to skip.');
      const typed = await ask('  Your user ID');
      if (/^\d+$/.test(typed)) v.BOT_OWNER_ID = typed;
      else bad('Skipped. Set BOT_OWNER_ID in .env later, or nobody can use the bot\'s own keys.');
    }
  }
  if (v.BOT_OWNER_ID) {
    const allowed = existing.get('TELEGRAM_ALLOWED_USERS');
    if (looksUnset(allowed)) {
      console.log('  Anyone can find a Telegram bot by its username and message it.');
      if (await yes('  Let only you use the bot for now? You can add people to TELEGRAM_ALLOWED_USERS later.')) {
        v.TELEGRAM_ALLOWED_USERS = v.BOT_OWNER_ID;
      }
    } else if (!allowListHas(allowed, v.BOT_OWNER_ID)) {
      if (await yes(`  TELEGRAM_ALLOWED_USERS is "${allowed}" and doesn't include you. Add ${v.BOT_OWNER_ID}?`)) {
        v.TELEGRAM_ALLOWED_USERS = `${allowed},${v.BOT_OWNER_ID}`;
      }
    }
  }

  // Never replace an encryption key that's there: the keys users linked are
  // encrypted with it.
  if (looksUnset(existing.get('MASTER_ENCRYPTION_KEY'))) v.MASTER_ENCRYPTION_KEY = randomBytes(32).toString('hex');

  // Write. Changes to values that were already set are listed and confirmed.
  const plan = planChanges(existing, v);
  if (plan.replace.length) {
    console.log(`\n  These settings in your .env will change: ${plan.replace.join(', ')}`);
    if (!await yes('  Save the changes?')) { console.log('\n  Nothing was written.\n'); return; }
  }
  if (!plan.add.length && !plan.replace.length) {
    console.log(`\n${b('Done.')} Your .env already had all of this; nothing changed.`);
  } else {
    if (hadEnv) {
      const bak = `${ENV_PATH}.backup-${Date.now()}`;
      copyFileSync(ENV_PATH, bak);
      chmodSync(bak, 0o600);
      console.log(`\n  (Your previous .env is saved as ${bak.split('/').pop()})`);
    }
    writeFileSync(ENV_PATH, mergeEnv(envText, v), { mode: 0o600 });
    chmodSync(ENV_PATH, 0o600); // mode only applies when the file is new
    console.log(`\n${b('Done.')} Settings are in .env (only on this machine).`);
    if (v.MASTER_ENCRYPTION_KEY) console.log('  Back up MASTER_ENCRYPTION_KEY somewhere safe: lose it and every key your users linked is gone.');
  }

  console.log(`\n  Start the bot with ${b('npm start')}, or keep it running with pm2:`);
  console.log('    pm2 start ecosystem.config.cjs && pm2 save');
  console.log('  Already running under pm2? `pm2 restart telecentaur --update-env` picks up the new .env.');
  console.log(`\n  Then message @${tg.username} in Telegram: "help".`);
  if (tg.canJoinGroups) {
    console.log(`\n  To stop strangers adding the bot to their groups: add it to yours first, then send`);
    console.log('  @BotFather /setjoingroups, pick the bot and choose Disable.');
  }
  console.log('  For channel watchers, also send @BotFather /setprivacy and choose Disable, so the bot reads group messages.\n');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => { console.error(`\nSetup stopped: ${err.message}`); process.exit(1); });
}
