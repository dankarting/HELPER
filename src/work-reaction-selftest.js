// node src/work-reaction-selftest.js: the reaction on his WhatsApp message while Helper works, offline.
import { workReaction } from './work-reaction.js'

let passed = 0
let failed = 0
const ok = (cond, name) => {
  if (cond) passed++
  else {
    failed++
    console.log(`FAIL  ${name}`)
  }
}
const tick = () => new Promise((r) => setTimeout(r, 0))

// A fake clock: timers fire only when told to.
function clock() {
  const timers = new Set()
  return {
    setTimer: (fn) => {
      const t = { fn }
      timers.add(t)
      return t
    },
    clearTimer: (t) => timers.delete(t),
    fire: () => {
      for (const t of [...timers]) {
        timers.delete(t)
        t.fn()
      }
    },
    pending: () => timers.size,
  }
}

// slow, quick answer: no reaction at all.
{
  const c = clock()
  const seen = []
  const w = workReaction({ mode: 'slow', react: (e) => seen.push(e), ...c })
  await w.finish(true)
  c.fire()
  await tick()
  ok(seen.length === 0 && c.pending() === 0, 'a quick answer leaves no reaction')
}

// slow, long turn: thinking face, then removed (no check mark).
{
  const c = clock()
  const seen = []
  const w = workReaction({ mode: 'slow', react: (e) => seen.push(e), ...c })
  c.fire()
  await tick()
  ok(seen.join() === '🤔', 'a slow turn shows a thinking face')
  await w.finish(true)
  ok(seen.join() === '🤔,', 'and takes it off when the answer lands, with no check mark')
}

// slow, the model reacted as its answer: its emoji stays, the timer does not overwrite it.
{
  const c = clock()
  const seen = []
  const w = workReaction({ mode: 'slow', react: (e) => seen.push(e), ...c })
  w.yield()
  c.fire()
  await w.finish(false)
  await tick()
  ok(seen.length === 0, "the model's own emoji is never covered or removed")
}

// slow, error after the face showed: face comes off.
{
  const c = clock()
  const seen = []
  const w = workReaction({ mode: 'slow', react: (e) => seen.push(e), ...c })
  c.fire()
  await tick()
  await w.finish(false)
  ok(seen.join() === '🤔,', 'after an error the thinking face comes off')
}

// always: the old way.
{
  const seen = []
  const w = workReaction({ mode: 'always', react: (e) => seen.push(e) })
  await tick()
  await w.finish(true)
  ok(seen.join() === '🤔,✅', 'always: thinking face at once, check mark after')
  const seen2 = []
  const w2 = workReaction({ mode: 'always', react: (e) => seen2.push(e) })
  await tick()
  await w2.finish(false)
  ok(seen2.join() === '🤔,', 'always: no check mark when nothing was answered')
}

// off and unknown modes.
{
  const c = clock()
  const seen = []
  const w = workReaction({ mode: 'off', react: (e) => seen.push(e), ...c })
  c.fire()
  await w.finish(true)
  ok(seen.length === 0 && c.pending() === 0, 'off: no reaction')
  const c2 = clock()
  const seen2 = []
  workReaction({ mode: 'weird', react: (e) => seen2.push(e), ...c2 })
  await new Promise((r) => setImmediate(r))
  ok(c2.pending() === 0 && seen2[0] === '🤔', 'an unknown mode falls back to always (🤔 at once)')
  const seen3 = []
  workReaction({ react: (e) => seen3.push(e) })
  await new Promise((r) => setImmediate(r))
  ok(seen3[0] === '🤔', 'the default is always: 🤔 at once')
}

// a failing react never throws into the turn.
{
  const c = clock()
  const w = workReaction({ mode: 'slow', react: () => { throw new Error('offline') }, ...c })
  c.fire()
  await tick()
  let threw = false
  await w.finish(true).catch(() => (threw = true))
  ok(!threw, 'a failed reaction never breaks the turn')
}

// finish twice is harmless.
{
  const seen = []
  const w = workReaction({ mode: 'always', react: (e) => seen.push(e) })
  await tick()
  await w.finish(true)
  await w.finish(true)
  ok(seen.join() === '🤔,✅', 'finishing twice reacts once')
}

console.log(`${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
