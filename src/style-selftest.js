// The style check set: replies written the way models tend to write, and what Naor should actually get.
// Every change to src/style.js or persona.md is checked against it. Offline, no model.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { polish, styleTells, humanError } from './style.js'

const CASES = [
  // [model wrote, sent]
  ['בטח! מחר 24°, בלי גשם ☀️', 'מחר 24°, בלי גשם ☀️'],
  ['כמובן! הנה הרשימה:\n• חלב\n• ביצים', 'הנה הרשימה:\n• חלב\n• ביצים'],
  ['שאלה מצוינת! התשובה היא 42.', 'התשובה היא 42.'],
  ['אשמח לעזור! המבחן ביום רביעי.', 'המבחן ביום רביעי.'],
  ['בשמחה 😊 קבעתי תזכורת ל-18:00.', 'קבעתי תזכורת ל-18:00.'],
  ['Sure! The build passed.', 'The build passed.'],
  ['המבחן זז ליום ד׳.\n\nעוד משהו?', 'המבחן זז ליום ד׳.'],
  ['שלחתי את המייל.\nתגיד אם צריך עוד משהו 🙂', 'שלחתי את המייל.'],
  ['389 ₪, ירד מ-430.\n\nאם תצטרך עוד משהו, אני כאן!', '389 ₪, ירד מ-430.'],
  ['סגרתי את התזכורת. במה עוד אוכל לעזור?', 'סגרתי את התזכורת.'],
  ['הנה הסיכום.\nמקווה שזה עוזר!', 'הנה הסיכום.'],
  ['בטח! הנה.\n\nיש עוד משהו שאוכל לעזור בו?', 'הנה.'],
  ['**שיעורי בית**\n- מתמטיקה: עמ׳ 12', '*שיעורי בית*\n• מתמטיקה: עמ׳ 12'],
  ['## שינויי מערכת\n- שיעור 1 מבוטל', '*שינויי מערכת*\n• שיעור 1 מבוטל'],
  ['ראה [האתר](https://example.com)', 'ראה האתר: https://example.com'],
  ['[https://a.co](https://a.co)', 'https://a.co'],
  ['המפה: ![מפת המסלול](https://a.co/m.png)', 'המפה: מפת המסלול: https://a.co/m.png'],
  ['![](https://a.co/x.png)', 'https://a.co/x.png'],
  ['הכתבה: https://ynet.co.il/a/1?utm_source=x&utm_medium=y', 'הכתבה: https://ynet.co.il/a/1'],
  ['https://shop.co/p?id=5&fbclid=abc#top', 'https://shop.co/p?id=5#top'],
  ['https://youtube.com/watch?v=abc&si=xyz', 'https://youtube.com/watch?v=abc'],
  ['https://a.co/s?q=utm_source', 'https://a.co/s?q=utm_source'],
  ['https://site.co/x?si=2', 'https://site.co/x?si=2'],
  ['- [ ] לקנות חלב\n- [x] לשלם חשבון', '☐ לקנות חלב\n☑ לשלם חשבון'],
  ['שורה ראשונה<br>שורה שנייה<br/>שלישית', 'שורה ראשונה\nשורה שנייה\nשלישית'],
  ['חלב &amp; ביצים&nbsp;בבוקר', 'חלב & ביצים בבוקר'],
  ['זה עולה 50 ₪ — כולל משלוח.', 'זה עולה 50 ₪, כולל משלוח.'],
  ['שורה\n\n\n\nשורה', 'שורה\n\nשורה'],
  ['---\nתוצאה', 'תוצאה'],
  ['__חשוב__: הגשה מחר', '_חשוב_: הגשה מחר'],
  ['פתיחה\n*בוקר*\n• שיעור\n*ערב*\n• אימון', 'פתיחה\n\n*בוקר*\n• שיעור\n\n*ערב*\n• אימון'],
  ['●שיעור\n▪ מבחן', '• שיעור\n• מבחן'],
  ['1) לפתוח\n2) ללחוץ', '1. לפתוח\n2. ללחוץ'],
  // Left alone
  ['מחר 24°, בלי גשם ☀️', 'מחר 24°, בלי גשם ☀️'],
  ['בטח שאני זוכר, אמרת שאתה שונא כוסברה 😂', 'בטח שאני זוכר, אמרת שאתה שונא כוסברה 😂'],
  ['שיעורים 1–2: כימיה מבוטל', 'שיעורים 1–2: כימיה מבוטל'],
  ['*כבר מודגש* וטוב', '*כבר מודגש* וטוב'],
  ['```js\n// **not bold** — keep\nconst a = 1\n```', '```js\n// **not bold** — keep\nconst a = 1\n```'],
  ['הנה הקוד:\n```\n- item\n```\nעוד משהו?', 'הנה הקוד:\n```\n- item\n```'],
  ['SKIP', 'SKIP'],
  ['בטח!', 'בטח!'],
  ['עוד משהו?', 'עוד משהו?'],
  ['בהצלחה במבחן! 🍀', 'בהצלחה במבחן! 🍀'],
]

