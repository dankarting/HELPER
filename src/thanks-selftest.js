// node src/thanks-selftest.js: a plain thanks gets a ❤️, never a model call; an answer to our question does not.
import { thanksReaction, lastAskedQuestion } from './thanks.js'

let passed = 0
let failed = 0
const ok = (cond, name) => {
  if (cond) passed++
  else {
    failed++
    console.log(`FAIL  ${name}`)
  }
}
const said = (text) => [{ role: 'user', content: 'x' }, { role: 'assistant', content: text }]
const statement = said('קבעתי לך תזכורת לשמונה.')
const question = said('קבעתי. רוצה שאזכיר לך גם יום לפני? 🙂')

for (const t of ['תודה', 'תודה רבה', 'תודה!!', 'תודה אחי', 'תודה רבה אחי ❤️', 'thanks', 'Thank you!', 'תנקס', 'תודה 🙏', '👍', '❤️', '🙏🙏', 'אחלה תודה', 'מעולה, תודה!', 'וואו תודה', 'תותח', 'יא מלך!', 'אתה גאון 🔥'])
  ok(thanksReaction(t, statement) === '❤️', `"${t}" after a statement gets a ❤️`)
for (const t of ['תודה', '👍', 'תודה רבה'])
  ok(thanksReaction(t, question) === null, `"${t}" right after our question goes to the model`)
for (const t of ['תודה, ותזכיר לי גם מחר', 'תודה אבל זה לא מה שביקשתי', 'סבבה', 'אחלה', 'מושלם', 'תותח אבל תשנה לשעה 11', 'אחלה, תוסיף גם את אמא', 'כן', 'יאללה', 'לא תודה', 'תודה?', ''])
  ok(thanksReaction(t, statement) === null, `"${t}" goes to the model`)
ok(thanksReaction('תודה', []) === '❤️', 'thanks with no history gets a ❤️')
for (const t of ['חחח', 'חחחחחח', 'חחח!', '😂', '😂😂', '🤣', 'lol', 'hahaha', 'ההה'])
  ok(thanksReaction(t, statement) === '😂', `"${t}" after a statement gets a 😂`)
ok(thanksReaction('חחח', question) === null, 'a laugh right after our question goes to the model')
for (const t of ['חחח אבל ברצינות, מה עושים?', 'ח', 'חחח תזכיר לי מחר'])
  ok(thanksReaction(t, statement) === null, `"${t}" goes to the model`)
ok(lastAskedQuestion(question) && !lastAskedQuestion(statement), 'a question at the end is seen, past a trailing emoji')
ok(lastAskedQuestion([{ role: 'assistant', content: [{ type: 'text', text: 'לקבוע?' }] }]), 'content given as parts is read too')

console.log(`${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
