// The morning message's time, from WhatsApp, with no model: "תעביר את סיכום הבוקר ל-7:30", "תפסיק את סיכום הבוקר",
// "תחזיר את סיכום הבוקר", "מתי סיכום הבוקר". What he sets is kept in the watch state and wins over DAILY_BRIEF_TIME.
import { config } from './config.js'
import { load, persist } from './monitoring/state.js'
import { briefMinutes, briefTimeSetting } from './monitoring/delivery.js'

const BRIEF = '(?:את )?(?:ה)?(?:סיכום|הודעת|בריף|עדכון)(?: של)? ?(?:ה)?בוקר'
const OFF = new RegExp(`^(?:(?:תפסיק|תפסיקי|הפסק|תכבה|כבה|תבטל|בטל)(?: לשלוח)?(?: לי)? ${BRIEF}|בלי ${BRIEF})$`)
const ON = new RegExp(`^(?:תחזיר|תחזור|תדליק|הדלק|תפעיל|הפעל)(?: לשלוח)?(?: לי)? ${BRIEF}$`)
const SET = new RegExp(
  `^(?:(?:תעביר|העבר|תזיז|הזז|תשנה|שנה|תקבע|קבע|תשים|שים|תשלח|שלח|אני רוצה)(?: לי)? )?${BRIEF}(?: (?:יגיע|יצא|יהיה))? ?(?:ל|ב)-?(?:שעה )?(\\d{1,2})(?:[:.](\\d{2}))?(?: בבוקר)?$`,
)
const WHEN = new RegExp(`^(?:מתי|באיזה שעה|באיזו שעה)(?: (?:יוצא|מגיע|נשלח))? ${BRIEF}$`)

const clock = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`

// { action: 'off' | 'on' | 'set' | 'when', time? } or null when the message is about something else.
export function parseBriefCommand(text) {
  const t = String(text || '').trim().replace(/[.!?]+$/, '').replace(/\s+/g, ' ')
  if (OFF.test(t)) return { action: 'off' }
  if (ON.test(t)) return { action: 'on' }
  if (WHEN.test(t)) return { action: 'when' }
  const m = t.match(SET)
  if (!m) return null
  const h = Number(m[1])
  const min = Number(m[2] || 0)
  if (h > 23 || min > 59) return null
  return { action: 'set', time: clock(h * 60 + min) }
}

// When it goes out now, said plainly, with the reason when quiet hours move it.
function whenText() {
  const at = briefMinutes()
  const own = briefTimeSetting()
  if (!own) return 'סיכום הבוקר כבוי.'
  const moved = at !== null && clock(at) !== own
  return `סיכום הבוקר יוצא כל יום ב-${clock(at)}${moved ? `, כי עד ${clock(at)} שעות השקט שלך` : ''}.`
}

export function runBriefCommand(cmd) {
  const s = load()
  s.brief ??= { lastDate: '' }
  if (cmd.action === 'when') return whenText()
  if (cmd.action === 'off') {
    s.brief.time = ''
    persist()
    return 'סגור, בלי סיכום בוקר. כדי להחזיר: "תחזיר את סיכום הבוקר".'
  }
  if (cmd.action === 'on') {
    if (config.briefTime) delete s.brief.time
    else s.brief.time = '08:00'
    persist()
    return `חזרתי. ${whenText()}`
  }
  s.brief.time = cmd.time
  persist()
  return `סגור. ${whenText()}`
}
