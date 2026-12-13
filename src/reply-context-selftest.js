// node src/reply-context-selftest.js: a swipe-reply keeps what it answers, a forward is marked as not his words.
import { readContext, readEdit, readRevoke, withReplyContext, withoutNotes } from './reply-context.js'

let passed = 0
let failed = 0
const ok = (cond, name) => {
  if (cond) passed++
  else {
    failed++
    console.log(`FAIL  ${name}`)
  }
}
const textOf = (c) => c?.conversation || c?.extendedTextMessage?.text || c?.imageMessage?.caption || ''

const reply = { extendedTextMessage: { text: 'תבטל את זה', contextInfo: { quotedMessage: { conversation: '​⏰ *תזכורת:* לקחת כביסה' } } } }
const r = readContext(reply, textOf)
ok(r.quoted === '⏰ *תזכורת:* לקחת כביסה', 'the quoted text is read, without the bot mark')
ok(r.quotedMine === true, 'a quoted message of ours is known as ours')
const line = withReplyContext('תבטל את זה', r)
ok(line.startsWith('[הוא עונה על ההודעה שלך: "⏰') && line.endsWith(']\nתבטל את זה'), `one note line, then his text: ${line}`)
ok(/^\[[^\]\n]*\]\n/.test(line), 'agent.js strips the note as one bracketed line')

const own = readContext({ extendedTextMessage: { text: 'מה עם זה', contextInfo: { quotedMessage: { conversation: 'לקנות חלב\n[דחוף]' } } } }, textOf)
ok(own.quoted === 'לקנות חלב דחוף' && own.quotedMine === false, 'his own quoted note: one line, no brackets')
ok(withReplyContext('מה עם זה', own).startsWith('[הוא עונה על ההודעה: '), 'his own message is not called ours')

const fwd = readContext({ extendedTextMessage: { text: 'מחר ב-8 אצלי?', contextInfo: { isForwarded: true, forwardingScore: 1 } } }, textOf)
ok(fwd.forwarded === true && !fwd.quoted, 'a forward is seen')
ok(withReplyContext('מחר ב-8 אצלי?', fwd).includes('לא המילים שלו'), 'a forward is marked as not his words')
ok(withReplyContext('x', { forwarded: true, english: true }).startsWith('[He forwarded'), 'English when asked')

const photo = readContext({ extendedTextMessage: { text: 'מה זה?', contextInfo: { quotedMessage: { imageMessage: {} } } } }, textOf)
ok(photo.quoted === '(תמונה)', 'a quoted photo with no caption is named')
ok(readContext(reply).quoted === r.quoted, 'the default text reader reads the same')
const long = readContext({ extendedTextMessage: { text: 'x', contextInfo: { quotedMessage: { conversation: 'א'.repeat(900) } } } }, textOf)
ok(long.quoted.length <= 300, 'a long quote is clipped')

ok(/^\[[^\]\n]*\]\nכן$/.test(withReplyContext('כן', { quoted: 'לבטל [את] הפגישה?\nאו לדחות?', quotedMine: true })), 'a quote given raw is made one clean line too')
const fixed = withReplyContext('תזכיר לי בשמונה', { edited: true })
ok(fixed.startsWith('[הוא ערך הודעה') && fixed.endsWith(']\nתזכיר לי בשמונה') && fixed.includes('👍'), 'an edit is marked as the corrected version')
ok(/^\[[^\]\n]*\]\n/.test(fixed), 'still one note line')
const editMsg = { protocolMessage: { type: 14, key: { id: 'X1' }, editedMessage: { conversation: 'תזכיר לי בשמונה' } } }
ok(readEdit(editMsg) === 'תזכיר לי בשמונה', 'an edit gives the corrected text')
ok(readEdit(editMsg, { ours: (id) => id === 'X1' }) === '', 'an edit of a message of ours is not his')
ok(readEdit({ protocolMessage: { type: 0, key: { id: 'X2' } } }) === '', 'a delete or another protocol message is not an edit')
ok(readEdit({ conversation: 'שלום' }) === '', 'a plain message is not an edit')
ok(readEdit({ protocolMessage: { type: 14, key: { id: 'X3' }, editedMessage: { extendedTextMessage: { text: ' עם קישור ' } } } }) === 'עם קישור', 'an edited text with a link preview is read')
ok(readRevoke({ protocolMessage: { type: 0, key: { id: 'R1' } } }) === 'R1', 'a delete for everyone gives the id')
ok(readRevoke({ protocolMessage: { type: 0, key: { id: 'R1' } } }, { ours: () => true }) === '', 'deleting a message of ours is not his')
ok(readRevoke(editMsg) === '' && readRevoke({ conversation: 'x' }) === '', 'an edit or a plain message is not a delete')
ok(withReplyContext('שלום', {}) === 'שלום', 'a plain message is untouched')
ok(Object.keys(readContext({ conversation: 'שלום' }, textOf)).length === 0, 'no context, nothing read')
ok(Object.keys(readContext(undefined, textOf)).length === 0, 'no content, nothing read')
const both = withReplyContext('נו?', { quoted: 'א', forwarded: true })
ok(both.split('\n').length === 2 && both.includes('עונה') && both.includes('העביר'), 'a quoted forward keeps both in one line')

// The note survives a photo with no caption (media.js prepare), and a caption keeps its words.
const os = await import('node:os')
const fs = await import('node:fs')
const path = await import('node:path')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-reply-'))
process.env.HELPER_DATA_DIR = tmp
process.env.HELPER_OFFLINE = '1'
const { prepare } = await import('./media.js')
const img = { kind: 'image', mime: 'image/png', buffer: Buffer.from('x') }
const noted = await prepare({ text: withReplyContext('', { forwarded: true }), media: img })
ok(noted.text.startsWith('[הוא העביר') && noted.text.endsWith('מה יש בתמונה?'), `a forwarded photo keeps the note and the default ask: ${noted.text}`)
const captioned = await prepare({ text: withReplyContext('כמה זה עולה?', { forwarded: true }), media: img })
ok(captioned.text.endsWith('כמה זה עולה?') && !captioned.text.includes('מה יש בתמונה'), 'a caption is kept as is')
ok((await prepare({ text: '', media: img })).text === 'מה יש בתמונה?', 'a plain photo is unchanged')
fs.rmSync(tmp, { recursive: true, force: true })

// Stacked notes (a late message that also quotes one) all come off before memory is searched.
ok(withoutNotes('[נכתבה לפני 12 דקות]\n[הוא ענה על: "x"]\nמה עם הפגישה') === 'מה עם הפגישה', 'stacked note lines all come off')
ok(withoutNotes('מה עם [זה]') === 'מה עם [זה]', 'brackets inside his words stay')
ok(withoutNotes('[רק הערה]') === '[רק הערה]', 'a bracket line with no newline is his own text')


console.log(`${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
