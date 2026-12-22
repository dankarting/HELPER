// Background tasks that a restart cut short go on by themselves (Naor wants work he hands over to finish, and the
// server restarts every time a new version is deployed). A background task lived only in memory: a restart killed
// it and he got "the task was cut, I did not start it again", and had to ask again. Now a task started from his
// request keeps its instruction with it, and when Helper comes back up, a task cut in the last RESUME_HOURS hours
// is started again as a long mission (src/missions.js), which itself survives restarts. The mission is told the task
// was cut midway, so it checks what was already done before anything that cannot be undone, and every approval is
// asked again as usual. A task run by something else (Claude Code) is not resumed. JOB_RESUME=off: as before.
import { missionsOn, startMission } from './missions.js'
import { progressNote, endTask } from './task-journal.js'

export const jobResumeOn = () => String(process.env.JOB_RESUME || 'on').toLowerCase() !== 'off' && Boolean(missionsOn())
export const RESUME_HOURS = 3

export const RESUME_NOTE =
  'זו משימת רקע שהוא ביקש, והיא נקטעה באמצע כי Helper הופעל מחדש. ייתכן שחלק ממנה כבר בוצע: לפני כל פעולה שאי אפשר לבטל (שליחה, הזמנה, תשלום, מחיקה) בדוק קודם אם היא כבר נעשתה, ואם כן אל תעשה אותה שוב. אחרת, המשך עד הסוף.'

// cut: what interruptedJobs() returned. Marks each one it resumed with .resumed = the mission's id.
// Returns { resumed: [jobs], lost: [jobs] }.
export function resumeCut(cut = [], now = Date.now()) {
  const resumed = []
  const lost = []
  for (const j of cut) {
    const fresh = now - (j.startedAt || 0) <= RESUME_HOURS * 3600000
    // What the task journal says it already did (src/task-journal.js): the mission picks up from there and never
    // repeats something that cannot be undone without checking first.
    const done = j.taskId ? progressNote(j.taskId) : ''
    const r = jobResumeOn() && j.resume && fresh ? startMission({ title: j.title, goal: j.resume, details: done ? `${RESUME_NOTE}\nמה שהיומן אומר שכבר קרה:\n${done}` : RESUME_NOTE }, now) : null
    if (j.taskId) endTask(j.taskId, { status: r?.mission ? 'stopped' : 'unknown', reason: r?.mission ? `נקטעה בהפעלה מחדש, ממשיכה כמשימה ארוכה #${r.mission.id}` : 'נקטעה בהפעלה מחדש' }, now)
    if (r?.mission) {
      j.resumed = r.mission.id
      resumed.push(j)
    } else lost.push(j)
  }
  return { resumed, lost }
}

export const resumedLine = (jobs) =>
  jobs.length === 1
    ? `🔄 הפעלה מחדש קטעה את "${jobs[0].title}". אני ממשיך אותה עכשיו לבד ואעדכן כשתסתיים.`
    : `🔄 הפעלה מחדש קטעה ${jobs.length} משימות (${jobs.map((j) => `"${j.title}"`).join(', ')}). אני ממשיך אותן עכשיו לבד ואעדכן כשיסתיימו.`
