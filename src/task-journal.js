// One task journal for the PC and the server. Before this each side kept its own idea of a task: the PC's step
// runner thought it had done a step, the server's tool loop thought something else, and nobody could say which was
// true. Now every task has one record here, and both sides write their steps into it:
//   planned   the step is in the plan, nothing has run yet
//   waiting   held for his approval; steps that do not depend on it go on around it
//   done      the action ran without an error. Nothing has read the world back yet, so this is NOT "it worked"
//   verified  a state reader (window title, process, file, audio, screenshot, a read-back from a service) saw the
//             result. Only a reader may write this: model text never can, and "verified" with no evidence is kept
//             as "unknown"
//   failed    cause "action" (it threw) or "check" (it ran, but the state read back disagrees)
//   unknown   the reader could not tell. Said to him as such, never rounded up to "done"
// The PC opens its own task ids ("pc-<uuid>") so a PD request never waits for the server before acting; an id the
// server has not seen opens the task. Every step carries rev (rises per change) and at: an older rev is ignored, so
// a late "done" cannot overwrite "verified". Evidence can hold private words (a chat name, a mail subject): it is
// clipped, masked, kept out of the logs, and given to a model only inside a data block.
//
// The journal is Helper's own state (data/tasks.db, src/task-store.js): writing it changes nothing outside Helper. It keeps the last
// MAX_TASKS tasks, MAX_STEPS steps each. JOURNAL=off stops all writes (reads return nothing).
import { randomUUID } from 'node:crypto'
import { loadTasks, putTask, pruneTasks, dropTask } from './task-store.js'
import { redact } from './secret-redact.js'
import { brakesOn, limitsFor } from './task-budget.js'

export const STATES = ['planned', 'waiting', 'done', 'verified', 'failed', 'unknown']
export const EVIDENCE_KINDS = ['window', 'process', 'file', 'audio', 'screenshot', 'read', 'none']
export const MAX_TASKS = 60
export const MAX_STEPS = 60
const EVIDENCE_CHARS = 300
const TEXT_CHARS = 160
// A task nobody wrote to for this long is closed as stopped, so "running" never lies either.
export const STALE_MS = 6 * 3600000

export const journalOn = () => String(process.env.JOURNAL || 'on').toLowerCase() !== 'off'

// The tasks, read once from the store (SQLite, src/task-store.js) and kept in memory; every change writes its task.
let cache = null
const store = () => (cache ??= { tasks: loadTasks(MAX_TASKS) })
const keep = (t) => t && putTask(t)
const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n)
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,80}$/
export const validId = (id) => (typeof id === 'string' && ID.test(id) ? id : '')
export const newTaskId = (prefix = 'srv') => `${prefix}-${randomUUID()}`

// Evidence: short, masked (saved passwords, long digit runs such as card or ID numbers, tokens), never logged.
export function maskEvidence(text) {
  let t = clip(redact(String(text ?? '')), EVIDENCE_CHARS)
  t = t.replace(/\b\d[\d -]{7,}\d\b/g, '[מספר הוסתר]')
  t = t.replace(/\b(?:sk|pk|ghp|gho|xox[abp]|AIza)[-_A-Za-z0-9]{10,}\b/g, '[מפתח הוסתר]')
  t = t.replace(/\b[A-Za-z0-9_-]{32,}\b/g, '[מפתח הוסתר]')
  return t
}

export const findTask = (id) => store().tasks.find((t) => t.id === id) || null
export const listTasks = () => store().tasks.slice()
// Tasks still running, optionally only one side's ("pc" = opened by the PC).
export const unfinishedTasks = ({ by } = {}) => store().tasks.filter((t) => t.status === 'running' && (!by || t.by === by))

