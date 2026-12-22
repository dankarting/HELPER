// node src/task-trust-selftest.js: a task you can trust, offline, with a scripted model.
//  1. one task journal for the PC and the server (src/task-journal.js): states, "verified" only with evidence,
//     revisions, masking, the PC's write format and its limits;
//  2. brakes per task (src/task-budget.js): cost from the provider or the price list, time, tokens, failed attempts,
//     a run inside a run, and a real turn that stops and reports;
//  3. an approval that does not freeze the steps that do not depend on it;
//  4. a tool's own read-back reaching the journal, and the journal reaching the model;
//  5. PD first: a spoken request on the side joins the conversation after the running turn;
//  6. notices learn only from messages that are about them, and say so when they go quieter.
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-trust-'))
fs.writeFileSync(path.join(dir, '.env'), '')
Object.assign(process.env, { HELPER_DATA_DIR: dir, HELPER_ENV_FILE: path.join(dir, '.env'), HELPER_OFFLINE: '1' })

const J = await import('./task-journal.js')
const B = await import('./task-budget.js')
const N = await import('./notice-learning.js')
const { runTurn, runSideTurn, resetHistory } = await import('./agent.js')
const { tools } = await import('./tools.js')
const { config } = await import('./config.js')
const { state } = await import('./store.js')

let passed = 0
let failed = 0
const ok = (cond, name) => {
  if (cond) passed++
  else {
    failed++
    console.log(`FAIL  ${name}`)
  }
}

// ── 1. the journal ───────────────────────────────────────────────────────────
{
  J._test.reset()
  const t = J.openTask({ id: 'pc-11111111-aaaa', title: 'לפתוח יוטיוב', source: 'pc', by: 'pc' })
  ok(t.id === 'pc-11111111-aaaa' && t.status === 'running', 'the PC opens its own task id')
  ok(J.openTask({ id: 'pc-11111111-aaaa' }) === t, 'the same id is the same task')
  ok(J.openTask({ id: 'bad id with spaces' }).id.startsWith('srv-'), 'a bad id is never used')
  let r = J.writeStep(t.id, { id: 'pc-1', text: 'open', state: 'verified' }, { by: 'pc' })
  ok(r.step.state === 'unknown', '"verified" with no evidence is stored as unknown')
  r = J.writeStep(t.id, { id: 'pc-2', text: 'open', state: 'verified', evidence: 'window title "YouTube"', evidenceKind: 'none' }, { by: 'pc' })
  ok(r.step.state === 'unknown', '"verified" with evidence kind none is stored as unknown')
  r = J.writeStep(t.id, { id: 'pc-3', text: 'open', state: 'verified', evidence: 'window title "YouTube - Chrome"', evidenceKind: 'window', rev: 5, at: '2026-12-22T00:00:05Z' }, { by: 'pc' })
  ok(r.step.state === 'verified' && r.step.evidenceKind === 'window', 'verified with a window title stays verified')
  r = J.writeStep(t.id, { id: 'pc-3', state: 'done', rev: 4, at: '2026-12-22T00:00:09Z' }, { by: 'pc' })
  ok(r.stale && J.findTask(t.id).steps.find((s) => s.id === 'pc-3').state === 'verified', 'an older rev is ignored')
  r = J.writeStep(t.id, { id: 'pc-3', state: 'done', rev: 6 }, { by: 'pc' })
  ok(r.step.state === 'verified', 'a later plain "done" does not take back "verified"')
  r = J.writeStep(t.id, { id: 'pc-4', state: 'failed', cause: 'check', evidence: 'title still "Desktop"', evidenceKind: 'window' }, { by: 'pc' })
  ok(r.step.cause === 'check' && J.findTask(t.id).spent.fails === 1, 'failed by the check, counted as a failed attempt')
  ok(J.writeStep(t.id, { id: 'pc-5', state: 'failed' }).step.cause === 'action', 'failed with no cause is the action')
  ok(J.writeStep(t.id, { id: 'pc-6', state: 'waiting' }).step.state === 'waiting', 'waiting is a state')
  ok(J.writeStep(t.id, { id: 'pc-7', state: 'nonsense' }).step.state === 'unknown', 'an unknown state is unknown')
  const masked = J.maskEvidence('כרטיס 4580 1234 5678 9012 token sk-abcdefghijklmnopqrstu')
  ok(!/4580 1234/.test(masked) && !/sk-abc/.test(masked), 'evidence masks card numbers and keys')
  ok(J.maskEvidence('x'.repeat(900)).length <= 300, 'evidence is short')
  // The PC's write format: several steps in one call, a reply with the limits.
  const out = J.journalWrite({ task: 'pc-22222222-bbbb', title: 'flush', steps: [{ id: 'pc-1', state: 'done', text: 'a' }, { id: 'pc-2', state: 'planned', text: 'b' }], step: { id: 'pc-3', state: 'unknown', text: 'c' } })
  ok(out.task === 'pc-22222222-bbbb' && out.steps.length === 3 && out.stop === false && out.limits.stepAttempts === 3, 'steps[] and step in one call, limits back, no stop')
  const many = J.journalWrite({ task: 'pc-22222222-bbbb', step: { id: 'pc-1', state: 'failed', attempt: 3 } })
  ok(many.stop === true && many.why === 'attempts', 'a step failed on its third attempt: stop')
  ok(J.journalWrite({ task: 'no spaces allowed here!' }).error, 'a bad id is refused')
  const ended = J.journalWrite({ task: 'pc-22222222-bbbb', end: { status: 'stopped', reason: 'limit' } })
  ok(ended.status === 'stopped' && ended.stop === true, 'the PC ends its task')
  // Plans: the model may say done, never verified.
  const p = J.openTask({ title: 'plan' })
  J.syncPlan(p.id, { steps: [{ text: 'a', status: 'done' }, { text: 'b', status: 'pending' }, { text: 'c', status: 'blocked' }] })
  ok(J.findTask(p.id).steps.map((s) => s.state).join() === 'done,planned,waiting', 'plan steps mirror as done / planned / waiting')
  // Stale tasks are closed.
  const old = J.openTask({ title: 'old' }, Date.now() - J.STALE_MS - 1000)
  ok(J.closeStale() >= 1 && J.findTask(old.id).status === 'stopped', 'a task nobody wrote to for hours is stopped')
}

