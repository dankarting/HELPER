// Helper's own team of agents. "אני רוצה טיול לטוקיו": Helper works out by itself what the goal needs, makes a small
// team for it (each agent with a name, a role, a goal, its tasks and what it must hand back), runs them at the same
// time with Helper's own tools, memory and lessons, then reads every report, checks them against each other and
// sends him one answer. He never has to ask for a team or describe one.
//
// Order of work: plan (one model call) -> the roster goes to him in one message -> agents run in waves (an agent
// that needs another's result waits for it; the rest run together) -> one model call puts it all together.
//
// Safety: an agent only looks things up and plans. Anything that needs his approval (paying, booking, sending,
// changing his calendar, the computer) is refused to it by a gate; the final answer offers those as next steps,
// and Helper does them only after his yes, as always. Agents do not send him messages, save memories or start
// more teams. CREW=off turns all of this off.
import { openTask, writeStep, endTask, addSpent, newTaskId } from './task-journal.js'
import { createBudget, budgetScope } from './task-budget.js'
import { llm, chatModel, LONG_PATIENCE } from './llm.js'
import { crewOn, crewMaxAgents, crewParallel } from './crew-config.js'

// Tools an agent may not use even when they need no approval: they talk to him, change what Helper keeps, or
// start more work in the background.
const AGENT_DENY = /^(team_up|start_background_task|claude_code|learn_how|build_tool|send_|bird_|react$|voice_mode|remember|forget|add_|cancel_|schedule_|open_loop|long_goal|instinct_chat|ask_instinct|maus|skill_confirm|tool_install|gmail_(send|reply|draft|label)|github_(create|comment)|use_computer|run_command|pc_|tv_|phone_|google_home_)/

// agent.js and tools.js import this file (tools.js lists team_up), so they are loaded when first needed, not at
// import time.
let dep = null
export async function loadDeps() {
  if (!dep) {
    const [agent, tools] = await Promise.all([import('./agent.js'), import('./tools.js')])
    dep = { runAgent: agent.runAgent, needsApproval: agent.needsApproval, allTools: tools.allTools }
  }
  return dep
}

export function agentGate(name) {
  if (!dep) return 'הצוות עוד לא מוכן'
  const { allTools, needsApproval } = dep
  const tool = allTools().find((t) => t.name === name)
  if (AGENT_DENY.test(name)) return `${name} לא זמין לסוכן בצוות. אם צריך את זה, כתוב בדוח שלך מה צריך לעשות, ו-Helper יציע את זה למשתמש.`
  if (tool && needsApproval(tool)) return `${name} דורש אישור של המשתמש, וסוכן בצוות לא מבקש אישורים. כתוב בדוח מה צריך לעשות.`
  return ''
}

// Seams for the self-test.
let think = (messages, signal) => llm(messages, [], chatModel(), LONG_PATIENCE, {}, signal)
let work = async (prompt, ctx) => (await loadDeps()).runAgent(prompt, ctx)

const PLAN_PROMPT = (max) => `You are Helper, a personal assistant. The user gave you a goal. Before anyone works on it, design the small team of agents that will get it done, the way a smart chief of staff would.

Think first: what does he really want, what would a great result look like, what parts does it break into, which parts depend on others. Do not ask him anything: where a detail is missing, pick the most sensible assumption for him (use what you know about him) and write it down.

Make 2 to ${max} agents. Each one owns one clear part that can be researched or planned on its own with web search, maps, flights, hotels, calendar reading and similar lookups. No two agents do the same work. An agent that needs another agent's result lists that agent in "after" (use it only when really needed, everything else runs at the same time). No agent books, pays, sends messages or changes anything: they find, compare, plan and recommend.

Reply with JSON only, no other text:
{
  "title": "2-4 Hebrew words naming the goal",
  "understood": "one Hebrew sentence: what he wants and what a great result is",
  "assumptions": ["Hebrew, each assumption you made"],
  "done_when": "Hebrew: how we know the answer is complete",
  "agents": [
    { "name": "short Hebrew name", "emoji": "one emoji", "role": "Hebrew: who this agent is", "goal": "Hebrew: its one goal", "tasks": ["Hebrew: concrete steps"], "deliver": "Hebrew: exactly what it hands back", "after": ["names of agents it needs first"] }
  ]
}`

