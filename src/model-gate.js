// A queue in front of the model provider. Without it every turn, background task, team member, compressor and
// scheduled check called the provider at the same moment, so a busy minute became a burst of 429s that knocked the
// models out one after another. Now at most LLM_MAX_CONCURRENT calls (default 4) are in flight at once, and the
// rest wait in order of priority: his voice first (PD on the PC, a call, Discord voice), then a chat with him, then
// work nobody is waiting on (background tasks, missions, teams, scheduled checks). Within a priority, first come
// first served. A waiting call that is aborted leaves the queue.
import { budgetScope } from './task-budget.js'

const VOICE = new Set(['pc', 'discord-voice', 'live', 'voice'])
const BACKGROUND = new Set(['job', 'task', 'crew', 'mission'])
export const priorityOf = (source = budgetScope.getStore()?.source || '') => (VOICE.has(source) ? 0 : BACKGROUND.has(source) ? 2 : 1)

const max = () => Math.max(1, Number(process.env.LLM_MAX_CONCURRENT) || 4)
let active = 0
const waiting = [] // { prio, seq, go }
let seq = 0

export const gateStats = () => ({ active, waiting: waiting.length })

// Runs fn when a slot is free. prio: 0 voice, 1 chat, 2 background.
export async function gated(fn, { prio = priorityOf(), signal } = {}) {
  if (active >= max()) {
    await new Promise((resolve, reject) => {
      const entry = { prio, seq: seq++, go: resolve }
      waiting.push(entry)
      waiting.sort((a, b) => a.prio - b.prio || a.seq - b.seq)
      signal?.addEventListener(
        'abort',
        () => {
          const i = waiting.indexOf(entry)
          if (i >= 0) {
            waiting.splice(i, 1)
            reject(signal.reason || new Error('aborted'))
          }
        },
        { once: true }
      )
    })
  } else active++
  try {
    return await fn()
  } finally {
    const next = waiting.shift()
    // The slot passes straight to the next call, so a call that arrives now cannot jump the queue.
    if (next) next.go()
    else active--
  }
}

export const _test = { reset: () => ((active = 0), (waiting.length = 0)) }