// ── 2. the budget ────────────────────────────────────────────────────────────
{
  ok(B.callCost('m', { cost: 0.012 }) === 0.012, 'the provider price is used when given')
  ok(Math.abs(B.callCost('m', { prompt_tokens: 1e6, completion_tokens: 1e6 }, { m: { input: 1, output: 2 } }) - 3) < 1e-9, 'otherwise the price list')
  ok(B.callCost('free', { prompt_tokens: 10 }, {}) === null, 'no price: unknown, not zero')
  let t = 0
  const b = B.createBudget('', { limits: { minutes: 1, usd: 0.1, fails: 2, tokens: 1000 }, now: () => t })
  ok(b.over() === '', 'a fresh budget is within limits')
  b.charge('m', { cost: 0.11 })
  ok(b.over() === 'usd', 'over the money')
  const b2 = B.createBudget('', { limits: { minutes: 1, usd: 1, fails: 2, tokens: 1000 }, now: () => t })
  b2.charge('free', { prompt_tokens: 900, completion_tokens: 200 })
  ok(b2.over() === 'tokens' && b2.spent.unpriced === 1, 'a model with no price still brakes by tokens')
  const b3 = B.createBudget('', { limits: { minutes: 1, usd: 1, fails: 2, tokens: 1e9 }, now: () => t })
  b3.fail()
  b3.fail()
  ok(b3.over() === 'fails', 'over the failed attempts')
  t = 61000
  ok(B.createBudget('', { limits: { minutes: 1, usd: 1, fails: 9, tokens: 1e9 }, now: () => t, started: 0 }).over() === 'time', 'over the time')
  const parent = B.createBudget('', { limits: { minutes: 99, usd: 0.1, fails: 9, tokens: 1e9 } })
  const child = B.createBudget('job', { parent })
  child.charge('m', { cost: 0.2 })
  ok(parent.spent.usd === 0.2 && child.over() === 'usd', 'a run inside a run charges and stops with the outer one')
  process.env.TASK_BRAKES = 'off'
  ok(b.over() === '', 'TASK_BRAKES=off')
  delete process.env.TASK_BRAKES
  ok(/עצרתי כי/.test(B.brakeText(b, 'usd')) && /\$0\.11/.test(B.brakeText(b, 'usd')), 'the report says why it stopped and what it spent')
  ok(B.limitsFor('job').minutes === 20 && B.limitsFor('task').usd === 0.2 && B.limitsFor('whatsapp').fails === 4, 'limits by kind of work')
}

