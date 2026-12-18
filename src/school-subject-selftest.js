// node src/school-subject-selftest.js
// Which school subject a homework line is for (src/school-subject.js): Hebrew and English names, short forms,
// prefixes, names that only look like a subject, and the off switch. Offline, no model.
delete process.env.SCHOOLWORK_SUBJECTS
const { subjectOf, subjectIn, normalSubject, subjectsOn } = await import('./school-subject.js')

let ok = true
const check = (name, cond, info = '') => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${info && !cond ? '  ' + String(info).slice(0, 300) : ''}`)
  if (!cond) ok = false
}
const is = (text, want) => check(`"${text}" -> ${want || '(none)'}`, subjectIn(text) === want, subjectIn(text))

is('למחר במתמטיקה עמ 45', 'מתמטיקה')
is('ש"ב מתמ\' תרגילים 1-5', 'מתמטיקה')
is('Math 5 יח"ל - כהן', 'מתמטיקה')
is('אנגלית Unit 4 worksheet', 'אנגלית')
is('English unit 4', 'אנגלית')
is('תנ״ך פרק ג', 'תנ"ך')
is('קריאה בספרות: הסיפור "אהבה"', 'ספרות')
is('מדעי המחשב - תרגיל 3', 'מדעי המחשב')
is('עבודה בהיסטוריה על המהפכה', 'היסטוריה')
is('לאזרחות לקרוא פרק 2', 'אזרחות')
is('ביולוגיה: מעבדה 4', 'ביולוגיה')
is('פיזיקה - דף שאלות', 'פיזיקה')
is('כיתה י3 2026', '')
is('start the project', '')
is('המחנכת ביקשה להביא אישור', '')
is('', '')
check('the first text that names a subject wins', subjectOf('דף עבודה 3', 'י3 מתמטיקה', 'אנגלית') === 'מתמטיקה', subjectOf('דף עבודה 3', 'י3 מתמטיקה', 'אנגלית'))
check('no text names one: empty', subjectOf('דף עבודה 3', 'כיתה י3') === '')
check('a given name maps to the usual one', normalSubject('מתמטיקה 5 יחידות') === 'מתמטיקה', normalSubject('מתמטיקה 5 יחידות'))
check('an unknown given name is kept, trimmed', normalSubject('  ניהול  ') === 'ניהול', normalSubject('  ניהול  '))
check('a long given name is cut to 40', normalSubject('א'.repeat(90)).length === 40)
check('nothing given: empty', normalSubject('') === '' && normalSubject(undefined) === '')
check('on by default', subjectsOn() === true)
process.env.SCHOOLWORK_SUBJECTS = 'off'
check('SCHOOLWORK_SUBJECTS=off turns it off', subjectsOn() === false)
delete process.env.SCHOOLWORK_SUBJECTS

console.log(ok ? '\nschool-subject: all passed' : '\nschool-subject: FAILED')
process.exit(ok ? 0 : 1)
