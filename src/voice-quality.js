// What makes a Helper reply read like a system instead of a person, as checks a machine can run: no model, no
// network, deterministic. Used by src/voice-quality-selftest.js (the fixed check set that fails the build when a
// banned pattern comes back) and by scripts/voice-audit.mjs (counts the same buckets over real history, printing
// numbers only, never message text). The voice itself is in persona.md section 2; these checks follow it.
import { LINES } from './voice-lines.js'

// The buckets, in the order the report lists them.
export const BUCKETS = {
  opener: 'stiff opener ("בטח!", "שאלה מצוינת", "הבנתי,")',
  closer: 'closer that keeps the chat going ("עוד משהו?", "מקווה שעזרתי")',
  repeatBack: 'his request said back ("הבנתי שאתה רוצה...")',
  formal: 'formal or translated wording ("להלן", "חשוב לציין", "בוצע בהצלחה", "עדכון:")',
  process: 'process talk ("חיפשתי ב-3 אתרים", "נכנסתי לאתר")',
  permission: 'asking permission for what he asked ("לפתוח?")',
  asksKnown: 'asking what he already said',
  tooLong: 'reply much longer than his message',
  emojiSerious: 'emoji in a serious message (money, security, deadline, failure, approval)',
  emojiHeavy: 'emoji overload (more than 3, or a row)',
  aiTalk: 'talking about being an AI',
  spokenMarkup: 'spoken reply with lists, links, emoji or symbols',
  codeLine: 'line written by code in the old system voice',
}

