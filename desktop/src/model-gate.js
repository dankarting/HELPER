// Model limits on the PC: one place that decides which model a call goes to and when, so a rate limit or an empty
// quota does not break the task in hand. For direct-llm.js (the brain, Haiku 5.5) and the hearing (Gemini).
//
//   const gate = createGate({ maxConcurrent: 2 })
//   const out = await gate.run(['claude-haiku-5-5', 'claude-sonnet-5-6', 'google/gemini-3.7-flash'],
//                              (model, signal) => callTheModel(model, signal), { prio: 0, signal })
//
// - At most maxConcurrent calls at once; the rest wait by priority (0 = the owner is talking, 1 = a task, 2 = work in
//   the background), first come first served within one.
// - A model that answers 429 / 529 / 5xx / a network error / 402 (no credit) sits out (its Retry-After, else a short
//   rest that grows; 402 for 30 minutes), and the call moves on to the next model in the list at once.
// - When every model is resting, the call waits for the first one back if that is under maxWait (default 20 s);
//   otherwise it throws an error with exhausted: true and resumeAt, so the task manager can save the task, tell the
//   owner, and resume at that time instead of failing (task-store.js keeps the task).
// - A bad request or a bad key (400/401/403/404) is not retried on another model: it would fail there too.
// The call function throws its HTTP errors with .status (and .retryAfter in seconds when the provider sent it).
'use strict'

const REST = [3000, 10000, 30000, 60000]
const NO_CREDIT = 30 * 60000

function createGate({ maxConcurrent = 2, maxWait = 20000, now = () => Date.now(), sleep = (ms, signal) => wait(ms, signal) } = {}) {
  const restUntil = new Map() // model -> time
  const strikes = new Map() // model -> failures in a row
  let active = 0
  let seq = 0
  const queue = []

  const resting = (m) => (restUntil.get(m) || 0) > now()

  async function slot(prio, signal) {
    if (active < maxConcurrent) return void active++
    await new Promise((resolve, reject) => {
      const entry = { prio, seq: seq++, resolve }
      queue.push(entry)
      queue.sort((a, b) => a.prio - b.prio || a.seq - b.seq)
      signal?.addEventListener('abort', () => {
        const i = queue.indexOf(entry)
        if (i >= 0) queue.splice(i, 1), reject(abortError(signal))
      }, { once: true })
    })
  }
  function release() {
    const next = queue.shift()
    if (next) next.resolve()
    else active--
  }

  function rest(model, err) {
    const n = (strikes.get(model) || 0) + 1
    strikes.set(model, n)
    const given = Number(err?.retryAfter) > 0 ? Number(err.retryAfter) * 1000 : 0
    const ms = err?.status === 402 ? Math.max(given, NO_CREDIT) : given || REST[Math.min(n, REST.length) - 1]
    restUntil.set(model, now() + ms)
  }

  const passes = (err) => !err?.status || err.status === 402 || err.status === 408 || err.status === 429 || err.status >= 500

  async function run(models, call, { prio = 1, signal } = {}) {
    const list = [...new Set(models.filter(Boolean))]
    if (!list.length) throw new Error('no model to call')
    for (;;) {
      if (signal?.aborted) throw abortError(signal)
      const model = list.find((m) => !resting(m))
      if (!model) {
        const back = Math.min(...list.map((m) => restUntil.get(m))) - now()
        if (back > maxWait) throw Object.assign(new Error(`all models are resting for about ${Math.ceil(back / 1000)} s`), { exhausted: true, resumeAt: now() + back })
        await sleep(Math.max(100, back), signal)
        continue
      }
      await slot(prio, signal)
      // It may have started resting while this call waited for a slot: pick again.
      if (resting(model)) {
        release()
        continue
      }
      try {
        const out = await call(model, signal)
        strikes.delete(model)
        return out
      } catch (e) {
        if (signal?.aborted) throw abortError(signal)
        if (!passes(e)) throw e
        rest(model, e)
      } finally {
        release()
      }
    }
  }

  return { run, resting, stats: () => ({ active, waiting: queue.length, resting: [...restUntil].filter(([, t]) => t > now()).map(([m]) => m) }) }
}

function abortError(signal) {
  return signal?.reason instanceof Error ? signal.reason : Object.assign(new Error('aborted'), { name: 'AbortError' })
}
function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => (clearTimeout(t), reject(abortError(signal))), { once: true })
  })
}

module.exports = { createGate }