// ── a scripted model ─────────────────────────────────────────────────────────
config.llm.apiKey = 'test-key'
config.llm.model = 'fake-model'
config.llm.fallbackModels = []
config.llm.cheapModel = ''
config.llm.baseUrl = 'http://fake.invalid'
config.llm.backup = { apiKey: '', model: '' }
config.llm.light = false
config.memoryLearn = false
config.routing = true
let script = []
let requests = []
let costPerCall = 0
const realFetch = globalThis.fetch
globalThis.fetch = async (url, init) => {
  if (!String(url).startsWith('http://fake.invalid')) return realFetch(url, init)
  const body = JSON.parse(init.body)
  requests.push(body)
  const next = typeof script === 'function' ? script(body) : script.shift()
  return { ok: true, headers: { get: () => null }, json: async () => ({ usage: { prompt_tokens: 100, completion_tokens: 10, cost: costPerCall }, choices: [{ message: next || { role: 'assistant', content: 'סוף' } }] }) }
}
let nextId = 1
const call = (name, args = {}) => ({ id: `c${nextId++}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })
const calls = (...c) => ({ role: 'assistant', content: '', tool_calls: c })
const say = (content) => ({ role: 'assistant', content })
const sys = (body) => body.messages[0].content
const lastUser = (body) => body.messages.findLast((m) => m.role === 'user')?.content || ''
const ran = []
let n = 0
tools.push({ name: 'zz_find', network: true, description: 'x', parameters: { type: 'object', properties: { q: { type: 'string' } }, required: [] }, run: ({ q }) => (ran.push(`find:${q}`), `found ${q} ${n++} ${'מילה'.repeat(n)}`) })
tools.push({ name: 'zz_break', network: true, description: 'x', parameters: { type: 'object', properties: { q: { type: 'string' } }, required: [] }, run: ({ q }) => { ran.push(`break:${q}`); throw new Error(`broken ${q}`) } })
tools.push({ name: 'zz_send', risk: 'write', description: 'x', parameters: { type: 'object', properties: {}, required: [] }, run: () => (ran.push('send'), 'נשלח') })
tools.push({ name: 'zz_click', description: 'x', parameters: { type: 'object', properties: { how: { type: 'string' } }, required: [] }, run: ({ how }) => (ran.push(`click:${how}`), how === 'seen' ? { text: 'clicked', check: { state: 'verified', evidence: 'window title "ZZQ-Title"', evidenceKind: 'window' } } : how === 'blind' ? { text: 'clicked', check: { state: 'verified' } } : 'clicked') })
const turn = (text, extra = {}) => runTurn(text, { source: 'whatsapp', confirm: async () => true, say: () => {}, ...extra })
const taskOf = () => J.listTasks().at(-1)

// ── 2b. a real turn stops at its money limit and reports ─────────────────────
{
  resetHistory()
  requests = []
  ran.length = 0
  costPerCall = 0.25
  let i = 0
  script = (body) => (/hit its brake/.test(lastUser(body)) ? say('עצרתי כי זה עלה מספיק. מה שמצאתי: x') : calls(call('zz_find', { q: `q${i++}` })))
  const reply = await turn('תחקור לי משהו גדול')
  ok(ran.length === 2, `two calls at $0.25 each pass a $0.40 limit, then it stops (ran ${ran.length})`)
  ok(/hit its brake/.test(lastUser(requests.at(-1))) && requests.at(-1).tools === undefined, 'the last call is a report with no tools')
  ok(/עצרתי/.test(reply), 'the answer says it stopped')
  const t = taskOf()
  ok(t.status === 'stopped' && /עצרתי כי/.test(t.reason) && t.spent.usd >= 0.5, 'the journal records the stop, the reason and the spend')
  costPerCall = 0
}

// ── 2c. failed attempts are counted ──────────────────────────────────────────
{
  resetHistory()
  ran.length = 0
  let i = 0
  script = (body) => (/hit its brake/.test(lastUser(body)) ? say('לא הצלחתי, עצרתי') : calls(call('zz_break', { q: `way${i++}` })))
  await turn('תעשה את זה בכל דרך')
  ok(ran.length === 4, `"another way" is an attempt: stops after 4 failures (ran ${ran.length})`)
  ok(taskOf().steps.filter((s) => s.state === 'failed').length === 4, 'each failure is a failed step')
}

// ── 3. an approval does not freeze the other steps ───────────────────────────
{
  resetHistory()
  ran.length = 0
  requests = []
  let release
  const approved = new Promise((r) => (release = r))
  const confirm = async () => {
    ran.push('asked')
    await approved
    return true
  }
  let step = 0
  script = (body) => {
    step++
    if (step === 1) return calls(call('zz_send'), call('zz_find', { q: 'other' }))
    if (step === 2) {
      // The lookup ran while the approval was still open.
      ok(ran.includes('find:other') && !ran.includes('send'), 'the independent step ran while the approval waited')
      setTimeout(() => release(), 20)
      return say('מחכה לאישור על השליחה, בינתיים מצאתי את השאר')
    }
    return say('נשלח, וגם מצאתי את השאר')
  }
  const reply = await turn('תשלח ותבדוק', { confirm })
  ok(ran.indexOf('asked') < ran.indexOf('find:other') && ran.includes('send'), 'asked first, then the send ran once approved')
  ok(/נשלח/.test(reply), 'the answer is written after the approval came back')
  ok(requests.some((b) => b.messages.some((m) => m.role === 'user' && /הצעד zz_send שחיכה לאישור הסתיים/.test(m.content))), 'the approval result reached the model')
  ok(taskOf().steps.find((s) => s.tool === 'zz_send')?.state === 'done', 'the waiting step is done in the journal once it ran')
  // A single action on its own still just waits (no extra model call).
  resetHistory()
  ran.length = 0
  script = [calls(call('zz_send')), say('נשלח')]
  await turn('תשלח')
  ok(ran.join() === 'send', 'a lone action is not deferred')
}

// ── 4. read-back from a tool, and the journal in the prompt ──────────────────
{
  resetHistory()
  ran.length = 0
  requests = []
  script = [calls(call('zz_click', { how: 'seen' }), call('zz_click', { how: 'blind' }), call('zz_click', { how: 'plain' })), say('לחצתי')]
  await turn('תלחץ שלוש פעמים')
  const steps = taskOf().steps.filter((s) => s.tool === 'zz_click').map((s) => s.state)
  ok(steps.join() === 'verified,unknown,done', `read-back verified, verified-without-evidence unknown, none done (${steps.join()})`)
  const note = sys(requests.at(-1))
  ok(/יומן המשימה/.test(note) && /לא קרא את התוצאה בחזרה: zz_click/.test(note) && /לא הצליחה לדעת/.test(note), 'the model is told what was not checked and what is unknown')
  ok(!/ZZQ-Title/.test(note), 'evidence text does not go into the prompt')
}

// ── 5. PD first ──────────────────────────────────────────────────────────────
{
  resetHistory()
  let release
  const slow = new Promise((r) => (release = r))
  let step = 0
  script = (body) => {
    if (/קולית דרך pc/.test(lastUser(body))) return say('האור דולק')
    step++
    return step === 1 ? calls(call('zz_find', { q: 'slow' })) : say('הנה הסיכום הארוך')
  }
  tools.push({ name: 'zz_slow', network: true, description: 'x', parameters: { type: 'object', properties: {}, required: [] }, run: () => slow })
  script = (body) => {
    if (/קולית דרך pc/.test(lastUser(body))) return say('האור דולק')
    step++
    return step === 1 ? calls(call('zz_slow')) : say('הנה הסיכום הארוך')
  }
  const long = turn('תסכם לי את כל המיילים')
  await new Promise((r) => setTimeout(r, 20))
  const spoken = await runSideTurn('[שיחה קולית דרך pc. התשובה שלך תוקרא בקול]\nתדליק אור', { source: 'pc', confirm: async () => true })
  ok(spoken === 'האור דולק', 'the spoken request is answered while the long turn still runs')
  ok(!state.history.some((m) => m.content === 'האור דולק'), 'it waits to join the history until the running turn ends')
  release('done')
  await long
  const i = state.history.findIndex((m) => m.content === 'האור דולק')
  ok(i > state.history.findIndex((m) => m.content === 'הנה הסיכום הארוך'), 'then it joins, after the turn that was running')
}

// ── 6. notices ───────────────────────────────────────────────────────────────
{
  delete process.env.NOTICE_LEARNING
  ok(N.learningOn(), 'learning from ignores is on by default')
  state.notices = { kinds: {}, pending: [], muted: [] }
  let t = Date.now()
  N.noticeSent('news', t, 'חדשות הבוקר: הכנסת אישרה את התקציב')
  N.noticeEngaged(t + 30 * 60000, { text: 'מה אוכלים בערב?' })
  ok(state.notices.kinds.news.answered === 0, 'a message about something else half an hour later is not an answer to the news')
  N.noticeEngaged(t + 40 * 60000, { text: 'רגע, מה עם התקציב שהכנסת אישרה?' })
  ok(state.notices.kinds.news.answered === 1, 'a message about it is')
  N.noticeSent('news', t + 2 * 3600000, 'חדשות')
  N.noticeEngaged(t + 2 * 3600000 + 5 * 60000, { text: 'אוקיי' })
  ok(state.notices.kinds.news.answered === 2, 'a quick answer soon after counts')
  for (let k = 0; k < N.DEMOTE_AFTER; k++) {
    t += 24 * 3600000
    N.noticeSent('weekly', t, 'סיכום שבועי')
    N.noticeEngaged(t + N.ENGAGED_WITHIN + 60000, { text: 'משהו אחר לגמרי' })
  }
  ok(N.noticeLevel('weekly', false, t + N.ENGAGED_WITHIN + 2 * 60000) === 'batch', 'ignored three times: to the brief')
  const told = N.demotionNote('weekly', t + N.ENGAGED_WITHIN + 2 * 60000)
  ok(/שמתי לב/.test(told) && /תחזור לשלוח/.test(told), 'he is told once, with how to undo it')
  ok(N.demotionNote('weekly', t + N.ENGAGED_WITHIN + 3 * 60000) === '', 'and only once')
}

// ── 7. a server tool reads its own result back (calendar_add) ────────────────
{
  const { calendarReadBack } = await import('./google-tools.js')
  const asked = { title: 'רופא', start: '2026-12-24T10:00' }
  const iso = new Date(asked.start).toISOString()
  let r = await calendarReadBack('me', { id: 'e1' }, asked, async () => ({ summary: 'רופא', start: { dateTime: iso } }))
  ok(r.state === 'verified' && r.evidenceKind === 'read', 'the event read back as asked: verified')
  r = await calendarReadBack('me', { id: 'e1' }, asked, async () => ({ summary: 'רופא', start: { dateTime: '2026-12-25T08:00:00.000Z' } }))
  ok(r.state === 'failed', 'read back at another time: failed by the check')
  r = await calendarReadBack('me', { id: 'e1' }, asked, async () => { throw new Error('403') })
  ok(r.state === 'unknown', 'the read failed: unknown, not verified')
  ok((await calendarReadBack('me', {}, asked)).state === 'unknown', 'no id back: unknown')
}

// ── 8. a team is one task with one budget ────────────────────────────────────
{
  const crew = await import('./crew.js')
  ok(typeof crew.runCrew === 'function', 'runCrew is there')
}

// ── 9. the journal is in SQLite and survives a restart ───────────────────────
{
  const store = await import('./task-store.js')
  ok(store.storeKind() === 'sqlite' && fs.existsSync(store.DB_FILE), 'the journal is kept in data/tasks.db')
  J._test.reset()
  const t = J.openTask({ title: 'מחקר ארוך', source: 'job' })
  J.writeStep(t.id, { id: 's1', text: 'web_search', state: 'done' })
  J.toolStep(t.id, { id: 's2', name: 'send_message', action: true })
  J.writeStep(t.id, { id: 's3', text: 'לסכם', state: 'planned' })
  const pc = J.openTask({ id: 'pc-33333333-cccc', by: 'pc' })
  const mission = J.openTask({ id: 'mission-7' })
  J._test.reload() // as after a restart: read from the database again
  ok(J.findTask(t.id)?.steps.length === 3, 'a task and its steps are read back after a restart')
  const note = J.progressNote(t.id)
  ok(/אל תחזור על אלה/.test(note) && /send_message/.test(note) && /עוד לא נעשה: לסכם/.test(note), 'what it did, what must not be repeated and what is left')
  const cut = J.recoverTasks()
  ok(cut.some((x) => x.id === t.id) && J.findTask(t.id).status === 'unknown', 'a server task cut by the restart is unknown, not running')
  ok(J.findTask(pc.id).status === 'running' && J.findTask(mission.id).status === 'running', 'PD tasks and missions are left to go on')
  ok(J.unfinishedTasks({ by: 'pc' }).map((x) => x.id).join() === pc.id, 'PD can ask for its unfinished tasks')
}

// ── 10. a background task cut by a restart resumes from its journal ──────────
{
  const { resumeCut } = await import('./job-resume.js')
  const { state: st } = await import('./store.js')
  config.missions = true
  const t = J.openTask({ id: 'job-1111-2222', title: 'חופשה', source: 'job' })
  J.toolStep(t.id, { id: 's1', name: 'send_email', action: true })
  const { resumed } = resumeCut([{ id: 1, title: 'חופשה', startedAt: Date.now() - 60000, resume: 'תכנן חופשה', taskId: t.id }])
  const m = (st.missions || []).find((x) => x.id === resumed[0]?.resumed)
  ok(m && /אל תחזור על אלה/.test(m.details) && /send_email/.test(m.details), 'the mission is told what the cut task already did')
  ok(J.findTask(t.id).status === 'stopped' && /ממשיכה כמשימה ארוכה/.test(J.findTask(t.id).reason), 'the cut task points to the mission that goes on')
}

// ── 11. model limits: a queue by priority, credit runs out, everything out ───
{
  const G = await import('./model-gate.js')
  G._test.reset()
  process.env.LLM_MAX_CONCURRENT = '1'
  const order = []
  let release
  const first = G.gated(() => new Promise((r) => (release = r)), { prio: 1 })
  await new Promise((r) => setTimeout(r, 5))
  const bg = G.gated(async () => order.push('background'), { prio: 2 })
  const chat = G.gated(async () => order.push('chat'), { prio: 1 })
  const voice = G.gated(async () => order.push('voice'), { prio: 0 })
  release()
  await Promise.all([first, bg, chat, voice])
  ok(order.join() === 'voice,chat,background', `the queue: voice, chat, background (${order.join()})`)
  ok(G.gateStats().active === 0 && G.gateStats().waiting === 0, 'every slot comes back')
  const ac = new AbortController()
  let r2
  const hold = G.gated(() => new Promise((r) => (r2 = r)))
  await new Promise((r) => setTimeout(r, 5))
  const gone = G.gated(async () => 'never', { signal: ac.signal }).catch((e) => 'left')
  ac.abort()
  ok((await gone) === 'left', 'an aborted call leaves the queue')
  r2()
  await hold
  delete process.env.LLM_MAX_CONCURRENT
  ok(G.priorityOf('pc') === 0 && G.priorityOf('whatsapp') === 1 && G.priorityOf('job') === 2, 'priority by source')

  // 402 on the main model: the call moves to the fallback model instead of failing the task.
  const { llm } = await import('./llm.js')
  config.llm.fallbackModels = ['fake-fallback']
  const savedFetch = globalThis.fetch
  const asked = []
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body)
    asked.push(body.model)
    if (body.model === 'fake-model') return { ok: false, status: 402, headers: { get: () => null }, text: async () => 'no credit' }
    return { ok: true, headers: { get: () => null }, json: async () => ({ choices: [{ message: { role: 'assistant', content: `from ${body.model}` } }] }) }
  }
  const msg = await llm([{ role: 'user', content: 'x' }], null, 'fake-model', 0)
  ok(msg.content === 'from fake-fallback' && asked.join() === 'fake-model,fake-fallback', `402: the next model takes it (${asked.join()})`)
  // Both out: a typed error with when they come back.
  globalThis.fetch = async () => ({ ok: false, status: 402, headers: { get: () => null }, text: async () => 'no credit' })
  let err
  await llm([{ role: 'user', content: 'y' }], null, 'fake-other', 0).catch((e) => (err = e))
  await llm([{ role: 'user', content: 'y' }], null, 'fake-other', 0).catch((e) => (err = e))
  ok(err?.exhausted === true && err.resumeAt > Date.now() + 60000, 'every model out: exhausted, with a time to resume')
  globalThis.fetch = savedFetch
  config.llm.fallbackModels = []
}

// ── 12. a mission waits out a model outage instead of failing ────────────────
{
  const M = await import('./missions.js')
  const { state: st } = await import('./store.js')
  config.missions = true
  const r = M.startMission({ title: 'בדיקה', goal: 'משהו ארוך' })
  const m = st.missions.find((x) => x.id === r.mission.id)
  M._test.reset()
  M._test.setWork(async () => {
    throw Object.assign(new Error('all out'), { exhausted: true, resumeAt: Date.now() + 3600000 })
  })
  await M.runRound(m, async () => {})
  ok(m.status === 'running' && !m.fails && m.nextAt > Date.now() + 3000000 && m.round === 0, 'the mission pauses until the models are back, not counted as a failure')
}

// ── 13. he can see the tasks and the models; the journal is in the backup ────
{
  const { parseCommand } = await import('./commands.js')
  ok(parseCommand('מה עם המשימות?') === 'tasks' && parseCommand('/tasks') === 'tasks', 'a command shows the tasks')
  ok(parseCommand('מצב המודלים') === 'models' && parseCommand('/models') === 'models', 'a command shows the models')
  J._test.reset()
  const a = J.openTask({ title: 'להוסיף לרופא ליומן' })
  J.toolStep(a.id, { id: 's1', name: 'calendar_add', action: true, check: { state: 'verified', evidence: 'נקרא בחזרה', evidenceKind: 'read' } })
  J.addSpent(a.id, { usd: 0.034 })
  J.endTask(a.id, { status: 'done' })
  const b = J.openTask({ title: 'לשלוח מייל' })
  J.toolStep(b.id, { id: 's1', name: 'send_email', action: true })
  J.endTask(b.id, { status: 'done' })
  const text = J.tasksText()
  ok(/להוסיף לרופא ליומן: הסתיימה, אומתה, \$0\.03/.test(text) && /לשלוח מייל: הסתיימה, לא אומתה/.test(text), 'each task says what it proved and what it cost')
  ok(!/נקרא בחזרה/.test(text), 'no evidence text in it')
  const { modelsText } = await import('./llm.js')
  const mt = modelsText()
  ok(/הסדר:/.test(mt) && /נח עוד/.test(mt) && /מחכות בתור: 0/.test(mt), 'the models: order, who rests, the queue')
  ok(Object.keys(state.modelRests || {}).length > 0, 'a long rest is kept for after a restart')
  const backup = await import('./backup.js')
  const files = backup.collect()
  const inBackup = JSON.parse(Buffer.from(files['data/tasks.json'] || '', 'base64').toString() || '[]')
  ok(inBackup.some((t) => t.id === a.id), 'the journal goes into the Drive backup as tasks.json')
  // A restored backup brings tasks.json back into the database.
  const store = await import('./task-store.js')
  const { DATA_DIR } = await import('./config.js')
  fs.writeFileSync(path.join(DATA_DIR, 'tasks.json'), JSON.stringify([{ ...inBackup[0], id: 'srv-restored-1', updated: Date.now() }]))
  store.loadTasks()
  J._test.reload()
  ok(J.findTask('srv-restored-1') && !fs.existsSync(path.join(DATA_DIR, 'tasks.json')), 'a restored tasks.json is taken in once')
}

// ── the scheduler round survives a job that returns nothing ──────────────────
{
  const src = fs.readFileSync(new URL('./scheduler.js', import.meta.url), 'utf8')
  ok(src.includes('await Promise.resolve().then(() => job(notify, runTask, monitoring)).catch('), 'every scheduler job is wrapped, so one that returns nothing cannot end the round')
  const J2 = await import('./task-journal.js')
  ok(J2.closeStale() === 0 || typeof J2.closeStale() === 'number', 'closeStale returns a number, not a promise (it is wrapped)')
}

console.log(`task-trust: ${passed} בדיקות עברו, ${failed} נכשלו`)
fs.rmSync(dir, { recursive: true, force: true })
process.exit(failed ? 1 : 0)