// Opens a task, or returns the open one with that id. source: whatsapp | pc | job | task | mission | live | discord...
export function openTask({ id, title = '', source = '', by = 'server', limits } = {}, now = Date.now()) {
  if (!journalOn()) return null
  const tid = validId(id) || newTaskId(by === 'pc' ? 'pc' : 'srv')
  const old = findTask(tid)
  if (old) {
    if (title && !old.title) old.title = clip(title, TEXT_CHARS)
    // A task worked on in rounds (a long mission) is running again while a round runs.
    if (old.status !== 'running') {
      Object.assign(old, { status: 'running', updated: now })
      keep(old)
    }
    return old
  }
  const t = {
    id: tid,
    title: clip(title, TEXT_CHARS),
    source: clip(source, 30),
    by: by === 'pc' ? 'pc' : 'server',
    status: 'running',
    started: now,
    updated: now,
    limits: limits || null,
    spent: { ms: 0, usd: 0, tokens: 0, calls: 0, fails: 0 },
    steps: [],
  }
  const s = store()
  s.tasks.push(t)
  // Old finished tasks go first; a running task is never dropped to make room.
  while (s.tasks.length > MAX_TASKS) {
    const i = s.tasks.findIndex((x) => x.status !== 'running')
    const [gone] = s.tasks.splice(i >= 0 ? i : 0, 1)
    if (gone) dropTask(gone.id)
  }
  keep(t)
  pruneTasks(MAX_TASKS)
  return t
}

// The rules a written step passes before it is kept. Returns the step as stored.
function normalizeStep(raw, by, now) {
  const step = {
    id: clip(raw.id, 40) || '',
    text: clip(raw.text, TEXT_CHARS),
    tool: clip(raw.tool, 60),
    state: STATES.includes(raw.state) ? raw.state : 'unknown',
    by: raw.by === 'pc' || by === 'pc' ? 'pc' : 'server',
    rev: Number.isFinite(Number(raw.rev)) ? Number(raw.rev) : 0,
    at: Number.isFinite(Date.parse(raw.at)) ? Date.parse(raw.at) : now,
    attempt: Math.max(1, Math.floor(Number(raw.attempt) || 1)),
  }
  const kind = EVIDENCE_KINDS.includes(raw.evidenceKind) ? raw.evidenceKind : raw.evidence ? 'read' : 'none'
  const evidence = raw.evidence ? maskEvidence(raw.evidence) : ''
  if (evidence) step.evidence = evidence
  step.evidenceKind = evidence ? kind : 'none'
  // A model that described a screenshot is weaker than a window title or a file on disk: kept, and marked.
  if (raw.modelRead) step.modelRead = true
  // "verified" needs something that was read back. Without it, nobody actually knows.
  if (step.state === 'verified' && (!evidence || step.evidenceKind === 'none')) step.state = 'unknown'
  if (step.state === 'failed') step.cause = raw.cause === 'check' ? 'check' : 'action'
  return step
}

// Writes one step (new, or an update of the step with the same id). Returns { task, step, stale }.
export function writeStep(taskId, raw = {}, { by = 'server', now = Date.now() } = {}) {
  if (!journalOn()) return { task: null, step: null, stale: false }
  const task = findTask(taskId) || openTask({ id: taskId, by, source: by === 'pc' ? 'pc' : '' }, now)
  if (!task) return { task: null, step: null, stale: false }
  const step = normalizeStep(raw, by, now)
  if (!step.id) step.id = `${step.by === 'pc' ? 'pc' : 's'}-${task.steps.length + 1}`
  const i = task.steps.findIndex((s) => s.id === step.id)
  if (i >= 0) {
    const old = task.steps[i]
    // A writer that sends no rev (the server's own loop, in order) is always the newest. One that does is checked:
    // an older revision never overwrites a newer one, and at the same revision the later time wins.
    if (raw.rev === undefined || raw.rev === null) step.rev = old.rev + 1
    else if (step.rev < old.rev || (step.rev === old.rev && step.at <= old.at)) return { task, step: old, stale: true }
    // "verified" is not taken back by a plain "done" that arrives later from the other side.
    if (old.state === 'verified' && step.state === 'done') step.state = 'verified'
    task.steps[i] = { ...old, ...step }
  } else {
    if (task.steps.length >= MAX_STEPS) task.steps.splice(0, 1)
    task.steps.push(step)
  }
  if (step.state === 'failed') task.spent.fails++
  task.updated = now
  keep(task)
  return { task, step: task.steps[i >= 0 ? i : task.steps.length - 1], stale: false }
}

export function endTask(taskId, { status = 'done', reason = '' } = {}, now = Date.now()) {
  const task = findTask(taskId)
  if (!task) return null
  task.status = ['done', 'stopped', 'failed', 'unknown'].includes(status) ? status : 'done'
  if (reason) task.reason = clip(reason, 200)
  task.ended = now
  task.updated = now
  keep(task)
  return task
}

