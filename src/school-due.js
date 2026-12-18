// A due date read from the words of a homework message, for when the model gave none. Deterministic and cautious:
// only what is written plainly becomes a date ("למחר", "עד יום שלישי", "ל-22.12", "עד 22/12/26"); anything vague
// ("לשיעור הבא", "בקרוב", "לשבוע הבא") gives nothing, because a wrong date is worse than "no date".
//
// dueFromText(text, sentAtMs, tz) -> { day: 'YYYY-MM-DD', time: 'HH:MM' | null } or null
// Relative words count from the day the message was SENT (in the school's zone), not from today.
// SCHOOLWORK_DUE_GUESS=off: null always.

const off = (v) => ['off', '0', 'false', 'no'].includes(String(v || '').trim().toLowerCase())
export const dueGuessOn = () => !off(process.env.SCHOOLWORK_DUE_GUESS)

const DAY = 86400000
const WEEKDAYS = { ראשון: 0, שני: 1, שלישי: 2, רביעי: 3, חמישי: 4, שישי: 5, שבת: 6 }
const LETTERS = { א: 0, ב: 1, ג: 2, ד: 3, ה: 4, ו: 5 }

function wallDay(ms, tz) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ms)).map((x) => [x.type, x.value])
  )
  return `${p.year}-${p.month}-${p.day}`
}
const toNum = (day) => Date.UTC(...day.split('-').map((n, i) => Number(n) - (i === 1 ? 1 : 0))) / DAY
const fromNum = (n) => new Date(n * DAY).toISOString().slice(0, 10)
const weekdayOf = (day) => new Date(toNum(day) * DAY).getUTCDay()
const valid = (y, m, d) => {
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

// Words that tie a date to handing in, so "ביום שלישי היה מבחן, ולמחר לקרוא עמ' 5" picks "מחר", the deadline.
const VAGUE = /לשיעור הבא|לשיעור הקרוב|בשיעור הבא|בקרוב|לשבוע הבא|בשבוע הבא|עד סוף השבוע|עד סוף החודש/

export function dueFromText(text, sentAtMs = Date.now(), tz = 'Asia/Jerusalem') {
  if (!dueGuessOn()) return null
  const t = ` ${String(text || '').replace(/[׳']/g, "'").replace(/[״"]/g, '"').replace(/\s+/g, ' ')} `
  if (!t.trim()) return null
  const sent = wallDay(sentAtMs, tz)
  const base = toNum(sent)
  const time = (() => {
    const m = t.match(/(?:עד|ב|בשעה)[- ]?(?:השעה )?(\d{1,2}):(\d{2})/)
    if (!m) return null
    const h = Number(m[1])
    const mi = Number(m[2])
    return h < 24 && mi < 60 ? `${String(h).padStart(2, '0')}:${m[2]}` : null
  })()
  const found = []

  // 1. An explicit date: 22.12, 22/12, 22.12.26, 22/12/2026. A day already a while past means next year.
  for (const m of t.matchAll(/(?:^|[^\d.\/])(\d{1,2})[./](\d{1,2})(?:[./](\d{2}|\d{4}))?(?![\d./]*\d)/g)) {
    const d = Number(m[1])
    const mo = Number(m[2])
    const sentYear = Number(sent.slice(0, 4))
    let y = m[3] ? Number(m[3].length === 2 ? `20${m[3]}` : m[3]) : sentYear
    if (!valid(y, mo, d)) continue
    let day = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`
    if (!m[3] && toNum(day) < base - 60) {
      y += 1
      if (!valid(y, mo, d)) continue
      day = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`
    }
    if (toNum(day) < base - 1 || toNum(day) > base + (m[3] ? 200 : 60)) continue
    // "2.3" is as often an exercise number as a date. Without a year it counts only right after a word that ties
    // it to a day: "עד 22.12", "ל-22.12", "ב-22/12", "תאריך 22.12", "יום שלישי 22.12".
    const before = t.slice(Math.max(0, m.index - 14), m.index + 1)
    const tied = /(?:עד|ל|ל-|ב|ב-|תאריך|הגשה|יום [א-ת']+)\s?$/.test(before.trimEnd() + ' ') || /(?:עד|ל-?|ב-?|תאריך|הגשה)\s*$/.test(before)
    if (!m[3] && !tied) continue
    found.push({ at: m.index, day, strong: /(?:עד|ל-?|להגיש ב-?)\s*$/.test(before) })
  }

  // 2. היום / מחר / מחרתיים.
  for (const [re, add] of [[/(?:^|[ \n\-])ו?(?:ל|עד |ל-)?מחרתיים(?=[ .,:;!?)\n]|$)/g, 2], [/(?:^|[ \n\-])ו?(?:ל|עד |ל-)?מחר(?=[ .,:;!?)\n]|$)/g, 1], [/(?:^|[ \n\-])ו?(?:ל|עד |ל-)?היום(?=[ .,:;!?)\n]|$)/g, 0]]) {
    for (const m of t.matchAll(re)) found.push({ at: m.index, day: fromNum(base + add), strong: /ל|עד/.test(m[0]) })
  }

  // 3. A weekday: "ליום שלישי", "עד יום ג'", "ביום ה'". The next such day after the message (never the same day:
  //    homework given on Sunday "ליום ראשון" means next week).
  const dayRe = /(?:^|[ \-])ו?(ל|עד |ב|ל-)?יום (ראשון|שני|שלישי|רביעי|חמישי|שישי|שבת|([אבגדהו])')(?=[ .,!?)]|$)/g
  for (const m of t.matchAll(dayRe)) {
    const wd = m[3] ? LETTERS[m[3]] : WEEKDAYS[m[2]]
    if (wd === undefined) continue
    let ahead = (wd - weekdayOf(sent) + 7) % 7
    if (ahead === 0) ahead = 7
    found.push({ at: m.index, day: fromNum(base + ahead), strong: Boolean(m[1] && m[1] !== 'ב') })
  }

  if (!found.length) {
    return null
  }
  // A vague word next to the only date found means the date is about something else (the lesson, not the deadline).
  const strong = found.filter((f) => f.strong)
  if (!strong.length && VAGUE.test(t)) return null
  // Prefer a date tied to handing in ("עד", "ל"); then the latest one written, as the deadline usually comes last.
  const pick = (strong.length ? strong : found).sort((a, b) => b.at - a.at)[0]
  return { day: pick.day, time }
}