const AGENT_PROMPT = (plan, agent, inputs) => `[אתה סוכן בצוות ש-Helper הקים בשביל המשתמש. המשתמש לא רואה אותך ולא את השלבים, רק את התשובה המאוחדת שתצא מהצוות.]
המטרה של כל הצוות: ${plan.understood}
הנחות שהצוות עובד לפיהן: ${plan.assumptions.length ? plan.assumptions.join('; ') : 'אין'}

אתה: ${agent.emoji} ${agent.name}, ${agent.role}
המטרה שלך: ${agent.goal}
המשימות שלך:
${agent.tasks.map((t, i) => `${i + 1}. ${t}`).join('\n')}
מה להחזיר: ${agent.deliver}
${inputs ? `\nמה סוכנים אחרים בצוות כבר מצאו (השתמש בזה, אל תעשה את זה שוב):\n${inputs}\n` : ''}
עבוד עם הכלים שלך עד שהחלק שלך גמור באמת: מחירים, תאריכים, שעות, שמות וקישורים אמיתיים מהכלים, לא מהזיכרון. אל תזמין, אל תשלם ואל תשלח כלום: מה שצריך לעשות כתוב כהמלצה.
בסוף כתוב דוח קצר ומסודר בעברית: מה מצאת (עם מספרים וקישורים), ההמלצה שלך ולמה, ומה לא הצלחת לבדוק.`

const MERGE_PROMPT = `You are Helper. A team of your agents worked on the user's goal. Read every report and write him ONE WhatsApp answer in Hebrew.
- Check the reports against each other (dates, prices, places, times). Fix a clash if the data shows the right answer, otherwise say it plainly.
- Lead with the result, not the process: the recommended plan in a few lines, then short sections with the important details (numbers, times, links) from the reports. Do not invent anything that is not in the reports.
- One short line with the assumptions you made, so he can change them.
- One line on what was not checked or failed, if anything.
- End with up to 3 concrete next steps you can do for him once he says yes (book, add to calendar, set reminders, send), as a short numbered list.
- Keep it tight: a busy person reads it on a phone. No headings with #, use *bold* for section titles.`

