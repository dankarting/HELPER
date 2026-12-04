// Long goals: Helper keeps working toward a goal of his over days and weeks, not only inside one conversation.
//
// Why (Dec 2026, owner asked to apply Meta's "What is agentic AI" explainer): an agent "works toward a goal over an
// indefinite period", "continues working between your requests", "refines as it goes", "flags when you are drifting
// off track", and stays "under your direction" (he can adjust, pause or cancel at any stage, and approves anything
// sent or purchased). Helper already had a plan for one turn (src/planner.js, kept 24h) and a notebook of loose ends
// (src/proactive.js, two nudges). Neither carries "learn Spanish before the trip" or "save for the summer flight"
// for weeks. This does:
//
//  - long_goal start: the goal in his words, what a good result looks like (success), what must never happen
//    without his review (boundaries), an optional deadline, how often to work on it (cadence) and milestones with
//    dates. Created only when he asked for it or said yes to the offer. At most MAX_ACTIVE active goals.
//  - Work sessions. When a goal's time comes, the scheduler runs Helper on it once, apart from the chat: it advances
//    the next milestone with tools that only read or touch Helper's own state (research, prices, a watch, a
//    reminder, a draft written in the message). Everything that reaches other people, money, his calendar, his
//    devices or his files is refused by a gate (goalRunGate), whatever the model tries; a draft comes to him to
//    approve instead. Every session ends with long_goal progress: what was done, the milestones as they stand now
//    (changed when reality changed: sold out, too easy, too slow), and when to work next.
//  - Drift. A milestone past its date, or a deadline coming with most of it still open, is spelled out in the
//    session's instruction, so the message to him says so plainly and proposes a new pace.
//  - Pacing. Sessions run only outside quiet hours, not while he is mid-conversation, not after he left two of
//    Helper's own messages unanswered (the same rules as follow-ups), and at most GOAL_RUNS_PER_DAY a day across
//    all goals. A session with nothing worth saying sends nothing.
//
// GOALS=off removes the tool and stops sessions; goals already saved stay on disk untouched.
import { config } from './config.js'
import { state, save, newId } from './store.js'
import { obj, str } from './tool-helpers.js'

export const MAX_ACTIVE = 5
export const MAX_MILESTONES = 12
const MAX_LOG = 12
// A goal nobody worked on or talked about for this long is set to paused, never deleted.
export const STALE_AFTER = 45 * 24 * 3600000
export const CADENCES = { daily: 86400000, every2: 2 * 86400000, weekly: 7 * 86400000 }
const MS_STATUS = ['pending', 'doing', 'done', 'skipped', 'blocked']
const MARK = { pending: '○', doing: '▶', done: '✓', skipped: '–', blocked: '✗' }

