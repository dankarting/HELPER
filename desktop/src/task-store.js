// What PD keeps about its tasks on this PC, so a task survives a restart of HELPER for Windows (or of Windows) and
// goes on from where it was. It is a store for the one task manager (task-manager.js), not a second one:
//   save(task)          the task as it stands: id, title, goal, generation, steps (journal format + the typed step)
//   load(id)            one task, or null
//   listUnfinished()    tasks that were running when HELPER stopped, oldest first
//   end(id, outcome)    { status: done|stopped|failed|unknown, reason, result, stoppedBy }
//   resumePlan(task)    for each step after a restart: 'keep' (verified), 'recheck' (ran, read the state first),
//                       'ask' (ran and cannot be taken back: never run again without checking; if it cannot be
//                       checked, ask him), 'run' (never started), 'skip' (dropped generation / shadow)
// Kept as one file, tasks.jsonl in the HELPER folder under %APPDATA%: every save appends one line, and the file is
// rewritten compactly (one line per task, last 60) when it grows. A line cut by a crash is skipped on read, so the
// task falls back to its last whole save. Electron 33's Node has no built-in SQLite, and a native module would need
// its own install, so this is a plain file with the same calls; the server side keeps the shared journal in SQLite.
'use strict'
const fs = require('fs')
const path = require('path')

const MAX_TASKS = 60
const COMPACT_AT = 400 // lines
const STATES = ['planned', 'waiting', 'done', 'verified', 'failed', 'unknown', 'dropped']
// Actions that cannot be taken back. A step like this that already ran is never run again by itself.
const IRREVERSIBLE = /(send|reply|forward|post|publish|delete|remove|trash|pay|buy|order|book|purchase|transfer|close.*unsaved|שלח|מחק|שלם|קנ|הזמ)/i

function createStore(dir) {
  const file = path.join(dir, 'tasks.jsonl')
  let tasks = null // id -> task
  let lines = 0

  function read() {
    if (tasks) return tasks
    tasks = new Map()
    let text = ''
    try {
      text = fs.readFileSync(file, 'utf8')
    } catch {}
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      lines++
      try {
        const t = JSON.parse(line)
        if (t && typeof t.id === 'string') tasks.set(t.id, t)
      } catch {} // a line cut by a crash: the save before it stands
    }
    return tasks
  }

  function compact() {
    const all = [...read().values()].sort((a, b) => (a.updated || 0) - (b.updated || 0))
    const keep = all.filter((t) => t.status === 'running').concat(all.filter((t) => t.status !== 'running').slice(-MAX_TASKS))
    keep.sort((a, b) => (a.updated || 0) - (b.updated || 0))
    tasks = new Map(keep.map((t) => [t.id, t]))
    const tmp = `${file}.tmp`
    fs.writeFileSync(tmp, keep.map((t) => JSON.stringify(t)).join('\n') + (keep.length ? '\n' : ''))
    fs.renameSync(tmp, file)
    lines = keep.length
  }

  // A line a crash cut has no newline at its end: the next save starts on a line of its own, or it would be glued
  // to the cut one and both would be lost on the next read.
  function endsClean() {
    try {
      const size = fs.statSync(file).size
      if (!size) return true
      const fd = fs.openSync(file, 'r')
      const b = Buffer.alloc(1)
      fs.readSync(fd, b, 0, 1, size - 1)
      fs.closeSync(fd)
      return b[0] === 0x0a
    } catch {
      return true
    }
  }

  function save(task) {
    if (!task || typeof task.id !== 'string' || !task.id) throw new Error('task.id is needed')
    const t = scrub({ status: 'running', generation: 1, steps: [], ...task, updated: Date.now() })
    read().set(t.id, t)
    fs.mkdirSync(dir, { recursive: true })
    fs.appendFileSync(file, (endsClean() ? '' : '\n') + JSON.stringify(t) + '\n')
    if (++lines > COMPACT_AT) compact()
    return t
  }

  const load = (id) => read().get(id) || null

  const listUnfinished = () => [...read().values()].filter((t) => t.status === 'running').sort((a, b) => (a.started || a.updated || 0) - (b.started || b.updated || 0))

  function end(id, { status = 'done', reason = '', result = '', stoppedBy = '' } = {}) {
    const t = load(id)
    if (!t || t.status !== 'running') return t
    // Once it is over, what was typed is not kept: the steps keep what they did, not the words.
    return save({ ...t, steps: (t.steps || []).map(forgetTyped), status: ['done', 'stopped', 'failed', 'unknown'].includes(status) ? status : 'done', reason: String(reason).slice(0, 200), result: String(result).slice(0, 2000), ...(stoppedBy === 'owner' && { stoppedBy: 'owner' }), ended: Date.now() })
  }

  return { save, load, listUnfinished, end, compact, file }
}

// Never on disk: text typed into a password field (or a step marked sensitive). Its words are replaced, its arguments
// dropped, and the step keeps only that it happened.
const SECRET_FIELD = /pass(word)?|סיסמ|pin|otp|cvv|code/i
function scrub(t) {
  return {
    ...t,
    steps: (t.steps || []).map((st) =>
      st && (st.sensitive || st.fieldKind === 'password' || SECRET_FIELD.test(String(st.field || ''))) ? { ...forgetTyped(st), text: st.text && '[הוקלד טקסט פרטי]', sensitive: true } : st
    ),
  }
}
function forgetTyped(st) {
  if (!st || typeof st !== 'object') return st
  const { typed, args, value, ...rest } = st
  return rest
}

// Where a verified step's effect lives. A window, a process, a sound or what was on the screen is gone after Windows
// restarts, so it is read again; a file stays.
const TRANSIENT = new Set(['window', 'process', 'audio', 'screenshot'])

// What to do with each step of a task found unfinished after a restart. The real state is read again before any
// 'recheck' or 'ask' step is trusted; nothing that sends, deletes or buys runs a second time by itself.
// A revision keeps the steps it did not drop (a verified step from generation 1 is still verified in generation 2),
// so only an explicit "dropped" or a shadow step is skipped, never a step for being older.
function resumePlan(task) {
  return (task?.steps || []).map((s) => {
    const ran = !['planned', 'waiting', 'verified', 'dropped'].includes(s.state)
    // Nothing says what it was, or the executor said it needs his approval: checked, never just run again.
    const risky = s.needs_approval === true || IRREVERSIBLE.test(`${s.tool || ''} ${s.kind || ''} ${s.text || ''}`) || (!s.tool && !s.kind)
    let action
    if (s.shadow || s.state === 'dropped') action = 'skip'
    else if (s.state === 'verified') action = TRANSIENT.has(s.evidenceKind) ? 'recheck' : 'keep'
    else if (s.state === 'planned' || s.state === 'waiting') action = 'run'
    // Even a send that "failed" may have gone out before the error: it is checked, never just run again.
    else if (ran && risky) action = 'ask'
    else if (s.state === 'failed' && s.cause === 'action') action = 'run'
    else action = 'recheck'
    return { id: s.id, action, state: STATES.includes(s.state) ? s.state : 'unknown' }
  })
}

let shared = null
// The store in HELPER's own folder (the same one store.js uses). dir: for tests.
function taskStore(dir) {
  if (dir) return createStore(dir)
  if (!shared) {
    const base = process.env.APPDATA || path.join(require('os').homedir(), '.config')
    shared = createStore(path.join(base, 'helper-desktop'))
  }
  return shared
}

module.exports = { taskStore, createStore, resumePlan, IRREVERSIBLE }