// Spend that a turn on the server added (src/task-budget.js), so the PC sees the same totals.
export function addSpent(taskId, { ms = 0, usd = 0, tokens = 0, calls = 0 } = {}) {
  const task = findTask(taskId)
  if (!task) return
  task.spent.ms += ms
  task.spent.usd = Math.round((task.spent.usd + usd) * 10000) / 10000
  task.spent.tokens += tokens
  task.spent.calls += calls
  keep(task)
}

// Tasks nobody touched for STALE_MS are not running any more, whatever they last said.
export function closeStale(now = Date.now()) {
  let n = 0
  for (const t of store().tasks) {
    if (t.status === 'running' && now - t.updated > STALE_MS) {
      t.status = 'stopped'
      t.reason = 'אף אחד לא כתב למשימה הזאת שעות, אז היא סומנה כנעצרה.'
      t.ended = now
      keep(t)
      n++
    }
  }
  return n
}

// What the journal API returns: the record without anything a client should not need.
export const taskView = (t) =>
  t && {
    task: t.id,
    title: t.title,
    source: t.source,
    status: t.status,
    reason: t.reason || '',
    started: new Date(t.started).toISOString(),
    updated: new Date(t.updated).toISOString(),
    spent: t.spent,
    steps: t.steps.map((s) => ({ ...s, at: new Date(s.at).toISOString() })),
  }

// The plan (update_plan) mirrored as planned/done steps. The model may say a step is done; it can never say verified.
const PLAN_STATE = { pending: 'planned', doing: 'planned', done: 'done', blocked: 'waiting' }
export function syncPlan(taskId, plan) {
  if (!taskId || !plan?.steps?.length) return
  plan.steps.forEach((s, i) => {
    const st = PLAN_STATE[s.status]
    if (!st) return
    const id = `plan-${i + 1}`
    const old = findTask(taskId)?.steps.find((x) => x.id === id)
    // A plan step already verified or failed by a reader stays as the reader said.
    if (old && ['verified', 'failed', 'unknown'].includes(old.state)) return
    writeStep(taskId, { id, text: s.text, state: st, rev: (old?.rev || 0) + 1 })
  })
}

// For the model, every step: the actions of this task that nobody has read back, and the ones a reader could not
// confirm. They are said as such ("did it, did not check"), never as "it worked".
export function journalNote(taskId, english = false) {
  const t = findTask(taskId)
  if (!t) return ''
  const acts = t.steps.filter((s) => s.action)
  const unchecked = acts.filter((s) => s.state === 'done').map((s) => s.tool || s.text)
  const unknown = t.steps.filter((s) => s.state === 'unknown').map((s) => s.tool || s.text)
  const failed = t.steps.filter((s) => s.state === 'failed' && s.cause === 'check').map((s) => s.tool || s.text)
  const waiting = t.steps.filter((s) => s.state === 'waiting' && s.action).map((s) => s.tool || s.text)
  const list = (a) => [...new Set(a)].slice(0, 8).join(', ')
  const parts = []
  if (english) {
    if (unchecked.length) parts.push(`Ran without an error but nothing read the result back: ${list(unchecked)}. Say "I did it" only with "not checked", or check it with a read tool first.`)
    if (unknown.length) parts.push(`The check could not tell whether these worked: ${list(unknown)}. Say that you do not know, never that it worked.`)
    if (failed.length) parts.push(`These ran but the state read back shows they did not work: ${list(failed)}.`)
    if (waiting.length) parts.push(`Still waiting for his approval: ${list(waiting)}.`)
  } else {
    if (unchecked.length) parts.push(`רצו בלי שגיאה אבל אף אחד לא קרא את התוצאה בחזרה: ${list(unchecked)}. מותר להגיד "עשיתי" רק עם "לא בדקתי", או לבדוק קודם עם כלי קריאה.`)
    if (unknown.length) parts.push(`הבדיקה לא הצליחה לדעת אם אלה עבדו: ${list(unknown)}. תגיד שאתה לא יודע, אף פעם לא שזה עבד.`)
    if (failed.length) parts.push(`אלה רצו, אבל המצב שנקרא אחר כך מראה שהם לא עבדו: ${list(failed)}.`)
    if (waiting.length) parts.push(`עדיין מחכים לאישור שלו: ${list(waiting)}.`)
  }
  return parts.length ? `${english ? 'Task journal' : 'יומן המשימה'}:\n${parts.join('\n')}` : ''
}

