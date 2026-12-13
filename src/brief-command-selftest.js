// Self-test for the morning message's time from WhatsApp (src/brief-command.js). No network, a throwaway state file.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-brief-'))
Object.assign(process.env, {
  HELPER_DATA_DIR: dir,
  WATCH_STATE_PATH: path.join(dir, 'watch-state.json'),
  QUIET_HOURS: '23:00-07:00',
  DAILY_BRIEF_TIME: '08:00',
  TIMEZONE: 'Asia/Jerusalem',
})

const { parseBriefCommand, runBriefCommand } = await import('./brief-command.js')
const { briefMinutes, briefTimeSetting, createDelivery } = await import('./monitoring/delivery.js')
const { load, forget } = await import('./monitoring/state.js')

let n = 0
const ok = (cond, name) => {
  assert.ok(cond, name)
  n++
}

// ---- parsing ----
const set = (t) => parseBriefCommand(t)?.time
ok(set('תעביר את סיכום הבוקר ל-7:30') === '07:30', 'move to 7:30')
ok(set('סיכום הבוקר ב-7') === '07:00', 'a bare hour')
ok(set('סיכום בוקר בשעה 9') === '09:00', 'בשעה')
ok(set('תשלח לי את הודעת הבוקר ב-6:45 בבוקר.') === '06:45', 'הודעת הבוקר, trailing בבוקר and a dot')
ok(set('תקבע את הסיכום של הבוקר ל7.15') === '07:15', 'a dot between hour and minutes, no dash')
ok(set('בריף בוקר ב-8:00') === '08:00', 'בריף')
ok(parseBriefCommand('סיכום הבוקר ב-25')?.action === undefined, 'no 25 o\'clock')
ok(parseBriefCommand('תפסיק את סיכום הבוקר')?.action === 'off', 'off')
ok(parseBriefCommand('תפסיק לשלוח לי סיכום בוקר')?.action === 'off', 'off with לשלוח לי')
ok(parseBriefCommand('בלי סיכום בוקר')?.action === 'off', 'בלי')
ok(parseBriefCommand('תחזיר את סיכום הבוקר')?.action === 'on', 'on')
ok(parseBriefCommand('מתי סיכום הבוקר?')?.action === 'when', 'when')
ok(parseBriefCommand('מה היה בסיכום הבוקר היום') === null, 'a question about its content goes to the model')
ok(parseBriefCommand('תזכיר לי מחר ב-7 לקום') === null, 'a reminder is not this')
ok(parseBriefCommand('') === null && parseBriefCommand(undefined) === null, 'empty')

// ---- running ----
ok(briefTimeSetting() === '08:00' && briefMinutes() === 8 * 60, 'starts from DAILY_BRIEF_TIME')
let out = runBriefCommand(parseBriefCommand('תעביר את סיכום הבוקר ל-7:30'))
ok(briefMinutes() === 7 * 60 + 30 && /07:30/.test(out), `set to 07:30: ${out}`)
forget()
ok(briefMinutes() === 7 * 60 + 30, 'kept across a restart')
out = runBriefCommand(parseBriefCommand('סיכום הבוקר ב-6'))
ok(briefMinutes() === 7 * 60 && /07:00/.test(out) && /שעות השקט/.test(out), `inside quiet hours it waits for their end, and says so: ${out}`)
out = runBriefCommand(parseBriefCommand('תפסיק את סיכום הבוקר'))
ok(briefTimeSetting() === '' && /תחזיר את סיכום הבוקר/.test(out), 'off, and says how to bring it back')
ok(runBriefCommand({ action: 'when' }) === 'סיכום הבוקר כבוי.', 'when, while off')

// Off: the morning comes with no "בוקר טוב" message, but held night items still go.
const sent = []
let clock = new Date(2026, 11, 14, 7, 5)
const d = createDelivery({ send: async (t) => (sent.push(t), 'id'), now: () => clock, getDay: async () => ({ events: [{ when: '09:00', title: 'פגישה' }], reminders: [], tasks: [] }) })
load().brief.lastDate = 'yesterday'
await d.brief()
ok(!sent.some((t) => t.startsWith('בוקר טוב')), 'off: no morning message')
d.addNote?.('משהו שהגיע בלילה')
clock = new Date(2026, 11, 15, 7, 5)
await d.brief()
ok(sent.length === 1 && sent[0].includes('משהו שהגיע בלילה') && !sent[0].startsWith('בוקר טוב'), 'off: the night\'s held items still go out')

out = runBriefCommand(parseBriefCommand('תחזיר את סיכום הבוקר'))
ok(briefTimeSetting() === '08:00' && /08:00/.test(out), `on: back to DAILY_BRIEF_TIME: ${out}`)
clock = new Date(2026, 11, 16, 8, 5)
await d.brief()
ok(sent.at(-1).startsWith('בוקר טוב'), 'on again: the morning message is back')

console.log(`${n} בדיקות עברו`)