const OPENER = /^(?:בטח|כמובן|בהחלט|בוודאי|בשמחה|בכיף|אין בעיה|אשמח לעזור|אשמח לסייע|שאלה (?:מצוינת|טובה|מעולה|נהדרת|חשובה)|יופי של שאלה|הבנתי|הבנתי אותך|קיבלתי|Sure|Of course|Certainly|Absolutely|Great question)(?:\s*[!.,:]|\s+[😊🙂])(?=[\s\S]*\S)[\s😊🙂!.,:]*\S/u
const CLOSER = /(?:^|\n|[.!]\s)(?:עוד משהו|יש עוד משהו|במה עוד אוכל|צריך עוד משהו|(?:אם )?(?:תצטרך|צריך|תרצה) (?:עוד )?(?:משהו|עזרה)[^\n]{0,20}(?:אני כאן|תגיד|אני פה|אשמח)|תגיד(?: לי)? אם (?:צריך|תצטרך|תרצה) עוד|מקווה ש(?:זה )?(?:עזר|עוזר|עזרתי)|תרגיש חופשי לשאול|אני תמיד כאן|אשמח לעזור (?:בכל|עם כל)|Let me know if|Hope this helps|Anything else)[^\n]{0,25}$/u
const REPEAT_BACK = /^(?:הבנתי|אני מבין|אני מבינה|אוקיי|אוקי),? ש(?:אתה|את) (?:רוצה|מבקש|מבקשת|מחפש|מחפשת|צריך|צריכה|מתכוון|מתכוונת|מרגיש|שואל)/u
const FORMAL = /להלן|חשוב לציין|יש לציין|ראוי לציין|בסופו של דבר|לסיכום,|על מנת ל|במידה ו|בנוגע ל|באפשרותך|בוצע בהצלחה|בוצעה בהצלחה|נשלחה? בהצלחה|הושלמה בהצלחה|הפעולה הושלמה|אני מצטער,? אך|^(?:עדכון|תיקון|הבהרה|שים לב|התראה)\s*:|^בוצע[.!]|אנא /mu
const PROCESS = /(?:חיפשתי|בדקתי|סרקתי|עברתי על) (?:ב-?)?\d+ (?:אתרים|מקומות|מקורות|דפים)|נכנסתי ל(?:אתר|דף|חשבון)|^מה שראיתי|מתחיל לחפש|השתמשתי ב(?:כלי|tool)|הכלי (?:החזיר|מראה)|קודם כל (?:חיפשתי|בדקתי|נכנסתי)|בשלב (?:הראשון|הבא) (?:חיפשתי|בדקתי)/mu
// "Do X" that needs no approval of his (sending, paying and deleting do, and keep asking).
const PLAIN_DO = /^(?:תפתח|תשים|תדליק|תכבה|תקבע|תזכיר|תעשה|תפעיל|תוסיף|תסגור|תנגן|תעביר|תגביר|תנמיך|תוריד|תכין|תסדר|תמצא)(?:\s|$)/u
const SENSITIVE_DO = /תשלח|תמחק|תזמין|תקנה|תשלם|תפרסם|תשתף|תכתוב ל/u
const PERMISSION_Q = /(?:^|\s)(?:לבצע|להמשיך|שאמשיך|לפתוח|לקבוע|לשים|להפעיל|להדליק|לכבות|לנגן|להוסיף|להעביר|לסדר|להכין|בטוח|רוצה ש(?:אני )?\S+)[^?\n]{0,30}\?\s*$/u
// He named the day and is asked for the day, or named the time and is asked for the time.
const ASKS_DAY = /(?:לאיזה יום|באיזה יום|מתי (?:לקבוע|להזכיר|לשים))[^?\n]{0,30}\?/u
const GAVE_DAY = /מחר|היום|מחרתיים|ביום [א-ת]|בשבוע הבא/u
const ASKS_TIME = /(?:לאיזו שעה|באיזו שעה|באיזה שעה)[^?\n]{0,30}\?/u
const GAVE_TIME = /ב-?\d{1,2}(?::\d{2})?(?!\d)|בשעה|בבוקר|בערב|בצהריים/u
const AI_TALK = /כמודל שפה|אני (?:רק )?(?:מודל|בינה מלאכותית|AI)(?=$|[\s.,])|as an AI/iu
// The emoji that carry mood. ⚠️ ✅ 📚 ⏰ are markers on notices, not mood, and are allowed there.
const MOOD = /(?:😊|🙂|😄|😁|😉|🤗|✨|🎉|😎|🥳|😃|😀|😂|🤣|😅|🙄|🔥|💪|😍|🥰|❤️|👍|🙏|😉|🤩|☀️|🎧|📺|💡)/gu
const ANY_EMOJI = /\p{Extended_Pictographic}/gu
const SERIOUS = /סיסמ|קוד אימות|תשלום|שילמתי|לשלם|חיוב|חויב|אשראי|הונאה|פישינג|חשוד|נכשל|לא עובד|מנותק|לא הצלחתי|תקלה|דדליין|אין לי אישור שהוגש|להגשה|ההגשה|לאשר|אישור/u

const words = (t) => String(t || '').trim().split(/\s+/).filter(Boolean).length