// A tool call of a server turn, as a step. A tool may bring its own read-back: result.check = { state, evidence,
// evidenceKind } (the PC's state reader sends it through the bridge). Without one an action is "done", not verified.
export function toolStep(taskId, { id, name, action, failed, check, waiting } = {}) {
  if (!taskId) return null
  let raw
  if (waiting) raw = { id, tool: name, text: name, state: 'waiting' }
  else if (failed) raw = { id, tool: name, text: name, state: 'failed', cause: 'action' }
  else if (check && typeof check === 'object' && STATES.includes(check.state)) raw = { id, tool: name, text: name, state: check.state, evidence: check.evidence, evidenceKind: check.evidenceKind, cause: check.state === 'failed' ? 'check' : undefined, modelRead: check.modelRead }
  else raw = { id, tool: name, text: name, state: 'done' }
  const { step } = writeStep(taskId, raw)
  if (step) {
    step.action = Boolean(action)
    keep(findTask(taskId))
  }
  return step
}

// A short line for "מה רץ" and the final report: how many steps are where.
export function journalSummary(taskId) {
  const t = findTask(taskId)
  if (!t?.steps.length) return ''
  const n = (st) => t.steps.filter((s) => s.state === st).length
  const parts = [['verified', 'אומתו'], ['done', 'בוצעו בלי בדיקה'], ['unknown', 'לא ידוע'], ['failed', 'נכשלו'], ['waiting', 'מחכים לאישור'], ['planned', 'מתוכננים']]
    .map(([st, he]) => (n(st) ? `${n(st)} ${he}` : ''))
    .filter(Boolean)
  return parts.join(', ')
}

// The limits of a PC task and whether it should stop now. The PC enforces its own limits as well (it may be offline);
// this is the shared answer when it is not. Env: PC_STEP_MAX_ATTEMPTS (3), PC_TASK_MAX_MINUTES (10),
// PC_TASK_MAX_FAILS (6); money is the server's chat limit (TASK_MAX_USD), counted from the server's model calls.
const envNum = (name, dflt) => (Number(process.env[name]) > 0 ? Number(process.env[name]) : dflt)
export function pcLimits() {
  return { stepAttempts: envNum('PC_STEP_MAX_ATTEMPTS', 3), minutes: envNum('PC_TASK_MAX_MINUTES', 10), fails: envNum('PC_TASK_MAX_FAILS', 6), usd: limitsFor('').usd }
}
export function journalLimits(t, now = Date.now()) {
  const limits = pcLimits()
  if (!t) return { limits, stop: false, why: '' }
  let why = ''
  if (t.status !== 'running') why = `status:${t.status}`
  else if (brakesOn()) {
    if (now - t.started >= limits.minutes * 60000) why = 'time'
    else if (t.spent.fails >= limits.fails) why = 'fails'
    else if (t.spent.usd >= limits.usd) why = 'usd'
    else if (t.steps.some((x) => x.state === 'failed' && x.attempt >= limits.stepAttempts)) why = 'attempts'
  }
  return { limits, stop: Boolean(why), why }
}

// POST /bridge/journal from the PC: { task, title, source, step | steps: [...], end: { status, reason } }.
// Returns the task as stored, its limits and whether to stop.
export function journalWrite(body = {}, now = Date.now()) {
  const id = validId(body.task)
  if (body.task && !id) return { error: 'bad task id' }
  const task = openTask({ id: id || undefined, title: body.title, source: body.source || 'pc', by: 'pc' }, now)
  if (!task) return { error: 'journal off' }
  const steps = [...(Array.isArray(body.steps) ? body.steps : []), ...(body.step && typeof body.step === 'object' ? [body.step] : [])].slice(0, MAX_STEPS)
  let stale = 0
  for (const raw of steps) if (raw && typeof raw === 'object' && writeStep(task.id, { ...raw, by: 'pc' }, { by: 'pc', now }).stale) stale++
  if (body.end && typeof body.end === 'object') endTask(task.id, body.end, now)
  return { ...taskView(task), ...journalLimits(task, now), stale }
}

