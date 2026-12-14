// Hearing him right. Voice notes are transcribed by Whisper (STT_MODEL) or ElevenLabs Scribe, and a transcript can
// hear one word as another ("נאור" as "נהור", a friend's name as a common word). This file is everything Helper does
// to cut that down, at no extra cost:
// - the language hint (Hebrew by default), so a short note is not taken for another language;
// - a word list for Whisper: his name, Helper's, the people and places he talks about (src/entities.js), and words
//   he once corrected, so names come out as he says them;
// - cleaning what speech models invent on silence (subtitle credits, a phrase repeated over and over);
// - with Whisper, marking the parts it was unsure of, so the model asks instead of guessing;
// - remembering a mishearing he corrects (heard_fix), and pointing it out the next time it comes up.
// HEARING_BOOST=off turns all of it off. STT_LANGUAGE=auto drops the language hint only.
import { config } from './config.js'
import { state, save } from './store.js'

export const hearingOn = () => String(process.env.HEARING_BOOST || '').toLowerCase() !== 'off'
export function sttLanguage() {
  if (!hearingOn()) return ''
  const v = String(process.env.STT_LANGUAGE ?? 'he').trim()
  return !v || /^(off|auto)$/i.test(v) ? '' : v
}

const MAX_TERMS = 40
const MAX_PROMPT = 220 // Whisper reads ~224 tokens of prompt; Hebrew takes more tokens per letter, so stay short.
const MAX_FIXES = 40
const MAX_WORD = 30

