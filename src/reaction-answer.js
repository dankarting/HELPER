// A 👍 on Helper's own question is a yes, as it would be to a person. Before, a reaction only ever answered the
// approval prompt, so "רוצה שאזכיר לך גם מחר?" + 👍 was silently dropped. Only the last reply, only when it ended
// with a question, only for half an hour, and only a clear yes or no (a ❤️ is not an answer).
import { lastAskedQuestion } from './thanks.js'

const YES = ['👍', '✅', '👌', '✔']
const NO = ['👎', '❌', '✖']
const WINDOW = 30 * 60000
const bare = (e) => String(e || '').replace(/[\u{1F3FB}-\u{1F3FF}️]/gu, '')

export function createAskTracker({ now = () => Date.now() } = {}) {
  let last = null
  // The last chat answer, question or not, for a 👎 on it (dislikedFor).
  let answer = null
  return {
    // After a reply went out: remember it only if it asked him something.
    asked(id, reply) {
      last = id && lastAskedQuestion([{ role: 'assistant', content: String(reply || '') }]) ? { id, at: now(), text: String(reply) } : null
      answer = id ? { id, at: now(), text: String(reply || '') } : null
    },
    // A 👎 on the last answer (one that asked nothing) is what a person shows when it missed: it goes to the model as
    // a note, to ask in a few words what was wrong or fix what is clearly wrong. Only chat answers, not notices,
    // and once. null for anything else.
    dislikedFor(reaction, targetId) {
      if (!answer || !targetId || targetId !== answer.id || now() - answer.at > WINDOW || !NO.includes(bare(reaction))) return null
      if (last?.id === answer.id) return null
      const reply = answer.text
      answer = null
      return { text: '[הוא סימן 👎 על התשובה הזאת שלך: כנראה משהו בה לא נכון או לא מה שרצה. אם ברור לך מה הטעות, תקן בקצרה; אחרת שאל במשפט אחד מה לא טוב]', reply }
    },
    // A message Helper sent on its own ("בדקת כבר עם דני?"): it becomes the open question only if it asks one, so a
    // reminder that lands mid-conversation does not cancel the question the chat reply asked.
    offered(id, text) {
      if (id && lastAskedQuestion([{ role: 'assistant', content: String(text || '') }])) last = { id, at: now(), text: String(text) }
    },
    // 'כן' / 'לא' with the question, for a reaction on that question; null for anything else. Answers once.
    answerFor(reaction, targetId) {
      if (!last || !targetId || targetId !== last.id || now() - last.at > WINDOW) return null
      const e = bare(reaction)
      const said = YES.includes(e) ? 'כן' : NO.includes(e) ? 'לא' : null
      if (!said) return null
      const question = last.text
      last = null
      return { text: said, question }
    },
  }
}
