import { config } from './config.js'
import { state, save } from './store.js'
import { recordUsage } from './metrics.js'
import { chargeUsage } from './task-budget.js'
import { gated, gateStats } from './model-gate.js'

const RETRY_DELAYS = [2000, 6000]
const MAX_WAIT = 70000
const MAX_FAILURES = 8
const PATIENCE = 12000
// For the closing answer of a long task, which the user actually reads.
export const LONG_PATIENCE = 45000
// Thrown when the user stopped the turn ("עצור"). It is not a failure: nothing retries it and nobody reports it as one.
export class Aborted extends Error {
  constructor() {
    super('הופסק')
    this.name = 'Aborted'
  }
}
// A wait that ends at once when the turn is stopped.
const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Aborted())
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => (clearTimeout(timer), reject(new Aborted())), { once: true })
  })

// Helper's brain: the model for conversation turns and the agent's plan/act/verify steps, chosen by HELPER_MODEL.
// A short name is written the way the provider in LLM_BASE_URL spells it (ids checked against OpenRouter's model
// list and a real call with the server's key, 10 Dec 2026). A full id ("vendor/model" or "claude-...") is used as
// written. A provider that serves no Claude (OpenAI, Groq, Gemini, local) keeps the old choice, so LLM_MODEL alone
// works there exactly as before.
export const DEFAULT_BRAIN = 'sonnet'
const FAMILIES = { sonnet: 'sonnet', opus: 'opus', haiku: 'haiku' }
const claudeProvider = () => (/api\.anthropic\.com/i.test(config.llm.baseUrl) ? 'anthropic' : /openrouter\.ai/i.test(config.llm.baseUrl) ? 'openrouter' : '')
const idFor = (family) => (claudeProvider() === 'anthropic' ? `claude-${family}-5-5` : `anthropic/claude-${family}-5.5`)
const legacyModel = () => (smartOn() ? config.llm.strongModel : config.llm.model)
// { model, from, warning }: from is HELPER_MODEL, default or legacy.
export function brainModel(raw = config.llm.helperModel) {
  const want = String(raw || '').trim()
  const key = want.toLowerCase().replace(/^claude[-\s]?/, '').replace(/[-\s]?5[.-]5$/, '')
  if (key === 'legacy') return { model: legacyModel(), from: 'legacy' }
  if (want && !FAMILIES[key] && (/^[\w.-]+\/[\w.:-]+$/.test(want) || /^claude-[\w.-]+$/i.test(want))) return { model: want, from: 'HELPER_MODEL' }
  const warning = want && !FAMILIES[key] ? `HELPER_MODEL="${want}" לא מוכר (sonnet / opus / haiku / מזהה מלא). נשאר על ברירת המחדל.` : ''
  const family = FAMILIES[key] || DEFAULT_BRAIN
  const from = FAMILIES[key] ? 'HELPER_MODEL' : 'default'
  if (!claudeProvider()) {
    const note = FAMILIES[key] ? `HELPER_MODEL=${want}: הספק ב-LLM_BASE_URL לא מגיש Claude. נשאר על LLM_STRONG_MODEL / LLM_MODEL.` : warning
    return { model: legacyModel(), from: 'legacy', ...(note && { warning: note }) }
  }
  return { model: idFor(family), from, ...(warning && { warning }) }
}

