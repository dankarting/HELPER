// node src/reply-context-selftest.js: a swipe-reply keeps what it answers, a forward is marked as not his words.
import { readContext, readEdit, readRevoke, withReplyContext, withoutNotes, readShared } from './reply-context.js'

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

// A voice note that cannot be transcribed: one more try on a passing error, then plain words he can act on.
{
  const { transcribeForTest, COULD_NOT_HEAR, HEARD_NOTHING } = await import('./media.js')
  const { humanError } = await import('./style.js')
  let calls = 0
  const flaky = async () => (++calls === 1 ? Promise.reject(new Error('תמלול נכשל, HTTP 503: busy')) : 'שלום')
  ok((await transcribeForTest({}, { retryMs: 1, once: flaky })) === 'שלום' && calls === 2, 'a passing 503 is tried once more and works')
  calls = 0
  const down = async () => (calls++, Promise.reject(new Error('fetch failed')))
  const e1 = await transcribeForTest({}, { retryMs: 1, once: down }).catch((e) => e)
  ok(calls === 2 && e1.message === COULD_NOT_HEAR && humanError(e1) === COULD_NOT_HEAR, 'still down: he reads that the voice note was not heard')
  calls = 0
  const setup = async () => (calls++, Promise.reject(new Error('קיבלתי הודעה קולית, אבל תמלול לא מוגדר')))
  const e2 = await transcribeForTest({}, { retryMs: 1, once: setup }).catch((e) => e)
  ok(calls === 1 && /לא מוגדר/.test(e2.message), 'a setup problem is not retried and keeps its own words')
  const e3 = await transcribeForTest({}, { retryMs: 1, once: async () => '' }).catch((e) => e)
  ok(e3.message === HEARD_NOTHING, 'silence or noise: he is asked to say it again')
}

// A photo sent as a file is looked at like a photo, not refused as an unknown file.
{
  const asFile = await prepare({ text: '', media: { kind: 'file', buffer: Buffer.from('x'), mime: 'image/png', name: 'IMG_1.png' } })
  ok(asFile.image?.startsWith('data:image/png;base64,') && asFile.text === 'מה יש בתמונה?', 'a PNG sent as a document is a photo')
  const noMime = await prepare({ text: 'מה זה', media: { kind: 'file', buffer: Buffer.from('x'), mime: 'application/octet-stream', name: 'scan.JPG' } })
  ok(noMime.image?.startsWith('data:image/jpeg;base64,') && noMime.text === 'מה זה', 'by its name when the type is generic')
  const huge = await prepare({ text: '', media: { kind: 'file', buffer: Buffer.alloc(7 * 1024 * 1024), mime: 'image/png', name: 'big.png' } })
  ok(!huge.image && /כתמונה רגילה/.test(huge.text), 'a huge photo file: he is asked to send it as a normal photo')
  const rec = await prepare({ text: '', media: { kind: 'file', buffer: Buffer.from('x'), mime: 'application/octet-stream', name: 'הקלטה.m4a' } }).catch((e) => ({ error: e.message }))
  ok(/תמלול/.test(rec.error || '') || /^\[קובץ שמע/.test(rec.text || ''), `a recording sent as a file goes to transcription: ${JSON.stringify(rec)}`)
  ok(!rec.voice, 'and the answer to it stays in writing')
  const zip = await prepare({ text: '', media: { kind: 'file', buffer: Buffer.from('x'), mime: 'application/zip', name: 'a.zip' } })
  ok(!zip.image && /אין לך אפשרות לקרוא/.test(zip.text), 'other files are unchanged')
}

// What used to be dropped in silence now reaches the model as a note.
{
  const vid = readShared({ videoMessage: { caption: 'תראה מה קרה בקארטינג' } })
  ok(vid.startsWith('[הוא שלח סרטון') && vid.endsWith('\nתראה מה קרה בקארטינג'), 'a video with a caption: a note, then his words')
  ok(withoutNotes(vid) === 'תראה מה קרה בקארטינג', 'memory reads only his words')
  ok(/^\[הוא שלח סרטון[^\n]*\]$/.test(readShared({ videoMessage: {} })), 'a video with no words is one note line')
  ok(readShared({ videoMessage: { gifPlayback: true } }).includes('GIF'), 'a GIF is called a GIF')
  ok(readShared({ videoMessage: { caption: '​סרטון ששלחתי' } }) === '', 'a video Helper sent itself is not answered')
  ok(readShared({ stickerMessage: {} }).includes('👍'), 'a sticker: a reaction is enough')
  const card = readShared({ contactMessage: { displayName: 'יוסי [מוסך]', vcard: 'BEGIN:VCARD\nVERSION:3.0\nFN:יוסי\nitem1.TEL;waid=972501234567:+972 50-123-4567\nEND:VCARD' } })
  ok(card.includes('יוסי מוסך') && card.includes('+972501234567') && !/\][^\n]*\]/.test(card) && card.startsWith('[') && card.endsWith(']'), `a shared contact: name and number, one clean note: ${card}`)
  const two = readShared({ contactsArrayMessage: { contacts: [{ displayName: 'א', vcard: 'TEL:0501111111' }, { displayName: 'ב', vcard: 'TEL:0502222222' }] } })
  ok(two.includes('אנשי קשר') && two.includes('0501111111') && two.includes('0502222222'), 'several contacts are listed')
  ok(readShared({ conversation: 'שלום' }) === '' && readShared(null) === '', 'anything else is left alone')
}


