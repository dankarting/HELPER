// Which school subject a piece of homework is for, from words alone: the message text, the Classroom course name,
// the Webtop subject field or the group's name. One name per subject, so "מתמ'", "חשבון" and "Math 5 יח"ל" are all
// "מתמטיקה", and the same homework from two sources can be matched by subject.
//
// subjectOf(...texts) -> a subject name, or '' when none is named. The first text that names one wins, so pass the
// most specific text first (the source's own subject field, then the title, then the group name).
// SCHOOLWORK_SUBJECTS=off: '' always (matching and the site go back to working without subjects).

const truthyOff = (v) => ['off', '0', 'false', 'no'].includes(String(v || '').trim().toLowerCase())
export const subjectsOn = () => !truthyOff(process.env.SCHOOLWORK_SUBJECTS)

// [name, pattern]. Order matters where one name sits inside another: "מדעי המחשב" before "מדעים",
// "חינוך גופני" before "חינוך". Patterns run on folded text (see fold): lower case, no geresh or quotes.
export const SUBJECTS = [
  ['מדעי המחשב', /מדעי ה?מחשב|מדמח|הנדסת תוכנה|תכנות|computer science| cs |סייבר/],
  ['מתמטיקה', /מתמטיק| מתמ |מתימטיקה|חשבון|גאומטרי|גיאומטרי|אלגברה|טריגונומטרי|אינפי| math/],
  ['אנגלית', /אנגלית|english| eng /],
  ['לשון', /לשון|הבעה|עברית/],
  ['ספרות', /ספרות/],
  ['היסטוריה', /היסטורי|history/],
  ['אזרחות', /אזרחות/],
  ['תנ"ך', /תנך|תנ ך| תורה |נביאים/],
  ['מחשבת ישראל', /מחשבת ישראל|מחשבת/],
  ['פיזיקה', /פיזיקה|פיסיקה|physics/],
  ['כימיה', /כימיה|chemistry/],
  ['ביולוגיה', /ביולוגי|ביוטכנולוגי|biology/],
  ['מדעים', /מדעים|מדע וטכנולוגיה| מדע |science/],
  ['גאוגרפיה', /גאוגרפי|גיאוגרפי|geography/],
  ['ערבית', /ערבית|arabic/],
  ['צרפתית', /צרפתית|french/],
  ['כלכלה', /כלכלה|economics/],
  ['פסיכולוגיה', /פסיכולוגי/],
  ['סוציולוגיה', /סוציולוגי/],
  ['תקשורת', /תקשורת|קולנוע/],
  ['אמנות', /אמנות|אומנות| art /],
  ['מוזיקה', /מוזיקה|מוסיקה|music/],
  ['תיאטרון', /תיאטרון|תאטרון|drama/],
  ['חינוך גופני', /חינוך גופני|ספורט|חנ ג| חנג | pe /],
  ['רובוטיקה', /רובוטיק/],
  ['אלקטרוניקה', /אלקטרוני/],
  ['משפטים', /משפטים/],
  ['גמרא', /גמרא|תלמוד/],
  ['חינוך', /חינוך/],
]

// Lower case; geresh, gershayim and quotes dropped so תנ"ך / תנ״ך / תנך and מתמ' / מתמ׳ meet.
export const fold = (s) =>
  String(s || '')
    .toLowerCase()
    .normalize('NFKC')
    .replace(/['׳״"`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

// One text -> a subject or ''. A Hebrew prefix letter (ב, ל, ה, ו, מ, ש, כ) before the word is allowed:
// "במתמטיקה", "לאנגלית", "והיסטוריה".
export function subjectIn(text) {
  const t = fold(text)
  if (!t) return ''
  const words = t.split(' ')
  // Padded with spaces, so a pattern can ask for a whole word (' מתמ ') where \b does not work on Hebrew letters.
  const variants = [` ${t} `, ` ${words.map((w) => (w.length > 3 && /^[בלהומשכ]/.test(w) ? w.slice(1) : w)).join(' ')} `]
  for (const [name, re] of SUBJECTS) if (variants.some((v) => re.test(v))) return name
  return ''
}

export function subjectOf(...texts) {
  if (!subjectsOn()) return ''
  for (const t of texts) {
    const s = subjectIn(t)
    if (s) return s
  }
  return ''
}

// A subject given by a source or a model, put into the one name we use. Unknown words are kept as given
// (trimmed), so a subject we have no pattern for (say "ניהול") still shows and still matches itself.
export function normalSubject(given) {
  if (!subjectsOn()) return ''
  const raw = String(given || '').replace(/\s+/g, ' ').trim().slice(0, 40)
  if (!raw) return ''
  return subjectIn(raw) || raw
}
