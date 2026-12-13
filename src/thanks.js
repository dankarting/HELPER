// "תודה" is answered the way a person answers it in WhatsApp: a ❤️ on the message, no text and no model call.
// Only a plain thanks (or a lone 👍/❤️/🙏), and never right after a question of ours, where "תודה" or 👍 may be his
// answer to it ("רוצה שאזכיר לך?" → "👍"): that goes to the model as before.
const THANKS = /^(?:(?:(?:אחלה|מעולה|סבבה|וואו|יופי|מושלם|תותח|אלוף)[\s,!]+)?(?:תודה|תודות|תנקס|thanks|thank you|thx|ty)(?:\s+(?:רבה|ענקית|אחי|אחלה|גבר|מלך|נשמה|יא מלך|לך|you))*|תודה תודה)[\s!.]*(?:[❤️🙏💙😊🙂👍🫶]|️)*$/iu
// Praise on its own is a thanks too ("תותח", "יא מלך").
const PRAISE = /^(?:(?:אתה )?(?:תותח|אלוף|מלך|יא מלך|יא תותח|יא אלוף|גבר|גאון|יא גבר|יא גאון)(?:\s+(?:אחי|על))?)[\s!.]*(?:[❤️🙏💙😊🙂👍🫶💪🔥]|️)*$/u
const EMOJI_ONLY = /^(?:[❤️🙏💙👍🫶]|️|\s)+$/u
// A laugh on its own ("חחחח", 😂, "lol") at something he was told: a 😂 back, as a friend reacts, not a text about it.
const LAUGH = /^(?:(?:ח{2,}|הה(?:ה)+|(?:ha){2,}h?|lol|lmao|xd)[\s!.]*|[😂🤣😆]\s*)+$/iu

const textOf = (content) => (typeof content === 'string' ? content : Array.isArray(content) ? content.map((p) => (typeof p === 'string' ? p : p?.text || '')).join(' ') : '')

// Did our last message end on a question? Then a short reply is probably his answer to it.
export function lastAskedQuestion(history = []) {
  const last = [...history].reverse().find((m) => m?.role === 'assistant')
  if (!last) return false
  const t = textOf(last.content).replace(/[\s\p{Extended_Pictographic}️]+$/u, '')
  return t.endsWith('?')
}

// The emoji to react with, or null when the message should go to the model.
export function thanksReaction(text, history = []) {
  const t = String(text || '').trim()
  if (!t || t.length > 40) return null
  const laugh = LAUGH.test(t)
  if (!laugh && !THANKS.test(t) && !PRAISE.test(t) && !EMOJI_ONLY.test(t)) return null
  if (lastAskedQuestion(history)) return null
  return laugh ? '😂' : '❤️'
}
