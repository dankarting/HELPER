// Serious work that runs out of steps keeps going on its own (Naor, 13 Dec 2026: "סונט זה לעבודות רציניות", and "אני
// רושם לו משימה והוא אומר עשיתי"). A message that made a plan and ran out of tool calls with steps still open used to
// end in "here is what I found, the rest is open", and the work stopped there until he wrote "תמשיך". Now the open
// part is handed to a long mission (src/missions.js) on the main model, the brain, with the plan and what was found
// so far, and he gets what was found plus one line that the rest is under way. The mission's own rules hold: approvals
// for sends, payments and deletes, quiet hours, its round and hour limits, and "עצור" stops it.
//
// Not carried on: a turn that stopped because it kept finding nothing new (that needs him, not more rounds), a live
// phone call (its fast model stays the phone's), scheduled and background runs, the remote panel, a plan whose only
// open steps are blocked on him, and a goal that a running mission already has. CARRY_ON=off turns it off.
import { state, save } from './store.js'
import { missionsOn, startMission } from './missions.js'
import { openSteps } from './planner.js'

export const carryOnOn = () => String(process.env.CARRY_ON || 'on').toLowerCase() !== 'off' && Boolean(missionsOn())
const SOURCES = new Set(['whatsapp', 'discord'])
const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase()

export function shouldCarryOn(ctx = {}) {
  if (!carryOnOn() || ctx.isolated || ctx.loopStopped || !SOURCES.has(ctx.source)) return false
  if (!ctx.planTouched || !openSteps(ctx.plan).length) return false
  return !runningWith(ctx.plan.goal)
}

// A mission already working on this goal: no second one.
const runningWith = (goal) => (state.missions || []).some((m) => ['running', 'asking'].includes(m.status) && goal && same(m.goal, goal))

// Starts the mission. Returns it, or null when it could not start (three already open, no goal).
export function carryOn(ctx, said, findings = '') {
  const plan = ctx.plan
  const goal = plan.goal || String(said || '').slice(0, 300)
  const details = `${String(said || '').slice(0, 500)}\n\nמה כבר נמצא בהודעה עצמה (אל תעשה שוב):\n${String(findings).slice(0, 1400)}`
  const r = startMission({ title: plan.goal || goal, goal, details, done_when: plan.done_when || '' })
  if (!r.mission) return null
  r.mission.plan = plan.steps.map((s) => ({ step: String(s.text).slice(0, 200), done: s.status === 'done' || s.status === 'skipped' }))
  save()
  return r.mission
}

export const CARRY_ON_NOTE = {
  he: 'השלבים הפתוחים ממשיכים לרוץ לבד ברקע מיד אחרי התשובה הזאת, על אותה תוכנית. אל תשאל אותו אם להמשיך. כתוב מה מצאת עד עכשיו, ובסוף שורה קצרה אחת שאתה ממשיך עם השאר ותעדכן כשתסיים.',
  en: 'The open steps go on by themselves in the background right after this answer, on the same plan. Do not ask him whether to continue. Say what you found so far, and end with one short line that you are carrying on with the rest and will report back.',
}