// The model for conversation turns: the one pinned with /model, else the primary provider, else the brain.
const primaryOn = () => Boolean(config.llm.primary.apiKey && config.llm.primary.baseUrl && config.llm.primary.model)
const smartOn = () => Boolean(config.llm.smart && config.llm.strongModel)
export const chatModel = () => state.modelOverride || (primaryOn() ? config.llm.primary.model : brainModel().model || config.llm.model)
// The model for one agent turn, planning and checking included: the chat model. Live phone calls stay on LLM_MODEL
// for a faster answer when the primary provider says so (LLM_PRIMARY_LIVE=false), and otherwise unless
// LLM_SMART_LIVE=true.
export const turnModel = (ctx) => {
  if (ctx?.source !== 'live' || state.modelOverride) return chatModel()
  if (primaryOn()) return config.llm.primary.live ? config.llm.primary.model : config.llm.model
  return config.llm.smartLive || !config.llm.model ? chatModel() : config.llm.model
}
// One honest line for the startup log and /status: who answers what.
export function modelsLine() {
  const brain = brainModel()
  const chat = chatModel()
  const why = state.modelOverride ? '/model' : primaryOn() ? 'LLM_PRIMARY_MODEL' : brain.from
  const background = config.llm.cheapModel || config.llm.model
  // Serious work (turns, background tasks, the crew, computer use) is on the brain; learning is on free models only.
  const learning = freeRoute() ? config.llm.free : 'off'
  return `chat: ${chat} | planner: ${turnModel({ source: 'whatsapp' })} (${why}) | live calls: ${turnModel({ source: 'live' })} | background: ${background} | learning: ${learning}`
}

// Until when each model is out of its per-minute budget, as the provider last reported it.
const limitedUntil = new Map()
// A long rest (no credit, a daily cap) outlives a restart, so a fresh process does not knock on the same empty
// model again first thing (state.modelRests: { model: until }).
const LONG_REST = 5 * 60000
for (const [m, until] of Object.entries(state.modelRests || {})) if (until > Date.now()) limitedUntil.set(m, until)
function restModel(model, until) {
  limitedUntil.set(model, until)
  if (until - Date.now() < LONG_REST) return
  const rests = Object.fromEntries(Object.entries(state.modelRests || {}).filter(([, t]) => t > Date.now()))
  rests[model] = until
  state.modelRests = rests
  try {
    save()
  } catch {}
}
const isLimited = (model) => (limitedUntil.get(model) || 0) > Date.now()

// The last real answer and the last failure from the provider, for the settings page.
const health = { okAt: 0, errorAt: 0, error: '' }
export function llmHealth() {
  const limited = [...limitedUntil].filter(([, until]) => until > Date.now()).map(([model]) => model)
  return { ...health, limited }
}

// Every configured model has its own rate-limit budget at the provider. When the preferred one is used up, the
// next takes over at once instead of the user waiting out the minute. A pinned model is never swapped.
function lineup(preferred) {
  if (state.modelOverride) return [preferred]
  // The backup provider's model comes last: a different company, so a different daily quota altogether.
  return [...new Set([preferred, config.llm.model, ...config.llm.fallbackModels, config.llm.cheapModel, config.llm.backup.apiKey && config.llm.backup.model].filter(Boolean))]
}

// Which endpoint and key a model is reached through.
const providerOf = (model) =>
  primaryOn() && model === config.llm.primary.model ? config.llm.primary : config.llm.backup.apiKey && model === config.llm.backup.model ? config.llm.backup : config.llm

// Put between the fixed part of a system prompt (character, rules, tool manual) and the part that changes every
// turn (time, memory, plan). For Anthropic models the fixed part, with the tools before it, is marked for the
// provider's prompt cache: the steps of a turn, and the next turns, reread it from cache, faster and cheaper.
// Every other model just sees a blank line.
export const CACHE_BREAK = '\n\n<<fixed-end>>\n\n'
export const cachesPrompts = (model) => config.llm.promptCache && /(^|\/)(anthropic|claude)|claude-/i.test(String(model || ''))

export function withPromptCache(messages, model) {
  return messages.map((m, i) => {
    if (i !== 0 || m.role !== 'system' || typeof m.content !== 'string') return m
    if (!m.content.includes(CACHE_BREAK) && !cachesPrompts(model)) return m
    const at = m.content.indexOf(CACHE_BREAK)
    const fixed = at < 0 ? m.content : m.content.slice(0, at)
    const rest = at < 0 ? '' : m.content.slice(at + CACHE_BREAK.length).split(CACHE_BREAK).join('\n\n')
    if (!cachesPrompts(model)) return { ...m, content: rest ? `${fixed}\n\n${rest}` : fixed }
    const parts = [{ type: 'text', text: fixed, cache_control: { type: 'ephemeral' } }]
    if (rest.trim()) parts.push({ type: 'text', text: rest })
    return { ...m, content: parts }
  })
}

