// node test/task-store-check.js: PD's task store (src/task-store.js) and model gate (src/model-gate.js), offline.
'use strict'
const fs = require('fs')
const os = require('os')
const path = require('path')
const { createStore, resumePlan } = require('../src/task-store')
const { createGate } = require('../src/model-gate')

let passed = 0
let failed = 0
const ok = (c, name) => (c ? passed++ : (failed++, console.log(`FAIL  ${name}`)))

;(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-store-'))
  // ── the store ──
  let s = createStore(dir)
  s.save({ id: 'pc-1', title: 'a', goal: 'open notepad', steps: [{ id: 's1', state: 'verified' }] })
  s.save({ id: 'pc-2', title: 'b', steps: [] })
  s.end('pc-2', { status: 'done', result: 'ok' })
  s = createStore(dir) // a restart
  ok(s.load('pc-1')?.goal === 'open notepad', 'a task is read back after a restart')
  ok(s.listUnfinished().map((t) => t.id).join() === 'pc-1', 'only the running one is unfinished')
  ok(s.load('pc-2').status === 'done' && s.end('pc-2', { status: 'failed' }).status === 'done', 'an ended task ends once')
  fs.appendFileSync(s.file, '{"id":"pc-1","status":"done","steps":[') // a line cut by a crash
  s = createStore(dir)
  ok(s.load('pc-1').status === 'running', 'a cut line is skipped: the last whole save stands')
  // A save right after a cut line is not glued to it.
  s.save({ id: 'pc-9', title: 'after the cut', steps: [] })
  s = createStore(dir)
  ok(s.load('pc-9')?.title === 'after the cut' && s.load('pc-1').status === 'running', 'cut line, then a save, then a restart: the new save is read')
  // Privacy: a password field's text never reaches the disk; typed text goes when the task ends.
  s.save({ id: 'pc-p', steps: [{ id: 'a', tool: 'type', field: 'Password', text: 'hunter2', typed: 'hunter2' }, { id: 'b', tool: 'type', text: 'שלום', typed: 'שלום' }] })
  const raw = fs.readFileSync(s.file, 'utf8')
  ok(!raw.includes('hunter2'), 'a password field is never written')
  s.end('pc-p', { status: 'done' })
  ok(!createStore(dir).load('pc-p').steps.some((x) => 'typed' in x), 'typed text is gone once the task ended')
  for (let i = 0; i < 450; i++) s.save({ id: `pc-x${i % 70}`, status: i % 2 ? 'running' : 'done' })
  ok(fs.readFileSync(s.file, 'utf8').split('\n').filter(Boolean).length < 200, 'the file is compacted')
  ok(createStore(dir).load('pc-1')?.goal === 'open notepad', 'a running task survives compaction')
  // ── resume rules ──
  const plan = resumePlan({
    generation: 2,
    steps: [
      { id: 'a', state: 'verified', evidenceKind: 'file', tool: 'save', generation: 1 },
      { id: 'b', state: 'done', tool: 'click', generation: 2 },
      { id: 'c', state: 'done', tool: 'send_message', generation: 2 },
      { id: 'd', state: 'failed', cause: 'action', tool: 'delete_file', generation: 2 },
      { id: 'e', state: 'planned', generation: 2 },
      { id: 'f', state: 'dropped', tool: 'click', generation: 1 },
      { id: 'g', state: 'planned', shadow: true, generation: 2 },
      { id: 'h', state: 'failed', cause: 'action', tool: 'type', generation: 2 },
      { id: 'i', state: 'verified', evidenceKind: 'window', tool: 'open', generation: 1 },
      { id: 'j', state: 'done', generation: 2 },
      { id: 'k', state: 'done', tool: 'click', needs_approval: true, generation: 2 },
    ],
  })
  ok(plan.map((p) => p.action).join() === 'keep,recheck,ask,ask,run,skip,skip,run,recheck,ask,ask', `resume plan (${plan.map((p) => p.action).join()})`)
  // A revised task: step 1 verified in generation 1 is kept, step 2 planned in generation 2 runs.
  const rev = resumePlan({ generation: 2, steps: [{ id: '1', state: 'verified', evidenceKind: 'file', tool: 'save', generation: 1 }, { id: '2', state: 'planned', tool: 'type', generation: 2 }] })
  ok(rev.map((p) => p.action).join() === 'keep,run', 'a revision keeps what was verified before it')

  // ── the gate ──
  let t = 0
  const gate = createGate({ maxConcurrent: 1, maxWait: 5000, now: () => t, sleep: async (ms) => (t += ms) })
  const tried = []
  let out = await gate.run(['haiku', 'sonnet'], async (m) => {
    tried.push(m)
    if (m === 'haiku') throw Object.assign(new Error('429'), { status: 429, retryAfter: 2 })
    return `from ${m}`
  })
  ok(out === 'from sonnet' && tried.join() === 'haiku,sonnet', 'a rate-limited model hands the call to the next')
  ok(gate.resting('haiku') && !gate.resting('sonnet'), 'it rests, the other does not')
  t += 2500
  out = await gate.run(['haiku', 'sonnet'], async (m) => `from ${m}`)
  ok(out === 'from haiku', 'after its Retry-After it is back first')
  await gate.run(['haiku'], async () => { throw Object.assign(new Error('402'), { status: 402 }) }).catch((e) => (out = e))
  ok(out.exhausted === true && out.resumeAt > t + 60000, 'no credit: exhausted, with a time to resume')
  let bad
  await gate.run(['sonnet', 'other'], async () => { throw Object.assign(new Error('401'), { status: 401 }) }).catch((e) => (bad = e))
  ok(bad?.status === 401, 'a bad key is not retried on another model')
  // Priority: with one slot busy, the owner's voice goes before background work.
  const real = createGate({ maxConcurrent: 1 })
  const order = []
  let release
  const first = real.run(['m'], () => new Promise((r) => (release = r)))
  const bg = real.run(['m'], async () => order.push('background'), { prio: 2 })
  const voice = real.run(['m'], async () => order.push('voice'), { prio: 0 })
  await new Promise((r) => setTimeout(r, 10))
  release('x')
  await Promise.all([first, bg, voice])
  ok(order.join() === 'voice,background', 'his voice goes first in the queue')
  // A model that started resting while a call waited for a slot is not used by it.
  const g2 = createGate({ maxConcurrent: 1 })
  let let2
  const busy = g2.run(['a'], () => new Promise((r) => (let2 = r)))
  await new Promise((r) => setTimeout(r, 10))
  const used = []
  const queued = g2.run(['a', 'b'], async (m) => (used.push(m), m))
  await new Promise((r) => setTimeout(r, 10))
  const limited = g2.run(['a'], async () => { throw Object.assign(new Error('429'), { status: 429, retryAfter: 60 }) }, { prio: 0 }).catch(() => {})
  let2('x')
  await busy
  await limited
  await queued
  ok(used.join() === 'b', `after the wait it picks again and skips the resting model (${used.join()})`)

  fs.rmSync(dir, { recursive: true, force: true })
  console.log(`task-store: ${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
})()
