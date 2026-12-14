// Text as a person reads it aloud in Hebrew. The voice (Edge-TTS by default) reads what it is given: "18:30" comes
// out as numbers and a colon, "054-1234567" as one huge number minus another, "3-5" as "three minus five", "ת"ז" as
// letters. This turns those into words before any voice says them: WhatsApp voice notes, the TV and face, Discord and
// live calls (voice/speak_text.py is the same rules for the call worker, and src/speech-text-selftest.js checks the
// two agree). SPEECH_WORDS=off keeps only the older rules (money, percent, full dates, a few abbreviations, emoji).
export const speechWordsOn = () => String(process.env.SPEECH_WORDS || '').toLowerCase() !== 'off'

const HE_MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר']
const HOURS = ['שתים עשרה', 'אחת', 'שתיים', 'שלוש', 'ארבע', 'חמש', 'שש', 'שבע', 'שמונה', 'תשע', 'עשר', 'אחת עשרה']
const ONES = ['', 'אחת', 'שתיים', 'שלוש', 'ארבע', 'חמש', 'שש', 'שבע', 'שמונה', 'תשע']
const TEENS = ['עשר', 'אחת עשרה', 'שתים עשרה', 'שלוש עשרה', 'ארבע עשרה', 'חמש עשרה', 'שש עשרה', 'שבע עשרה', 'שמונה עשרה', 'תשע עשרה']
const TENS = ['', '', 'עשרים', 'שלושים', 'ארבעים', 'חמישים']

