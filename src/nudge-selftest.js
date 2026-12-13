// "נו?" while an answer is being worked on is answered at once with where it stands (src/nudge.js).
import assert from 'node:assert/strict'
import { isNudge, stepLabel, progressLine } from './nudge.js'

let passed = 0
const ok = (cond, msg) => (assert.ok(cond, msg), passed++)

for (const t of ['נו', 'נו?', 'נו??', '?', '???', 'מה קורה?', 'אתה שם?', 'מה אתה עושה', 'כמה עוד?', 'עדיין?', ' נו כבר! '])
  ok(isNudge(t), `nudge: ${t}`)
for (const t of ['', 'מה קורה עם הטיסה של מחר?', 'תעשה לי סיכום', 'כן', 'לא', 'שלום', 'מה השעה?', 'נו, תוסיף גם את אמא'])
  ok(!isNudge(t), `not a nudge: ${t}`)

ok(stepLabel('gmail_search') === 'בודק במייל', 'a mail search is the mail, not the web')
ok(stepLabel('memory_search') === 'בודק מה אני זוכר', 'a memory search is memory')
ok(stepLabel('web_search') === 'מחפש ברשת', 'web')
ok(stepLabel('lookup_weather') === 'בודק מזג אוויר' && stepLabel('get_weather') === 'בודק מזג אוויר', 'weather')
ok(stepLabel('lookup_news_topic') === 'קורא חדשות' && stepLabel('get_news') === 'קורא חדשות', 'news')
ok(stepLabel('track_package') === 'בודק את המשלוח', 'package')
ok(stepLabel('ask_gemini') === 'מתייעץ עם Gemini' && stepLabel('instinct_chat') === 'מדבר עם Instinct', 'other assistants')
ok(stepLabel('sheets_edit') === 'עובד על הקובץ' && stepLabel('read_file') === 'עובד על הקובץ', 'files')
ok(stepLabel('lookup_read_page') === 'מחפש ברשת', 'reading a page is the web')
ok(stepLabel('fun_dice') === '', 'an instant tool is not named')
ok(isNudge('נתקעת?') && isNudge('למה זה לוקח כל כך הרבה זמן?') && isNudge('אתה חי?'), 'stuck and slow nudges')
ok(!isNudge('נתקעתי עם המטלה במתמטיקה'), 'his own stuck is a message')
ok(stepLabel('calendar_list') === 'בודק ביומן', 'calendar')
ok(stepLabel('pc_screenshot') === 'עובד במחשב', 'pc')
ok(stepLabel('some_unknown_tool') === '' && stepLabel(undefined) === '', 'an unknown tool is not named')

const now = 1_000_000_000
ok(progressLine({ started: now - 5000 }, now) === 'רגע, עובד על זה.', 'just started, nothing called yet')
ok(progressLine({ started: now - 5000, step: { name: 'web_search' } }, now) === 'רגע, מחפש ברשת.', 'just started, searching')
ok(progressLine({ started: now - 3 * 60000, step: { name: 'gmail_read' } }, now) === 'עוד עליו, כבר 3 דקות. עכשיו בודק במייל.', 'minutes and the step')
ok(progressLine({ started: now - 70000 }, now) === 'עוד עליו, כבר דקה. אני כאן.', 'one minute, no known step')
ok(progressLine({ started: now - 125 * 60000 }, now) === 'עוד עליו, כבר שעתיים. אני כאן.', 'hours, not 125 minutes')
ok(progressLine({ started: now - 5000 }, now, { queued: 1 }) === 'רגע, עובד על זה. אחר כך אגיע גם להודעה ששלחת אחרי.', 'a message waiting behind it is mentioned')
ok(progressLine({ started: now - 5000 }, now, { queued: 0 }) === 'רגע, עובד על זה.', 'nothing waiting: nothing added')
ok(!/[a-z_]{4,}/.test(progressLine({ started: now - 120000, step: { name: 'zz_internal' } }, now)), 'no raw tool name reaches him')

console.log(`nudge selftest: ${passed} passed`)