// The passes added for the Instinct voice (STYLE_GUARD, on by default). Each new pattern comes with a near miss
// right after it that must pass untouched.
const GUARD_CASES = [
  ['בוודאי! קבעתי לך תזכורת למחר ב-8.', 'קבעתי לך תזכורת למחר ב-8.'],
  ['בוודאי שאני זוכר, אמרת שאתה שונא כוסברה.', 'בוודאי שאני זוכר, אמרת שאתה שונא כוסברה.'],
  ['אשמח לסייע! השיעור הראשון מחר ב-8:00.', 'השיעור הראשון מחר ב-8:00.'],
  ['הבנתי שאתה רוצה לדעת מה מזג האוויר מחר. 24° ובלי גשם.', '24° ובלי גשם.'],
  ['אני מבין שאתה עייף, אז נעשה את זה מהר.', 'אני מבין שאתה עייף, אז נעשה את זה מהר.'],
  ['הבנתי שאתה מחפש טיסה זולה.', 'הבנתי שאתה מחפש טיסה זולה.'],
  ['להלן התוצאות:\n• X ב-349 ₪\n• Y ב-399 ₪', '• X ב-349 ₪\n• Y ב-399 ₪'],
  ['להלן ההסבר: זה עובד כך.', 'להלן ההסבר: זה עובד כך.'],
  ['חשוב לציין שהמחיר לא כולל משלוח.', 'המחיר לא כולל משלוח.'],
  ['389 ₪. חשוב לציין כי זה לפני משלוח.', '389 ₪. זה לפני משלוח.'],
  ['חשוב לציין שם מלא בטופס.', 'חשוב לציין שם מלא בטופס.'],
  ['המבחן זז - כדאי להתחיל היום.', 'המבחן זז, כדאי להתחיל היום.'],
  ['טיסה תל אביב - לונדון ב-349 ₪', 'טיסה תל אביב - לונדון ב-349 ₪'],
  ['• כימיה - אין לי הגשה', '• כימיה - אין לי הגשה'],
  ['התשלום נכשל, צריך לנסות שוב 🙂', 'התשלום נכשל, צריך לנסות שוב'],
  ['מחר 24°, אפשר ים 😎', 'מחר 24°, אפשר ים 😎'],
  ['שלחתי לה.\nמקווה שעזרתי!', 'שלחתי לה.'],
  ['מקווה שעזרתי!', 'מקווה שעזרתי!'],
  ['קבעתי.\nאם יש עוד שאלות, אני כאן 😊', 'קבעתי.'],
  ['אם יש עוד שאלות על החומר, תשאל אותי במבחן החוזר', 'אם יש עוד שאלות על החומר, תשאל אותי במבחן החוזר'],
  ['מצאתי שני מועדים. האם תרצה שאקבע את הראשון?', 'מצאתי שני מועדים. תרצה שאקבע את הראשון?'],
  ['האם לקבוע לך תזכורת ל-8?', 'לקבוע לך תזכורת ל-8?'],
  ['האם ובתה הגיעו לפגישה?', 'האם ובתה הגיעו לפגישה?'],
  ['האם לקבוע לך תזכורת ל-8.', 'האם לקבוע לך תזכורת ל-8.'],
  ['התזכורת נשמרה בהצלחה ל-18:00.', 'התזכורת נשמרה ל-18:00.'],
  ['בוצע בהצלחה!', 'בוצע!'],
  ['עברת את המבחן בהצלחה רבה', 'עברת את המבחן בהצלחה רבה'],
  ['לסיכום, הזול ביותר הוא X ב-349 ₪.', 'הזול ביותר הוא X ב-349 ₪.'],
  ['כתבתי לסיכום, את כל הנקודות.', 'כתבתי לסיכום, את כל הנקודות.'],
  ['אני מצטער, אך אין לי גישה ליומן.', 'סליחה, אבל אין לי גישה ליומן.'],
  ['במידה ותרצה, אקבע את זה למחר.', 'אם תרצה, אקבע את זה למחר.'],
  ['צריך להירשם על מנת לקבל את ההנחה.', 'צריך להירשם כדי לקבל את ההנחה.'],
  ['זה תלוי במידה רבה במזג האוויר.', 'זה תלוי במידה רבה במזג האוויר.'],
  ['אינני יכול לגשת לקובץ הזה.', 'אני לא יכול לגשת לקובץ הזה.'],
  ['סגרתי את התור!!! נתראה מחר!!', 'סגרתי את התור! נתראה מחר!'],
  ['איני בטוח שזה נכון.', 'אני לא בטוח שזה נכון.'],
  ['המחיר הינו 50 שקל.', 'המחיר הוא 50 שקל.'],
  ['הקבצים הינם בתיקייה.', 'הקבצים הם בתיקייה.'],
  ['הינו בדרך אליך.', 'הינו בדרך אליך.'],
  ['הצהרת הינומה וגם אינניקה.', 'הצהרת הינומה וגם אינניקה.'],
]

