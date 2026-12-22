// Long missions (long_goal): work Helper keeps at on its own, round after round, until it is really done. A
// background task stops after 20 minutes and a restart loses it; a mission keeps its plan, the steps done and the
// notes in state, so it goes on for hours and picks up where it was after a restart.
//
// How it runs: every round is one agent run with Helper's tools (up to ROUND_MINUTES), given the goal, the plan,
// what is done and the notes so far. The round ends with a small JSON block: the plan with what is done, notes to
// keep, and whether it is finished or needs one answer from him. The scheduler starts the next round a minute later.
// One round runs at a time, across all missions.
//
// Safety, the same as everywhere: an action that needs his approval (sending, paying, deleting, booking, the
// computer) asks him through the usual approval. In quiet hours the question is not sent: the round is told no, the
// action is kept as waiting, and the first round after quiet hours does it with his approval. A mission cannot start
// more missions, teams or background tasks. The final answer and any question go through notify, so quiet hours
// apply. Limits: MISSION_MAX_ROUNDS (default 10) and MISSION_MAX_HOURS (default 8); at the limit the last round writes
// the answer from what was found. MISSIONS=off turns it all off.
import { state, save, newId } from './store.js'
import { config } from './config.js'
import { inQuietHours } from './outbox.js'
import { missionMaxUsd } from './task-budget.js'
import { progressNote } from './task-journal.js'

// The steps the journal kept for this mission's task, so a round cut by a restart or a model outage is not redone.
const journalProgress = (m) => progressNote(`mission-${m.id}`)

export const missionsOn = () => config.missions
const MAX_ACTIVE = 3
export const ROUND_MINUTES = 15
const GAP_MS = 60_000
const NOTES_MAX = 6000
const MAX_FAILS = 3
const KEEP_DONE = 10

// What a mission round may not call: more long work of its own, or things that talk to him outside the answer.
const DENY = /^(long_goal|team_up|start_background_task|claude_code|learn_how|build_tool|instinct_chat|ask_instinct|schedule_task|voice_mode|react)$/
export const missionGate = (name) => (DENY.test(name) ? `${name} לא זמין בתוך משימה ארוכה. אם צריך את זה, כתוב את זה ב-notes.` : '')

// Set by index.js: how a round asks him for approval, and how a finished mission joins the conversation.
const hooks = { confirm: async () => false, noteDone: () => {} }
export const setMissionHooks = (h) => Object.assign(hooks, h)

// Seam for the self-test: the round's agent run.
let work = async (prompt, ctx) => (await import('./agent.js')).runAgent(prompt, ctx)
let current = null // { id, ac } of the round running now