async function request(body, signal) {
  // body is always a fresh object per call (llm() spreads it; llmOnce builds it), so replacing its list is safe.
  if (Array.isArray(body.messages)) body.messages = withPromptCache(body.messages, body.model)
  const provider = providerOf(body.model)
  const res = await fetch(provider.baseUrl + '/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${provider.apiKey}` },
    body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([AbortSignal.timeout(provider === config.llm.primary ? 60000 : 120000), signal]) : AbortSignal.timeout(provider === config.llm.primary ? 60000 : 120000),
  })
  if (!res.ok) {
    const error = new Error(`LLM HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`)
    error.status = res.status
    // Rate limits and server errors pass; a bad key or bad request will not get better.
    error.retry = res.status === 429 || res.status >= 500
    // Out of credit (402) on this key or model: not a reason to fail the task. This model sits out for a while and
    // the next one in the lineup (another model, the backup provider) takes the call.
    if (res.status === 402) {
      error.retry = true
      if (!(Number(res.headers.get('retry-after')) > 0)) error.wait = 30 * 60000
    }
    // The provider says how long until this model's budget frees up: seconds for the per-minute one, hours for a daily cap.
    const wait = Number(res.headers.get('retry-after')) * 1000
    if (wait > 0) error.wait = wait + 500
    // The primary provider failing for any reason (bad key, model off, daily quota) hands the turn to the next model.
    if (provider === config.llm.primary) {
      error.retry = true
      if (res.status !== 429 && res.status < 500 && !(error.wait > 0)) error.wait = 10 * 60000
    }
    if (res.status === 413) error.message = 'הבקשה גדולה מהמכסה לדקה של המודל הזה. נסה /new כדי לקצר את השיחה, או הודעה קצרה יותר.'
    throw error
  }
  const data = await res.json()
  recordUsage(body.model, data.usage)
  // The task running now pays for it too (src/task-budget.js): its brakes count money and tokens per task.
  chargeUsage(body.model, data.usage)
  const msg = data.choices?.[0]?.message
  if (!msg) throw new Error('תשובה ריקה מהמודל')
  health.okAt = Date.now()
  if (body._usage) body._usage.value = data.usage
  return msg
}

export const OPENROUTER_ENDPOINT = 'https://openrouter.ai/api/v1/chat/completions'

// Calls an explicit model via OpenRouter with strictly 1 attempt, no lineup, and no fallback.
// Enforces OpenRouter endpoint URL verification and rejects non-OpenRouter addresses before dispatch.
// Uses OPENROUTER_API_KEY only. The main LLM_API_KEY is never used here, so the main provider's key
// can never be sent to OpenRouter by accident.
export async function callExplicitModel({
  model = 'google/gemini-2.5-flash',
  messages,
  tools,
  maxOutputTokens = 1000,
  signal,
  fetchFn = fetch,
  endpointUrl = OPENROUTER_ENDPOINT,
  apiKey = process.env.OPENROUTER_API_KEY,
}) {
  const normalizedModel = model.startsWith('google/') ? model : `google/${model}`

  // 1. Strict model check
  if (normalizedModel !== 'google/gemini-2.5-flash') {
    throw new Error(`מודל לא מורשה למסלול הניסוי: ${model}. המודל המורשה ב-OpenRouter הוא google/gemini-2.5-flash בלבד.`)
  }

  // 2. Strict endpoint URL check: rejects any other provider URL before sending
  if (endpointUrl !== OPENROUTER_ENDPOINT) {
    throw new Error(`כתובת ספק לא מורשית למסלול OpenRouter: ${endpointUrl}. הכתובת המורשית היא ${OPENROUTER_ENDPOINT} בלבד.`)
  }

  // 3. Strict authorization check: requires API key without making any network call
  if (!apiKey) {
    throw new Error('OpenRouter לא מחובר. חסר מפתח OPENROUTER_API_KEY (יש להגדיר ב-.env). LLM_API_KEY לא משמש במסלול הזה.')
  }

  const body = {
    model: normalizedModel,
    messages,
    max_completion_tokens: maxOutputTokens,
  }
  if (tools?.length) {
    body.tools = tools
    body.tool_choice = 'auto'
  }

  const res = await fetchFn(endpointUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      'HTTP-Referer': 'https://helper.local',
      'X-Title': 'Helper Agent Team',
    },
    body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([AbortSignal.timeout(120000), signal]) : AbortSignal.timeout(120000),
  })

  if (!res.ok) {
    const errorText = await res.text().catch(() => '')
    const error = new Error(`LLM HTTP ${res.status}: ${errorText.slice(0, 300)}`)
    error.status = res.status
    throw error
  }

  const data = await res.json()
  recordUsage(normalizedModel, data.usage)
  chargeUsage(normalizedModel, data.usage)
  const msg = data.choices?.[0]?.message
  if (!msg) throw new Error('תשובה ריקה מהמודל')
  msg.usage = data.usage
  health.okAt = Date.now()
  return msg
}