// Stacked notes (a late message that also quotes one) all come off before memory is searched.
ok(withoutNotes('[נכתבה לפני 12 דקות]\n[הוא ענה על: "x"]\nמה עם הפגישה') === 'מה עם הפגישה', 'stacked note lines all come off')
ok(withoutNotes('מה עם [זה]') === 'מה עם [זה]', 'brackets inside his words stay')
ok(withoutNotes('[רק הערה]') === '[רק הערה]', 'a bracket line with no newline is his own text')


// A swipe-reply in words to an earlier photo or file brings that file along; a quoted voice note is read, not
// a reason to answer aloud.
{
  const fs = await import('node:fs')
  const wa = fs.readFileSync(new URL('./whatsapp.js', import.meta.url), 'utf8')
  ok(/const qmsg = !part && !pin && text && qctx\?\.quotedMessage/.test(wa) && /hasMedia: Boolean\(part \|\| qpart\)/.test(wa), 'a quoted file is fetched only for a reply in words with no file of its own')
  ok(/!sent\.has\(qctx\.stanzaId\) && qmsg\.audioMessage/.test(wa), "Helper's own voice notes are not fetched again")
  const media = fs.readFileSync(new URL('./media.js', import.meta.url), 'utf8')
  ok(/voice: !media\.quoted/.test(media), 'a quoted voice note does not make the answer spoken')
}

// An answer that comes after more of his messages, or late, is a swipe-reply to the message it answers.
{
  const fs = await import('node:fs')
  const wa = fs.readFileSync(new URL('./whatsapp.js', import.meta.url), 'utf8')
  const idx = fs.readFileSync(new URL('./index.js', import.meta.url), 'utf8')
  ok(/quotable: msg\.message \? \{ key: msg\.key, message: msg\.message \}/.test(wa), 'each message carries what is needed to quote it')
  ok(/i === 0 && quote\?\.key && quote\.message \? \{ quoted: quote \}/.test(wa), 'only the first bubble of a long answer quotes')
  ok(/const quote = late \|\| burst\.size\(\) > 0 \? m\.quotable : null/.test(idx) && /wa\.send\(state\.owner\.jid, reply, \{ quote \}\)/.test(idx), 'quoted only when he wrote more meanwhile, or late')
}

console.log(`${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
