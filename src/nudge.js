// "נו?" / "מה קורה?" / "אתה שם?" written while an answer is being worked on. A person who is in the middle of it
// says where it stands, right away. Before, the nudge waited in line behind the long answer and then got an answer
// of its own, after the fact. Now it is answered at once, with no model: how long it has been and what is being
// done right now, from the tool the turn last called.

import { spokenAgo } from './when-text.js'

// Only short messages, matched whole, so "מה קורה עם הטיסה של מחר?" still goes to the model.
const NUDGES = new Set([
  'נו', 'נוו', 'נווו', 'נו נו', 'נו כבר', '?', 'מה קורה', 'מה קורה עם זה', 'מה המצב', 'מה המצב עם זה',
  'איפה זה עומד', 'איפה אתה עומד', 'איפה אנחנו עומדים', 'עדיין', 'עוד עובד', 'אתה עוד עובד', 'אתה עוד עובד על זה',
  'אתה שם', 'אתה פה', 'הלו', 'יש משהו', 'יש חדש', 'מה אתה עושה', 'מה אתה עושה עכשיו', 'כמה עוד', 'כמה זמן עוד',
  'עוד הרבה', 'תענה', 'אתה חי', 'אתה ער', 'נתקעת', 'נרדמת', 'תקוע', 'למה זה לוקח זמן', 'למה זה לוקח כל כך הרבה זמן',
  'זה לוקח זמן', 'still there', 'any update',
])

// Trailing punctuation does not change what was meant; a message of only question marks is "?".
const normalize = (text) => {
  const t = String(text || '').trim().toLowerCase().replace(/\s+/g, ' ')
  return /^\?+$/.test(t) ? '?' : t.replace(/[\s.!?…]+$/u, '')
}

export function isNudge(text) {
  const raw = String(text || '').trim()
  if (!raw || raw.length > 30) return false
  return NUDGES.has(normalize(raw))
}

// What a tool is doing, in his words. Unknown tools are not named: a raw tool name means nothing to him.
const STEPS = [
  [/^gmail|mail/, 'בודק במייל'],
  [/^calendar/, 'בודק ביומן'],
  [/^(?:drive|google_doc|google_sheet|docs?_)/, 'קורא בקבצים בדרייב'],
  [/^pc_|^desktop|computer/, 'עובד במחשב'],
  [/^phone_/, 'עובד בטלפון'],
  [/^tv_/, 'מטפל בטלוויזיה'],
  [/^claude_code/, 'Claude Code עובד על זה'],
  [/^github/, 'עובד ב-GitHub'],
  [/^(?:create_music|create_video|create_image|generate)/, 'מכין את זה'],
  [/^vm_|^run_|sandbox/, 'מריץ את זה'],
  [/flight|stays|shopping|israel_/, 'משווה אפשרויות'],
  [/^memory|^remember|^forget/, 'בודק מה אני זוכר'],
  [/weather|air_quality|sun_times/, 'בודק מזג אוויר'],
  [/news|hackernews|_rss$/, 'קורא חדשות'],
  [/^track_package/, 'בודק את המשלוח'],
  [/^compare_prices/, 'משווה מחירים'],
  [/gemini/, 'מתייעץ עם Gemini'],
  [/instinct/, 'מדבר עם Instinct'],
  [/^school_|^classroom/, 'בודק שיעורי בית'],
  [/^google_home/, 'מדבר עם הבית החכם'],
  [/^play_/, 'מפעיל את זה'],
  [/^(?:sheets|slides)_edit|^office_|^files_|^(?:read|write)_file$/, 'עובד על הקובץ'],
  [/^get_timetable/, 'בודק לוח זמנים'],
  [/^web_|search|fetch|browse|scrap|obscura|read_page/, 'מחפש ברשת'],
]
export function stepLabel(name) {
  const n = String(name || '')
  return STEPS.find(([re]) => re.test(n))?.[1] || ''
}

// turn: { started, step?: { name } }. queued: how many of his later messages wait behind it.
export function progressLine(turn, now = Date.now(), { queued = 0 } = {}) {
  const line = progressOnly(turn, now)
  return queued > 0 ? `${line} ${queued === 1 ? 'אחר כך אגיע גם להודעה ששלחת אחרי.' : 'אחר כך אגיע גם להודעות ששלחת אחרי.'}` : line
}
function progressOnly(turn, now) {
  const minutes = Math.floor((now - (turn?.started || now)) / 60000)
  const step = stepLabel(turn?.step?.name)
  const time = minutes >= 1 ? `כבר ${spokenAgo(minutes * 60)}` : ''
  if (step && time) return `עוד עליו, ${time}. עכשיו ${step}.`
  if (step) return `רגע, ${step}.`
  if (time) return `עוד עליו, ${time}. אני כאן.`
  return 'רגע, עובד על זה.'
}
