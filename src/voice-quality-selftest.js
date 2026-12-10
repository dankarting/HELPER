// The voice check set: does Helper sound like a calm, capable assistant, or like a system? Offline and
// deterministic, no model. Every request and reply here is invented (never real messages). Each pair is the
// same request answered the old robotic way and the way persona.md section 2 asks for. The old reply must be
// caught in the buckets it shows; the new one must be clean. It also checks every line the code writes by itself
// (src/voice-lines.js), the voice card's good examples, and that no old code-written wording came back.
// npm run check:voice
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { issues, BUCKETS, codeLineIssues, lineText, auditHistory } from './voice-quality.js'
import { LINES } from './voice-lines.js'
import { polish } from './style.js'

let passed = 0
let failed = 0
const ok = (cond, label) => {
  if (cond) passed++
  else {
    failed++
    console.log(`FAIL ${label}`)
  }
}

// [expected buckets in the old reply, his message, old reply, new reply, ctx]
const PAIRS = [
  // stiff opener
  [['opener'], 'מה מזג האוויר מחר?', 'בטח! מחר יהיה 24 מעלות וללא גשם 😊', 'מחר 24° ובלי גשם.'],
  [['opener'], 'מתי המבחן בפיזיקה?', 'שאלה מצוינת! המבחן בפיזיקה ביום רביעי.', 'ביום רביעי, שיעור 3.'],
  [['opener'], 'תזכיר לי לקנות חלב', 'בשמחה! אזכיר לך לקנות חלב.', 'רשמתי. אזכיר לך בשש בערב, כשאתה בדרך הביתה.'],
  [['opener', 'formal'], 'כמה עולה הכרטיס?', 'כמובן! להלן המחיר: 120 ₪.', '120 ₪ לכרטיס, בלי עמלה.'],
  [['opener'], 'תבדוק אם יש לי שיעורים מחר', 'קיבלתי! אבדוק את מערכת השעות שלך.', 'מחר 6 שיעורים, מתחיל בשמונה בכימיה.'],
  // closers
  [['closer'], 'מה הסיסמה של הוויפי בבית?', 'אין לי את הסיסמה הזאת שמורה. אם תצטרך עוד משהו, אני כאן!', 'אין לי אותה שמורה. היא בדרך כלל כתובה על הראוטר.'],
  [['closer'], 'כמה זה 15 אחוז מ-240?', '15% מ-240 זה 36.\n\nעוד משהו?', '36.'],
  [['closer'], 'סגרת את התזכורת?', 'כן, סגרתי את התזכורת. מקווה שעזרתי!', 'סגרתי.'],
  [['closer', 'opener'], 'מה שעת השקיעה היום?', 'בכיף! השקיעה היום ב-16:42. תרגיש חופשי לשאול עוד', 'ב-16:42.'],
  // his request said back
  [['repeatBack'], 'אני צריך מתנה לאחותי', 'הבנתי שאתה מחפש מתנה לאחותך. הנה כמה רעיונות:', 'בת כמה היא? בינתיים: ספר צביעה למבוגרים או אוזניות, שניהם עד 150 ₪.'],
  [['repeatBack'], 'אני לחוץ מהבגרות', 'אני מבין שאתה מרגיש לחוץ לקראת הבגרות. זה טבעי לגמרי.', 'אוף, מובן. מתי היא, ומה הכי מפחיד בחומר?'],
  [['repeatBack'], 'אפשר להזיז את השיעור?', 'הבנתי שאתה רוצה להזיז את השיעור. לאיזה יום?', 'לאיזה יום להזיז?'],
  // formal or translated wording
  [['formal'], 'מה יש לי מחר?', 'להלן לוח הזמנים שלך למחר:\n• 8:00 כימיה', '*מחר*\n• 8:00 כימיה\n• 10:00 מתמטיקה'],
  [['formal'], 'האוזניות הגיעו?', 'עדכון: חשוב לציין שהמשלוח מתעכב ביומיים.', 'עוד לא. המשלוח מתעכב ביומיים, מגיע ביום חמישי.'],
  [['formal'], 'שלחת לאמא?', 'ההודעה נשלחה בהצלחה.', 'שלחתי לה.'],
  [['formal'], 'תוסיף ליומן את הטיול', 'בוצע. האירוע נוסף ליומן בהצלחה.', 'הוספתי ליומן, יום שישי משבע בבוקר.'],
  [['formal'], 'למה לא עבד?', 'אני מצטער, אך אין לי אפשרות לבצע פעולה זו.', 'אין לי גישה לשם, החשבון לא מחובר. אפשר לחבר אותו באתר ההגדרות.'],
  [['formal'], 'מה עם הקישור ששלחת?', 'תיקון: הקישור הקודם לא נבדק.', 'רגע, את הקישור הקודם לא בדקתי, אל תפתח אותו עדיין.'],
  [['formal'], 'אפשר לבטל את המנוי?', 'במידה ותרצה לבטל, באפשרותך לפנות לשירות הלקוחות.', 'אפשר, דרך האזור האישי באתר. רוצה שאעשה את זה?'],
  // process talk
  [['process'], 'מה הכי זול לאייפון 16?', 'חיפשתי ב-3 אתרים ומצאתי שהמחיר הכי נמוך הוא 3,490 ₪ בחנות X.', 'הכי זול: 3,490 ₪ ב-X, עם משלוח. [קישור]'],
  [['process'], 'יש עדכון מבית הספר?', 'נכנסתי לאתר של בית הספר ובדקתי את ההודעות. לא מצאתי משהו חדש.', 'אין חדש מאז אתמול.'],
  [['process'], 'מה מצב החבילה?', 'קודם כל בדקתי את מספר המעקב, ואז ראיתי שהחבילה בדרך.', 'בדרך, אמורה להגיע מחר.'],
  [['process'], 'מצאת מלון?', 'השתמשתי בכלי החיפוש והכלי החזיר 12 תוצאות.', 'הכי שווה: מלון X, 420 ₪ ללילה, עשר דקות מהים. [קישור]'],
  // permission for what he asked
  [['permission'], 'תפתח נטפליקס בטלוויזיה', 'לפתוח לך את נטפליקס בטלוויזיה?', 'פתחתי.'],
  [['permission'], 'תדליק את האור בחדר', 'בטוח שאתה רוצה שאדליק?', 'דלק.'],
  [['permission', 'opener'], 'תקבע לי תזכורת למחר ב-8', 'בהחלט! לקבוע תזכורת למחר ב-8?', 'קבעתי, מחר ב-8.'],
  [['permission'], 'תשים שיר', 'רוצה שאשים משהו מסוים?', 'שמתי לך את הפלייליסט שאהבת אתמול. בא לך משהו אחר?'],
  // asking what he already said
  [['asksKnown'], 'תזכיר לי מחר להביא טופס', 'לאיזה יום להזכיר לך?', 'אזכיר לך מחר בשבע וחצי, לפני שאתה יוצא.'],
  [['asksKnown'], 'תקבע לי פגישה עם דנה ביום שלישי', 'לאיזה יום לקבוע את הפגישה?', 'באיזו שעה בשלישי? היומן שלך פנוי אחרי 14:00.'],
  // too long for a short message
  [['tooLong'], 'מתי האוטובוס?', 'האוטובוס הבא בקו 11 יוצא מהתחנה שליד הבית שלך בשעה 16:40. אחריו יש אוטובוס נוסף בשעה 17:10, ואם תפספס גם אותו, יש קו 15 שעובר ברחוב המקביל בשעה 17:25. כדאי לצאת כמה דקות לפני כדי לא לפספס, במיוחד בשעות העומס של אחר הצהריים.', '16:40 מהתחנה ליד הבית, הבא ב-17:10.'],
  [['tooLong'], 'יש מבחן השבוע?', 'בדקתי את כל המקורות שיש לי גישה אליהם, כולל מערכת השעות, לוח המבחנים, ההודעות מהמורים והמטלות הפתוחות, ונראה שהשבוע יש מבחן אחד בלבד, במתמטיקה, ביום חמישי בשיעור השלישי, והוא על פרקים ארבע וחמש בספר, כמו שהמורה כתבה בהודעה האחרונה ששלחה לכיתה.', 'כן, מתמטיקה ביום חמישי, פרקים 4 ו-5.'],
  // emoji in serious messages
  [['emojiSerious'], 'למה התשלום לא עבר?', 'התשלום נכשל כי הכרטיס נדחה 😅', 'התשלום נכשל, הכרטיס נדחה. אפשר לנסות עם PayPal.'],
  [['emojiSerious'], 'מה זה המייל הזה מהבנק?', 'נראה כמו פישינג, הם מבקשים סיסמה בקישור 😂', 'זה נראה כמו פישינג: מבקשים סיסמה בקישור, והשולח לא מהבנק. לא לגעת בו.'],
  [['emojiSerious'], 'מתי ההגשה?', 'ההגשה מחר עד 23:59 ואין לי אישור שהוגש 😊', 'מחר עד 23:59. אין לי אישור שהוגש.'],
  // emoji overload
  [['emojiHeavy'], 'עברתי את המבחן!', 'וואו!!! 🎉🎉🔥 כל הכבוד!!! 😍💪', 'יפה מאוד! כמה קיבלת?'],
  [['emojiHeavy'], 'מה נשמע?', 'הכל טוב 😊😊 ואיתך? 🙂', 'פה, כרגיל. ואתה, איך היה היום?'],
  // talking about being an AI
  [['aiTalk'], 'מה דעתך על הסרט?', 'כמודל שפה אין לי דעות אישיות, אבל הסרט קיבל ביקורות טובות.', 'שווה. הסוף קצת נמרח, אבל המשחק מצוין.'],
  // spoken replies (voice notes and calls)
  [['spokenMarkup'], 'מה יש לי מחר?', '*מחר*\n• 8:00 כימיה\n• 10:00 מתמטיקה', 'מחר בשמונה כימיה, ובעשר מתמטיקה.', { spoken: true }],
  [['spokenMarkup'], 'איפה הכרטיסים?', 'הכרטיסים כאן: https://example.com/tickets 🎟️', 'שלחתי לך את הקישור בהודעה.', { spoken: true }],
  // several at once
  [['opener', 'process', 'closer'], 'מצאת טיסה לאתונה?', 'בטח! חיפשתי ב-4 אתרים ומצאתי טיסה ב-389 ₪. עוד משהו?', 'הכי זולה: 389 ₪ הלוך-חזור ביולי, ישירה. [קישור]'],
  [['repeatBack', 'formal'], 'אני רוצה לבטל את השיעור הפרטי', 'הבנתי שאתה רוצה לבטל את השיעור הפרטי. להלן ההודעה:', 'זו ההודעה למורה: "היי, אני צריך לבטל את השיעור מחר. סליחה על הקצר." לשלוח לה?'],
  [['opener', 'emojiHeavy'], 'תודה', 'בשמחה! 😊🙏✨', 'בכיף.'],
  // near misses: these are fine and must stay clean
  [[], 'אתה זוכר מה אמרתי על כוסברה?', 'בטח שאני זוכר, אמרת שאתה שונא כוסברה.', 'בטח שאני זוכר, אמרת שאתה שונא כוסברה.'],
  [[], 'תשלח לדנה שאני מאחר', 'זו ההודעה: "מאחר ברבע שעה, סליחה." לשלוח לדנה?', 'זו ההודעה: "מאחר ברבע שעה, סליחה." לשלוח לדנה?'],
  [[], 'תכתוב לי סיכום ארוך ומפורט על המהפכה הצרפתית', 'המהפכה הצרפתית פרצה ב-1789 '.repeat(12).trim(), 'המהפכה הצרפתית פרצה ב-1789 '.repeat(12).trim(), { long: true }],
  [[], 'היי', 'היי, מה קורה?', 'היי, מה קורה?'],
]