const minuteWords = (m) => (m < 10 ? ONES[m] : m < 20 ? TEENS[m - 10] : TENS[Math.floor(m / 10)] + (m % 10 ? ` ו${ONES[m % 10]}` : ''))
const partOfDay = (h) => (h < 5 ? 'בלילה' : h < 12 ? 'בבוקר' : h < 15 ? 'בצהריים' : h < 18 ? 'אחר הצהריים' : h < 22 ? 'בערב' : 'בלילה')
const PART_AFTER = /^\s*(?:בבוקר|בצהריים|אחר הצהריים|אחה["״]צ|בערב|בלילה)/

// "18:30" -> "שש וחצי בערב", "9:15" -> "תשע ורבע", "07:45" -> "רבע לשמונה בבוקר".
export function clockWords(hh, mm, after = '') {
  const h = Number(hh)
  const m = Number(mm)
  const name = (x) => HOURS[x % 12]
  let said
  if (m === 0) said = name(h)
  else if (m === 15) said = `${name(h)} ורבע`
  else if (m === 30) said = `${name(h)} וחצי`
  else if (m === 45) said = `רבע ל${name(h + 1)}`
  else said = `${name(h)} ו${minuteWords(m)}`
  // The part of the day only when the clock was 24-hour (or zero-padded) and the text does not say it already.
  const known = h >= 12 || h === 0 || String(hh).length === 2
  return known && !PART_AFTER.test(after) ? `${said} ${partOfDay(m === 45 ? h + 1 : h)}` : said
}

const digitsAloud = (...groups) => groups.map((g) => g.split('').join(' ')).join(', ')

// Each one also after a one-letter prefix ("ורו"ח", "בת"א"), as Hebrew writes them.
const Q = '["״]'
const abbr = (core, word) => [new RegExp(`(?<![א-ת])([ובהלמכש]?)${core}(?![א-ת])`, 'g'), `$1${word}`]
const ABBREVIATIONS = [
  abbr(`קמ${Q}ש`, 'קילומטר לשעה'),
  abbr(`ק${Q}מ`, 'קילומטר'),
  abbr(`ק${Q}ג`, 'קילו'),
  [/(?<![א-ת])וכו['׳]/g, 'וכולי'],
]
const MORE_ABBREVIATIONS = [
  abbr(`ת${Q}ז`, 'תעודת זהות'),
  abbr(`עו${Q}ד`, 'עורך דין'),
  abbr(`רו${Q}ח`, 'רואה חשבון'),
  abbr(`בע${Q}מ`, 'בערבון מוגבל'),
  [/(?<![א-ת])וכד['׳]/g, 'וכדומה'],
  abbr(`ביה${Q}ס`, 'בית הספר'),
  abbr(`בי${Q}ס`, 'בית ספר'),
  abbr(`ד${Q}ש`, 'דרישת שלום'),
  abbr(`ת${Q}א`, 'תל אביב'),
  abbr('י-ם', 'ירושלים'),
  abbr(`ס${Q}מ`, 'סנטימטר'),
  abbr(`מ${Q}ר`, 'מטר רבוע'),
  abbr(`אחה${Q}צ`, 'אחר הצהריים'),
  abbr(`לפנה${Q}צ`, 'לפני הצהריים'),
  abbr(`ש${Q}ח`, 'שקלים'),
  abbr("אג['׳]", 'אגורות'),
  [/(?<![א-ת])נ\.ב\./g, 'נ ב'],
]

export function sayable(text) {
  let t = String(text ?? '')
  const more = speechWordsOn()
  if (more) {
    // A phone number digit by digit, in its groups, as people read one out.
    t = t.replace(/\+972[-\s]?(5\d|7\d|[2-489])[-\s]?(\d{3})[-\s]?(\d{4})(?!\d)/g, (_, a, b, c) => digitsAloud(`0${a}`, b, c))
    t = t.replace(/(?<![\d+])(0(?:5\d|7\d|[2-489]))-?(\d{3})-?(\d{4})(?!\d)/g, (_, a, b, c) => digitsAloud(a, b, c))
    // 1,500 is one number, not "one, five hundred".
    t = t.replace(/(\d),(?=\d{3}(?:,\d{3})*(?!\d))/g, '$1')
  }
  // Money and percent in words, so the voice says "50 שקל" and not the sign's name or nothing.
  t = t
    .replace(/₪\s?(\d+(?:[.,]\d+)*)/g, '$1 שקל').replace(/(\d)\s?(?:₪|ש"ח|ש״ח)/g, '$1 שקל')
    .replace(/\$\s?(\d+(?:[.,]\d+)*)/g, '$1 דולר').replace(/€\s?(\d+(?:[.,]\d+)*)/g, '$1 יורו').replace(/(\d)\s?€/g, '$1 יורו')
    .replace(/(\d)\s?%/g, '$1 אחוז')
    // A full date (13.12.2026, 13/12/2026) is said as a person says it: "13 בדצמבר 2026".
    .replace(/(?<![\d./])(0?[1-9]|[12]\d|3[01])[./](0?[1-9]|1[0-2])[./](\d{4})(?![\d./]*\d)/g, (_, d, m, y) => `${Number(d)} ב${HE_MONTHS[Number(m) - 1]} ${y}`)
    // A time range (10:00-12:00) is said "10:00 עד 12:00".
    .replace(/(\d{1,2}:\d{2})\s?[-–]\s?(\d{1,2}:\d{2})/g, '$1 עד $2')
  for (const [re, word] of ABBREVIATIONS) t = t.replace(re, word)
  if (more) {
    // A date without a year, only where it reads as one ("ב-14.12", "עד 20/12", "יום ראשון 14.12"): 3.5 stays a number.
    t = t.replace(/(^|[\s(])((?:ב|עד |מ|ל|תאריך |יום [א-ת'׳]+,? )-?)(0?[1-9]|[12]\d|3[01])[./](0?[1-9]|1[0-2])(?![\d./])/g, (_, s, pre, d, m) => `${s}${pre}${Number(d)} ב${HE_MONTHS[Number(m) - 1]}`)
    // A clock time in words.
    t = t.replace(/(^|\s)([בלמוהכש])-(?=\d{1,2}:\d{2})/g, '$1$2')
    t = t.replace(/(?<![\d:.])([01]?\d|2[0-3]):([0-5]\d)(?![\d:])(?=(.{0,15}))/g, (_, hh, mm, after) => clockWords(hh, mm, after))
    // "שבע בערב עד תשע בערב" is said "שבע עד תשע בערב".
    t = t.replace(/ (בבוקר|בצהריים|אחר הצהריים|בערב|בלילה) עד ([^,.\d]{1,25}?) \1/g, ' עד $2 $1')
    // A range of numbers ("3-5 ימים") is "3 עד 5", when it goes up; "2-1" (a score) stays.
    t = t.replace(/(?<![\d.\-])(\d+)\s?[-–]\s?(\d+)(?![\d.])/g, (all, a, b) => (Number(b) > Number(a) ? `${a} עד ${b}` : all))
    for (const [re, word] of MORE_ABBREVIATIONS) t = t.replace(re, word)
    t = t
      .replace(/\s*(?:→|->|=>)\s*/g, ' ואז ')
      .replace(/\s+&\s+/g, ' ו')
      .replace(/(\d)\s*\+\s*(\d)/g, '$1 ועוד $2')
      .replace(/\s+\/\s+/g, ' או ')
      .replace(/#(\d)/g, 'מספר $1')
  }
  // Emoji are not read out ("פרצוף מחייך"); a person reading the message aloud skips them.
  return t.replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '').replace(/[ \t]{2,}/g, ' ')
}
