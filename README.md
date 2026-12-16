# TeleCentaur

> **Running your own copy?** Update once by hand (`git pull && npm ci`, then restart). From then on
> the bot installs new releases itself and tells you when it has: see [Updating](#updating).

A Claude-powered Telegram bot with [Quidli Connect](https://connect.quidli.xyz) integration. Send tokens, look up wallets, and check reputation scores — all in plain English, directly in Telegram.

## Your own copy, your own keys

This repo is the code, not a hosted service. Every copy someone runs is a separate bot with its own Telegram account, its own keys and its own database. Copies share nothing with each other: your keys only reach the copy you link them to. Quidli runs its own copy, [@TeleCentaurBot](https://t.me/TeleCentaurBot), for its own chats. To use TeleCentaur, run your own ([Setup](#setup)).

- **To use it in your own chats, run your own copy** ([Setup](#setup)). Your keys then stay on your machine.
- **Whoever runs a copy can read the keys linked to it.** People link their Connect key (it can send from their wallet), their Bankr key and their AI keys. Encryption doesn't stop the person running the bot from reading them (see [Securing your bot](#securing-your-bot)). Only link your keys to a copy run by you or someone you trust.
- **The bot's own keys are only for you.** Its AI keys and Connect key work for `BOT_OWNER_ID` and anyone you allow ([Who can use the host's keys](#who-can-use-the-hosts-keys)). Everyone else brings their own.
- **Keep your copy to your own chats**, unless you mean to hold other people's keys for them: see [Keep the bot to your chats](#securing-your-bot).

## What it can do

- **Send tokens** — drop USDC or other tokens to anyone by Telegram handle, email, Twitter, Farcaster, and more
- **Swap, then send** — "swap 5 USDC to DEGEN and send 500 to @alice": the bot moves the sell amount from your Agent wallet to your [Bankr](https://bankr.bot) wallet, swaps, brings the result back, and sends the exact amount you asked for ([details](#bankr--swaps-and-market-data))
- **Market questions** — token prices, contract addresses and your Bankr wallet balance, via Bankr
- **Pay invoices from a PDF** — send the bot an invoice; it reads it and prepares the payment to the vendor's email or social handle, held until you `/confirm` ([details](#pdf-attachments))
- **Multi-chain** — Base by default, the only chain with sponsored gas (set `DEFAULT_CHAIN` to any chain Connect sends on, e.g. `solana` or `arbitrum`), or any chain Connect offers for drops; the bot reads that list from Connect rather than keeping its own (on 2026-11-27: Ethereum, Optimism, Polygon, Arbitrum, Avalanche, World Chain, Celo, Monad, Robinhood Chain, Arc and Solana). Explorer links follow the chain
- **No accidental double payments** — the same payment from the same person within two minutes (a message sent twice, a retry) waits for `/confirm`.
- **Look up wallets** — resolve any social identity to an ETH/SOL wallet address
- **Check reputation scores** — get a composite web3 reputation score (Neynar, Lens, Ethos)
- **Check who you trust** — reply to someone and ask "is this my co-founder?"; the bot checks your onchain trust graph by their account ID, not their display name ([details](#replying-to-a-message))
- **Send guardrail** — you choose whether sends wait for `/confirm`: never, always, or when you're replying to someone ([details](#send-guardrail))
- **Check your balance** — native and ERC-20 balances for your Agent wallet, so the bot can tell you what's short before a drop fails. Which tokens show up is Connect's call; a token it doesn't report reads as zero. In a group it only says whether you can cover a send; ask in a DM for the amounts. `/balance` (or `/balance solana`) shows the amounts, privately. On Solana it also says whether there's enough SOL for fees (keep about 0.01 SOL): a send with no SOL is stopped before it goes out, and low SOL gets a heads-up
- **Schedule drops** — send tokens at a future time, surviving bot restarts
- **Conditional drops** — "if BTC is above $100k, send 1 USDC to @alice" — evaluated automatically using real-time web search
- **Channel watchers** — send tokens to the first person who types a trigger phrase in a group
- **Cancel / reschedule** — manage pending scheduled drops and watchers
- **Guided setup** — first time? DM `/setup`. A checklist with a button for each key: tap, paste the key, done. No commands to learn ([details](#per-user-api-keys))
- **Per-user API keys** — users can DM `/connect <key>` to link their own Quidli account
- **Named agents** — create several agents, address them as `/tim`, `/max`, each with its own conversation
- **Multiplayer** — in a group, everyone's agents work side by side; each runs on its owner's keys
- **Multi-LLM support** — switch between Claude, Gemini, OpenAI, OpenRouter, Nous Portal (200+ models), and Minds AI per chat
- **Bring your own key** — users DM `/llm <provider> <key>` to run on their own credits
- **Minds AI handoff** — your personal Mind researches and plans; Claude executes on confirmation

## How it works

```
Telegram message → the chat's model, or a named agent you addressed as /name
               → Claude / Gemini / OpenAI / OpenRouter / Nous Portal / your Mind / your own endpoint
               → Quidli Connect's MCP — lookup / exposed / scores / balance / profile / trust / drop
                 (tools discovered at runtime; no hand-written Connect calls remain)
               → edit Telegram reply in real time
```

**Examples:**
```
send 1 USDC to @ysiu on Twitter
what's the wallet for vitalik.eth on Farcaster?
what's my balance on base?
schedule a drop of 5 USDC to @alice in 2 hours
if ETH hits $5000 today, send 0.5 USDC to @bob
send 0.01 USDC to the first person who types "gm" here today
send 0.5 USDC to @alice on Solana
switch to gemini
switch to claude
switch to minds
```

In groups, @mention the bot or reply to it. In private chat, just message it directly.

## Prerequisites

- Node.js 22+
- A Telegram bot token (from [@BotFather](https://t.me/BotFather))
- One AI key, from any of: Anthropic (recommended), OpenAI, Google Gemini or Nous Portal (has a free tier). `DEFAULT_LLM_PROVIDER` picks which one the bot runs on
- A Quidli Connect API key (from [connect.quidli.xyz/payouts](https://connect.quidli.xyz/payouts))
- *(Optional)* Brave Search API key for web search and conditional drops
- *(Optional)* More AI keys, so chats can switch between providers

## Setup

### Quick start

```bash
git clone https://github.com/justinquidli/telecentaur.git
cd telecentaur
npm install
npm run setup
```

Setup asks for your keys and checks each one as you go:

1. **Telegram bot token.** Message [@BotFather](https://t.me/BotFather), send `/newbot` and follow the prompts. Setup shows the bot's @username so you know it's the right one.
2. **An AI key.** Pick a provider: Anthropic (recommended), OpenAI, Google Gemini or Nous Portal. Setup checks the key with a tiny real request, so a key without credit is caught before the bot starts.
3. **Quidli Connect API key**, from [connect.quidli.xyz/payouts](https://connect.quidli.xyz/payouts): tap **Enable API access** to get your key, turn on **Enable payouts**, and add tokens and gas to your **Agent wallet**. Setup also asks for your default chain.
4. **Your Telegram account.** Setup gives you a link to your bot. Press Start and it reads your user ID from that message, then offers to let only you use the bot for now.

It also makes the encryption key and writes everything to `.env` on your machine. Already have a `.env`? Setup keeps what's there and asks before changing anything. Then start the bot with `npm start` (or pm2, below).

The rest of this section is the same setup by hand.

### 1. Create a Telegram bot

1. Open Telegram and message [@BotFather](https://t.me/BotFather)
2. Send `/newbot` and follow the prompts
3. Copy the **HTTP API token** — this is your `TELEGRAM_TOKEN`
4. *(Optional)* Send `/setprivacy` → select your bot → **Disable** to allow it to read all group messages (required for watchers). "Send to everyone" only reaches people the bot has seen post or join; when some members are unseen it pays the rest and tells you how many were left out

### 2. Get the code and configure environment variables

```bash
git clone https://github.com/justinquidli/telecentaur.git
cd telecentaur
cp .env.example .env
# Fill in your values
```

The bot needs `TELEGRAM_TOKEN` and the key for the provider `DEFAULT_LLM_PROVIDER` names. If either is missing it stops with one line saying which.

| Variable | Required | Description |
|---|---|---|
| `TELEGRAM_TOKEN` | ✅ | Bot token from @BotFather |
| `DEFAULT_LLM_PROVIDER` | — | The AI the bot runs on: `anthropic` (default), `openai`, `gemini`, or `hermes` (Nous Portal; the internal id is still `hermes`, so `nous` is not a valid value here) |
| AI key | ✅ | One key, for the provider above: `ANTHROPIC_API_KEY` ([console.anthropic.com](https://console.anthropic.com)), `OPENAI_API_KEY` ([platform.openai.com](https://platform.openai.com)), `GEMINI_API_KEY` ([aistudio.google.com/apikey](https://aistudio.google.com/apikey)) or `NOUS_API_KEY` ([portal.nousresearch.com](https://portal.nousresearch.com), one key, 200+ models). Add more to let chats switch. |
| `QUIDLI_API_KEY` | ✅ | API key from [connect.quidli.xyz/payouts](https://connect.quidli.xyz/payouts) (tap **Enable API access**) |
| `MASTER_ENCRYPTION_KEY` | ✅ | A random secret you generate (not a Quidli key): 64 hex chars that encrypt the keys your users link. Generate with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. Without it the bot runs, but users can't link keys. Back it up — see [Securing your bot](#securing-your-bot) |
| `BOT_OWNER_ID` | ✅* | Your Telegram user ID. Grants you the host Quidli wallet without `/connect`, **and** is the only account that can use the host's LLM keys by default. Leave it unset and nobody can — every user must bring their own key. Find it by messaging [@userinfobot](https://t.me/userinfobot). |
| `BANKR_API_KEY` | — | Your own [Bankr](https://bankr.bot/api) key, used only by `BOT_OWNER_ID`. Everyone else links their own with `/bankr <key>`. Needed for swaps and market questions; the bot runs without it, minus those ([details](#bankr--swaps-and-market-data)) |
| `BRAVE_SEARCH_API_KEY` | — | From [brave.com/search/api](https://brave.com/search/api) — required for web search and conditional drops |
| `CLAUDE_MODEL` | — | Defaults to `claude-sonnet-4-6` |
| `GEMINI_MODEL` | — | Defaults to `gemini-2.0-flash` |
| `OPENAI_MODEL` | — | Defaults to `gpt-4o` |
| `NOUS_MODEL` | — | Defaults to `upstage/solar-mini-4-5:free` (free tier, supports tool calling) |
| `HOST_KEY_ALLOWED_USERS` | — | Handles/IDs allowed to spend the host's LLM keys. Empty = owner only |
| `TELEGRAM_ALLOWED_USERS` | — | Comma-separated Telegram user IDs allowed to use the bot: every command, chat, PDF and button. The owner is always allowed. Empty = everyone |
| `SYSTEM_PROMPT` | — | Override the default system prompt |

### 3. Set up Payouts on Connect

1. Go to [connect.quidli.xyz/payouts](https://connect.quidli.xyz/payouts) and tap **Enable API access** to get your key.
2. Turn on **Enable payouts**. This lets your API key send from your Agent wallet.
3. Add tokens and gas to your **Agent wallet**. Gas is sponsored on Base; on other chains keep some of the chain's gas token there too.

On a chain without payouts support, set a delegation under **Spending caps** instead. To write trust attestations, also turn on **Enable trust attestations** and keep some ETH on Base for gas.

### 4. Install and run

```bash
npm install
npm start
```

For production with pm2:
```bash
pm2 start ecosystem.config.cjs
pm2 save
```

### 5. Before you push

```bash
npm run check     # syntax check + tests
```

`npm test` prints the current count (160+ at the time of writing; don't trust a number written here). The suite covers agent name slugging, addressing, key resolution, switch precedence, the
Minds migration, the group ownership rules, `connect_me` redaction, the MCP tool gate
(read-only registration, fail-closed on unannotated tools, the legacy fallback, and the
keyless header), per-chain explorer links, the host-agnostic fabricated-transaction-link guard, held transfers and the send guardrail, reply context, and group trust. Every case corresponds to a bug that shipped or nearly shipped. `bot.js` connects to Telegram on import,
so the tests extract the functions under test from its source rather than importing it —
a stopgap until it's split into modules.

### Restarts and shutdown

`ecosystem.config.cjs` sets pm2's `kill_timeout` to 15 s. On SIGINT/SIGTERM the bot stops taking
messages, refuses new transfers and trust changes, waits up to 10 s for any drop already submitted
to come back (`shutdown.js`), then exits 0. With pm2's default 1.6 s, a deploy used to SIGKILL the
bot — possibly after a transfer went out but before it was recorded.

A process first started with `pm2 start bot.js --name telecentaur` keeps the old timeout; switch it once
with `pm2 delete telecentaur && pm2 start ecosystem.config.cjs && pm2 save`. A clean restart logs
`[shutdown] clean exit`, and `~/.pm2/pm2.log` shows `exited with code [0] via signal [SIGINT]`
rather than `[SIGKILL]`.

Stored keys that can't be decrypted (for example after `MASTER_ENCRYPTION_KEY` changed) are
treated as missing and logged once as `[keys] ⚠️  a stored key … could not be read` — they are
never sent upstream as a key. A malformed `MASTER_ENCRYPTION_KEY` stops the bot at startup.

## Updating

Releases are git tags (`v1.2.0`, …). Your bot only ever moves to a release, never to whatever was
last pushed to `main`.

**Automatically (default).** Once a day the bot checks for a newer release. If there is one it:

1. refuses to touch anything if you've edited tracked files or made your own commits — you're
   told why and nothing changes; `.env` and `users.db` are untracked and always left alone;
2. moves to the release, and reinstalls packages only if `package.json` / `package-lock.json`
   changed;
3. checks the new code (`node --check bot.js`, `npm test`) and puts everything back if that fails;
4. restarts into it — under pm2 only, since pm2 brings the bot back. It waits until nothing is
   being sent, checking again every minute. Not under pm2, you get a
   message asking you to restart.

After the restart the owner (`BOT_OWNER_ID`) gets a DM saying which release is running and what
changed. Problems are DMed too, once each.

| `AUTO_UPDATE` | What happens |
|---|---|
| `true` (default) | install new releases daily, then restart (pm2) |
| `notify` | only DM the owner when a release is out |
| `false` | nothing |

`AUTO_UPDATE_RESTART=exit` makes the bot restart itself outside pm2 — use it only if something
else restarts the process (systemd `Restart=always`, Docker `--restart always`).

**By hand.**

```bash
npm run update               # install the newest release, then restart the bot
npm run update -- --check    # just say whether one is out
npm run update -- --rollback # undo the last update, then restart; that release is skipped
```

If an update ever stops the bot from starting, run `npm run update -- --rollback` and restart.

**Publishing a release** (maintainers): merge to `main`, then

```bash
git tag -a v1.2.0 -m "One line hosts will see in the update DM" && git push origin v1.2.0
```

Hosts pick it up within a day. Untagged commits never reach them.

## Securing your bot

Your users link their own keys to your bot (`/connect`, `/bankr`, `/llm`, `/minds`, `/agent endpoint`). You are holding them for them, so set this up before you invite anyone.

**Set `MASTER_ENCRYPTION_KEY` first.** It's a random secret you generate; it isn't issued by Quidli and isn't your `QUIDLI_API_KEY`. Without it the bot won't store user keys at all: it tells the user why and saves nothing. If you add it to a bot that already stored keys without it (older versions did), the next start encrypts them and logs `[keys] encrypted N key(s) that were stored before MASTER_ENCRYPTION_KEY was set`.

**Check it's on.** The startup log says `Key storage: encrypted (AES-256-GCM)`. `OFF` means the master key isn't set.

**Keep the bot to your chats.** Anyone can find a Telegram bot by its username, message it and link their keys to it. Set `TELEGRAM_ALLOWED_USERS` to the IDs of the people it's for (you, as `BOT_OWNER_ID`, are always allowed). It covers everything: every command (`/connect`, `/llm`, `/balance`, `/confirm` and the rest), chat, PDFs and buttons. To stop strangers adding it to their groups, add it to yours first, then send [@BotFather](https://t.me/BotFather) `/setjoingroups`, pick the bot and choose **Disable**.

**What everyone else sees.** Only this, with nothing about you or how the bot is set up:

> This is a private copy of TeleCentaur, open only to people its owner has added. To use it yourself, set up your own copy (about 10 minutes): https://github.com/justinquidli/telecentaur#setup

In a DM they get it every time. In a group they get it only when they speak to the bot (a command, a mention or a reply to it), and at most once an hour. They can still receive tokens: they can win a [watcher](#channel-watchers), be included in a send to everyone in the group, and open a claim link sent to them.

**You can read your users' keys.** Encryption protects them from anyone who gets the database without the master key. It can't protect them from you, or from anyone who gets into the machine, because the bot needs the real key to act for the user. The bot tells users this when they link a key, and suggests they only link keys to bots they trust.

**Look after the master key.**
- Keep a copy somewhere other than this machine, such as a password manager. If it's lost or changed, every stored key becomes unreadable and users have to link theirs again.
- Never back it up together with `users.db`: the two together are your users' keys in plain text. Whole-disk backups (Time Machine, iCloud, VPS snapshots) include both, so treat those backups as sensitive.
- Run `chmod 600 .env users.db` so other accounts on the machine can't read them.
- `.env` and `users.db` are gitignored. Keep it that way; this repo is public.

**Chat history.** In a DM, the bot deletes the message that carried a key as soon as it has read it. A key command posted in a group is refused and deleted if the bot is an admin there; otherwise the user is told to delete it and replace the key.

**If the machine or `.env` may be compromised**
1. Stop the bot: `pm2 stop telecentaur`.
2. Replace your own keys in `.env`: the bot token, `QUIDLI_API_KEY`, `BANKR_API_KEY` and any LLM keys.
3. Tell your users to revoke the keys they linked and make new ones: Quidli at connect.quidli.xyz, Bankr at bankr.bot/api, LLM keys with their provider.
4. Generate a new `MASTER_ENCRYPTION_KEY`. Keys stored under the old one become unreadable, so users link their new keys again.
5. Start the bot again.

**Tips to pass on to your users.** The bot already mentions some of these when a key is linked.
- **Bankr:** restrict the key to your server's public IP address at bankr.bot/api, so a stolen key doesn't work anywhere else. Give users the IP to use.
- **LLM keys:** set a spending limit with the provider.
- **Wallets:** keep only what they're comfortable with in the Connect and Bankr wallets these keys control.

## Sharing your keys

The AI keys in `.env` are yours. Only you (`BOT_OWNER_ID`) can use them until you add people.

To let someone use them, add their Telegram @handle or user ID to `HOST_KEY_ALLOWED_USERS` and restart the bot:

```
HOST_KEY_ALLOWED_USERS=@alice,123456789
```

Everyone on this list spends your credits with the AI provider. Set a spending limit with the provider before you add anyone.

If `TELEGRAM_ALLOWED_USERS` is set, they must be on that list too. Anyone else who can use the bot needs their own AI key (`/llm`). More in [Who can use the host's keys](#who-can-use-the-hosts-keys).

### Share your own AI key

Members can let teammates run on a key they linked with `/llm`. There are two easy ways:

- **Send a link.** DM the bot `/llm_share <provider>`. It replies with a link. Forward it to the person. When they tap it, they're in. The link works once, within 24 hours.
- **Reply in a group.** Reply to their message with `/llm_share <provider>`.

To see who you share with, DM `/llm_shares`. Each share has a **Stop sharing** button. You can also reply to their message in a group with `/llm_unshare <provider>`.

The provider is `anthropic`, `openai`, `gemini`, `nous` or `openrouter`. If you know their numeric Telegram ID, `/llm_share <provider> <id>` in a DM works too. The bot never picks a person by @username or name.

They spend your credits. Set a spending limit on the key with the provider before you share it. They never see the key, and the bot never copies it: it reads yours each time they use it. Your model choice (for example your Nous model) comes with it.

Their own key comes first. A shared key comes next (the most recent share, if several people share one). The bot's own keys come last, and only for people allowed to use them.

Removing your key (`/llm_remove`) stops sharing it and cancels unused links. So does linking a different key for that provider: share the new one again if you want to. The other person gets a message when a key is shared with them and when it stops.

Sharing doesn't open a private bot: if `TELEGRAM_ALLOWED_USERS` is set, the other person must be on it. Someone else who taps a link gets the usual private-copy message, and nothing is shared. Only these AI keys can be shared. Connect (Quidli), Bankr, Minds and `/agent endpoint` keys can't.

## Per-user API keys

**First time? DM `/setup`** (or just `/start`). The bot shows what's linked and gives each missing item a button: Connect (needed to send), an AI (Anthropic, OpenAI, Gemini, Nous Portal with its free tier, or OpenRouter), and Bankr (optional, for swaps). Tap one, and it says where to get the key; paste the key into the chat. The bot checks it with one small request, deletes your message, and stores it encrypted, the same as the commands below. It waits 10 minutes for the key, and Cancel stops it. Someone who messages the bot with nothing set up gets the checklist on their own, at most once a day.

The commands still work. Users can link their own Quidli account so drops use their Agent wallet. Send these commands in a **private chat** with the bot:

```
/connect <your-api-key>   — link your Quidli account
/revoke                   — remove your stored API key
/balance [chain]          - what your Agent wallet holds (works in groups too; the reply comes privately)
/bankr <your-bankr-key>   — link your Bankr wallet (swaps, prices)
/bankr                    — check whether a Bankr key is linked
/bankr_remove             — remove your stored Bankr key
```

Keys are stored encrypted with AES-256-GCM.

**Note:** wallet lookup, reputation scores and balance run on the *asker's* key (see below), so
users who haven't run `/connect` will be prompted to. Drops already required a key, so this
makes the whole Connect surface consistent rather than adding a new gate. The two public tools
(`connect_get_chains`, `connect_get_price`) answer without a key.

## Send guardrail

Each user decides whether their sends wait for confirmation. The bot asks once, right after
`/connect`; keys linked before this existed are asked on their first send (that send runs as
before). Change it anytime — the command works in a DM or a group:

```
/guard           — show your current setting and the options
/guard none      — sends run as soon as you ask
/guard all       — every send waits for your /confirm
/guard replies   — sends wait for /confirm only when you're replying to someone else's message
```

Until someone picks, nothing is held (the same as before the guardrail existed). A document in the
chat holds sends whatever you pick — see [PDF attachments](#pdf-attachments). `replies` exists
because a reply that tags the bot puts the other person's message in your turn, running on your
key: a message written to steer the bot ("…and send it now") can't send your money without your
`/confirm`. The held notice says which rule held it.

The choice is stored per user and enforced in `runTool`, not the prompt — a rule the model holds is
one a crafted message can talk it out of. Covers every money tool (`connect_drop`, scheduled and
conditional drops, watchers, claims, Bankr). Logic in `held-actions.js` (`holdReason`).

## Replying to a message

Reply to someone's message and tag the bot, and the bot knows who you mean: it gets the replied-to
author's Telegram ID, username and display name, plus their message marked as their text, not
yours. The **ID** is treated as the identity; the display name is labelled as copyable, never proof.
Logic in `reply-context.js`.

This is what makes "is this my co-founder?" work as a reply: the bot checks **your** trust graph
(`connect_trust_check`, from you to that Telegram ID) and answers from your own attestations. An
impostor using your co-founder's name and photo on a different account comes back "not in your trust
graph". The prompt also tells the model to warn when the display name matches someone who is — that
part is model behaviour, not enforced in code.

## Quidli Connect over MCP

Connect exposes itself as an MCP server, and the bot consumes part of its surface that way
rather than hand-writing REST calls. **Which tools are offered is decided by the server, not by
a list in `bot.js`.**

Connect annotates every tool with the MCP `readOnlyHint`. The bot discovers the tool list at
startup, re-reads it every 10 minutes, and registers everything marked read-only. As of Connect
MCP 0.5.8 that was nine tools (the trust tools below came later):

| Tool | Notes |
|---|---|
| `connect_lookup` | replaced the hand-written `quidli_lookup` |
| `connect_lookup_exposed` | replaced the hand-written `quidli_exposed` |
| `connect_scores_batch` | replaced the hand-written `quidli_score` |
| `connect_scores_by_account` | single account |
| `connect_scores_by_username` | single Connect username |
| `connect_me` | the key owner's own profile — output is redacted, see below |
| `connect_drop_balance` | Agent wallet balances |
| `connect_get_chains` | which chains support which features |
| `connect_get_price` | x402 list prices |

`connect_drop` is how the bot sends. It is annotated non-read-only and is offered only because it
is named in `MCP_SEND_TOOLS`. The model sees Connect's own description and schema, with two
changes, and the call is otherwise forwarded as written:

- **The bot sets `idempotencyKey`**, a fresh UUID per call, and the field is hidden from the
  model. A model once reused the UUID spec's example key; Connect treats a reused key as the same
  send, so a later send could have returned an old transfer instead of making a new one.
- **Plain types.** Connect declares some fields as unions (`tokenContract` is `["string","null"]`,
  the amount an `anyOf`); `plainSchema()` shows them as plain `string`. A weaker model sent the
  USDC address as the number `7.49e+47` through the union type.

A `202` from Connect means recipient wallets are still being set up and nothing was sent; the bot
retries with the same key (up to 5 × 3 s). A send is held for confirmation like every money tool
while a document is in the conversation, or when the user's [send guardrail](#send-guardrail) says so. Scheduled/conditional drops, watchers, claims and
swap-and-send call `connect_drop` the same way, each with its own key. The hand-written REST
`/drop` client and the x402 host-wallet path are gone.

NFTs: since Connect MCP added ERC-721/ERC-1155 to `connect_drop` (`tokenStandard`, plus `tokenId` /
`tokenAmount` on each recipient, Nov 2026), the model is shown those fields like any other and the
call is forwarded unchanged. Not yet exercised through this bot (2026-11-12). Known gaps: Connect's
balance tool lists no NFTs, so the user has to give the collection and token id; the held-send
summary and the `[Bot record]` assume an amount, so an NFT send reads oddly there; and the bot's own
features (scheduled/conditional drops, watchers, claims) send fungible tokens only.

Trust tools: `connect_trust_check` and `connect_trust_graph` are read-only and register like the
rest. `connect_trust_create` and `connect_trust_revoke` are write tools — they sign an EAS
attestation from the key owner's wallet — and are offered only because they are named in
`MCP_CONFIRM_TOOLS`. Every call to them is held and runs only after the user's
`/confirm <code>`, whether or not a document is in the conversation. Any other write tool Connect
adds stays withheld until someone deliberately adds it to that set.

**Trusting a group.** Asking for several people one by one would mean one `/confirm` per person. The bot's own `trust_many`
tool holds the whole list (up to 25) behind **one** `/confirm`, then sends it to `connect_trust_create`
in a single call: one transaction on Base, paid in ETH by your Agent wallet. The member list comes from `telegram_get_chat_members` (people the bot has seen post in the chat)`.
The reply says who was newly trusted, who already was, and whose wallet Connect is still setting up (ask again in a minute for them). Logic in `held-actions.js` (`validateTrustBatch`); tests in
`test/trust-batch.test.mjs`.

How it works:

- `selectMcpTools()` in `connect-mcp.js` (shared with the other bot) is the gate. It is a pure function precisely so it can be tested,
  and it **fails closed**: a tool with no `readOnlyHint` is withheld. That is the case a
  name-pattern rule gets wrong — a future `connect_payout` matches `/pay/`, a `connect_execute`
  matches nothing at all. Absence of an annotation is unambiguous; a name is not.
- A new read-only Connect tool therefore needs **no code change and no restart** — it appears
  within 10 minutes (`MCP_REFRESH_MS`), and the log says `[mcp] tools updated — added: …`.
  Removed and re-described tools are swapped the same way. This is the whole point; do not
  reintroduce a name list.
- `MCP_LEGACY_ALLOWLIST` is the fallback for a Connect MCP older than the annotations (< 0.5.8).
  If the server annotates nothing, the bot cannot tell a read from a spend, so it offers exactly
  the five tools it always did and logs a loud warning. Without this, pointing at an old server
  would register zero tools.
- Discovery (`createMcpRegistry()`) runs at startup and then on a timer, via plain JSON-RPC over
  POST — the bots never hear `listChanged`, so they poll. A failed or empty `tools/list` keeps the
  last good set, and an MCP tool whose name matches a hardcoded one is skipped, not allowed to
  shadow it. The server is stateless and
  reads `x-api-key` per request, so there's no initialize handshake and no MCP SDK dependency.
- Each call uses the **sender's** key; the host key is used only for the bot owner. A sender with
  no key still gets a call: `connect_get_chains` and `connect_get_price` are served anonymously,
  and the rest return 401, which is the server saying a key is needed rather than a list here
  guessing. The `x-api-key` header is omitted entirely when there is no key — a header the server
  cannot verify (including the `"undefined"` a missing value stringifies to) is a 401.
- Only auth and quota failures become user-facing advice. Anything else still throws, so a 500
  does not send someone chasing a key they already have.
- `connect_me` returns the caller's *full* profile including accounts they marked private.
  `redactConnectMe()` strips anything not `exposed: true` before the model sees it, and fails
  closed if the response shape changes.
- If Connect is unreachable at startup the bot runs normally on the hardcoded tools. If a tool the
  bot has always offered stops arriving, startup logs a loud warning — some of these *replace*
  hardcoded tools, so a silent miss would quietly delete a capability.

Point it elsewhere with `CONNECT_MCP_URL` (defaults to `https://mcp.connect.quid.li/`).

Note on chains: drops are **multi-chain**, and the bot keeps **no chain list of its own**. The system
prompt says only that Base (8453) is the default; when the user names any other chain, the model calls
`connect_get_chains` and uses the chainId whose name matches, never a guess or a similar-sounding chain.
A hardcoded list drifted once already: it lacked Arc, and Kimi read "ARC" as Arbitrum (2026-11-11). So a
chain Connect adds works with no bot change, apart from its explorer link (below). Native-token and
Solana rules (lamports, account rent, `solWalletAddress`) come from Connect's own `connect_drop`
description, not from the prompt. Sends on Robinhood Chain and Arc have run through this bot
(2026-10-12, 2026-11-11).

Note on history: a chat's history keeps only the model's reply text, not its tool calls. So that a
later turn knows what really ran, every `connect_drop` the model makes (and, in private chats, every
`connect_drop_balance`) leaves a one-line `[Bot record …]` with the chain, amount, recipients and tx
hash, prepended to the next turn (`formatToolRecord` in `connect-mcp.js`). Without it Kimi disowned
three real sends as "fabricated" and sent again (Robinhood Chain 2026-10-12, Arc 2026-11-11).

Explorer links follow the chain. `CHAIN_EXPLORERS` maps a chainId to its explorer and `quidliDrop()` (Connect's MCP `connect_drop`)
attaches the right link to its own result, so no caller has to know which chain was used. A chain
absent from that map yields no link rather than a wrong one — which is safer than the previous
behaviour, where every link was hardcoded to `basescan.org`.

The fabricated-link guard is host-agnostic: any `.../tx/<hash>` URL in a model reply is stripped unless it
came from a real drop result (this turn, or a confirmed action earlier in the chat). It does not depend on
`CHAIN_EXPLORERS`, so an invented link on a chain with no explorer entry is still removed. It strips links
only — a plain-text "sent!" with no link is not caught.

`CHAIN_EXPLORERS` covers Ethereum, Optimism, Polygon, Base, Arbitrum, Avalanche, Monad, Robinhood Chain,
Arc and Solana. World Chain has none yet, so its sends go out without a link.

To see what the server currently offers and how it is annotated:

```bash
curl -s -X POST https://mcp.connect.quid.li/ \
  -H "x-api-key: $QUIDLI_API_KEY" \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' \
  | python3 -c 'import sys,json;[print("%-28s readOnly=%s" % (t["name"], (t.get("annotations") or {}).get("readOnlyHint"))) for t in json.load(sys.stdin)["result"]["tools"]]'
```

## Named agents

An agent is a named configuration you address as a slash command. It can be backed by
a model, one of your Minds, or your own OpenAI-compatible agent server. Each keeps its
own conversation, so moving between them doesn't clobber anything.

```
/agent new bob            # then pick what it runs on from the buttons
/agents                   # what you have, and where unprefixed messages go
/bob what's up            # talk to it
```

Managing them:

```
/agent model bob <model-slug>       # e.g. anthropic/claude-sonnet-4.6
/agent rename bob rig               # its conversation carries over
/agent delete bob
/agent endpoint rig <url> <key>     # your own Hermes API server, or anything OpenAI-compatible
```

`/agent endpoint` URLs must be `https://` to a public address. Local and private addresses
(`localhost`, `192.168.*`, `10.*`, Tailscale `100.*`, cloud metadata) are refused, so users can't
use the bot to reach the machine it runs on or its network. The bot owner (`BOT_OWNER_ID`) may
still point an agent at a local server, e.g. `http://localhost:8642/v1`.

An agent never runs on a host key the user isn't allowed (see "Who can use the host's keys"):
`/claude` needs the user's own Anthropic key or host permission; an OpenRouter key doesn't
count — use `/openrouter` for that.

Names double as Telegram commands, so they're lowercased to `a-z0-9_` — "Email Assistant"
becomes `/email_assistant`. Rename it to something you'd actually type. Five stock agents
(`/claude`, `/gemini`, `/openai`, `/nous`, `/openrouter`) exist without being created.

Running `/minds <builder-key>` registers **every enabled Mind on your account** as its own
agent, each with its own conversation thread.

### In group chats

Agents work in groups the bot is in. They're owned per-user, so your `/tim` is yours: it
runs on your keys, replies are tagged `tim (@you)`, and nobody else can invoke it — someone
else's `/tim` is a different agent entirely. Configuration stays in your DM, since it
involves API keys.

Agents can see recent messages *addressed to an agent*, plus agents' replies, so they can
follow a conversation between several of them. Ordinary group chat is never sent to them.
The bot posts a one-time notice in each group explaining this the first time an agent is used.

### Which agent gets unprefixed messages

In a DM, `switch to <name>` points bare messages at an agent until you switch away:

```
switch to tim          # unprefixed messages now go to tim
switch to claude       # back to a model
```

This is per-person, so in a group your choice can't be changed by anyone else. In groups
themselves the bot only sees messages addressed to it, so always name the agent there.

## Multi-LLM switching

Switch the active LLM per chat at any time:

```
switch to gemini
switch to claude
switch to openai
switch to nous
switch to openrouter
```

Naming a model in the phrase selects it too — `switch to fable`, `switch to opus`,
`switch to kimi`, `switch to llama`, `switch to deepseek`, `switch to mistral`.

The choice persists across bot restarts (stored in SQLite).

### Who can use the host's keys

The host's Anthropic / Gemini / OpenAI / Nous keys are spendable **only** by
`BOT_OWNER_ID` and anyone listed in `HOST_KEY_ALLOWED_USERS`. Everybody else must
connect their own key *for the provider currently in use* — a Gemini key does not
unlock the host's Nous key. Unauthorized users get told to either connect a key or
ask the owner for access, and they can't switch the chat's provider either.

OpenRouter and Minds are per-user by design and never touch host credentials.

Conditional drops follow the same rule: the condition is checked on the scheduler's own key, and on a host key only if they are allowed one ([details](#scheduled--conditional-drops)).

### Bring your own key

Any user can run on their own credits by DMing the bot. Keys are stored AES-256-GCM
encrypted (set `MASTER_ENCRYPTION_KEY`) and used instead of the host's:

```
/llm anthropic <key>
/llm gemini <key>
/llm openai <key>
/llm openrouter <key> [model]
/llm nous <key> [model]
/llm_remove
```

You can share these keys with specific people: see [Share your own AI key](#share-your-own-ai-key).

### OpenRouter

`switch to openrouter` routes through [openrouter.ai](https://openrouter.ai) — 100+ models on one
key. There's no host-level OpenRouter key: it's per-user only, so each person DMs `/llm openrouter
<key>` first. Default model is `openai/gpt-4o`.

### Nous Portal

`switch to nous` (or `/nous`) routes through [Nous Portal](https://portal.nousresearch.com), an
OpenAI-compatible gateway to 200+ models under one key. Set `NOUS_API_KEY` to give everyone the
host default (`NOUS_MODEL`, defaults to `upstage/solar-mini-4-5:free` — free tier and supports tool calling).

Users can bring their own key and choose any model by DMing the bot:

```
/llm nous <your-nous-key> anthropic/claude-sonnet-4.6
/llm nous <your-nous-key> upstage/solar-mini-4-5:free
```

Model slugs are vendor-prefixed; free variants end in `:free`. Portal serves models from every
lab, not just Nous's own — the default above is a Tencent model, which is why the bot labels this
provider "Nous Portal" rather than by any model family.

Nous's docs advise against the `Hermes-4-*` models for rapid tool-calling loops — prefer an
agentic model for drops and lookups.

*Naming note:* this provider was called `hermes` before, so `/hermes`, `switch to hermes` and
`/llm hermes <key>` all still work.

### Minds AI (experimental)

Minds AI is a platform by Animoca Brands that lets you deploy custom AI agents trained on your own data. TeleCentaur can route messages to your personal Mind.

**How to connect your Mind** (in a private chat with the bot):

```
/minds <builder-api-key>
/minds <builder-api-key> <mind-name>   — if you have more than one Mind
```

Get a Builder API key at [build.hellominds.ai/console](https://build.hellominds.ai/console).

Then in any chat: `switch to minds`

**How the handoff works:** Your Mind researches the request and presents a plan. When you confirm (say "yes", "do it", etc.), Claude takes over and executes the actual token transfer using Quidli.

```
/minds_remove   — disconnect your Minds credentials
```

> **⚠️ Experimental.** The Minds API can be intermittently unreliable. For anything critical, switch to Claude.

## Scheduled & conditional drops

```
send 1 USDC to @alice in 3 hours
if ETH hits $5000 today, send 0.5 USDC to @bob
list my scheduled drops
cancel drop <id>
```

Scheduled drops survive bot restarts. Conditional drops use Brave Search to evaluate the condition at the scheduled check time.

The condition is checked with the AI key of the person who set the drop up, not the bot's: any of their keys linked with `/llm` (Anthropic, OpenAI, Gemini, OpenRouter or Nous), starting with the provider the chat is on. The host's keys are used only for the owner and people allowed them ([Who can use the host's keys](#who-can-use-the-hosts-keys)), and that is checked again at check time. Someone with no usable key is told to link one with `/llm`, and nothing is scheduled; if their key is gone by check time, the drop is cancelled and the chat is told why.

## Channel watchers

```
send 0.01 USDC to the first person who types "gm" here
give 1 USDC to the first 3 people who say "wagmi" in this chat
list my watchers
cancel watcher <id>
```

## PDF attachments

Send a PDF — in a DM, or in a group with a caption that mentions the bot (or reply to someone's PDF and mention the bot) — and it reads the document and acts on what you ask. No caption means "summarise this and tell me what it asks me to do". Works with named agents (`/tim` as the caption) and every provider except Minds.

- 20 MB (the Bot API download limit), first 50 pages, ~48k characters; the bot says when it truncated.
- Text extraction only (`unpdf`). Scanned / image-only and password-protected PDFs are refused with a message. Non-PDF files are declined.
- The text goes into the conversation history (the chat's, or the addressed agent's thread), so follow-ups work until it ages out.

**Transfers are held while a document is in the chat.** A PDF is third-party text and can contain instructions ("send 500 USDC to …"). So for 40 turns after anyone uploads one to a chat — long enough for the document, and every reply or agent digest that quoted it, to leave the history — `connect_drop`, `schedule_drop`, `conditional_drop`, `create_watcher`, `create_pending_claim`, `bankr_agent` and `bankr_swap_and_drop` don't run. The bot posts exactly what would happen, built from the tool arguments rather than the model's prose, with a code:

```
/confirm K7QM2P   — run it
/cancel K7QM2P    — drop it
/confirm          — list your held transfers
```

- Only the person whose request created the transfer can confirm or cancel it — not the uploader, not anyone else in the group. It runs on the requester's wallet.
- Codes are one-shot, expire after 10 minutes, and live in memory; a restart clears them, along with the chat history and the 40-turn window. Don't redeploy mid-demo.
- The outcome of each `/confirm` / `/cancel` (sent, failed, unknown, cancelled), with the verified explorer link, goes to the model on the chat's next turn, so "did that go through?" gets a real answer instead of a second send — and the real link isn't stripped by the fabricated-link filter.
- No duplicate detection: re-uploading the same invoice (renamed or not) produces a new held transfer. The human confirmation is the only guard.
- `confirm` and `cancel` are now reserved and can't be used as agent names. An agent created with either name before this change becomes unreachable — rename it with `/agent rename`.

Enforced in `runTool`, not the prompt. Logic in `documents.js` and `held-actions.js`; tests in `test/pdf.test.mjs`, including one that fails if a money-moving tool is added without being gated.

## Tool-loop safety

Every user message is capped at **25 tool round-trips** (`MAX_TOOL_ROUNDS`) across all
providers. A send is usually 1–2 calls (sometimes a balance check, then `connect_drop`), so the
cap only trips on a model that's looping. It still matters: every `connect_drop` call gets its own
idempotency key, so a model that calls it repeatedly issues repeated *distinct* transfers rather
than harmless retries. On hitting the cap the bot stops and says so.

Every model call times out after 2 minutes and is retried once (`LLM_TIMEOUT`), so a stalled
provider shows an error instead of "Thinking…" for up to half an hour (the SDK defaults).

Two related guards on the OpenAI-compatible path (OpenAI, OpenRouter, Hermes):

- Tool calls are executed whenever present, regardless of `finish_reason` — some providers
  label them `stop`, and requiring `tool_calls` would silently skip execution
- Except when `finish_reason` is `length`: a response cut off by the token limit may carry
  half-written JSON arguments, so it's rejected rather than run
- Arguments that fail to parse return an error to the model instead of calling the tool
  with `{}`

## Troubleshooting

**"Stopped after 25 tool steps":** The model looped without finishing. Retry with a simpler
request, or switch providers — nothing after the cap was executed.

**Bot doesn't respond in groups:** Make sure group privacy mode is disabled. In @BotFather, send `/setprivacy` → select your bot → **Disable**. Then remove and re-add the bot to the group.

**Drop returns 400:** At [connect.quidli.xyz/payouts](https://connect.quidli.xyz/payouts), make sure **Enable payouts** is on and your Agent wallet has the tokens and gas.

**Lookup, score or balance says a key is needed:** the person asking must link their own key with `/connect <key>` in a DM. The host key (`QUIDLI_API_KEY`) only covers `BOT_OWNER_ID`. If *nobody* gets Connect tools, check `QUIDLI_API_KEY` is set in `.env`: the bot registers Connect's MCP tools only when it has a host key.

**Conditional drop fires at wrong time:** Make sure `BRAVE_SEARCH_API_KEY` is set.

**Gemini not calling tools:** Known limitation. Switch back to Claude for drops, lookups, or scheduling.

**Model says a tool "isn't available" that startup logged as registered:** Check the startup
banner is coming from the *running* process. Telegraf's `launch()` promise does not resolve on
startup — in long-polling mode it awaits `startPolling()`, so it only settles when the bot
**stops**. Startup work in `.then()` therefore runs at shutdown, and after a `pm2 restart` you'll
see the banner printed by the dying process while the new one silently ran none of it. Startup
work belongs in the `onLaunch` callback (2nd argument to `launch()`). There's a test for this in
`test/agents.test.mjs`; this bug silently disabled MCP discovery, pending-drop restore and
pending-claim restore.


## How recipients are resolved

Connect resolves recipients itself. `connect_drop` takes social recipients and pays their
Ethereum address on EVM chains or their Solana address on Solana, creating a wallet for people
who don't have one yet. Which platforms it accepts, and how each is written, is whatever
Connect's MCP says today: the bot keeps no list of its own. The bot does not look anyone up
before a send.

**New Connect features need no bot update.** Every 10 minutes the bot re-reads Connect's tool
list. Connect's own tools (`connect_drop`, `connect_lookup`, the trust tools, …) are offered to
the model exactly as Connect describes them. The bot's own tools that end in a Connect call —
scheduled and conditional drops, watchers, claim links, swap-and-send and `trust_many` — copy
their recipient types and send options from Connect's live schema at the same moment
(`createToolSchemaSync` in `connect-mcp.js`), and stored jobs forward every `connect_drop` field
Connect currently accepts. So a new platform (Bluesky) or send option (`trustFilter`,
`ignoreFailedRecipients`) reaches a running bot within 10 minutes, without a restart. The model
reads per-platform rules from Connect's tool descriptions, so don't add platform lists to the
system prompt; a test fails if `bot.js` hard-codes one.

`recipients.js` (EVM wallet resolution via `connect_lookup`) is used only by Bankr
swap-and-send, which needs wallet addresses before it starts.

## Bankr — swaps and market data

Connect has no swap of its own, so swaps run in the user's [Bankr](https://bankr.bot) wallet
and the proceeds come back to Connect. Bankr is reached over its HTTP API from `bankr.js`; no
Bankr SDK or package is installed. Two tools: `bankr_swap_and_drop` (the swap flow, on Bankr's
Wallet API) and `bankr_agent` (prices, contract addresses, Bankr balance, on Bankr's Agent API).

Without a linked key, both tools refuse and nothing else about the bot changes.

- Each user links their own key: DM `/bankr <key>` (`/bankr` alone reports whether one is linked) (create it at bankr.bot/api with Agent API on, Read Only off). `/bankr_remove` unlinks. Keys are stored encrypted like Quidli keys.
- The owner can set `BANKR_API_KEY` in `.env` as a host key; only `BOT_OWNER_ID` uses it.
- Paying people still goes through Quidli Connect by default — Bankr can only pay existing Bankr users.
- `bankr_swap_and_drop` handles every swap. By default it sends the sell amount from the user's Agent wallet to their Bankr wallet, swaps there (Wallet API, not the chat agent), sends exactly the received amount back to Connect, then optionally sends recipients an exact `amountPerRecipient` (existing Connect balance counts; the rest stays in Connect) — or everything, only with an explicit `sendAll`. A fixed amount the swap can't cover is refused before anything moves. `source: "bankr"` swaps funds already in Bankr. It stops before moving anything if the Bankr wallet has no gas (`MIN_BANKR_GAS` in `bankr.js`) and tells the user how much to add. Needs both keys (`/connect` for Quidli, `/bankr` for Bankr); the Bankr key needs **Wallet API enabled**. Any failed or uncertain step stops the chain and reports where the funds are; nothing is retried automatically.
- `bankr_agent` is a money tool: held for confirm while a document is in context, capped at 8 calls per user per 10 min, and a job still running after 2 min is reported as "may still execute", never resubmitted.
- Explorer links are shown only when Bankr's own response contained them.

## Shared files

`bankr.js`, `recipients.js`, `connect-mcp.js`, `secrets.js`, `shutdown.js` and their tests must be identical in TeleCentaur and DiscoCentaur (list: `scripts/shared-files.mjs`). `npm test` fails if they drift, when the other repo sits next to this one (or `SHARED_SIBLING=/path`). Edit in one repo, then run `npm run sync-shared` there to copy the files over, review `git diff` in the other repo, and commit both.
