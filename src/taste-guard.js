// "תפתח לי שיר במחשב" answered with "איזה שיר תרצה?" (real case, 5 Dec 2026) is the robotic answer: a friend just
// puts something on. persona.md says so, but a model still asks sometimes. This catches that one shape: he asked to
// DO something where the only missing detail is taste, and the first reply is a short "which one?" with no action
// taken. The turn then gets one nudge to pick and do it. Anything else (who to send to, which account, money) is a
// real question and passes untouched. TASTE_GUARD=off turns it off.

// He asks to do: open, put on, play, recommend, pick.
const DO = /(^|[\s,])(תפתח|תפתחי|פתח|תשים|תשימי|שים|תפעיל|תפעילי|תנגן|תנגני|נגן|תמליץ|תמליצי|תבחר|תבחרי|תדליק|play|put on|recommend)(\s|$)/i
// ...something where the choice is taste.
const TASTE = /(שיר|שירים|מוזיקה|מוסיקה|משהו|סרט|סדרה|פלייליסט|פודקאסט|מסעדה|מתכון|ספר|רדיו|song|music|something|movie|show|playlist|podcast|restaurant)/i
// The reply is a short "which one / what would you like?".
const WHICH = /(איזה|איזו|אילו|מה (?:תרצה|אתה רוצה|בא לך|תעדיף)|יש לך העדפה|העדפה (?:מסוימת|כלשהי)|איזה סוג|which|what kind|any preference|what would you like)/i
// A request already names the thing ("שיר של עומר אדם", "את הסרט נפוליאון"): no nudge, a question then is about something else.
const NAMED = /(של\s+\S+|"[^"]+"|“[^”]+”|את\s+(?:הסרט|הסדרה|השיר)\s+\S+)/

export const tasteGuardOn = () => String(process.env.TASTE_GUARD || 'on').toLowerCase() !== 'off'

export function tasteQuestion(said, reply) {
  const s = String(said || '').trim()
  const r = String(reply || '').trim()
  if (!s || !r || r.length > 200 || !/[?？]\s*\S{0,3}$/.test(r)) return false
  return DO.test(s) && TASTE.test(s) && !NAMED.test(s) && WHICH.test(r)
}

export const TASTE_NUDGE = `[בדיקה לפני תשובה] He asked you to DO it, and the only missing detail is taste. Do not ask which one.
Pick it yourself from what you know about him (memory, what he played or liked lately), or something good and popular,
do it now with your tools, then say in a few words what you picked ("שמתי לך את X, בא לך משהו אחר?").`
