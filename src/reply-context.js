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

// The corrected text of a message he edited, or ''. A message of Helper's own (ours) is never read as his edit.
export function readEdit(content, { editType = 14, normalize = (m) => m, ours = () => false, textOf = plainText } = {}) {
  const p = content?.protocolMessage
  if (!p || p.type !== editType || !p.editedMessage || ours(p.key?.id)) return ''
  return String(textOf(normalize(p.editedMessage)) || '').trim()
}

// The id of a message of his that he deleted for everyone, or ''.
export function readRevoke(content, { revokeType = 0, ours = () => false } = {}) {
  const p = content?.protocolMessage
  if (!p || p.type !== revokeType || !p.key?.id || ours(p.key.id)) return ''
  return p.key.id
}

export function withReplyContext(text, { quoted: raw, quotedMine, forwarded, edited, english } = {}) {
  const notes = []
  const quoted = raw ? clip(oneLine(raw)) : ''
  if (quoted)
    notes.push(english ? `He is replying to ${quotedMine ? 'your' : 'this'} message: "${quoted}"` : `הוא עונה על ${quotedMine ? 'ההודעה שלך' : 'ההודעה'}: "${quoted}"`)
  if (edited)
    notes.push(
      english
        ? 'He edited a message he just sent; this is the corrected version. If it changes nothing in what you already answered, react 👍 and write nothing'
        : 'הוא ערך הודעה ששלח לפני רגע, וזו הגרסה המתוקנת. אם זה לא משנה את מה שכבר ענית, הגב ב-👍 ואל תכתוב כלום'
    )
  if (forwarded) notes.push(english ? 'He forwarded this from someone else; these are not his words' : 'הוא העביר את זה ממישהו אחר; אלה לא המילים שלו')
  if (!notes.length) return text
  return `[${notes.join('. ')}]\n${text}`
}

// His own words, without the bracketed note lines put in front of them (a reply, a forward, an edit, a late
// message, a call bridge). Several can stack, so all leading ones go.
export const withoutNotes = (text) => String(text ?? '').replace(/^(?:\[[^\]\n]*\]\n)+/, '')

// A message with nothing the rest of the code reads (no text, photo, voice, file or location): a video, a GIF, a
// sticker or a shared contact. Before, it was dropped in silence, as if Helper had not seen it. Now it becomes a
// note line (and the caption under it), so he gets an answer a person would give. '' for anything else, and for
// a caption Helper wrote itself.
const vcardLines = (vcard) => String(vcard || '').split(/\r?\n/)
function contactLine(c) {
  const lines = vcardLines(c?.vcard)
  const name = oneLine(c?.displayName || lines.find((l) => /^FN[:;]/i.test(l))?.replace(/^FN[^:]*:/i, '') || '')
  const phones = lines.filter((l) => /^(?:item\d+\.)?TEL[:;]/i.test(l)).map((l) => l.slice(l.lastIndexOf(':') + 1).replace(/[^\d+]/g, '')).filter((n) => n.length >= 7)
  return [name, ...new Set(phones)].filter(Boolean).join(' ').slice(0, 120)
}
export function readShared(content, { english = false } = {}) {
  const video = content?.videoMessage || content?.ptvMessage
  if (video) {
    const caption = String(video.caption || '')
    if (caption.startsWith(BOT_MARK)) return ''
    const gif = Boolean(video.gifPlayback)
    const note = gif
      ? english ? 'He sent a GIF. You cannot see it; answer the way a friend would, briefly' : 'הוא שלח GIF. אתה לא רואה אותו; תגיב כמו חבר, בקצרה'
      : english ? 'He sent a video. You cannot watch videos, only read what he wrote with it' : 'הוא שלח סרטון. אין לך איך לצפות בסרטון עצמו, רק לקרוא מה שכתב איתו'
    return caption.trim() ? `[${note}]\n${caption}` : `[${note}]`
  }
  if (content?.stickerMessage)
    return english ? '[He sent a sticker with no words. If you have nothing to add, react 👍 and write nothing]' : '[הוא שלח מדבקה בלי מילים. אם אין לך מה להוסיף, הגב ב-👍 ואל תכתוב כלום]'
  const cards = content?.contactMessage ? [content.contactMessage] : content?.contactsArrayMessage?.contacts || []
  const people = cards.map(contactLine).filter(Boolean).slice(0, 5)
  if (people.length) {
    const list = people.join('; ')
    return english ? `[He shared ${people.length > 1 ? 'contacts' : 'a contact'}: ${list}. If he said nothing else, ask in a few words what to do with it]` : `[הוא שיתף ${people.length > 1 ? 'אנשי קשר' : 'איש קשר'}: ${list}. אם לא כתב מה לעשות, שאל במילים ספורות]`
  }
  return ''
}