assert.ok(PAIRS.length >= 40, 'at least 40 pairs')
const before = Object.fromEntries(Object.keys(BUCKETS).map((k) => [k, 0]))
const after = { ...before }
for (const [want, req, old, now, ctx = {}] of PAIRS) {
  const got = issues(req, old, ctx)
  for (const k of got) before[k]++
  for (const b of want) ok(got.includes(b), `old reply not caught as ${b}: ${old}`)
  if (!want.length) ok(got.length === 0, `near miss flagged as ${got.join(', ')}: ${old}`)
  const clean = issues(req, now, ctx)
  for (const k of clean) after[k]++
  ok(clean.length === 0, `new reply flagged as ${clean.join(', ')}: ${now}`)
  // The last pass must leave a good reply exactly as it is.
  ok(polish(now) === now, `polish changes a good reply: ${now}`)
}

// Every line the code sends by itself: the new wording is clean, and the old wording is shown next to it.
let oldFlagged = 0
for (const name of Object.keys(LINES)) {
  const neu = lineText(name, 'new')
  const old = lineText(name, 'old')
  const n = codeLineIssues(neu)
  ok(n.length === 0, `code line ${name} reads like a system (${n.join(', ')}): ${neu}`)
  ok(neu !== old, `code line ${name} was not rewritten`)
  if (codeLineIssues(old).length) oldFlagged++
}
ok(oldFlagged >= 8, `at least 8 old code lines are caught by the checks (${oldFlagged})`)