const store = () => {
  state.hearing ??= { fixes: [] }
  state.hearing.fixes ??= []
  return state.hearing
}
const clip = (v) => String(v ?? '').replace(/[\n\r"״]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_WORD)

// The words most worth hearing right: words he corrected, his name and Helper's, then the people and places he
// talked about most recently.
export function vocabulary({ entities = state.entities || [], owner = config.ownerName, fixes = store().fixes } = {}) {
  const out = []
  const seen = new Set()
  const add = (w) => {
    w = clip(w)
    if (w.length < 2 || seen.has(w)) return
    seen.add(w)
    out.push(w)
  }
  for (const f of [...fixes].reverse()) add(f.meant)
  add(owner)
  add('הלפר')
  const ranked = [...entities].sort((a, b) => (b.lastUsed || b.updated || 0) - (a.lastUsed || a.updated || 0) || (b.uses || 0) - (a.uses || 0))
  for (const e of ranked) {
    add(e.name)
    for (const a of e.aliases || []) add(a)
    if (out.length >= MAX_TERMS) break
  }
  return out.slice(0, MAX_TERMS)
}

// Whisper takes its prompt as the text that came before, so it reads like the start of a transcript with names.
export function hearingPrompt({ terms = vocabulary(), owner = config.ownerName } = {}) {
  if (!hearingOn()) return ''
  const head = `הודעה קולית בעברית${owner ? ` מ${owner}` : ''} להלפר.`
  const list = []
  for (const t of terms) {
    if (`${head} שמות: ${[...list, t].join(', ')}.`.length > MAX_PROMPT) break
    list.push(t)
  }
  return list.length ? `${head} שמות: ${list.join(', ')}.` : head
}

// What speech models write on silence or noise: subtitle credits from the videos they learned on.
const CREDITS = [
  /(?:^|[.!?]\s*)(?:תרגום|תורגם|כתוביות|תמלול)(?: וכתוביות)?(?:\s+(?:על ידי|ע["״]י|:))\s*\S.{0,40}$/u,
  /(?:^|[.!?]\s*)תודה (?:רבה )?(?:שצפיתם|על הצפייה|לצפייה)[.!]?$/u,
  /(?:^|[.!?]\s*)(?:הירשמו לערוץ|אל תשכחו (?:לעשות )?(?:לייק|מנוי|להירשם)).{0,60}$/u,
  /(?:^|[.!?]\s*)(?:subtitles|captions|transcribed|translated) by\s.{0,40}$/iu,
]

// A phrase of up to six words said four or more times in a row is a model stuck in a loop: kept once.
function collapseLoops(text) {
  const words = text.split(/\s+/)
  if (words.length < 8) return text
  const norm = (w) => w.replace(/[.,!?،]+$/u, '')
  const out = []
  let i = 0
  while (i < words.length) {
    let cut = false
    for (let n = 1; n <= 6 && i + n * 4 <= words.length; n++) {
      const gram = words.slice(i, i + n).map(norm).join(' ')
      let k = 1
      while (i + (k + 1) * n <= words.length && words.slice(i + k * n, i + (k + 1) * n).map(norm).join(' ') === gram) k++
      if (k >= 4) {
        out.push(...words.slice(i, i + n))
        i += k * n
        cut = true
        break
      }
    }
    if (!cut) out.push(words[i++])
  }
  return out.join(' ')
}

export function cleanHeard(text) {
  let t = String(text || '').trim()
  if (!t || !hearingOn()) return t
  t = collapseLoops(t)
  // Whisper sometimes writes back its own prompt on a quiet clip (hearingPrompt above).
  t = t.replace(/הודעה קולית בעברית[^.\n]{0,30}להלפר\.?/gu, '').replace(/שמות:[^.\n]{0,240}\./gu, '').trim()
  for (let round = 0; round < 3; round++) {
    const before = t
    for (const re of CREDITS) t = t.replace(re, (m) => (/^[.!?]/.test(m) ? m[0] : '')).trim()
    if (t === before) break
  }
  return t
}

// Whisper's own sense of how sure it was, per piece of the recording (response_format=verbose_json). A piece that is
// probably silence is dropped; a piece it was unsure of is named, so the model can ask about it.
export function readSegments(segments = []) {
  const kept = []
  const unclear = []
  for (const s of segments) {
    const text = String(s?.text || '').trim()
    if (!text) continue
    const logprob = Number(s.avg_logprob ?? 0)
    const silent = Number(s.no_speech_prob ?? 0)
    if (silent > 0.6 && logprob < -0.8) continue
    kept.push(text)
    if (logprob < -1 || Number(s.compression_ratio ?? 0) > 2.4) unclear.push(text.slice(0, 80))
  }
  return { text: kept.join(' ').trim(), unclear: unclear.slice(0, 3) }
}

// heard_fix: he said that a word was heard wrong. Kept, and shown to the model when the same word is heard again.
export function addFix(heard, meant, now = Date.now()) {
  heard = clip(heard)
  meant = clip(meant)
  if (!heard || !meant || heard === meant) throw new Error('צריך גם מה נשמע וגם מה הוא אמר באמת')
  const h = store()
  h.fixes = h.fixes.filter((f) => f.heard !== heard)
  h.fixes.push({ heard, meant, at: now })
  if (h.fixes.length > MAX_FIXES) h.fixes = h.fixes.slice(-MAX_FIXES)
  save()
  return { heard, meant }
}
export function removeFix(heard) {
  const h = store()
  const before = h.fixes.length
  h.fixes = h.fixes.filter((f) => f.heard !== clip(heard))
  if (h.fixes.length !== before) save()
  return before !== h.fixes.length
}

// The notes that go after a transcript: a word he corrected before, and the parts the model was unsure of.
export function heardNotes(text, { unclear = [], fixes = store().fixes } = {}) {
  if (!hearingOn()) return ''
  const notes = []
  const seen = fixes.filter((f) => f.heard && String(text).includes(f.heard)).slice(-3)
  for (const f of seen) notes.push(`"${f.heard}" נשמע כאן, והוא תיקן בעבר שזה בדרך כלל "${f.meant}"`)
  if (unclear.length) notes.push(`השמע לא היה ברור ב: ${unclear.map((u) => `"${u}"`).join(', ')}`)
  return notes.length ? `\n[על התמלול: ${notes.join('. ')}. אם זה משנה את מה שעושים, שאל אותו.]` : ''
}

// The line in the instructions about voice notes.
export const HEARING_NOTE =
  'הודעה קולית מגיעה אליך כתמלול אוטומטי, והוא יכול לשמוע מילה אחת כמילה אחרת. אם מילה לא מסתדרת עם ההקשר, הבן אותה כמילה הדומה בצליל שכן מסתדרת. לפני פעולה שתלויה בשם, מספר, סכום או שעה שנשמעים לא הגיוניים, שאל במשפט אחד. כשהוא מתקן מילה ששמעת לא נכון ("לא אמרתי X, אמרתי Y"), קרא ל-heard_fix.'
export const HEARING_NOTE_EN =
  'Voice notes reach you as automatic transcripts that can mishear a word. If a word does not fit, read it as the similar-sounding word that does. Before an action that hinges on a name, number, amount or time that sounds off, ask in one line. When he corrects a mishearing, call heard_fix.'
