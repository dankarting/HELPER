// A line for the morning message when the AI credit at OpenRouter runs low, so it never just stops one day with no
// warning. Read-only: it asks OpenRouter how much is left and changes nothing. Nothing is sent on its own; the line
// only rides in the morning message. BRIEF_CREDIT_WARN sets the dollar amount (default 3); off = no line.
import { config } from './config.js'

const OPENROUTER = /^https:\/\/openrouter\.ai\/api\/v1$/i

// The OpenRouter key Helper talks with, or null when it does not use OpenRouter.
export function openRouterKey() {
  const llm = config.llm || {}
  for (const c of [llm.primary, llm]) if (c?.apiKey && OPENROUTER.test(c.baseUrl || '')) return c.apiKey
  return process.env.OPENROUTER_API_KEY?.trim() || null
}

export function warnAt() {
  const raw = String(process.env.BRIEF_CREDIT_WARN ?? '').trim().toLowerCase()
  if (raw === 'off') return null
  const n = Number(raw)
  return raw && Number.isFinite(n) && n > 0 ? n : 3
}

const money = (n) => `${n.toFixed(2)} דולר`
const days = (n) => (n < 1.5 ? 'פחות מיומיים' : n < 2.5 ? 'בערך יומיים' : `בערך ${Math.round(n)} ימים`)

// From what OpenRouter answered: { left, perDay } → the sentence, or '' when there is enough.
export function creditSentence({ left, perDay } = {}, threshold = warnAt()) {
  if (threshold === null || typeof left !== 'number' || !Number.isFinite(left) || left > threshold) return ''
  if (left <= 0.05) return 'נגמר הקרדיט של מודל ה-AI ב-OpenRouter, אז בקרוב לא אוכל לענות. אפשר להוסיף קרדיט בדף Credits.'
  const pace = perDay > 0.01 ? `, ${days(left / perDay)} בקצב של השבוע האחרון` : ''
  return `הקרדיט של מודל ה-AI ב-OpenRouter נמוך: נשארו ${money(left)}${pace}. אפשר להוסיף קרדיט בדף Credits.`
}

// Asks OpenRouter: what is left on the account (/credits) and on the key, if it has a limit (/key).
export async function creditLine({ fetchFn = fetch, key = openRouterKey() } = {}) {
  if (!key || warnAt() === null) return ''
  const get = (p) =>
    fetchFn(`https://openrouter.ai/api/v1/${p}`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10000) })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)
  const [credits, keyInfo] = await Promise.all([get('credits'), get('key')])
  const lefts = []
  const c = credits?.data
  if (typeof c?.total_credits === 'number' && typeof c?.total_usage === 'number') lefts.push(c.total_credits - c.total_usage)
  const k = keyInfo?.data
  if (typeof k?.limit_remaining === 'number') lefts.push(k.limit_remaining)
  if (!lefts.length) return ''
  const perDay = typeof k?.usage_weekly === 'number' ? k.usage_weekly / 7 : 0
  return creditSentence({ left: Math.min(...lefts), perDay })
}
