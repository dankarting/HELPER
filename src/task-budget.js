// Brakes for one task: attempts, time and money. Before this the server's tool loop had a step cap and a loop
// guard (src/loop-guard.js) but no clock and no wallet: a stuck task could go back to the model for twenty minutes
// and spend a good part of the month. Now every turn runs inside a budget, and the turn checks it before each model
// call. Over any limit, it stops calling tools and writes the report: what was done, what was not, and why it
// stopped ("עצרתי כי ..."), with what it spent.
//
// What is counted:
//   time      from the start of the turn
//   money     every model call made inside the turn, including the ones a tool makes for it (compression, a team
//             member). The price comes from the provider when it sends one (OpenRouter's usage.cost), otherwise
//             from LLM_PRICES (src/metrics.js). A model with no price still counts its tokens, and the token cap
//             brakes it the same way
//   attempts  tool calls that failed (an error, or a read-back that shows it did not work). "Another way" is one
//             more attempt, not a free retry
// Limits by kind of work (env, with these defaults):
//   chat (WhatsApp, PD, Discord, the app, a phone call)  TASK_MAX_MINUTES 6, TASK_MAX_USD 0.40, TASK_MAX_FAILS 4,
//                                                        TASK_MAX_TOKENS 600000
//   background task / team member (job)                 JOB_MAX_MINUTES 20, JOB_MAX_USD 1.50, JOB_MAX_FAILS 8,
//                                                        JOB_MAX_TOKENS 2500000
//   scheduled check (task)                              SCHEDULED_MAX_MINUTES 5, SCHEDULED_MAX_USD 0.20,
//                                                        SCHEDULED_MAX_FAILS 3, SCHEDULED_MAX_TOKENS 300000
//   a long mission, all its rounds together             MISSION_MAX_USD 3 (src/missions.js; rounds and hours stay
//                                                        MISSION_MAX_ROUNDS / MISSION_MAX_HOURS)
// TASK_BRAKES=off turns the brakes off (spend is still counted and written to the journal).
import { AsyncLocalStorage } from 'node:async_hooks'
import { prices } from './metrics.js'

export const brakesOn = () => String(process.env.TASK_BRAKES || 'on').toLowerCase() !== 'off'

const num = (name, dflt) => {
  const v = Number(process.env[name])
  return Number.isFinite(v) && v > 0 ? v : dflt
}

export function limitsFor(source = '') {
  if (source === 'job' || source === 'crew' || source === 'mission') return { minutes: num('JOB_MAX_MINUTES', 20), usd: num('JOB_MAX_USD', 1.5), fails: num('JOB_MAX_FAILS', 8), tokens: num('JOB_MAX_TOKENS', 2_500_000) }
  if (source === 'task') return { minutes: num('SCHEDULED_MAX_MINUTES', 5), usd: num('SCHEDULED_MAX_USD', 0.2), fails: num('SCHEDULED_MAX_FAILS', 3), tokens: num('SCHEDULED_MAX_TOKENS', 300_000) }
  return { minutes: num('TASK_MAX_MINUTES', 6), usd: num('TASK_MAX_USD', 0.4), fails: num('TASK_MAX_FAILS', 4), tokens: num('TASK_MAX_TOKENS', 600_000) }
}

export const missionMaxUsd = () => num('MISSION_MAX_USD', 3)

// What one model call cost, in dollars, or null when nobody knows.
export function callCost(model, usage, table = prices()) {
  const given = Number(usage?.cost)
  if (Number.isFinite(given) && given >= 0 && usage?.cost !== undefined && usage?.cost !== null) return given
  const p = table[model]
  if (!p) return null
  return ((Number(usage?.prompt_tokens) || 0) * p.input + (Number(usage?.completion_tokens) || 0) * p.output) / 1e6
}

export function createBudget(source = '', { limits = limitsFor(source), now = () => Date.now(), started = now(), parent = null } = {}) {
  const spent = { usd: 0, tokens: 0, calls: 0, fails: 0, unpriced: 0 }
  return {
    source,
    limits,
    spent,
    started,
    elapsed: () => now() - started,
    charge(model, usage) {
      spent.calls++
      spent.tokens += (Number(usage?.prompt_tokens) || 0) + (Number(usage?.completion_tokens) || 0)
      const usd = callCost(model, usage)
      if (usd === null) spent.unpriced++
      else spent.usd += usd
      parent?.charge(model, usage)
    },
    fail() {
      spent.fails++
    },
    // The first limit this budget is over, as words for the report; '' while it is within all of them.
    over() {
      if (!brakesOn()) return ''
      const min = (now() - started) / 60000
      if (min >= limits.minutes) return `time`
      if (spent.usd >= limits.usd) return `usd`
      if (spent.tokens >= limits.tokens) return `tokens`
      if (spent.fails >= limits.fails) return `fails`
      // The run this one is part of is over its own limit: this one stops too.
      return parent?.over() || ''
    },
  }
}

// The words for why a task stopped, with what it spent. Hebrew for him; English for a light model's prompt.
export function brakeText(budget, why, english = false) {
  const s = budget.spent
  const min = Math.max(1, Math.round(budget.elapsed() / 60000))
  const usd = s.usd >= 0.01 ? `$${s.usd.toFixed(2)}` : 'פחות מסנט'
  if (english) {
    const reason = { time: `it ran ${min} minutes (limit ${budget.limits.minutes})`, usd: `it cost about $${s.usd.toFixed(2)} (limit $${budget.limits.usd})`, tokens: `it used ${Math.round(s.tokens / 1000)}K tokens (limit ${Math.round(budget.limits.tokens / 1000)}K)`, fails: `${s.fails} attempts failed (limit ${budget.limits.fails})` }[why]
    return `This task hit its brake: ${reason}. Stop here, do not try again now.`
  }
  const reason = {
    time: `עבדתי על זה ${min} דקות, וזה הגבול למשימה כזאת (${budget.limits.minutes})`,
    usd: `זה כבר עלה בערך ${usd}, וזה הגבול למשימה כזאת ($${budget.limits.usd})`,
    tokens: `זה כבר צרך ${Math.round(s.tokens / 1000)} אלף טוקנים, וזה הגבול למשימה כזאת`,
    fails: `${s.fails} ניסיונות נכשלו, וזה הגבול למשימה כזאת (${budget.limits.fails})`,
  }[why]
  return `עצרתי כי ${reason}. עד עכשיו: ${min} דקות, ${usd}, ${s.fails} ניסיונות שנכשלו.`
}

// The budget of the turn running now, for llm.js to charge each call to. A call outside any turn charges nothing.
export const budgetScope = new AsyncLocalStorage()
export function chargeUsage(model, usage) {
  try {
    budgetScope.getStore()?.charge(model, usage)
  } catch {}
}