// Words that mark an action that cannot be taken back. A step like this that already ran is never run again after a
// restart without checking first, and if it cannot be checked, he is asked.
export const IRREVERSIBLE = /(send|reply|forward|post|publish|delete|remove|trash|pay|buy|order|book|purchase|transfer|cancel|errand|whatsapp|mail|message|sms|call|שלח|מחק|שלם|קנ|הזמ)/i
const irreversible = (s) => IRREVERSIBLE.test(`${s.tool || ''} ${s.text || ''}`)

// What a task got done before it was cut, for whoever picks it up after a restart (a mission, PD). Plain Hebrew,
// no evidence text. Empty when there is nothing in it.
export function progressNote(taskId) {
  const t = findTask(taskId)
  if (!t?.steps.length) return ''
  const name = (s) => s.text || s.tool
  const list = (a) => [...new Set(a.map(name))].slice(0, 10).join(', ')
  const verified = t.steps.filter((s) => s.state === 'verified')
  const ran = t.steps.filter((s) => s.state === 'done' || s.state === 'unknown')
  const once = ran.filter(irreversible)
  const failed = t.steps.filter((s) => s.state === 'failed')
  const open = t.steps.filter((s) => s.state === 'planned' || s.state === 'waiting')
  return [
    verified.length && `כבר בוצע ואומת: ${list(verified)}.`,
    ran.length && `רץ אבל לא נבדק: ${list(ran)}. קרא את המצב לפני שאתה ממשיך מהם.`,
    once.length && `אל תחזור על אלה, הם לא הפיכים וכבר רצו: ${list(once)}. אם אי אפשר לבדוק שהם קרו, תשאל אותו.`,
    failed.length && `נכשל: ${list(failed)}.`,
    open.length && `עוד לא נעשה: ${list(open)}.`,
  ]
    .filter(Boolean)
    .join('\n')
}

// After a restart, once: a task of the server's own that was still "running" did not finish, whatever it last
// said. A task continued elsewhere (a long mission, PD's own, a hand-off PD may still be doing) is left to them.
export function recoverTasks(now = Date.now()) {
  const cut = store().tasks.filter((t) => t.status === 'running' && t.by === 'server' && !/^(mission|hand|pc)-/.test(t.id))
  for (const t of cut) endTask(t.id, { status: 'unknown', reason: 'Helper הופעל מחדש באמצע, אז לא ידוע אם הסתיימה.' }, now)
  return cut
}

// "מה עם המשימות": the last tasks, each with what it proved and what it cost. Titles only, never evidence.
const STATUS_HE = { running: 'רצה', done: 'הסתיימה', stopped: 'נעצרה', failed: 'נכשלה', unknown: 'לא ידוע איך הסתיימה' }
const VERDICT_HE = { verified: 'אומתה', unknown: 'לא אומתה', failed: 'הבדיקה הראתה שלא עבדה', 'stopped-by-owner': 'עצרת אותה' }
export function tasksText(limit = 8) {
  const all = store().tasks.filter((t) => t.title || t.steps.length).slice(-limit).reverse()
  if (!all.length) return 'עוד אין משימות ביומן.'
  const lines = all.map((t) => {
    const v = t.status === 'done' ? verdictOf(t) : ''
    const how = v && VERDICT_HE[v] ? `${STATUS_HE.done}, ${VERDICT_HE[v]}` : STATUS_HE[t.status] || t.status
    const steps = journalSummary(t.id)
    const cost = t.spent?.usd >= 0.01 ? `, $${t.spent.usd.toFixed(2)}` : ''
    const where = t.by === 'pc' ? ' (מחשב)' : ''
    return `• ${t.title || 'בלי כותרת'}${where}: ${how}${cost}${steps ? `\n  ${steps}` : ''}${t.status !== 'done' && t.reason ? `\n  ${t.reason}` : ''}`
  })
  return `המשימות האחרונות:\n${lines.join('\n')}`
}
// The verdict for a chat turn: actions only (a lookup proves nothing either way).
function verdictOf(t) {
  const acts = t.steps.filter((s) => s.action || s.by === 'pc')
  if (!acts.length) return ''
  if (acts.some((s) => s.state === 'failed')) return 'failed'
  return acts.every((s) => s.state === 'verified') ? 'verified' : 'unknown'
}

export const _test = { normalizeStep, reset: () => { for (const t of store().tasks) dropTask(t.id); cache = { tasks: [] } }, reload: () => (cache = null) }
