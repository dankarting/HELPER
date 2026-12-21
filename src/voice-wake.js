// "היי הלפר" in a Discord call with other people (Naor asked on Dec 21). Alone with Helper, every sentence of his is
// for Helper, as before. With someone else in the room he is mostly talking to them, so Helper answers only a sentence
// that calls it by name near its start ("הלפר", "היי הלפר", "בוט", "היי בוט"), and for a short while after its own
// answer (DISCORD_WAKE_WINDOW seconds, default 20) a follow-up needs no name. Only his voice is ever heard, as before.
// Speech-to-text often writes the name as "אלפר" or "הלפר" or in English, so those count too. DISCORD_WAKE=off:
// every sentence is for Helper even with others in the room.
import { config } from './config.js'

const NAME = '(?:ה|א)?לפר|הלפ(?:ע)?ר|helper|בוט|bot'
const HEY = '(?:היי|הי|הו+י|יו|אהלן|שלום|hey|hi|hello|yo|ok|אוקיי|אוקי)'
const END = '(?=$|[\\s,.!?:;־-])'
// The name as one of the first three words, with an optional greeting right before it.
const WAKE = new RegExp(`^((?:\\S+\\s+){0,2}?)(?:${HEY}[\\s,]+)?(?:${NAME})${END}[\\s,.!?:;־-]*`, 'iu')

// { called, rest }: whether the sentence calls Helper, and what is left once the call is taken off.
export function wakeWord(text) {
  const t = String(text || '').trim()
  const m = t.match(WAKE)
  if (!m) return { called: false, rest: t }
  const before = m[1].trim()
  // Words before the name must be a greeting, not the start of a sentence about something else ("שאלתי את הבוט").
  if (before && !new RegExp(`^(?:${HEY}[\\s,]*)+$`, 'iu').test(before)) return { called: false, rest: t }
  return { called: true, rest: t.slice(m[0].length).trim() }
}

// What to do with one sentence: { answer: false } to stay quiet, or { answer: true, text } to ask Helper.
// text '' means he only called it ("היי הלפר"): Helper says it is listening.
export function wakeGate(text, { others = 0, until = 0, now = Date.now() } = {}) {
  if (!config.discordWake || !others) return { answer: true, text }
  const { called, rest } = wakeWord(text)
  if (called) return { answer: true, text: rest }
  if (now < until) return { answer: true, text }
  return { answer: false }
}

export const wakeWindowMs = () => (config.discordWakeWindow || 0) * 1000
