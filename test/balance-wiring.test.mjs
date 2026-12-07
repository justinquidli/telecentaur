// TeleCentaur wiring for /balance, the Solana SOL check, the owner note and
// AI provider errors. bot.js connects on import, so functions are extracted
// from its source.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { CHAINS } from '../default-chain.js';
import { solanaFeeCheck } from '../wallet-balance.js';

const SRC = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'bot.js'), 'utf8');
const grab = (name) => {
  const m = SRC.match(new RegExp(`^(?:async )?function ${name}\\b[\\s\\S]*?\\n}`, 'm'));
  if (!m) throw new Error(`Could not find function ${name} in bot.js`);
  return m[0];
};
const build = (names, deps) =>
  new Function(...Object.keys(deps), `${names.map(grab).join('\n')}\nreturn { ${names.join(', ')} };`)(...Object.values(deps));

const SOL_ID = CHAINS.solana.id;
const USDC_SOL = CHAINS.solana.usdc;
const tgNote = (t) => String(t ?? '').replace(/^-# /gm, '');

test('/balance parsing: bare, with a chain, with @BotName and "on"; other commands are not it', () => {
  const { parseBalanceCommandTg } = build(['parseBalanceCommandTg'], {});
  assert.deepEqual(parseBalanceCommandTg('/balance'), { chain: null });
  assert.deepEqual(parseBalanceCommandTg('/balance sol'), { chain: 'sol' });
  assert.deepEqual(parseBalanceCommandTg('/balance@MyCentaurBot on solana'), { chain: 'solana' });
  assert.deepEqual(parseBalanceCommandTg('/bal base'), { chain: 'base' });
  assert.equal(parseBalanceCommandTg('/balances'), null);
  assert.equal(parseBalanceCommandTg('/confirm'), null);
});

const preCheck = (bal, chainId = SOL_ID) => build(['solanaPreCheck'], {
  DEFAULT_CHAIN_ID: chainId, SOLANA_CHAIN_ID: SOL_ID, solanaFeeCheck, tgNote,
  mcpCallTool: async () => JSON.stringify(bal),
}).solanaPreCheck;

const solBal = (lamports) => ({ walletAddress: 'SoLw', assets: [{ type: 'native', symbol: 'SOL', decimals: 9, balanceInWei: String(lamports) }] });

test('Solana pre-check: no SOL stops a USDC send; low SOL warns without Discord markup; Base is skipped', async () => {
  const send = { chainId: SOL_ID, tokenContract: USDC_SOL, amountInWeiPerRecipient: '1000000', recipients: [{}] };
  const none = await preCheck(solBal(0))(send, 'k');
  assert.match(none.problem, /^⚠️ Not sent: the Connect wallet on Solana has no SOL for the network fee/);
  const low = await preCheck(solBal(1_000_000))(send, 'k');
  assert.equal(low.problem, null);
  assert.match(low.note, /^⚠️ Low on SOL/);
  assert.doesNotMatch(low.note, /-# /);
  assert.equal(low.addr, 'SoLw');
  const base = await preCheck(solBal(0), 8453)({ ...send, chainId: 8453 }, 'k');
  assert.deepEqual(base, { problem: null, note: null, addr: null });
});

test('Solana pre-check: a balance read that fails leaves the send to Connect', async () => {
  const { solanaPreCheck } = build(['solanaPreCheck'], {
    DEFAULT_CHAIN_ID: SOL_ID, SOLANA_CHAIN_ID: SOL_ID, solanaFeeCheck, tgNote,
    mcpCallTool: async () => { throw new Error('HTTP 500'); },
  });
  assert.deepEqual(await solanaPreCheck({ chainId: SOL_ID }, 'k'), { problem: null, note: null, addr: null });
});

test('owner note: explains BOT_OWNER_ID instead of only "no key linked"', () => {
  const note = (deps) => build(['hostKeyOwnerNote'], deps).hostKeyOwnerNote();
  assert.equal(note({ QUIDLI_API_KEY: '', BOT_OWNER_ID: '1' }), '');
  assert.match(note({ QUIDLI_API_KEY: 'k', BOT_OWNER_ID: '' }), /BOT_OWNER_ID is empty/);
  const n = note({ QUIDLI_API_KEY: 'k', BOT_OWNER_ID: '99' });
  assert.match(n, /only pays for its owner \(Telegram ID 99\)/);
  assert.match(n, /don't need a new one/);
  assert.equal((SRC.match(/hostKeyOwnerNote\(\)/g) ?? []).length, 4);
});

test('AI errors name the provider; temporary ones say keys are fine', () => {
  const { friendlyProviderError } = build(['friendlyProviderError'], {});
  assert.match(friendlyProviderError('anthropic', new Error('529 overloaded_error')), /Anthropic \(the AI provider\) had a temporary problem\. Your keys are fine/);
  assert.match(friendlyProviderError('openai', new Error('fetch failed')), /OpenAI.*temporary/);
  assert.match(friendlyProviderError('anthropic', new Error('401 invalid x-api-key')), /rejected its API key.*Connect key isn't affected/);
  assert.match(friendlyProviderError('gemini', new Error('RESOURCE_EXHAUSTED')), /Gemini.*rate-limiting or out of quota/);
  assert.match(SRC, /await editor\.finalize\(friendlyProviderError\(rollbackProvider, err\)\)/);
});

test('wiring: /balance registered and listed, SOL notes around the send, startup owner check', () => {
  assert.match(SRC, /tg\.command\(\['balance', 'bal'\]/);
  assert.match(SRC, /\{ command: 'balance'/);
  assert.match(SRC, /sol = await solanaPreCheck\(input, keyToUse\)/);
  assert.match(SRC, /if \(sol\.note\) heldNotices\?\.push\(sol\.note\)/);
  assert.match(SRC, /sol\?\.note\) heldNotices\?\.push\(tgNote\(solanaFailHint\(sol\.addr\)\)\)/);
  assert.match(SRC, /BOT_OWNER_ID is empty, so the bot's Connect key pays for nobody/);
  // Amounts only in the private chat.
  const h = grab('handleBalance');
  assert.match(h, /if \(isPrivate\) return ctx\.reply\(text\)/);
  assert.match(h, /ctx\.telegram\.sendMessage\(senderId, text\)/);
});
