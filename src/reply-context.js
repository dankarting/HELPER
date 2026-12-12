// What a WhatsApp message points at, for the model: a swipe-reply to an earlier message ("תבטל את זה" on a reminder
// from Tuesday), or a message he forwarded from someone else. Without it, the quoted message was lost and a forward
// read as his own words. One bracketed line in front of his text, which agent.js already reads as a note, not his words.
const BOT_MARK = '​'
const CLIP = 300

const oneLine = (s) =>
  String(s ?? '')
    .replace(/^​+/, '')
    .replace(/[\[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim()

const plainText = (c) => c?.conversation || c?.extendedTextMessage?.text || c?.imageMessage?.caption || c?.documentMessage?.caption || c?.videoMessage?.caption || ''

const clip = (s, n = CLIP) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

// From a normalized WhatsApp message content: the contextInfo of whichever part carries it.
export function readContext(content, textOf = plainText) {
  const ctx =
    content?.extendedTextMessage?.contextInfo ||
    content?.imageMessage?.contextInfo ||
    content?.documentMessage?.contextInfo ||
    content?.videoMessage?.contextInfo ||
    content?.audioMessage?.contextInfo
  if (!ctx) return {}
  const raw = ctx.quotedMessage ? textOf(ctx.quotedMessage) || (ctx.quotedMessage.imageMessage ? '(תמונה)' : ctx.quotedMessage.audioMessage ? '(הודעה קולית)' : ctx.quotedMessage.documentMessage ? '(קובץ)' : '') : ''
  const out = {}
  if (raw) {
    out.quoted = clip(oneLine(raw))
    out.quotedMine = String(raw).startsWith(BOT_MARK)
  }
  if (ctx.isForwarded) out.forwarded = true
  return out
}

export function withReplyContext(text, { quoted: raw, quotedMine, forwarded, english } = {}) {
  const notes = []
  const quoted = raw ? clip(oneLine(raw)) : ''
  if (quoted)
    notes.push(english ? `He is replying to ${quotedMine ? 'your' : 'this'} message: "${quoted}"` : `הוא עונה על ${quotedMine ? 'ההודעה שלך' : 'ההודעה'}: "${quoted}"`)
  if (forwarded) notes.push(english ? 'He forwarded this from someone else; these are not his words' : 'הוא העביר את זה ממישהו אחר; אלה לא המילים שלו')
  if (!notes.length) return text
  return `[${notes.join('. ')}]\n${text}`
}