let passed = 0
for (const [input, expected] of GUARD_CASES) {
  assert.equal(polish(input), expected, `guard polish(${JSON.stringify(input)})`)
  passed++
}
// STYLE_GUARD=off: the added passes stop; the earlier ones still run.
process.env.STYLE_GUARD = 'off'
assert.equal(polish('חשוב לציין שהמחיר לא כולל משלוח.'), 'חשוב לציין שהמחיר לא כולל משלוח.')
assert.equal(polish('בטח! מחר 24°.'), 'מחר 24°.')
delete process.env.STYLE_GUARD
passed += 2
for (const [input, expected] of CASES) {
  assert.equal(polish(input), expected, `polish(${JSON.stringify(input)})`)
  passed++
}
for (const [, expected] of CASES.slice(0, 20)) {
  assert.deepEqual(styleTells(expected), [], `still reads like a bot: ${expected}`)
  passed++
}
assert.ok(styleTells('כמודל שפה אני לא יכול').length > 0)
// A markdown table (pipes in WhatsApp) becomes one bullet per row.
assert.equal(polish('המשמרות:\n\n| יום | שעה |\n|---|---|\n| א | 10 |\n| ב | 12 |\n\nזה הכול.'), 'המשמרות:\n\n• א: 10\n• ב: 12\n\nזה הכול.')
assert.equal(polish('| שם | תפקיד | טלפון |\n| :--- | :---: | ---: |\n| דני | מנהל | 050 |\n| רון | | 052 |'), '• דני: תפקיד מנהל, טלפון 050\n• רון: טלפון 052')
assert.equal(polish('a | b, and | c | are not a table'), 'a | b, and | c | are not a table')
passed += 3
// LaTeX from a homework answer reads as plain math; prices with $ stay as they are.
assert.equal(polish('הפתרון: \\( x = \\frac{3}{4} \\)'), 'הפתרון: x = 3/4')
assert.equal(polish('$$x^2 + 2x \\cdot 3 = 10$$'), 'x² + 2x · 3 = 10')
assert.equal(polish('השטח הוא $\\sqrt{16} \\times 2 = 8$ סמ"ר, כש-$a$ הצלע'), 'השטח הוא √16 × 2 = 8 סמ"ר, כש-a הצלע')
assert.equal(polish('$x_{1} = \\frac{-b \\pm \\sqrt{b^2-4ac}}{2a}$'), 'x_1 = (-b ± √(b²-4ac))/2a')
assert.equal(polish('זה עולה $5 ועוד $10 משלוח'), 'זה עולה $5 ועוד $10 משלוח')
assert.equal(polish('```\necho $HOME $PATH=1\n```'), '```\necho $HOME $PATH=1\n```')
assert.equal(polish('תריץ `echo $HOME = $USER` בטרמינל'), 'תריץ `echo $HOME = $USER` בטרמינל')
passed += 7
assert.equal(polish('בוצע! שלחתי את ההודעה לדני'), 'שלחתי את ההודעה לדני')
assert.equal(polish('סגור, קבעתי למחר ב-9.'), 'סגור, קבעתי למחר ב-9.')
assert.equal(polish('~~ישן~~ חדש'), '~ישן~ חדש')
passed += 3
passed++
for (const [err, want] of [
  [new Error('LLM HTTP 503: upstream'), /עמוס/],
  [new Error('LLM HTTP 401: bad key'), /המפתח/],
  [new Error('LLM HTTP 403: {"error":{"message":"Key limit exceeded (total limit)","code":403}}'), /מגבלת ההוצאה/],
  [new Error('LLM HTTP 402: {"error":{"message":"This request requires more credits"}}'), /נגמר הקרדיט/],
  [new Error('LLM HTTP 403: forbidden'), /המפתח של מודל ה-AI לא עובד/],
  [new Error('fetch failed'), /שירות חיצוני/],
  [new Error('Google HTTP 500: x'), /שירות חיצוני/],
  [new Error('החשבון לא מחובר'), /^החשבון לא מחובר$/],
  [new Error('Cannot read properties of undefined'), /משהו (?:השתבש|נתקע)/],
]) {
  assert.match(humanError(err), want)
  passed++
}
// The voice card (persona.voice.md, last in the system prompt): every "good" example must pass the same checks,
// and at least half the "bad" ones must be caught, so the card and the checks keep agreeing.
const card = fs.readFileSync(new URL('../persona.voice.md', import.meta.url), 'utf8')
const pairs = [...card.matchAll(/^- "(.+?)" → "(.+?)"/gm)]
assert.ok(pairs.length >= 5, 'the voice card has its bad/good examples')
for (const [, , good] of pairs) {
  assert.deepEqual(styleTells(good), [], `voice card example reads like a bot: ${good}`)
  assert.equal(polish(good), good, `polish changes a good example: ${good}`)
  passed += 2
}
assert.ok(pairs.filter(([, bad]) => styleTells(bad).length).length * 2 >= pairs.length, 'most bad examples are caught')
passed++
const personas = ['persona.md', 'persona.short.md', 'persona.voice.md'].map((name) => ({
  name,
  text: fs.readFileSync(new URL(`../${name}`, import.meta.url), 'utf8'),
}))
for (const { name, text } of personas) {
  for (const phrase of ['homework is his call', 'gemini_spark', 'classroom_assignments', 'drive_search', '10th-grade level', 'conversation summary', 'live exam']) {
    assert.ok(text.includes(phrase), `${name} missing ${phrase}`)
  }
  passed++
}
const shortPersona = personas.find((f) => f.name === 'persona.short.md').text
const teachingLine = shortPersona.split('\n').find((line) => line.startsWith('TEACHING'))
assert.ok(shortPersona.indexOf('\nHOMEWORK:') < shortPersona.indexOf('\nVOICE'), 'homework is its own line above the voice rules')
assert.ok(teachingLine && !teachingLine.includes('gemini_spark') && !teachingLine.includes('homework is his call'), 'teaching no longer carries the homework rule')
const fullPersona = personas.find((f) => f.name === 'persona.md').text
assert.ok(fullPersona.indexOf('### 1.1 Homework') < fullPersona.indexOf('## 2. Your voice'), 'homework sits near the top of the full persona')
const voicePersona = personas.find((f) => f.name === 'persona.voice.md').text
assert.ok(voicePersona.indexOf('HOMEWORK:') < voicePersona.indexOf('Bad, then good'), 'the voice check states homework before the tone examples')
passed += 3
console.log(`${passed} בדיקות עברו, 0 נכשלו (${CASES.length} הודעות בסט)`)

// Discord and the Bird number answer a failure the same way WhatsApp does, never with the raw error.
for (const f of ['discord.js', 'discord-commands.js', 'bird.js']) {
  const src = fs.readFileSync(new URL(`./${f}`, import.meta.url), 'utf8')
  assert.ok(!/משהו השתבש: \$\{e\.message\}/.test(src) && /humanError\(e\)/.test(src), `${f}: a failure reaches him in plain words`)
}
console.log('✔ Discord and Bird failures are in plain words')
