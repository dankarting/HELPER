// The evening before homework is due, one short message with what is still open for tomorrow, from the school
// groups and Webtop. Classroom work already gets its own evening-before reminder (scheduler.js classroomRound), so it
// is not said twice. 19:00 to 21:30 in the school's zone, outside quiet hours, once a day, only while the homework
// list is on (SCHOOLWORK=on). It only reminds: nothing is marked or sent anywhere.
// HOMEWORK_EVE=off: never sent.
import { state, save } from './store.js'
import { inQuietHours } from './outbox.js'
import * as SW from './schoolwork.js'

export const homeworkEveOn = () => String(process.env.HOMEWORK_EVE || '').toLowerCase() !== 'off'
const FROM = 19 * 60
const UNTIL = 21 * 60 + 30
const MAX_LINES = 6

export function eveHomeworkText(items = []) {
  if (!items.length) return ''
  const line = (i) => `• ${i.title} (${i.where}${i.time ? `, עד ${i.time}` : ''})`
  const head = items.length === 1 ? 'תזכורת: למחר יש להגיש את זה, ועוד לא סימנת שסיימת:' : `תזכורת: למחר יש ${items.length} דברים להגיש, ועוד לא סימנת שסיימת:`
  const lines = items.slice(0, MAX_LINES).map(line)
  if (items.length > MAX_LINES) lines.push(`ועוד ${items.length - MAX_LINES}. הרשימה המלאה: "מה פתוח בשיעורי בית?"`)
  return [head, ...lines, items.length === 1 ? 'כשסיימת תגיד «עשיתי» ואסמן.' : 'כשסיימת משהו תגיד "סיימתי את" והמספר מהרשימה, ואסמן.'].join('\n')
}

export async function homeworkEveJob(notify, nowMs = Date.now()) {
  if (!homeworkEveOn() || !SW.enabled() || !state.owner) return null
  const now = SW.wall(nowMs)
  if (now.minutes < FROM || now.minutes >= UNTIL || inQuietHours(new Date(nowMs))) return null
  const box = (state.homeworkEve ??= {})
  if (box.day === now.day) return null
  // When the day's homework summary is set for the evening and already went out today, it listed tomorrow's work
  // too, so this would only say it again.
  const { dailyTime } = SW.settings()
  if (dailyTime && dailyTime >= '17:00' && SW.load().lastDaily === now.day) {
    box.day = now.day
    save()
    return null
  }
  const items = SW.dueTomorrow(nowMs)
  box.day = now.day
  save()
  if (!items.length) return null
  const text = eveHomeworkText(items)
  await notify(text, false, `homework-eve:${now.day}`)
  return text
}
