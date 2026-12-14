// "בדוק בכמה מקורות לפני שאתה עונה" (Naor, 13 Dec 2026). A price, opening hours, a date or a number he will act on,
// answered from one page or one search, is where a wrong answer costs him most. This catches that shape: the
// question asks for such a fact, the turn looked it up in only one place, and the reply states a number. The turn
// then gets one nudge to check one more independent source (the official site, another result) before answering,
// and to say so when the sources disagree or no second one exists. Once per turn, two extra steps at most.
// CROSS_CHECK=off turns it off.

export const crossCheckOn = () => String(process.env.CROSS_CHECK || 'on').toLowerCase() !== 'off'

// Tools that bring outside facts into the turn.
export const SOURCE_TOOLS = new Set(['web_search', 'fetch_page', 'ask_gemini'])

// He asks for a fact that changes and that he will act on.
const FACT = /(כמה (?:עולה|זה עולה|עולים|עולות|זה יוצא)|מחיר|מחירים|עלות|מתי|באיזה (?:יום|תאריך|שעה)|שעות ה?(?:פתיחה|פעילות)|פתוח|פתוחה|נפתח|נסגר|סגור היום|עד מתי|תאריך|מועד|לוח זמנים|יוצא(?:ת)? ב|מגיע(?:ה)? ב|מספר (?:טלפון|הטלפון)|טלפון של|כתובת|תוקף|דדליין|זה נכון ש|נכון ש|האם .{2,40}(?:עדיין|פתוח|קיים|נכון|זמין)|how much|price|cost|when (?:is|does)|opening hours|is it open|deadline|phone number|address)/i
// The reply states something checkable: a number, a time, a price.
const NUMBER = /\d/

export function hostOf(url) {
  try {
    return new URL(String(url)).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

// sources: [{ name, host }] of this turn's outside lookups.
export function needsCrossCheck(said, reply, sources = []) {
  if (!crossCheckOn()) return false
  const s = String(said || '')
  const r = String(reply || '').trim()
  if (!sources.length || !FACT.test(s) || !NUMBER.test(r)) return false
  // A reply that only asks him something has nothing to check yet.
  if (r.length < 200 && /[?？]\s*\S{0,3}$/.test(r) && !/\d{1,2}:\d{2}|₪|ש"ח|\$/.test(r)) return false
  const searches = sources.filter((x) => x.name === 'web_search').length
  const pages = new Set(sources.filter((x) => x.name === 'fetch_page').map((x) => x.host).filter(Boolean))
  const other = sources.filter((x) => x.name !== 'web_search' && x.name !== 'fetch_page').length
  return searches + pages.size + other <= 1 || (searches <= 1 && pages.size <= 1 && other === 0)
}

export const CROSS_NUDGE = `[בדיקה לפני תשובה] התשובה שלך נשענת על מקור אחד, והוא יפעל לפי המספר הזה (מחיר, שעה, תאריך, טלפון). לפני שאתה עונה: בדוק את העובדה המרכזית במקור עצמאי נוסף, אחת או שתי קריאות (האתר הרשמי, או תוצאה אחרת). אם המקורות מסכימים, ענה כרגיל. אם לא, אמור בקצרה מה כל אחד אומר ואיזה מהם עדכני או רשמי יותר. אם אין מקור נוסף, ענה ואמור שזה ממקור אחד. אל תכתוב לו על הבדיקה עצמה.`