// The plan the model wrote, made safe to use: at most `max` agents, names unique, "after" only to earlier-known
// names and never a loop. Returns null when there is nothing usable.
export function cleanPlan(raw, max = crewMaxAgents()) {
  let p = raw
  if (typeof raw === 'string') {
    const text = raw.replace(/```(?:json)?/g, '')
    const a = text.indexOf('{')
    const b = text.lastIndexOf('}')
    if (a < 0 || b <= a) return null
    try {
      p = JSON.parse(text.slice(a, b + 1))
    } catch {
      return null
    }
  }
  if (!p || typeof p !== 'object' || !Array.isArray(p.agents)) return null
  const s = (v, n = 300) => String(v ?? '').trim().slice(0, n)
  const list = (v, n) => (Array.isArray(v) ? v.map((x) => s(x)).filter(Boolean).slice(0, n) : [])
  const seen = new Set()
  const agents = []
  for (const a of p.agents) {
    if (!a || typeof a !== 'object') continue
    let name = s(a.name, 40) || `סוכן ${agents.length + 1}`
    while (seen.has(name)) name += '*'
    const goal = s(a.goal, 400)
    if (!goal) continue
    seen.add(name)
    agents.push({ name, emoji: s(a.emoji, 4) || '•', role: s(a.role, 200), goal, tasks: list(a.tasks, 8), deliver: s(a.deliver, 300) || 'דוח קצר עם מה שמצאת', after: list(a.after, 5) })
    if (agents.length >= max) break
  }
  if (!agents.length) return null
  const names = new Set(agents.map((a) => a.name))
  for (const a of agents) a.after = a.after.filter((n) => n !== a.name && names.has(n))
  // Break any loop: an agent may only wait for agents that do not (through others) wait for it.
  const waitsFor = (from, target, seenNow = new Set()) => {
    if (from === target) return true
    if (seenNow.has(from)) return false
    seenNow.add(from)
    return (agents.find((x) => x.name === from)?.after || []).some((n) => waitsFor(n, target, seenNow))
  }
  for (const a of agents) a.after = a.after.filter((n) => !waitsFor(n, a.name))
  return { title: s(p.title, 40) || 'צוות', understood: s(p.understood, 400), assumptions: list(p.assumptions, 8), done_when: s(p.done_when, 300), agents }
}

// Waves: everyone whose inputs are ready runs together, at most `parallel` at a time.
export function waves(agents, parallel = crewParallel()) {
  const done = new Set()
  const left = [...agents]
  const out = []
  while (left.length) {
    let ready = left.filter((a) => a.after.every((n) => done.has(n)))
    if (!ready.length) ready = [left[0]] // cannot happen after cleanPlan; never hang
    for (let i = 0; i < ready.length; i += parallel) out.push(ready.slice(i, i + parallel))
    for (const a of ready) {
      done.add(a.name)
      left.splice(left.indexOf(a), 1)
    }
  }
  return out
}

export function rosterText(plan) {
  return [
    `הקמתי צוות ל*${plan.title}*:`,
    ...plan.agents.map((a) => `${a.emoji} *${a.name}*: ${a.goal}${a.after.length ? ` (אחרי ${a.after.join(', ')})` : ''}`),
    plan.assumptions.length ? `\nהנחתי: ${plan.assumptions.join('; ')}. אפשר לתקן אותי.` : '',
    'כשהם מסיימים אני מאחד ושולח לך.',
  ]
    .filter(Boolean)
    .join('\n')
}

async function makePlan(goal, details, signal) {
  const ask = [
    { role: 'system', content: PLAN_PROMPT(crewMaxAgents()) },
    { role: 'user', content: `The goal: ${goal}${details ? `\nWhat is known from the conversation and about him: ${details}` : ''}` },
  ]
  for (let i = 0; i < 2; i++) {
    const msg = await think(ask, signal)
    const plan = cleanPlan(msg?.content || '')
    if (plan) return plan
  }
  // The model could not write a plan: one agent with the whole goal, so he still gets an answer.
  return { title: goal.slice(0, 30), understood: goal, assumptions: [], done_when: '', agents: [{ name: 'סוכן', emoji: '•', role: 'עוזר כללי', goal, tasks: [goal], deliver: 'דוח עם התוצאה', after: [] }] }
}

// The whole job, run inside a background task. Returns the one answer he gets.
// The whole team is one task in the journal (src/task-journal.js), with one step per member, and one budget
// (src/task-budget.js, background-task limits) that every member's model calls count against: a team of five does
// not get five budgets.
export async function runCrew(args, opts = {}) {
  const task = openTask({ id: newTaskId('crew'), title: String(args?.goal || '').slice(0, 120), source: 'crew' })
  const team = createBudget('crew')
  let status = 'failed'
  try {
    const out = await budgetScope.run(team, () => crewWork(args, opts, task?.id || ''))
    status = team.over() ? 'stopped' : 'done'
    return out
  } finally {
    if (task) {
      addSpent(task.id, { ms: team.elapsed(), usd: team.spent.usd, tokens: team.spent.tokens, calls: team.spent.calls })
      endTask(task.id, { status, reason: status === 'stopped' ? `הצוות הגיע לגבול (${team.over()})` : '' })
    }
  }
}

async function crewWork({ goal, details = '' }, { signal, setStep, say } = {}, taskId = '') {
  await loadDeps()
  setStep?.('מתכנן צוות')
  const plan = await makePlan(goal, details, signal)
  try {
    await say?.(rosterText(plan))
  } catch {}
  const reports = new Map()
  for (const wave of waves(plan.agents)) {
    setStep?.(`עובדים: ${wave.map((a) => a.name).join(', ')}`)
    await Promise.all(
      wave.map(async (agent) => {
        const inputs = agent.after.map((n) => `${n}:\n${(reports.get(n)?.text || 'לא הצליח').slice(0, 3000)}`).join('\n\n')
        // Each member writes its tool steps into the team's task (joinTask: it does not close it), under its name.
        const ctx = { source: 'job', patient: true, signal, gate: agentGate, denied: [], confirm: async () => false, sendMedia: async () => {}, setStep: () => {}, taskId, joinTask: true, stepPrefix: `${agent.name}:` }
        const member = `member-${agent.name}`.slice(0, 40)
        if (taskId) writeStep(taskId, { id: member, text: agent.goal || agent.name, state: 'planned' })
        try {
          const text = await work(AGENT_PROMPT(plan, agent, inputs), ctx)
          reports.set(agent.name, { ok: true, text: text || '(לא כתב דוח)' })
          // A member's report is its own account: done, not verified.
          if (taskId) writeStep(taskId, { id: member, state: ctx.braked ? 'unknown' : 'done' })
        } catch (e) {
          if (signal?.aborted) throw e
          reports.set(agent.name, { ok: false, text: `נכשל: ${e.message}` })
          if (taskId) writeStep(taskId, { id: member, state: 'failed', cause: 'action' })
        }
      })
    )
  }
  setStep?.('מאחד את התשובות')
  const body = plan.agents.map((a) => `### ${a.emoji} ${a.name} (${a.goal})\n${reports.get(a.name)?.text || 'לא רץ'}`).join('\n\n')
  try {
    const msg = await think(
      [
        { role: 'system', content: MERGE_PROMPT },
        { role: 'user', content: `The goal: ${plan.understood || goal}\nAssumptions: ${plan.assumptions.join('; ') || 'none'}\nDone when: ${plan.done_when || '-'}\n\nThe reports:\n\n${body}` },
      ],
      signal
    )
    const merged = String(msg?.content || '').trim()
    if (merged) return merged
  } catch (e) {
    if (signal?.aborted) throw e
  }
  // Could not merge: he still gets every report.
  return `לא הצלחתי לאחד, הנה מה שכל סוכן מצא:\n\n${plan.agents.map((a) => `${a.emoji} *${a.name}*\n${(reports.get(a.name)?.text || 'לא רץ').slice(0, 1500)}`).join('\n\n')}`
}

export const crewTool = {
  name: 'team_up',
  enabled: crewOn,
  description:
    'מקים בעצמך צוות סוכנים למטרה גדולה עם כמה חלקים נפרדים (טיול, אירוע, מעבר דירה, השוואה בין הרבה אפשרויות, פרויקט). אתה מחליט לבד אילו סוכנים צריך, ולכל אחד מטרה, משימות ומה להחזיר; הם עובדים במקביל עם הכלים שלך, ואתה מאחד את התוצאות ושולח תשובה אחת. המשתמש לא צריך לבקש צוות. הסוכנים רק מחפשים, משווים ומתכננים: הזמנה, תשלום או שליחה מוצעים לו בסוף ומחכים לאישור שלו. לשאלה שעונים עליה בכלי אחד או שניים: לא.',
  parameters: {
    type: 'object',
    properties: {
      goal: { type: 'string', description: 'המטרה כמו שהמשתמש אמר אותה, שלמה' },
      details: { type: 'string', description: 'כל מה שידוע מהשיחה ועליו שרלוונטי: תאריכים, תקציב, עם מי, טעם, מגבלות. הצוות לא רואה את השיחה.' },
    },
    required: ['goal'],
  },
  async run({ goal = '', details = '' } = {}, ctx = {}) {
    const g = String(goal).trim()
    if (!g) return 'חסרה מטרה.'
    if (!ctx.background) return 'אי אפשר להקים צוות מכאן. בצע את זה בעצמך.'
    const job = ctx.background(g.slice(0, 40), g, (signal, setStep) => runCrew({ goal: g, details: String(details || '') }, { signal, setStep, say: ctx.say }))
    return `הצוות ל"${job.title}" התחיל לעבוד ברקע; רשימת הסוכנים תגיע אליו בהודעה. אמור לו בשורה אחת שאתה מקים צוות ושהתשובה המאוחדת תגיע כאן, בלי לפרט את הסוכנים בעצמך.`
  },
}

export const _test = { setThink: (fn) => (think = fn), setWork: (fn) => (work = fn), AGENT_PROMPT, PLAN_PROMPT }
