// "הלפר" from across the room: the words that wake HELPER, as the speech model writes them.
// The ear (ui/ear.js) hears each thing said in the room, this PC's own speech model writes it down, and only when it
// starts with HELPER's name does anything happen. Everything else is dropped at once: never logged, never kept, never
// sent anywhere. The audio never leaves this PC.
'use strict'

/** How the model writes the name: הלפר, הלפרר, האלפר, הלפה, הל פר, Helper. */
const NAMES = ['הלפר', 'הלפרר', 'האלפר', 'הלפור', 'הלפה', 'הלפא', 'הלבר', 'חלפר', 'helper', 'halper', 'hellper']
/** Said before the name: "היי הלפר", "הי הלפר", "יא הלפר", "אוקיי הלפר". */
const LEAD = ['היי', 'הי', 'הייי', 'יא', 'אוקיי', 'אוקי', 'אהלן', 'hey', 'hi', 'ok', 'okay']

const letters = (w) => String(w || '').toLowerCase().replace(/[^a-zא-ת]/g, '')

function close(a, b) {
  if (a === b) return true
  if (Math.abs(a.length - b.length) > 1 || a.length < 4) return false
  // One letter added, missing or changed.
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  return a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i)
}

/**
 * The text, when it calls HELPER: { rest } with what came after the name ('' when only the name was said), else null.
 * names: extra names the owner gave HELPER (settings.wakeNames).
 */
function matchWake(text, names = []) {
  const known = NAMES.concat((names || []).map(letters).filter((n) => n.length >= 3))
  // "הל פר" and "הל-פר": one word.
  const words = String(text || '').replace(/(^|\s)הל[\s-]+פר(?=[\s,.!?]|$)/g, '$1הלפר').trim().split(/\s+/).filter(Boolean)
  let at = 0
  if (words.length && LEAD.includes(letters(words[0]))) at = 1
  const name = letters(words[at])
  if (!name) return null
  // "להלפר", "והלפר" are not a call; only the name itself, first or after a greeting.
  if (!known.some((n) => close(name, n))) return null
  const rest = words.slice(at + 1).join(' ').replace(/^[\s,.!?:;-]+/, '').trim()
  return { rest }
}

/** Is it more than a filler after the name ("הלפר, אה")? */
function hasAsk(rest) {
  return letters(rest).length >= 3 && !/^(אה+|אמ+|כן|נו|שמע|תקשיב)$/.test(letters(rest))
}

/** The hint for the speech model while it listens for the name: it should write הלפר, not a near word. */
const WAKE_HINT = 'הלפר, תפתח את כרום. היי הלפר, מה השעה? הלפר תנגן שיר.'

module.exports = { matchWake, hasAsk, WAKE_HINT, NAMES }