const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n)
const book = () => (state.goals ??= [])
const day = (now) => new Date(now).toLocaleDateString('en-CA')
const dateText = (iso) => (iso ? new Date(iso).toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric' }) : '')
const whenText = (iso) => new Date(iso).toLocaleString('he-IL', { weekday: 'short', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' })

export const goalsEnabled = () => config.goals?.enabled !== false
export const activeGoals = () => book().filter((g) => g.status === 'active')

function parseWhen(value, label) {
  if (!value) return null
  const at = new Date(value)
  if (isNaN(at)) throw new Error(`${label} לא תקין, נדרש YYYY-MM-DD או YYYY-MM-DDTHH:MM`)
  return at.toISOString()
}

function normalizeMilestones(list, previous = []) {
  if (!Array.isArray(list)) return previous
  return list
    .map((m) => (typeof m === 'string' ? { text: m } : m || {}))
    .map((m) => {
      const text = clip(m.text, 160)
      const was = previous.find((p) => p.text === text)
      let due = was?.due || null
      if (m.due) due = parseWhen(m.due, 'תאריך של אבן דרך')
      return { text, status: MS_STATUS.includes(m.status) ? m.status : was?.status || 'pending', due, ...(m.note ? { note: clip(m.note, 200) } : was?.note ? { note: was.note } : {}) }
    })
    .filter((m) => m.text)
    .slice(0, MAX_MILESTONES)
}

export function findGoal(match) {
  const want = String(match ?? '').trim()
  if (!want) return activeGoals().length === 1 ? activeGoals()[0] : null
  return book().find((g) => String(g.id) === want.replace(/^#/, '')) || book().find((g) => g.status !== 'done' && g.status !== 'dropped' && g.goal.includes(want)) || null
}

export function startGoal({ goal, success, boundaries, deadline, cadence = 'every2', milestones, first_run_when } = {}, now = Date.now()) {
  const text = clip(goal, 200)
  if (!text) throw new Error('חסרה המטרה')
  const existing = activeGoals().find((g) => g.goal === text)
  if (existing) return { goal: existing, fresh: false }
  if (activeGoals().length >= MAX_ACTIVE) throw new Error(`יש כבר ${MAX_ACTIVE} מטרות פעילות. צריך לסיים, להשהות או לבטל אחת קודם.`)
  const g = {
    id: newId(),
    goal: text,
    success: clip(success, 300),
    boundaries: clip(boundaries, 300),
    deadline: parseWhen(deadline, 'דדליין'),
    cadence: CADENCES[cadence] ? cadence : 'every2',
    milestones: normalizeMilestones(milestones),
    log: [],
    status: 'active',
    runs: 0,
    createdAt: now,
    updatedAt: now,
    // The first session comes soon (a few minutes is enough for him to step away), unless he set a time.
    nextRunAt: parseWhen(first_run_when, 'זמן') || new Date(now + 15 * 60000).toISOString(),
  }
  book().push(g)
  save()
  return { goal: g, fresh: true }
}

export function recordProgress(g, { note, milestones, next_run_when, success, boundaries, deadline, cadence } = {}, now = Date.now()) {
  if (Array.isArray(milestones)) g.milestones = normalizeMilestones(milestones, g.milestones)
  if (success) g.success = clip(success, 300)
  if (boundaries) g.boundaries = clip(boundaries, 300)
  if (deadline) g.deadline = parseWhen(deadline, 'דדליין')
  if (CADENCES[cadence]) g.cadence = cadence
  if (clip(note, 10)) g.log = [...(g.log || []), { at: now, text: clip(note, 240) }].slice(-MAX_LOG)
  const next = parseWhen(next_run_when, 'זמן')
  g.nextRunAt = next || g.nextRunAt
  g.updatedAt = now
  save()
  return g
}

// What is behind: milestones past their date, and a deadline close with most of the work still open.
export function driftOf(g, now = Date.now()) {
  const late = (g.milestones || []).filter((m) => m.due && Date.parse(m.due) < now && (m.status === 'pending' || m.status === 'doing' || m.status === 'blocked'))
  const lines = late.map((m) => `"${m.text}" (היה אמור עד ${dateText(m.due)})`)
  if (g.deadline && g.milestones?.length) {
    const total = Date.parse(g.deadline) - g.createdAt
    const used = total > 0 ? (now - g.createdAt) / total : 1
    const done = g.milestones.filter((m) => m.status === 'done' || m.status === 'skipped').length / g.milestones.length
    if (used >= 0.5 && used - done >= 0.3) lines.push(`עבר ${Math.round(Math.min(used, 1) * 100)}% מהזמן עד ${dateText(g.deadline)} ורק ${Math.round(done * 100)}% מאבני הדרך נסגרו`)
  }
  return lines
}

export const milestonesText = (g) =>
  (g.milestones || []).map((m, i) => `${MARK[m.status] || '○'} ${i + 1}. ${m.text}${m.due ? ` (עד ${dateText(m.due)})` : ''}${m.note ? ` - ${m.note}` : ''}`).join('\n')

function goalSummary(g) {
  const next = (g.milestones || []).find((m) => m.status === 'doing' || m.status === 'pending')
  const done = (g.milestones || []).filter((m) => m.status === 'done').length
  const last = g.log?.at(-1)
  return `#${g.id} ${g.goal}${g.status !== 'active' ? ` [${g.status === 'paused' ? 'מושהית' : g.status}]` : ''}${g.milestones?.length ? ` · ${done}/${g.milestones.length}` : ''}${next ? ` · הבא: ${next.text}` : ''}${last ? ` · אחרון: ${last.text}` : ''}${g.status === 'active' && g.nextRunAt ? ` · עבודה הבאה ${whenText(g.nextRunAt)}` : ''}`
}

export const goalTool = {
  name: 'long_goal',
  enabled: goalsEnabled,
  description:
    'מטרות ארוכות של המשתמש (ימים עד חודשים: ללמוד משהו, לחסוך לטיול, להתכונן למבחן, להתאמן, לגנן באביב), שאתה ממשיך לעבוד עליהן ברקע בעצמך לאורך זמן ומדווח לו. start: רק כשהוא ביקש או אמר כן להצעה. עם success (איך נראית תוצאה טובה), boundaries (מה לא לעשות בלי שיראה קודם), deadline, cadence ואבני דרך עם תאריכים. progress: אחרי כל עבודה על מטרה, או כשהוא מספר על התקדמות או מבקש לשנות משהו (אבני דרך מעודכנות, מתי לעבוד שוב). pause / resume / drop / done: לפי מה שהוא אומר. list: מה פעיל. לא למשימה של יום אחד (בשביל זה update_plan או open_loop).',
  parameters: obj(
    {
      action: { type: 'string', enum: ['start', 'progress', 'pause', 'resume', 'drop', 'done', 'list'] },
      id: str('מזהה המטרה, או מילה ממנה (לא צריך ב-start)'),
      goal: str('start: המטרה במשפט אחד, כמו שהוא היה אומר אותה'),
      success: str('איך נראית תוצאה טובה, בפועל (למשל "מנהל שיחה של 5 דקות בספרדית עד הטיסה")'),
      boundaries: str('מה לא לעשות בלי שיראה קודם, ומגבלות (תקציב, אתרים, שעות). שליחה, קנייה והזמנה תמיד עוברות דרכו בכל מקרה'),
      deadline: str('עד מתי, YYYY-MM-DD, אם יש'),
      cadence: { type: 'string', enum: Object.keys(CADENCES), description: 'כל כמה זמן לעבוד על זה ברקע: daily, every2 (כל יומיים), weekly' },
      milestones: {
        type: 'array',
        description: 'start/progress: אבני הדרך, כל הרשימה בכל פעם (2-12), כל אחת עם status ותאריך יעד אם יש',
        items: {
          type: 'object',
          properties: { text: { type: 'string' }, status: { type: 'string', enum: MS_STATUS }, due: { type: 'string', description: 'YYYY-MM-DD' }, note: { type: 'string' } },
          required: ['text'],
        },
      },
      note: str('progress: מה נעשה עכשיו או מה השתנה, במשפט קצר'),
      next_run_when: str('מתי לעבוד על זה שוב, זמן מקומי YYYY-MM-DDTHH:MM (ריק = לפי ה-cadence)'),
    },
    ['action']
  ),
  run(args, ctx) {
    const { action } = args
    try {
      if (action === 'list') {
        const list = book().filter((g) => g.status === 'active' || g.status === 'paused')
        return list.length ? list.map(goalSummary).join('\n') : 'אין מטרות ארוכות פעילות'
      }
      if (action === 'start') {
        if (ctx?.goalRun) return 'בעבודה על מטרה לא פותחים מטרה חדשה. אם צריך, הצע לו בהודעה.'
        const { goal, fresh } = startGoal(args)
        return `${fresh ? 'המטרה נפתחה' : 'המטרה כבר קיימת'} (#${goal.id}). אעבוד עליה ${goal.cadence === 'daily' ? 'כל יום' : goal.cadence === 'weekly' ? 'פעם בשבוע' : 'כל יומיים'}, הפעם הראשונה ב${whenText(goal.nextRunAt)}. אמור לו בשורה אחת שהתחלת, מתי יקבל עדכון ראשון, ושאפשר להשהות או לשנות בכל רגע.`
      }
      const g = findGoal(args.id)
      if (!g) return activeGoals().length ? `לא ברור איזו מטרה. הפעילות:\n${activeGoals().map(goalSummary).join('\n')}` : 'אין מטרה כזאת'
      if (action === 'progress') {
        if (ctx?.goalRun && ctx.goalRun !== g.id) return `בעבודה הזאת מעדכנים רק את מטרה #${ctx.goalRun}`
        recordProgress(g, args)
        if (ctx?.goalRun) ctx.goalProgressed = true
        const open = g.milestones.filter((m) => m.status !== 'done' && m.status !== 'skipped')
        return `עודכן (#${g.id}). ${g.milestones.length ? `${g.milestones.length - open.length}/${g.milestones.length} אבני דרך סגורות.` : ''} עבודה הבאה: ${whenText(g.nextRunAt)}.${g.milestones.length && !open.length ? ' כל אבני הדרך סגורות: בדוק מול success, ואם הושג, הצע לו לסמן done.' : ''}`
      }
      if (ctx?.goalRun) return 'בעבודה עצמאית לא משנים את מצב המטרה. אם נראה שצריך, הצע לו.'
      const status = { pause: 'paused', resume: 'active', drop: 'dropped', done: 'done' }[action]
      if (!status) return 'פעולה לא מוכרת'
      if (status === 'active' && g.status !== 'active' && activeGoals().length >= MAX_ACTIVE) return `יש כבר ${MAX_ACTIVE} מטרות פעילות`
      g.status = status
      g.updatedAt = Date.now()
      if (status === 'active') g.nextRunAt = new Date(Date.now() + 15 * 60000).toISOString()
      save()
      return { paused: `המטרה "${g.goal}" הושהתה. לא אעבוד עליה עד שיגיד להמשיך.`, active: `ממשיכים עם "${g.goal}".`, dropped: `המטרה "${g.goal}" בוטלה.`, done: `המטרה "${g.goal}" סומנה כהושגה.` }[status]
    } catch (e) {
      return e.message
    }
  },
}

// ── prompt ───────────────────────────────────────────────────────────────────
// The standing rules, in the prompt on every turn: how a request becomes an agent's job (Meta's four steps:
// interpret the goal, break it into steps, act, refine), and when a goal is a long one.
export function goalRules(english) {
  const long = goalsEnabled()
  return english
    ? `Working like an agent: (1) Interpret the goal: if one detail that changes the result is missing (date, budget, size, who), ask ONE short question with your best guess; otherwise go. (2) Refine as you go: when a step fails (sold out, site down, no result), try one or two other ways (another store, source or date) before you call it blocked, and say what you changed. (3) Check-in points: anything that reaches other people, money, bookings or his calendar is prepared and shown for his OK, never presented as done.${long ? ' (4) A goal that takes weeks (learn, save for, get ready for, train for, grow) → offer in one line to keep working on it in the background with updates; on yes, long_goal start with success, boundaries, deadline and dated milestones. When he talks about one of his long goals (progress, too easy, too hard, change, stop), update it with long_goal.' : ''}`
    : `עבודה כמו סוכן: (1) הבנת המטרה: אם חסר פרט אחד שמשנה את התוצאה (תאריך, תקציב, מידה, למי), שאלה אחת קצרה עם הניחוש הכי טוב שלך; אחרת יוצאים לדרך. (2) תיקון תוך כדי: כששלב נכשל (אזל מהמלאי, אתר לא עובד, אין תוצאה), נסה עוד דרך אחת או שתיים (חנות, מקור או תאריך אחרים) לפני שאתה קובע שזה תקוע, ותגיד מה שינית. (3) נקודות עצירה: כל מה שמגיע לאנשים אחרים, כסף, הזמנות או היומן שלו מוכן ומוצג לאישור שלו, אף פעם לא מוצג כבוצע.${long ? ' (4) מטרה של שבועות (ללמוד, לחסוך ל, להתכונן ל, להתאמן ל, לגדל) → הצע בשורה אחת להמשיך לעבוד עליה ברקע עם עדכונים; אם הוא אומר כן, long_goal start עם success, boundaries, deadline ואבני דרך עם תאריכים. כשהוא מדבר על אחת המטרות הארוכות שלו (התקדם, קל מדי, קשה מדי, לשנות, לעצור), עדכן אותה עם long_goal.' : ''}`
}

// His long goals, for the prompt, so "how is my Spanish going" is answered from the record and a change he asks
// for lands on the right goal.
export function goalsBlock(english, now = Date.now()) {
  if (!goalsEnabled()) return ''
  const list = book().filter((g) => g.status === 'active' || g.status === 'paused')
  if (!list.length) return ''
  const lines = list.slice(0, MAX_ACTIVE).map((g) => {
    const late = g.status === 'active' ? driftOf(g, now) : []
    return `- ${goalSummary(g)}${late.length ? ` · ${english ? 'behind' : 'מאחור'}: ${late.join('; ')}` : ''}`
  })
  return `${english ? 'His long goals (you work on them in the background; update with long_goal when he talks about one):' : 'המטרות הארוכות שלו (אתה עובד עליהן ברקע; עדכן עם long_goal כשהוא מדבר על אחת):'}\n${lines.join('\n')}`
}

// ── work sessions ────────────────────────────────────────────────────────────
// Tools a session may use on its own: they read, or write only Helper's own state (a reminder to him, a scheduled
// check, a page watch, its notebook). Everything else is refused by goalRunGate.
export const GOAL_RUN_TOOLS = new Set([
  'long_goal', 'update_plan', 'open_loop', 'tool_search', 'memory_search', 'skill_search',
  'web_search', 'fetch_page', 'get_news', 'get_weather', 'get_jewish_calendar', 'get_currency_rate', 'israel_transit', 'track_package',
  'add_reminder', 'list_reminders', 'schedule_task', 'list_tasks', 'add_watcher', 'list_watchers',
  'compare_prices', 'find_flights', 'find_stays', 'youtube_search',
  'check_mail', 'gmail_search', 'gmail_read', 'gmail_thread', 'get_calendar', 'calendar_find', 'calendar_freebusy', 'week_ahead',
  'tasks_list', 'classroom_assignments', 'drive_search', 'drive_read', 'get_timetable',
])

export const goalRunGate = (name) =>
  GOAL_RUN_TOOLS.has(name) ? '' : `"${name}" לא זמין בעבודה עצמאית על מטרה: זה משנה משהו מחוץ ל-Helper. הכן את זה כטיוטה בהודעה אליו והצע לבצע כשהוא מאשר.`

const nextRunAfter = (g, now) => new Date(now + (CADENCES[g.cadence] || CADENCES.every2)).toISOString()

// A goal untouched for STALE_AFTER is paused, so a forgotten goal does not keep running for months.
export function pauseStale(now = Date.now()) {
  for (const g of activeGoals()) if (now - (g.updatedAt || g.createdAt) > STALE_AFTER) Object.assign(g, { status: 'paused', updatedAt: now })
}

// How many sessions may still run today. GOAL_RUNS_PER_DAY=0 turns sessions off; the tool stays.
export function runSlot(now = Date.now()) {
  const max = config.goals?.runsPerDay ?? 3
  const p = (state.goalRuns ??= { day: '', count: 0 })
  if (p.day !== day(now)) Object.assign(p, { day: day(now), count: 0 })
  return p.count < max
}

// The goal to work on now, booked before it runs (next time set, count taken) so a crash cannot make it loop.
// The caller checks quiet hours and mayReachOut.
export function takeDueGoal(now = Date.now()) {
  if (!goalsEnabled() || !runSlot(now)) return null
  pauseStale(now)
  const g = activeGoals()
    .filter((x) => x.nextRunAt && Date.parse(x.nextRunAt) <= now)
    .sort((a, b) => Date.parse(a.nextRunAt) - Date.parse(b.nextRunAt))[0]
  if (!g) return null
  g.runs = (g.runs || 0) + 1
  g.lastRunAt = now
  g.nextRunAt = nextRunAfter(g, now)
  state.goalRuns.count++
  save()
  return g
}

export function goalWorkPrompt(g, now = Date.now()) {
  const drift = driftOf(g, now)
  const log = (g.log || []).slice(-4).map((l) => `- ${new Date(l.at).toLocaleDateString('he-IL')}: ${l.text}`).join('\n')
  return `[עבודה על מטרה ארוכה שלו - יוזמה שלך, המשתמש לא כתב עכשיו. עבודה מספר ${g.runs}.]
המטרה (#${g.id}): ${g.goal}
${g.success ? `תוצאה טובה: ${g.success}\n` : ''}${g.boundaries ? `גבולות שהוא קבע: ${g.boundaries}\n` : ''}${g.deadline ? `עד: ${dateText(g.deadline)}\n` : ''}${g.milestones?.length ? `אבני דרך:\n${milestonesText(g)}\n` : 'אין עדיין אבני דרך: קבע 3-8 עם תאריכים.\n'}${log ? `מה היה עד עכשיו:\n${log}\n` : ''}${drift.length ? `מאחור: ${drift.join('; ')}. אמור לו את זה בפשטות, בלי להאשים, והצע קצב או תוכנית מעודכנים.\n` : ''}
מה לעשות עכשיו:
1. קדם את אבן הדרך הפתוחה הבאה בצעד או שניים קונקרטיים עם הכלים: מחקר, מחירים, השוואה, מעקב אחרי דף, תזכורת לו, תוכנית ליום, או טיוטה. נתונים אמיתיים, לא ניחוש. אם הכיוון לא עובד (אזל, יקר מדי, קל או קשה מדי לפי מה שהוא סיפר), שנה את התוכנית.
2. אתה לא שולח, קונה, מזמין, מוחק או משנה את היומן שלו בעבודה הזאת; כלים כאלה חסומים. מה שצריך את זה, הכן כטיוטה בהודעה אליו ושאל אם לבצע. שמור על הגבולות שהוא קבע.
3. תמיד סיים ב-long_goal progress עם id ${g.id}: note קצר על מה שעשית, אבני הדרך המעודכנות, ו-next_run_when אם צריך זמן אחר מהקבוע.
4. ההודעה אליו: רק אם יש משהו ששווה לו (תוצאה, החלטה שצריך ממנו, טיוטה לאישור, שאתם מאחור, או שהמטרה הושגה). קצרה, עם הדבר הבא אחד. אם אין: החזר בדיוק SKIP.`
}
