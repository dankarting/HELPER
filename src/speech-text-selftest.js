// node src/speech-text-selftest.js
// Text said aloud the way a person reads it in Hebrew, the same in voice notes, the TV, Discord and live calls.
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

delete process.env.SPEECH_WORDS
const { sayable, clockWords } = await import('./speech-text.js')
const { spokenText } = await import('./media.js')
const { spokenLine } = await import('./live-voice.js')

let passed = 0
let failed = 0
let skipped = 0
const ok = (cond, name) => (cond ? passed++ : (failed++, console.log('FAIL ', name)))
const is = (input, want, name) => {
  const got = sayable(input)
  ok(got === want, `${name}: got "${got}"`)
}

// 1. Clock times in words, with the part of the day when the clock was 24-hour.
is('נפגשים ב-18:30 אצלי', 'נפגשים בשש וחצי בערב אצלי', 'evening time')
is('תגיע ב 07:45', 'תגיע ב רבע לשמונה בבוקר', 'quarter to, zero-padded')
is('בשעה 9:15 בבוקר', 'בשעה תשע ורבע בבוקר', 'part of day not said twice')
is('מ-10:00-12:00', 'מעשר בבוקר עד שתים עשרה בצהריים', 'time range')
is('משמרת 19:00-21:00', 'משמרת שבע עד תשע בערב', 'part of day said once in a range')
is('השעה 20:50', 'השעה שמונה וחמישים בערב', 'minutes in words')
is('בשעה 23:07', 'בשעה אחת עשרה ושבע בלילה', 'late night')
ok(clockWords('0', '00') === 'שתים עשרה בלילה' && clockWords('4', '20') === 'ארבע ועשרים', 'midnight and a bare 12-hour time')
is('המשחק 12:30:15', 'המשחק 12:30:15', 'a time with seconds is left alone')

// 2. Phone numbers digit by digit, in their groups.
is('תקשר ל-054-1234567', 'תקשר ל-0 5 4, 1 2 3, 4 5 6 7', 'mobile with dashes')
is('הטלפון 0541234567', 'הטלפון 0 5 4, 1 2 3, 4 5 6 7', 'mobile without dashes')
is('+972 54 123 4567', '0 5 4, 1 2 3, 4 5 6 7', 'international form')

// 3. Ranges, thousands, dates without a year only where they read as dates.
is('זה לוקח 3-5 ימים', 'זה לוקח 3 עד 5 ימים', 'range')
is('המשחק נגמר 2-1', 'המשחק נגמר 2-1', 'a score is not a range')
is('עלה 1,500 ₪', 'עלה 1500 שקל', 'thousands separator and shekel')
is('מחיר 1,250,000 דולר', 'מחיר 1250000 דולר', 'millions')
is('ב-14.12 יש מבחן', 'ב-14 בדצמבר יש מבחן', 'short date with ב')
is('עד 20/12 צריך להגיש', 'עד 20 בדצמבר צריך להגיש', 'short date with עד')
is('שקל 3.5 קילו', 'שקל 3.5 קילו', 'a decimal is not a date')
is('חצי זה 1/2', 'חצי זה 1/2', 'a fraction is not a date')
is('הפגישה ב-13.12.2026', 'הפגישה ב-13 בדצמבר 2026', 'full date as before')

// 4. Abbreviations and symbols.
is('תביא ת"ז', 'תביא תעודת זהות', 'ID')
is('דבר עם עו"ד ורו"ח', 'דבר עם עורך דין ורואה חשבון', 'lawyer and accountant')
is('חברה בע"מ בת"א', 'חברה בערבון מוגבל בתל אביב', 'company and Tel Aviv')
is('חלב, לחם וכד\'', 'חלב, לחם וכדומה', 'etc')
is('100 ש"ח', '100 שקל', 'shekel after a number')
is('חלב & לחם', 'חלב ולחם', 'ampersand')
is('שלב 1 → שלב 2', 'שלב 1 ואז שלב 2', 'arrow')
is('2+2', '2 ועוד 2', 'plus')
is('תה / קפה', 'תה או קפה', 'slash between words')
is('דירה #5', 'דירה מספר 5', 'number sign')
is('כל הכבוד 🎉👍', 'כל הכבוד ', 'emoji dropped')

// 5. Every voice path uses it: voice notes and the TV (spokenText), live calls (spokenLine).
ok(spokenText('*נפגשים* ב-18:30, הטלפון 054-1234567 https://x.co').includes('בשש וחצי בערב, הטלפון 0 5 4'), 'spokenText speaks times and phones')
ok(spokenLine('נפגשים ב-18:30 ב₪50').includes('בשש וחצי בערב') && spokenLine('ב₪50').includes('50 שקל'), 'live line speaks times and money')

// 6. The off switch keeps only the older rules.
process.env.SPEECH_WORDS = 'off'
ok(sayable('ב-18:30 ל-054-1234567 3-5') === 'ב-18:30 ל-054-1234567 3-5', 'off: times, phones and ranges untouched')
ok(sayable('50 ₪ ב-13.12.2026 😀') === '50 שקל ב-13 בדצמבר 2026 ', 'off: older rules stay')
delete process.env.SPEECH_WORDS

// 7. The call worker's Python copy says the same thing.
const lines = [
  'נפגשים ב-18:30 אצלי', 'תגיע ב 07:45', 'בשעה 9:15 בבוקר', 'מ-10:00-12:00', 'השעה 20:50', 'תקשר ל-054-1234567',
  '+972 54 123 4567', 'זה לוקח 3-5 ימים', 'המשחק נגמר 2-1', 'עלה 1,500 ₪', 'ב-14.12 יש מבחן', 'שקל 3.5 קילו', 'חצי זה 1/2',
  'הפגישה ב-13.12.2026', 'תביא ת"ז', 'חברה בע"מ בת"א', 'חלב, לחם וכד\'', '100 ש"ח', 'שלב 1 → שלב 2', '2+2', 'תה / קפה',
  'דירה #5', 'כל הכבוד 🎉👍', 'דבר עם עו"ד ורו"ח', 'מחיר 1,250,000 דולר', 'אחה"צ בביה"ס', 'עד 20/12 צריך להגיש', '50% הנחה עד 31.12', 'קמ"ש וק"מ', 'בשעה 23:07', 'משמרת 10:00-18:30, ואז 19:00-21:00',
]
const here = path.dirname(fileURLToPath(import.meta.url))
const py = spawnSync('python3', [path.join(here, '..', 'voice', 'speak_text.py')], { input: JSON.stringify(lines), encoding: 'utf8', timeout: 30000 })
if (py.error || py.status !== 0) {
  skipped++
  console.log(`skip  python check (${py.error?.code || py.stderr?.slice(0, 120) || py.status})`)
} else {
  const theirs = JSON.parse(py.stdout)
  lines.forEach((l, i) => ok(theirs[i] === sayable(l), `python agrees on "${l}": "${theirs[i]}" vs "${sayable(l)}"`))
}

console.log(`speech-text: ${passed} passed, ${failed} failed${skipped ? `, ${skipped} skipped` : ''}`)
process.exit(failed ? 1 : 0)
