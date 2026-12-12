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
  return {
    // After a reply went out: remember it only if it asked him something.
    asked(id, reply) {
      last = id && lastAskedQuestion([{ role: 'assistant', content: String(reply || '') }]) ? { id, at: now(), text: String(reply) } : null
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
