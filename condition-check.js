/**
 * Conditional drops: which model checks the condition, and the check itself.
 *
 * The condition is checked on the SCHEDULER's own AI key. Scheduling a drop
 * only needs the user's own Quidli key, so checking it on the host's key let
 * anyone spend the host's AI credits. Host keys are used only for people
 * mayUseHostKey() allows, the same gate normal chat uses.
 *
 * Side-effect free so tests can import it: clients and lookups are passed in.
 */

export const CONDITION_MAX_ROUNDS = 5;

// Order the scheduler's own keys are tried in, after the provider the chat is
// on. Minds and /agent endpoints are not used: they aren't plain tool-calling
// models the bot drives itself.
export const OWN_KEY_ORDER = ['anthropic', 'openai', 'gemini', 'openrouter', 'hermes'];

// Providers the host can hold a key for (OpenRouter is bring-your-own-key).
export const HOST_KEY_ORDER = ['anthropic', 'openai', 'gemini', 'hermes'];

/**
 * Picks the key and model that check a user's condition, or null if there is
 * none they may use. Never returns a host key unless mayUseHostKey says so.
 *
 * @returns {{ provider: string, apiKey: string, model: string|null, source: 'own'|'host' } | null}
 */
export function pickConditionModel({
  userId, username = null, activeProvider = null, defaultProvider = 'anthropic',
  getUserKey, mayUseHostKey, hostKeyFor, modelFor = () => null,
}) {
  const allowed = !!mayUseHostKey(userId, username);
  const host = (provider) => {
    const apiKey = hostKeyFor(provider);
    return apiKey ? { provider, apiKey, model: modelFor(provider, null), source: 'host' } : null;
  };

  // Allowed users run on the bot's own default provider, as their chat does.
  if (allowed) {
    const pick = host(defaultProvider);
    if (pick) return pick;
  }

  const order = [activeProvider, ...OWN_KEY_ORDER]
    .filter((p, i, all) => OWN_KEY_ORDER.includes(p) && all.indexOf(p) === i);
  for (const provider of order) {
    const own = getUserKey(userId, provider);
    if (own?.apiKey) return { provider, apiKey: own.apiKey, model: modelFor(provider, own.model ?? null), source: 'own' };
  }

  if (allowed) {
    for (const provider of HOST_KEY_ORDER) {
      const pick = host(provider);
      if (pick) return pick;
    }
  }
  return null;
}

export function conditionPrompt(condition, now = new Date()) {
  return `Evaluate this condition as true or false via web search.\nCurrent time: ${now.toUTCString()}\nCondition: "${condition}"\nRespond ONLY with JSON: {"result": true} or {"result": false}`;
}

// true/false from the model's answer; anything unreadable counts as false.
export function parseConditionResult(text) {
  const match = String(text ?? '').match(/\{.*"result"\s*:\s*(true|false).*\}/s);
  return match ? match[1] === 'true' : false;
}

const SEARCH = {
  name: 'web_search',
  description: 'Search the web',
  schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
};

async function runSearch(name, args, search) {
  if (name !== SEARCH.name) return JSON.stringify({ error: `Unknown tool ${name}. Only web_search is available.` });
  return JSON.stringify(await search(args?.query ?? ''));
}

/**
 * Asks the model whether the condition is true, letting it search the web for
 * up to maxRounds model calls. Returns true or false; an answer that never
 * arrives counts as false, so the drop doesn't run.
 *
 * llm: { kind: 'anthropic' | 'openai' | 'gemini', client, model }
 *   anthropic — an Anthropic SDK client
 *   openai    — an OpenAI SDK client (OpenAI, OpenRouter, Nous Portal)
 *   gemini    — a @google/genai client
 * search: async (query) => results
 */
export async function evaluateCondition({ condition, now = new Date(), llm, search, maxRounds = CONDITION_MAX_ROUNDS }) {
  const prompt = conditionPrompt(condition, now);
  const run = { anthropic: viaAnthropic, openai: viaOpenAI, gemini: viaGemini }[llm?.kind];
  if (!run) throw new Error(`Unsupported model kind: ${llm?.kind}`);
  return run({ prompt, client: llm.client, model: llm.model, search, maxRounds });
}

async function viaAnthropic({ prompt, client, model, search, maxRounds }) {
  const tools = [{ name: SEARCH.name, description: SEARCH.description, input_schema: SEARCH.schema }];
  let messages = [{ role: 'user', content: prompt }];
  for (let i = 0; i < maxRounds; i++) {
    const res = await client.messages.create({ model, max_tokens: 1024, tools, messages });
    const calls = (res.content ?? []).filter((b) => b.type === 'tool_use');
    if (res.stop_reason === 'tool_use' && calls.length) {
      const results = await Promise.all(calls.map(async (tb) => ({
        type: 'tool_result', tool_use_id: tb.id, content: await runSearch(tb.name, tb.input, search),
      })));
      messages = [...messages, { role: 'assistant', content: res.content }, { role: 'user', content: results }];
      continue;
    }
    return parseConditionResult((res.content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('\n'));
  }
  return false;
}

async function viaOpenAI({ prompt, client, model, search, maxRounds }) {
  const tools = [{ type: 'function', function: { name: SEARCH.name, description: SEARCH.description, parameters: SEARCH.schema } }];
  let messages = [{ role: 'user', content: prompt }];
  for (let i = 0; i < maxRounds; i++) {
    const res = await client.chat.completions.create({ model, messages, tools, tool_choice: 'auto' });
    const choice = res.choices?.[0];
    const msg = choice?.message ?? {};
    // A cut-off response may carry half-written arguments: don't act on it.
    if (msg.tool_calls?.length && choice.finish_reason !== 'length') {
      const results = await Promise.all(msg.tool_calls.map(async (tc) => {
        let args;
        try { args = JSON.parse(tc.function?.arguments || '{}'); } catch {
          return { role: 'tool', tool_call_id: tc.id, content: 'Error: arguments were not valid JSON.' };
        }
        return { role: 'tool', tool_call_id: tc.id, content: await runSearch(tc.function?.name, args, search) };
      }));
      messages = [...messages, msg, ...results];
      continue;
    }
    return parseConditionResult(msg.content);
  }
  return false;
}

async function viaGemini({ prompt, client, model, search, maxRounds }) {
  const config = { tools: [{ functionDeclarations: [{ name: SEARCH.name, description: SEARCH.description, parameters: SEARCH.schema }] }] };
  let contents = [{ role: 'user', parts: [{ text: prompt }] }];
  for (let i = 0; i < maxRounds; i++) {
    const res = await client.models.generateContent({ model, contents, config });
    const parts = res.candidates?.[0]?.content?.parts ?? [];
    const calls = parts.filter((p) => p.functionCall);
    if (calls.length) {
      const responses = await Promise.all(calls.map(async ({ functionCall: { name, args } }) => ({
        functionResponse: { name, response: { result: await runSearch(name, args, search) } },
      })));
      contents = [...contents, { role: 'model', parts }, { role: 'user', parts: responses }];
      continue;
    }
    return parseConditionResult(parts.filter((p) => p.text).map((p) => p.text).join('\n'));
  }
  return false;
}
