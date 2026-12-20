// node src/snooze-selftest.js: "עוד 10 דקות" after a reminder (src/snooze.js), offline, temp data folder.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-snooze-'))
process.env.HELPER_DATA_DIR = dir
process.env.LLM_API_KEY = 'fake-test-key-0123456789abcdef0123456789abcdef'

const { parseSnooze, snoozeReply, noteRung } = await import('./snooze.js')
const { state } = await import('./store.js')
const { config } = await import('./config.js')

let passed = 0
let failed = 0
const ok = (cond, name) => {
  if (cond) passed++
  else {
    failed++
    console.log(`FAIL  ${name}`)
  }
}

// The words.
ok(parseSnooze('עוד 10 דקות')?.min === 10 && parseSnooze('עוד 10 דקות').strong === false, 'a bare time')
ok(parseSnooze('תזכיר לי עוד רבע שעה')?.min === 15 && parseSnooze('תזכיר לי עוד רבע שעה').strong, 'remind me in a quarter of an hour')
ok(parseSnooze('בעוד חצי שעה')?.min === 30 && parseSnooze('עוד שעה')?.min === 60 && parseSnooze('עוד שעתיים')?.min === 120, 'half an hour, an hour, two hours')
ok(parseSnooze('תזכיר לי שוב')?.min === 10 && parseSnooze('נודניק')?.strong, 'remind me again: 10 minutes')
ok(parseSnooze('עוד חמש דקות')?.min === 5 && parseSnooze("עוד עשר דק'")?.min === 10, 'five and ten, in words')
ok(parseSnooze('עוד 5 דקות שוב')?.strong, 'again at the end')
for (const t of ['עוד 10 דקות אני מגיע הביתה', 'תזכיר לי מחר בשמונה', 'מה עוד', 'עוד', 'עוד 0 דקות', 'כמה זמן עוד?'])
  ok(parseSnooze(t) === null, `not a snooze: ${t}`)

// The reminder again.
const T = new Date(2026, 11, 21, 15, 0).getTime()
state.reminders = []
const r = { id: 7, text: 'להתקשר לסבתא', at: new Date(T).toISOString() }
noteRung(r, T)
const out = snoozeReply('עוד 10 דקות', { now: T + 2 * 60000 })
ok(out && out.includes('15:12') && state.reminders.length === 1 && state.reminders[0].text === 'להתקשר לסבתא' && Date.parse(state.reminders[0].at) === T + 12 * 60000, `set again for 10 minutes from now: ${out}`)
ok(state.lastRung === null && snoozeReply('עוד 10 דקות', { now: T + 3 * 60000 }) === null, 'once per ring')

noteRung(r, T)
ok(snoozeReply('עוד 10 דקות', { now: T + 20 * 60000 }) === null, 'a bare time 20 minutes later is about something else')
ok(snoozeReply('תזכיר לי עוד 10 דקות', { now: T + 20 * 60000 }) !== null, 'but "remind me" within half an hour is a snooze')
noteRung(r, T)
ok(snoozeReply('עוד 10 דקות', { now: T + 3 * 3600000, quoted: '⏰ *תזכורת:* להתקשר לסבתא' }) !== null, 'a swipe-reply on the reminder works any time')
noteRung(r, T)
ok(snoozeReply('תזכיר לי שוב', { now: T + 2 * 3600000 }) === null, 'hours later, with nothing pointing at it: the model')
state.lastRung = null
ok(snoozeReply('עוד 10 דקות', { now: T }) === null, 'no reminder rang: the model')
noteRung(r, T)
config.snoozeFast = false
ok(snoozeReply('עוד 10 דקות', { now: T + 60000 }) === null, 'SNOOZE_FAST=off: the model')
config.snoozeFast = true

fs.rmSync(dir, { recursive: true, force: true })
console.log(`${passed} בדיקות עברו, ${failed} נכשלו`)
if (failed) process.exit(1)
console.log('הכול תקין')