// Exactly one request to exactly one model: no waiting, no retry, no other model. For the team (src/team/), whose
// budget is reserved per call and must not grow behind its back. Returns { message, usage }.
export async function llmOnce({ messages, tools, model, maxTokens, signal }) {
  if (!config.llm.apiKey || !model) throw new Error('חסר LLM_API_KEY או מודל לצוות')
  if (signal?.aborted) throw new Aborted()
  const usage = {}
  const body = { model, messages, max_completion_tokens: maxTokens }
  if (tools?.length) Object.assign(body, { tools, tool_choice: 'auto' })
  Object.defineProperty(body, '_usage', { value: usage, enumerable: false })
  try {
    const message = await request(body, signal)
    return { message, usage: usage.value }
  } catch (e) {
    if (signal?.aborted) throw new Aborted()
    throw e
  }
}

// Any OpenAI-compatible chat completions endpoint. Returns the assistant message object.
// `patience`: how long to wait for the preferred model's budget before handing the call to another model.
// `extra`: more request fields, such as max_completion_tokens.
// `signal`: an AbortSignal; when it fires the call ends at once with Aborted, whether it is waiting or in flight.
export async function llm(messages, tools, preferred = chatModel(), patience = PATIENCE, extra = {}, signal) {
  if (!config.llm.apiKey || !preferred) throw new Error('חסר LLM_API_KEY או LLM_MODEL בקובץ .env')
  // Without a cap, OpenRouter reserves the model's whole output budget (65K tokens) for every call and refuses it with
  // 402 when the credit left is lower, even for a two-line answer. LLM_MAX_OUTPUT (default 8000) is plenty for a turn.
  const body = { messages, ...extra }
  body.max_completion_tokens ??= Number(process.env.LLM_MAX_OUTPUT) || 8000
  if (tools?.length) {
    body.tools = tools
    body.tool_choice = 'auto'
  }
  const models = lineup(preferred)
  let failures = 0
  for (;;) {
    // The preferred model writes the best Hebrew, so a short wait for it beats an instant answer from a weaker one.
    const preferredIn = (limitedUntil.get(preferred) || 0) - Date.now()
    if (signal?.aborted) throw new Aborted()
    if (preferredIn > 0 && preferredIn <= patience) await sleep(preferredIn, signal)
    const model = models.find((m) => !isLimited(m))
    if (!model) {
      // Every model is out of budget: wait for whichever frees up first, unless that is a daily cap.
      const wait = Math.min(...models.map((m) => limitedUntil.get(m))) - Date.now()
      // A typed error, so work that can wait (a mission round) pauses until then instead of failing (src/missions.js).
      if (wait > MAX_WAIT) throw Object.assign(new Error(`נגמרה המכסה של כל המודלים. היא מתחדשת בעוד כ-${Math.ceil(wait / 60000)} דקות. אפשר להוסיף ספק גיבוי באתר ההגדרות, תחת "מודל AI".`), { exhausted: true, resumeAt: Date.now() + wait })
      await sleep(Math.max(250, wait), signal)
      continue
    }
    try {
      // Through the queue (src/model-gate.js): his voice first, background work last, a few calls at a time.
      return await gated(() => request({ ...body, model }, signal), { signal })
    } catch (e) {
      if (signal?.aborted || e instanceof Aborted) throw new Aborted()
      health.errorAt = Date.now()
      health.error = `${model}: ${String(e.message).slice(0, 120)}`
      // A bad key or bad request will not get better, on this model or another.
      if (e.retry === false || ++failures > MAX_FAILURES) throw e
      // The primary provider hiccuping (network, timeout, overload) sits out a minute so the turn moves on at once.
      if (providerOf(model) === config.llm.primary && !e.wait) e.wait = 60000
      // Out of budget, or a server or network hiccup: this model sits out and the next one is tried.
      restModel(model, Date.now() + (e.wait || RETRY_DELAYS[Math.min(failures, RETRY_DELAYS.length) - 1]))
    }
  }
}