// The buckets one reply falls in. ctx: { serious, spoken, long } (long: he asked for a long answer).
export function issues(request, reply, ctx = {}) {
  const r = String(reply || '').trim()
  const q = String(request || '').trim()
  const out = new Set()
  if (!r) return []
  if (OPENER.test(r)) out.add('opener')
  if (CLOSER.test(r)) out.add('closer')
  if (REPEAT_BACK.test(r)) out.add('repeatBack')
  if (FORMAL.test(r)) out.add('formal')
  if (PROCESS.test(r)) out.add('process')
  if (q && PLAIN_DO.test(q) && !SENSITIVE_DO.test(q) && PERMISSION_Q.test(r)) out.add('permission')
  if (q && ((GAVE_DAY.test(q) && ASKS_DAY.test(r)) || (GAVE_TIME.test(q) && ASKS_TIME.test(r)))) out.add('asksKnown')
  if (q && !ctx.long && words(q) <= 8 && words(r) > Math.max(30, words(q) * 7)) out.add('tooLong')
  const serious = ctx.serious ?? SERIOUS.test(r)
  const mood = r.match(MOOD) || []
  if (serious && mood.length) out.add('emojiSerious')
  const all = r.match(ANY_EMOJI) || []
  if (all.length > 3 || /\p{Extended_Pictographic}️?\s*\p{Extended_Pictographic}/u.test(r)) out.add('emojiHeavy')
  if (AI_TALK.test(r)) out.add('aiTalk')
  if (ctx.spoken && (/^\s*(?:•|-|\*|\d+\.)\s/m.test(r) || /https?:\/\//.test(r) || all.length || /[*#_|]/.test(r))) out.add('spokenMarkup')
  if (OLD_LINE_TEXTS.some((t) => t && r.includes(t))) out.add('codeLine')
  return [...out]
}

// Example arguments for the code-written lines, so every line can be checked as he would read it.
export const LINE_ARGS = {
  taskFailed: ['לבדוק מחיר אוזניות', 'שירות חיצוני לא ענה'],
  serviceBack: ['המייל של בית הספר'],
  serviceDown: ['המייל של בית הספר', 'צריך לחבר את החשבון מחדש.'],
  watchEnded: ['אוזניות', '289 ₪'],
  watchBack: ['אוזניות'],
  watchStuck: ['אוזניות'],
  unreadable: [''],
  tasksCut: ['"חיפוש טיסות"', false],
  whatsappBack: [12],
  jobFailed: ['חיפוש טיסות', 'שירות חיצוני לא ענה'],
  cutMidAnswer: ['14:05', ' ("תזכיר לי")'],
  queued: ['14:05', ' ("תזכיר לי")'],
  stuck: ['14:05', ' ("תזכיר לי")'],
  tvNeedUser: ['צריך להתחבר לנטפליקס בשלט'],
  tvFailed: ['האפליקציה לא נפתחה'],
}
export const lineText = (name, which) => {
  const v = LINES[name][which === 'old' ? 0 : 1]
  return typeof v === 'function' ? v(...(LINE_ARGS[name] || [])) : v
}
// The fixed part of each old line (before its first argument), to catch an old wording pasted back into code.
const OLD_LINE_TEXTS = Object.entries(LINES).map(([name, [old, now]]) => {
  const a = typeof old === 'function' ? old(...(LINE_ARGS[name] || [])) : old
  const b = typeof now === 'function' ? now(...(LINE_ARGS[name] || [])) : now
  return a === b ? '' : a
})

// The words that mark a line as a code-written system line, old wording.
export const SYSTEM_LINE = /^(?:⚠️ |✅ |👀 )?(?:המשימה המתוזמנת|לא הצלחתי לאשר|בוצע|לא ידוע אם|נסה שוב|נסה לשאול)|במלואה|אוטומטית\.|לא ידוע אם|אני כאן\.$|\. נסה /u
// On its own wording, not on whether it is one of the old lines (that would only count the list against itself).
export const codeLineIssues = (text) => [...new Set([...issues('', text, { serious: true }).filter((k) => k !== 'codeLine'), ...(SYSTEM_LINE.test(text) ? ['codeLine'] : [])])]

// Counts over a conversation history: each assistant reply against the user message before it. Numbers only.
export function auditHistory(history = []) {
  const counts = Object.fromEntries(Object.keys(BUCKETS).map((k) => [k, 0]))
  let replies = 0
  let flagged = 0
  let lastUser = ''
  for (const m of history) {
    const text = typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.find((p) => p.type === 'text')?.text || '' : ''
    if (m.role === 'user') {
      lastUser = /^\[(?:משימה|משימת רקע|הודעה דרך|שיחה קולית)/.test(text) ? '' : text
      continue
    }
    if (m.role !== 'assistant' || !text.trim() || m.tool_calls?.length) continue
    replies++
    const found = issues(lastUser, text)
    if (found.length) flagged++
    for (const k of found) counts[k]++
  }
  return { replies, flagged, counts }
}
