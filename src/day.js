// What today holds, for the morning message: calendar events (every calendar), reminders, Google Tasks due today or
// overdue, and today's lessons from the Webtop timetable. Each part is optional: one that fails is simply left out.
import { state } from './store.js'
import { calendarOn, listEvents } from './calendar.js'
import { googleEnabled, googleAccounts, tasksList } from './google.js'
import { timetableText } from './lessons.js'
import { briefLines } from './groups.js'
import { enabled as schoolworkOn, briefHomework } from './schoolwork.js'
import { config } from './config.js'
import { weatherToday } from './services.js'
import { creditLine } from './ai-credit.js'
import { prepareDay, preparedFor } from './prep.js'
import { occasionLines } from './entities.js'
import { examBriefLines } from './exam-prep.js'

const dateKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const time = (d) => new Date(d).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })

// `lessonsText` is "יום ראשון:\n08:10 ..." or a sentence saying there is nothing; only a real timetable is kept.
export const lessonsOnly = (text) => (/^יום [^\n]*:\n/.test(text) ? text.replace(/^יום [^\n]*:\n/, '') : '')

// credit: also ask OpenRouter how much AI credit is left. prep: first do what can be done ahead (src/prep.js), and
// list it. Both for the morning message only, not the day note's refreshes.
export async function getDay(now = new Date(), { credit: withCredit = false, prep: withPrep = false } = {}) {
  const end = new Date(now).setHours(23, 59, 59, 999)
  if (withPrep) await prepareDay(now).catch(() => [])
  const prepared = withPrep ? preparedFor(now) : []
  const events = calendarOn() ? (await listEvents(1).catch(() => [])).filter((e) => e.start <= end).map((e) => ({ when: time(e.start), title: e.title })) : []
  // A reminder prep just set is told in its own line, not again among the reminders.
  const reminders = state.reminders.filter((r) => Date.parse(r.at) <= end && !(withPrep && r.prep)).map((r) => ({ time: time(r.at), text: r.text }))
  const today = dateKey(now)
  const tasks = googleEnabled()
    ? (await Promise.all(googleAccounts().map((a) => tasksList(a).catch(() => []))))
        .flat()
        .filter((t) => t.due && t.due <= today)
        .map((t) => ({ title: t.title, overdue: t.due < today }))
    : []
  const lessons = await timetableText(now.getDay()).then(lessonsOnly).catch(() => '')
  // What came up in the WhatsApp groups since yesterday morning (src/groups.js); empty while that is off.
  const groups = (() => {
    try {
      return briefLines(now.getTime())
    } catch {
      return []
    }
  })()
  // With SCHOOLWORK=on: open work from every school source (src/schoolwork.js); otherwise Classroom's list, as before.
  const homework = schoolworkOn() ? briefHomework(now.getTime()) : state.homework.open
  // Today's weather where he is (his last shared location, else BRIEF_CITY). Never online in tests.
  const weather = config.briefWeather && process.env.HELPER_OFFLINE !== '1' ? await weatherToday(state.location?.city || config.briefCity).catch(() => null) : null
  // A line when the AI credit at OpenRouter is low (src/ai-credit.js). Never online in tests.
  const credit = withCredit && process.env.HELPER_OFFLINE !== '1' ? await creditLine().catch(() => '') : ''
  // A birthday or anniversary of someone in his life, today or tomorrow (src/entities.js).
  const occasions = (() => {
    try {
      return occasionLines(now.getTime())
    } catch {
      return []
    }
  })()
  // An exam today or tomorrow, and whether the summary and quiz are ready (src/exam-prep.js).
  const exams = (() => {
    try {
      return examBriefLines(now)
    } catch {
      return []
    }
  })()
  return { events, reminders, homework, tasks, lessons, groups, weather, credit, prepared, occasions, exams }
}