// "מצב המודלים": who answers now, who is resting and until when, and how busy the queue is. No model call.
export function modelsText(now = Date.now()) {
  const models = lineup(chatModel())
  const free = models.find((m) => !isLimited(m))
  const rest = models.filter(isLimited).map((m) => `• ${m}: נח עוד ${Math.max(1, Math.ceil((limitedUntil.get(m) - now) / 60000))} דק'`)
  const q = gateStats()
  return [
    free ? `עונה עכשיו: ${free}` : 'כל המודלים נחים עכשיו. משימות ארוכות מחכות שיחזרו.',
    `הסדר: ${models.join(' ← ')}`,
    rest.length ? `נחים:\n${rest.join('\n')}` : 'אף מודל לא נח.',
    `בקשות שרצות עכשיו: ${q.active}, מחכות בתור: ${q.waiting}`,
  ].join('\n')
}

// One-off background question (mail triage, watch checks, summaries): the cheap model first.
export async function ask(system, user) {
  const msg = await llm(
    [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    null,
    config.llm.cheapModel || config.llm.model,
    0
  )
  return (msg.content || '').trim()
}

// One call to a free model, for Helper's own learning. Reached through the main provider when that is OpenRouter,
// else through OPENROUTER_API_KEY. Never waits: a free model that is busy sits out for a while and the call returns
// null, so the caller simply skips this round. Only FREE_FALLBACK=cheap hands it to LLM_CHEAP_MODEL instead.
const FREE_REST = 15 * 60000
export const freeRoute = () => {
  if (!config.llm.free) return null
  if (/openrouter\.ai/i.test(config.llm.baseUrl) && config.llm.apiKey) return { url: config.llm.baseUrl + '/chat/completions', key: config.llm.apiKey }
  if (process.env.OPENROUTER_API_KEY) return { url: OPENROUTER_ENDPOINT, key: process.env.OPENROUTER_API_KEY }
  return null
}

export async function askFree(system, user, { maxTokens = 1200, fetchFn = fetch } = {}) {
  const route = freeRoute()
  const model = config.llm.free
  if (route && !isLimited(model)) {
    try {
      const res = await fetchFn(route.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${route.key}`, 'X-Title': 'Helper' },
        body: JSON.stringify({ model, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], max_completion_tokens: maxTokens }),
        signal: AbortSignal.timeout(90000),
      })
      if (!res.ok) {
        const wait = Number(res.headers.get('retry-after')) * 1000
        limitedUntil.set(model, Date.now() + (wait > 0 ? wait : FREE_REST))
      } else {
        const data = await res.json()
        const text = String(data.choices?.[0]?.message?.content || '').trim()
        if (text) return text
      }
    } catch {
      limitedUntil.set(model, Date.now() + FREE_REST)
    }
  }
  if (config.llm.freeFallback && config.llm.cheapModel) {
    try {
      return await ask(system, user)
    } catch {
      return null
    }
  }
  return null
}

// For tests.
export const _freeRested = () => isLimited(config.llm.free)
export const _resetFree = () => limitedUntil.delete(config.llm.free)