const store = () => (state.missions ??= [])
const active = () => store().filter((m) => ['running', 'asking'].includes(m.status))
// Open missions, for /status.
export const openMissions = () => (missionsOn() ? active() : [])
export const findMission = (id) => store().find((m) => String(m.id) === String(id).replace(/^#/, ''))

export function startMission({ title = '', goal = '', details = '', done_when = '' } = {}, now = Date.now()) {
  const g = String(goal).trim()
  if (!g) return { error: 'חסרה מטרה.' }
  if (active().length >= MAX_ACTIVE) return { error: `כבר יש ${MAX_ACTIVE} משימות ארוכות פתוחות. אפשר לעצור אחת (long_goal stop) או לחכות שתסתיים.` }
  const m = {
    id: newId(),
    title: String(title || g).trim().slice(0, 50),
    goal: g.slice(0, 1500),
    details: String(details || '').slice(0, 2000),
    doneWhen: String(done_when || '').slice(0, 300),
    plan: [],
    notes: '',
    answers: [],
    deferred: [],
    status: 'running',
    round: 0,
    fails: 0,
    startedAt: now,
    updatedAt: now,
    nextAt: now,
  }
  store().push(m)
  // Finished ones beyond the last few are dropped; the answer itself went to him.
  const done = store().filter((x) => !['running', 'asking'].includes(x.status))
  if (done.length > KEEP_DONE) state.missions = store().filter((x) => !done.slice(0, done.length - KEEP_DONE).includes(x))
  save()
  return { mission: m }
}

export function stopMission(id) {
  const m = findMission(id)
  if (!m || !['running', 'asking'].includes(m.status)) return null
  m.status = 'stopped'
  m.updatedAt = Date.now()
  if (current?.id === m.id) current.ac?.abort(new Error('stopped'))
  save()
  return m
}

export function answerMission(id, answer) {
  const m = findMission(id)
  if (!m || m.status !== 'asking') return null
  m.answers = [...m.answers, { q: m.question || '', a: String(answer || '').slice(0, 1000) }].slice(-10)
  m.question = ''
  m.status = 'running'
  m.nextAt = Date.now()
  save()
  return m
}

const stepsDone = (m) => m.plan.filter((s) => s.done).length
const minutes = (ms) => Math.max(1, Math.round(ms / 60000))

export function missionLine(m, now = Date.now()) {
  const steps = m.plan.length ? `, ${stepsDone(m)}/${m.plan.length} שלבים` : ''
  const at = { running: current?.id === m.id ? `עובד עכשיו${m.step ? ` (${m.step})` : ''}` : 'ממשיך עוד רגע', asking: `מחכה לתשובה שלך: ${m.question}`, done: 'הסתיים', stopped: 'נעצר', failed: 'נתקע ונעצר' }[m.status]
  return `#${m.id} ${m.title}: ${at}. סבב ${m.round}${steps}, ${minutes(now - m.startedAt)} דק' מההתחלה.`
}

// For the system prompt: open missions, so "איפה זה עומד" and his answer to a mission's question land on it.
export function missionsBlock(english = false) {
  if (!missionsOn()) return ''
  const open = active()
  if (!open.length) return ''
  const head = english
    ? 'Long missions running (long_goal). His reply to a mission question → long_goal answer with its id:'
    : 'משימות ארוכות פתוחות (long_goal). תשובה שלו לשאלה של משימה → long_goal answer עם המזהה שלה:'
  return `${head}\n${open.map((m) => `- ${missionLine(m)}`).join('\n')}`
}

const ROUND_PROMPT = (m, { last, awake }) => `[זו משימה ארוכה שהמשתמש נתן לך. אתה עובד עליה לבד בסבבים, והוא לא רואה את הסבבים, רק את התשובה בסוף. אל תשאל אותו כלום בטקסט: שאלה אמיתית שבלעדיה אי אפשר להמשיך כותבים ב-"blocked".]
המטרה: ${m.goal}
${m.details ? `מה ידוע: ${m.details}\n` : ''}${m.doneWhen ? `גמור כש: ${m.doneWhen}\n` : ''}סבב ${m.round + 1}${last ? ' (הסבב האחרון: כתוב עכשיו את התשובה הסופית ממה שנמצא, וסמן finished)' : ''}.
${m.plan.length ? `התוכנית:\n${m.plan.map((s, i) => `${i + 1}. [${s.done ? 'בוצע' : 'פתוח'}] ${s.step}`).join('\n')}\n` : 'עוד אין תוכנית: התחל בלפרק את המטרה ל-3 עד 10 שלבים קטנים שאפשר לבדוק, ואז עבוד על הראשונים.\n'}${m.notes ? `\nמה שכבר נמצא בסבבים הקודמים (אל תעשה את זה שוב):\n${m.notes}\n` : ''}${journalProgress(m) ? `\nמה שהיומן של המשימה רשם מהסבבים הקודמים, גם מסבב שנקטע (src/task-journal.js):\n${journalProgress(m)}\n` : ''}${m.answers.length ? `\nתשובות שלו:\n${m.answers.map((x) => `- ${x.q} → ${x.a}`).join('\n')}\n` : ''}${m.deferred.length ? `\nפעולות שחיכו לאישור שלו כי היו שעות שקט: ${m.deferred.join('; ')}. ${awake ? 'עכשיו הוא ער: בצע אותן, והאישור יתבקש ממנו כרגיל.' : 'עדיין שעות שקט: אל תנסה אותן שוב, המשך בשאר.'}\n` : ''}
עכשיו: עבוד עם הכלים שלך על השלבים הפתוחים הבאים, כמה שאפשר בסבב הזה. מספרים, תאריכים, שמות וקישורים רק מהכלים, לא מהזיכרון. כל פעולה שדורשת אישור מבקשת אותו כרגיל; אם לא אושרה, אל תנסה שוב באותו סבב.
בסוף התשובה כתוב בלוק JSON אחד בלבד, בתוך \`\`\`json:
{"plan":[{"step":"שלב בעברית","done":true}], "notes":"מה מצאת או עשית בסבב הזה שצריך לזכור: עובדות, מספרים, קישורים, מה נכשל", "finished":false, "result":"", "blocked":""}
- plan: כל התוכנית, עם done מעודכן. אפשר לשנות או להוסיף שלבים.
- finished: true רק כשהמטרה באמת הושגה והמקור מוכיח את זה. אז result היא ההודעה הסופית אליו בעברית, קצרה ומסודרת לוואטסאפ: התוצאה, הפרטים החשובים, מה לא נבדק, ועד 3 צעדים הבאים שאפשר לעשות באישורו.
- blocked: רק אם אי אפשר להמשיך בלי תשובה ממנו: שאלה אחת קצרה. אחרת ריק.`

// The JSON block at the end of a round's reply. Anything unreadable gives null.
export function parseRound(text) {
  const s = String(text || '')
  const fenced = [...s.matchAll(/```json\s*([\s\S]*?)```/g)].pop()?.[1]
  const raw = fenced || s.slice(s.lastIndexOf('{"plan"'))
  try {
    const j = JSON.parse(raw.trim())
    if (!j || typeof j !== 'object') return null
    return {
      plan: Array.isArray(j.plan) ? j.plan.filter((p) => p && String(p.step || '').trim()).slice(0, 12).map((p) => ({ step: String(p.step).trim().slice(0, 200), done: p.done === true })) : null,
      notes: String(j.notes || '').trim().slice(0, 2500),
      finished: j.finished === true,
      result: String(j.result || '').trim(),
      blocked: String(j.blocked || '').trim().slice(0, 300),
    }
  } catch {
    return null
  }
}

const withoutJson = (text) => String(text || '').replace(/```json[\s\S]*?```/g, '').trim()

function finish(m, text, notify, now) {
  m.status = 'done'
  m.result = text
  m.updatedAt = now
  save()
  const msg = `🎯 *${m.title}*: סיימתי.\n\n${text}`
  try {
    hooks.noteDone(m.title, msg)
  } catch {}
  return notify(msg, false, `mission:${m.id}:done`)
}

// One round of a mission. Not awaited by the scheduler; one at a time (current).
export async function runRound(m, notify, now = () => Date.now()) {
  const ac = new AbortController()
  current = { id: m.id, ac }
  const timer = setTimeout(() => ac.abort(new Error('timeout')), ROUND_MINUTES * 60000)
  timer.unref?.()
  // Money is a limit too (MISSION_MAX_USD, src/task-budget.js): all rounds together, counted from their model calls.
  const broke = (m.spentUsd || 0) >= missionMaxUsd()
  const last = broke || m.round + 1 >= config.missionMaxRounds || now() - m.startedAt >= config.missionMaxHours * 3600e3
  const awake = !inQuietHours()
  const night = []
  const ctx = {
    source: 'job',
    // All rounds of a mission are one task in the journal (src/task-journal.js).
    taskId: `mission-${m.id}`,
    patient: true,
    signal: ac.signal,
    gate: missionGate,
    denied: [],
    sendMedia: async () => {},
    say: async () => {},
    setStep: (s) => (m.step = String(s || '').slice(0, 80)),
    confirm: async (q, media) => {
      if (inQuietHours()) {
        night.push(String(q).replace(/\s+/g, ' ').slice(0, 160))
        return false
      }
      return hooks.confirm(`(🎯 ${m.title}) ${q}`, media)
    },
  }
  let text = ''
  const charge = () => (m.spentUsd = Math.round(((m.spentUsd || 0) + (ctx.budget?.spent?.usd || 0)) * 10000) / 10000)
  try {
    text = await work(ROUND_PROMPT(m, { last, awake }), ctx)
    charge()
  } catch (e) {
    charge()
    clearTimeout(timer)
    current = null
    m.step = ''
    if (m.status !== 'running') return // stopped while it ran
    // Every model is out of quota or credit: not this mission's failure. It waits until they come back and goes on
    // from where it was, with nothing lost (src/llm.js exhausted).
    if (e?.exhausted) {
      m.nextAt = Math.max(now() + GAP_MS, Number(e.resumeAt) || 0)
      m.notes = clip(`${m.notes}\nסבב ${m.round + 1}: המודלים לא זמינים (מכסה), ממשיך כשיחזרו`)
      return save()
    }
    m.fails = (m.fails || 0) + 1
    m.notes = clip(`${m.notes}\nסבב ${m.round + 1}: ${ac.signal.reason?.message === 'timeout' ? `עבר ${ROUND_MINUTES} דק', ממשיך בסבב הבא` : `נכשל (${String(e.message).slice(0, 120)})`}`)
    m.round++
    m.nextAt = now() + GAP_MS * m.fails
    if (m.fails >= MAX_FAILS) {
      m.status = 'failed'
      save()
      return notify(`🎯 *${m.title}*: נתקעתי ${MAX_FAILS} פעמים ברצף ועצרתי.${m.notes ? `\nמה שהספקתי:\n${m.notes.slice(-1200)}` : ''}`, false, `mission:${m.id}:failed`)
    }
    return save()
  }
  clearTimeout(timer)
  current = null
  m.step = ''
  if (m.status !== 'running') return
  m.fails = 0
  m.round++
  m.updatedAt = now()
  const r = parseRound(text)
  if (r?.plan?.length) m.plan = r.plan
  const notes = r ? r.notes : withoutJson(text).slice(0, 1500)
  if (notes) m.notes = clip(`${m.notes}\nסבב ${m.round}: ${notes}`)
  // Actions he was not asked about at night wait for the first round after quiet hours.
  if (night.length) m.deferred = [...new Set([...m.deferred, ...night])].slice(-6)
  else if (awake) m.deferred = []
  if (r?.finished && r.result) return finish(m, r.result, notify, now())
  if (r?.blocked && !last) {
    m.status = 'asking'
    m.question = r.blocked
    save()
    return notify(`🎯 *${m.title}*: ${r.blocked}`, false, `mission:${m.id}:ask:${m.round}`)
  }
  if (last) return finish(m, r?.result || withoutJson(text) || `הגעתי למגבלה (${broke ? `עלות של כ-$${(m.spentUsd || 0).toFixed(2)}, הגבול $${missionMaxUsd()}` : `${config.missionMaxRounds} סבבים או ${config.missionMaxHours} שעות`}). מה שנמצא:\n${m.notes.slice(-1500)}`, notify, now())
  m.nextAt = now() + GAP_MS
  save()
}

const clip = (s) => (s.length > NOTES_MAX ? `…${s.slice(-NOTES_MAX)}` : s).trim()

// Scheduler job: starts the next round of a mission that is due, and returns without waiting for it.
export function missionTick(notify, now = Date.now()) {
  if (!missionsOn() || current) return
  const m = store().find((x) => x.status === 'running' && (x.nextAt || 0) <= now)
  if (!m) return
  runRound(m, notify).catch((e) => {
    current = null
    console.log(`[missions] ${e.message}`)
  })
}

export const missionTool = {
  name: 'long_goal',
  enabled: missionsOn,
  description:
    'משימה ארוכה שאתה עובד עליה לבד, סבב אחרי סבב, עד שהיא גמורה באמת (גם שעות, וממשיכה אחרי הפעלה מחדש): מחקר גדול, תהליך של הרבה שלבים, לנסות עד שזה עובד, לבנות משהו בהדרגה. start עם המטרה המלאה ומה שידוע מהשיחה; אמור לו בשורה אחת שאתה על זה ושתעדכן כשתסיים. status: איפה כל משימה עומדת. answer: התשובה שלו לשאלה של משימה (id). stop: לעצור (id). לשאלה שעונים עליה עכשיו, או למטרה עם כמה חלקים שאפשר לחקור במקביל פעם אחת (team_up): לא.',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['start', 'status', 'answer', 'stop'] },
      title: { type: 'string', description: 'start: 2-4 מילים' },
      goal: { type: 'string', description: 'start: המטרה כמו שהוא אמר, שלמה' },
      details: { type: 'string', description: 'start: כל מה שידוע מהשיחה (המשימה לא רואה את השיחה)' },
      done_when: { type: 'string', description: 'start: איך יודעים שזה גמור' },
      id: { type: 'string', description: 'answer/stop: מזהה המשימה' },
      answer: { type: 'string', description: 'answer: מה שהוא ענה' },
    },
    required: ['action'],
  },
  run(args = {}) {
    const action = args.action || 'status'
    if (action === 'start') {
      const { mission: m, error } = startMission(args)
      if (error) return error
      return `משימה #${m.id} "${m.title}" התחילה ותעבוד לבד בסבבים (עד ${config.missionMaxRounds} סבבים או ${config.missionMaxHours} שעות). אמור לו בשורה אחת שאתה על זה ושהתוצאה תגיע כאן כשתסתיים; הוא יכול לשאול איפה זה עומד.`
    }
    if (action === 'answer') {
      const m = answerMission(args.id, args.answer)
      return m ? `התשובה עברה למשימה "${m.title}", והיא ממשיכה.` : 'אין משימה כזאת שמחכה לתשובה.'
    }
    if (action === 'stop') {
      const m = stopMission(args.id)
      return m ? `המשימה "${m.title}" נעצרה.` : 'אין משימה פתוחה כזאת.'
    }
    const list = store().slice(-6)
    return list.length ? list.map((m) => missionLine(m)).join('\n') : 'אין משימות ארוכות.'
  },
}

export const _test = { setWork: (fn) => (work = fn), reset: () => (current = null), ROUND_PROMPT, current: () => current }