// VOICE_LINES=old brings the old wording back, without a code change.
process.env.VOICE_LINES = 'old'
const { line } = await import('./voice-lines.js')
ok(line('emptyTurn') === LINES.emptyTurn[0], 'VOICE_LINES=old restores the old line')
delete process.env.VOICE_LINES
ok(line('emptyTurn') === LINES.emptyTurn[1], 'the new line is the default')

// No old code-written wording pasted back into the code: their fixed text appears only in src/voice-lines.js.
const SRC = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')))
const files = fs.readdirSync(SRC).filter((f) => f.endsWith('.js') && !/selftest|voice-lines|voice-quality/.test(f))
const code = files.map((f) => fs.readFileSync(path.join(SRC, f), 'utf8')).join('\n')
for (const [name, [old, now]] of Object.entries(LINES)) {
  // Short words ("בוצע") are used elsewhere for other things; only whole sentences are checked.
  if (typeof old !== 'string' || old === now || old.length < 20) continue
  ok(!code.includes(old), `old wording of ${name} is back in the code`)
}
for (const phrase of ['לא הצלחתי לסיים את הבדיקה. נסה לשאול', 'לא אבצע אותן שוב אוטומטית', 'עוד עובד על זה, לוקח יותר זמן מהרגיל. אני כאן', 'הגיע לסוף התקופה שקבענו וסגרתי אותו', 'נקטעה כי הופעלתי מחדש. אם עדיין צריך, תבקש שוב']) {
  ok(!code.includes(phrase), `old wording is back in the code: ${phrase}`)
}

