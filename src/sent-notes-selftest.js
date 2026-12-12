// node src/sent-notes-selftest.js: what Helper sent on its own is in front of the model for a few hours.
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-sent-'))
process.env.HELPER_DATA_DIR = tmp
process.env.HELPER_OFFLINE = '1'
const { state } = await import('./store.js')
const { noteSent, recentSent, sentNotesBlock } = await import('./sent-notes.js')

let passed = 0
let failed = 0
const ok = (cond, name) => {
  if (cond) passed++
  else {
    failed++
    console.log(`FAIL  ${name}`)
  }
}

const H = 3600000
const now = Date.UTC(2026, 11, 13, 6, 0)
state.sentNotes = []
state.history = []

ok(sentNotesBlock(false, now) === '', 'nothing sent, no block')
noteSent('⏰ *תזכורת:* להתקשר לרופא', now - 30 * 60000)
ok(state.sentNotes.length === 1, 'a sent message is kept')
ok(sentNotesBlock(false, now).includes('להתקשר לרופא'), 'the reminder is in the block')
ok(sentNotesBlock(true, now).startsWith('Messages you sent him'), 'English block when the model is light')
noteSent('', now)
noteSent('   ', now)
ok(state.sentNotes.length === 1, 'an empty message is not kept')

noteSent('ישן מאוד', now - 13 * H)
ok(!sentNotesBlock(false, now).includes('ישן מאוד'), 'older than 12 hours is not shown')
noteSent('ממש ישן', now - 25 * H)
noteSent('עוד אחד', now)
ok(!state.sentNotes.some((n) => n.text === 'ממש ישן'), 'older than a day is dropped when the next one is kept')

for (let i = 0; i < 12; i++) noteSent(`הודעה ${i}`, now - (12 - i) * 60000)
ok(state.sentNotes.length === 8, 'at most 8 are kept')
ok(recentSent(now).length === 4, 'at most 4 are shown')
ok(recentSent(now).at(-1).text === 'הודעה 11', 'the newest is last')

state.sentNotes = []
noteSent('x'.repeat(1000), now)
ok(state.sentNotes[0].text.length <= 400, 'a long message is clipped when kept')
ok(sentNotesBlock(false, now).length < 600, 'and shorter in the block')

state.sentNotes = []
noteSent('בדקתי את מחיר הביטקוין: 95,000 דולר', now - H)
state.history = [
  { role: 'user', content: '[משימה מתוזמנת רצה: בדוק ביטקוין]' },
  { role: 'assistant', content: 'בדקתי את מחיר הביטקוין: 95,000 דולר' },
]
ok(sentNotesBlock(false, now) === '', 'a scheduled task answer already in the history is not repeated')
state.history = [{ role: 'assistant', content: [{ type: 'text', text: 'בדקתי את מחיר הביטקוין: 95,000 דולר' }] }]
ok(sentNotesBlock(false, now) === '', 'history given as parts is read too')
state.history = []
ok(sentNotesBlock(false, now).includes('ביטקוין'), 'otherwise it is shown')
ok(sentNotesBlock(false, now - 2 * H) === '', 'a note from the future of the clock is not shown')

state.sentNotes = undefined
ok(sentNotesBlock(false, now) === '' && recentSent(now).length === 0, 'no record at all is fine')

fs.rmSync(tmp, { recursive: true, force: true })
console.log(`${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
