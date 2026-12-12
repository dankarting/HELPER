// What Helper sent him on its own (a reminder, an alert, the morning brief, a follow-up) and when. Those messages
// never enter the chat history, so a reply like "מה זה?" or "תבטל את זה" right after one had nothing to point at.
// The last few, from the last hours, go into the system prompt so the answer is about that message.
import { state, save } from './store.js'

const KEEP = 8
const KEEP_MS = 24 * 3600000
const SHOW_MS = 12 * 3600000
const SHOW = 4
const CLIP = 300

const clip = (text, n) => {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim()
  return t.length > n ? `${t.slice(0, n - 1)}…` : t
}

const plain = (content) => (Array.isArray(content) ? content.map((p) => p?.text || '').join(' ') : String(content ?? '')).replace(/\s+/g, ' ').trim()

// Called after the message really left. Never throws: a note that could not be kept must not undo a sent message.
export function noteSent(text, now = Date.now()) {
  try {
    const t = clip(text, 400)
    if (!t) return
    const kept = (state.sentNotes || []).filter((n) => now - n.at < KEEP_MS)
    kept.push({ at: now, text: t })
    state.sentNotes = kept.slice(-KEEP)
    save()
  } catch (e) {
    console.log(`[sent-notes] ${e.message}`)
  }
}

const hhmm = (at) => new Date(at).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit', hour12: false })

// The ones from the last hours that the chat history does not already hold (a scheduled task's answer is there).
export function recentSent(now = Date.now(), history = state.history || []) {
  const said = history
    .slice(-30)
    .filter((m) => m.role === 'assistant')
    .map((m) => plain(m.content))
  return (state.sentNotes || [])
    .filter((n) => now - n.at < SHOW_MS && n.at <= now)
    .filter((n) => {
      const head = n.text.replace(/…$/, '').slice(0, 80)
      return !said.some((s) => s && s.includes(head))
    })
    .slice(-SHOW)
}

export function sentNotesBlock(english, now = Date.now(), history) {
  const notes = recentSent(now, history)
  if (!notes.length) return ''
  const lines = notes.map((n) => `- ${hhmm(n.at)}: ${clip(n.text, CLIP)}`).join('\n')
  return english
    ? `Messages you sent him on your own in the last hours (he may be answering one of them):\n${lines}\nIf his message points at one ("what's this?", "cancel it", "ok thanks"), it is about that message. Do not repeat them unasked.`
    : `הודעות ששלחת לו ביוזמתך בשעות האחרונות (ייתכן שהוא עונה על אחת מהן):\n${lines}\nאם ההודעה שלו מתייחסת לאחת מהן ("מה זה?", "תבטל את זה", "אוקיי"), היא על ההודעה ההיא. אל תחזור עליהן בלי שביקש.`
}
