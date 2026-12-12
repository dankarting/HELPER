// node src/reaction-answer-selftest.js: 👍 on Helper's own question is a yes; nothing else changes.
import { createAskTracker } from './reaction-answer.js'

let passed = 0
let failed = 0
const ok = (cond, name) => {
  if (cond) passed++
  else {
    failed++
    console.log(`FAIL  ${name}`)
  }
}

let t = 1_000_000
const asks = createAskTracker({ now: () => t })
asks.asked('A1', 'קבעתי לשמונה. רוצה שאזכיר לך גם יום לפני? 🙂')
ok(asks.answerFor('👍', 'B2') === null, 'a reaction on another message is not an answer')
ok(asks.answerFor('❤️', 'A1') === null, 'a heart is not an answer')
const yes = asks.answerFor('👍🏽', 'A1')
ok(yes?.text === 'כן' && yes.question.includes('יום לפני'), 'a thumbs-up with a skin tone is a yes, with the question')
ok(asks.answerFor('👍', 'A1') === null, 'answered once only')

asks.asked('A2', 'לבטל את הפגישה עם דני?')
ok(asks.answerFor('👎', 'A2')?.text === 'לא', 'a thumbs-down is a no')
asks.asked('A3', 'לבטל?')
ok(asks.answerFor('✅', 'A3')?.text === 'כן', 'a check mark is a yes')

asks.asked('A4', 'קבעתי לך תזכורת לשמונה.')
ok(asks.answerFor('👍', 'A4') === null, 'a reply that asked nothing: a thumbs-up is just a thumbs-up')

asks.asked('A5', 'לשלוח?')
asks.asked('A6', 'סגור.')
ok(asks.answerFor('👍', 'A5') === null, 'only the last reply counts')

asks.asked('A7', 'לשלוח?')
t += 31 * 60000
ok(asks.answerFor('👍', 'A7') === null, 'after half an hour it is not an answer')
asks.asked(null, 'לשלוח?')
ok(asks.answerFor('👍', null) === null, 'no id, nothing to match')

t = 5_000_000
asks.asked('C1', 'לבטל את הפגישה?')
asks.offered('C2', '⏰ *תזכורת:* לקחת כביסה')
ok(asks.answerFor('👍', 'C1')?.text === 'כן', 'a reminder that lands after the question does not cancel it')
asks.offered('C3', 'דיברת כבר עם דני על השבוע הבא?')
ok(asks.answerFor('👍', 'C3')?.text === 'כן', 'a follow-up question Helper sent on its own can be answered with 👍')

console.log(`${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
