// node src/school-due-selftest.js
// The hand-in date read from a homework message when the model gave none (src/school-due.js): today, tomorrow,
// weekdays, dates with and without a year, a time, words that mean "no date", and numbers that only look like dates.
// The message is "sent" on Thursday 17 Dec 2026, 18:00 in Israel. Offline, no model.
delete process.env.SCHOOLWORK_DUE_GUESS
const { dueFromText, dueGuessOn } = await import('./school-due.js')

let ok = true
const check = (name, cond, info = '') => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${info && !cond ? '  ' + String(info).slice(0, 300) : ''}`)
  if (!cond) ok = false
}
const SENT = Date.parse('2026-12-17T16:00:00Z') // Thursday 18:00 in Israel
const due = (text, at = SENT) => dueFromText(text, at, 'Asia/Jerusalem')
const is = (text, day, time = null) => {
  const got = due(text)
  check(`"${text}" -> ${day || 'null'}${time ? ' ' + time : ''}`, day ? got?.day === day && (got.time || null) === time : got === null, JSON.stringify(got))
}

is('למחר לפתור עמ\' 45 תרגילים 1-6', '2026-12-18')
is('שיעורי בית מחר: דף עבודה', '2026-12-18')
is('להגיש מחרתיים', '2026-12-19')
is('עד יום שלישי להגיש את העבודה', '2026-12-22')
is('ליום א\' לקרוא את הסיפור', '2026-12-20')
is('ליום חמישי', '2026-12-24')
is('עד 22.12 עד 23:59 בקלאסרום', '2026-12-22', '23:59')
is('להגשה ב-5.1', '2027-01-05')
is('עד 22/12/26', '2026-12-22')
is('ביום שלישי היה מבחן, ולמחר לסיים את הדף', '2026-12-18')
is('לשיעור הבא לקרוא פרק 3', null)
is('בקרוב נקבל עבודה', null)
is('תרגיל 2.3 ו-2.4 בעמוד 80', null)
is('פרק 1.5 בספר', null)
is('', null)
check('a date with no tie word is not taken', due('תרגילים 12.1 עד 12.5') === null, JSON.stringify(due('תרגילים 12.1 עד 12.5')))
check('a weekday never means the day it was sent', due('ליום חמישי')?.day !== '2026-12-17')
check('on by default', dueGuessOn() === true)
process.env.SCHOOLWORK_DUE_GUESS = 'off'
check('SCHOOLWORK_DUE_GUESS=off turns it off', dueGuessOn() === false)
delete process.env.SCHOOLWORK_DUE_GUESS

console.log(ok ? '\nschool-due: all passed' : '\nschool-due: FAILED')
process.exit(ok ? 0 : 1)