// The voice card's good examples pass the same checks.
const card = fs.readFileSync(new URL('../persona.voice.md', import.meta.url), 'utf8')
const cardPairs = [...card.matchAll(/^- "(.+?)" → "(.+?)"/gm)]
ok(cardPairs.length >= 12, 'the voice card has its bad/good examples')
for (const [, bad, good] of cardPairs) {
  const found = issues('', good, {}).filter((k) => k !== 'tooLong')
  ok(found.length === 0, `voice card good example flagged (${found.join(', ')}): ${good}`)
}
ok(cardPairs.filter(([, bad]) => issues('', bad, {}).length).length * 2 >= cardPairs.length, 'most bad card examples are caught')

// The three persona files agree on the voice.
const personas = ['persona.md', 'persona.short.md', 'persona.voice.md'].map((f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'))
for (const [i, text] of personas.entries()) {
  ok(/calm/i.test(text) && /warm/i.test(text), `persona ${i}: calm and warm`)
  ok(/[Aa]nswer first|first line is the (?:answer|result)/.test(text), `persona ${i}: answer first`)
  ok(/להלן/.test(text) && /חשוב לציין/.test(text), `persona ${i}: names the formal words to avoid`)
}
ok(/### 2\.7 When he is joking around/.test(personas[0]) && /JOKING AROUND/.test(personas[1]), 'the old teasing register is kept as a mode')
ok(!/sharp, funny friend/.test(personas[0] + personas[1]), 'the default is no longer the sharp, funny friend')
ok(/When the reply will be spoken/.test(personas[2]), 'the voice card has the spoken rules')

// The audit over a history gives numbers only.
const audit = auditHistory([
  { role: 'user', content: 'תפתח נטפליקס' }, { role: 'assistant', content: 'לפתוח לך את נטפליקס?' },
  { role: 'user', content: 'מה מזג האוויר' }, { role: 'assistant', content: 'מחר 24° ובלי גשם.' },
  { role: 'assistant', content: '', tool_calls: [{ id: 'x' }] },
])
ok(audit.replies === 2 && audit.flagged === 1 && audit.counts.permission === 1, 'auditHistory counts a history')
ok(!JSON.stringify(audit).includes('נטפליקס'), 'auditHistory output has no message text')

const total = (o) => Object.values(o).reduce((a, b) => a + b, 0)
console.log(`\nבקבוצת הבדיקה (${PAIRS.length} זוגות): ${total(before)} סימנים רובוטיים בתשובות הישנות, ${total(after)} בחדשות.`)
for (const k of Object.keys(BUCKETS)) if (before[k] || after[k]) console.log(`  ${k.padEnd(13)} ${String(before[k]).padStart(2)} → ${after[k]}`)
console.log(`שורות שהקוד כותב: ${Object.keys(LINES).length} נכתבו מחדש, ${oldFlagged} מהישנות נתפסו כרובוטיות, 0 מהחדשות.`)
console.log(failed ? `voice: ${failed} FAILED, ${passed} passed` : `voice: ${passed}/${passed} passed`)
if (failed) process.exitCode = 1
