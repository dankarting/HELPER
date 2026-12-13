// Self-test for src/prep.js: the reminder to leave for today's events, set before the morning message. No network:
// a fake fetch stands in for OpenStreetMap and the OSRM router.
import assert from 'node:assert/strict'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-prep-'))
fs.writeFileSync(path.join(dir, '.env'), '')
Object.assign(process.env, { HELPER_DATA_DIR: dir, HELPER_ENV_FILE: path.join(dir, '.env'), HELPER_OFFLINE: '1', QUIET_HOURS: '23:00-07:00' })
delete process.env.PREP

const { leavePlan, prepareDay, placeOf } = await import('./prep.js')
const { state } = await import('./store.js')
const { config } = await import('./config.js')
const { todayText } = await import('./monitoring/delivery.js')

let n = 0
const ok = (cond, name) => {
  assert.ok(cond, name)
  n++
}

const at = (h, m = 0) => new Date(2026, 11, 14, h, m)
const now = at(7, 30)

// The plan alone.
let plan = leavePlan({ start: at(16), minutes: 25, now })
ok(plan && plan.leave.getHours() === 15 && plan.leave.getMinutes() === 25 && plan.at.getMinutes() === 20, 'leave 25 min drive + 10 spare before, reminded 5 min earlier')
ok(leavePlan({ start: at(8), minutes: 40, now }) === null, 'already too late: no reminder')
ok(leavePlan({ start: at(7, 30), minutes: 20, now: at(5) }) === null, 'a reminder that would ring in quiet hours is skipped')
ok(leavePlan({ start: at(16), minutes: 25, now, reminders: [{ at: at(15, 30).toISOString() }] }) === null, 'he already has a reminder before it')
ok(leavePlan({ start: at(16), minutes: 25, now, reminders: [{ at: at(9).toISOString() }] }) !== null, 'a reminder hours earlier is about something else')
ok(leavePlan({ start: at(16), minutes: null, now }) === null, 'no route: nothing')

// Online places it should not look up.
ok((await placeOf('https://zoom.us/j/1', async () => assert.fail('no lookup'))) === null, 'a link is not a place')
ok((await placeOf('Google Meet online', async () => assert.fail('no lookup'))) === null, 'an online meeting is not a place')

// The whole run with a fake network.
const calls = []
const fetchFn = async (url) => {
  calls.push(url)
  if (url.includes('nominatim')) return { ok: true, json: async () => (url.includes('nowhere') ? [] : [{ lat: '32.8', lon: '35.0' }]) }
  if (url.includes('router.project-osrm.org')) return { ok: true, json: async () => ({ routes: [{ duration: 1500 }] }) }
  return { ok: false, json: async () => ({}) }
}
state.location = { lat: 32.79, lng: 34.99 }
state.reminders = []
const events = [
  { uid: 'a', start: at(16), title: 'אימון קארטינג', location: 'מסלול קארטינג, חיפה' },
  { uid: 'b', start: at(18), title: 'זום', location: '' },
  { uid: 'c', start: at(19), title: 'מסיבה', location: 'nowhere' },
  { uid: 'd', start: at(6), title: 'כבר היה', location: 'חיפה' },
]
let lines = await prepareDay(now, { fetchFn, events })
ok(lines.length === 1 && lines[0].includes('15:20') && lines[0].includes('אימון קארטינג') && lines[0].includes("25 דק'"), `one line for the event with a place: ${lines[0]}`)
ok(state.reminders.length === 1 && state.reminders[0].prep === 'a' && state.reminders[0].text.includes('15:25'), 'one reminder, marked as prep, says when to leave')
ok(calls.every((u) => u.startsWith('https://nominatim.openstreetmap.org/') || u.startsWith('https://router.project-osrm.org/')), 'only the two public services')
ok(!calls.some((u) => u.includes('nowhere') && u.includes('osrm')), 'an unknown place gets no route')
lines = await prepareDay(now, { fetchFn, events })
ok(lines.length === 0 && state.reminders.length === 1, 'a second run sets nothing twice')

// In the morning message.
const text = todayText({ events: [], reminders: [], tasks: [], prepared: ['שמתי לך תזכורת ב-15:20 לצאת לאימון.'] }, now)
ok(text.includes('כבר הכנתי: שמתי לך תזכורת ב-15:20'), `one thing done reads as a sentence: ${text}`)
const two = todayText({ events: [], prepared: ['א.', 'ב.'] }, now)
ok(two.includes('כבר הכנתי:\n- א.\n- ב.'), 'two or more are a list')

// PREP=off.
config.prep = false
state.reminders = []
ok((await prepareDay(now, { fetchFn: async () => assert.fail('no call when off'), events })).length === 0 && state.reminders.length === 0, 'off: no lookups, no reminders')
config.prep = true

// The check-in may do the safe step first and say so; ANTICIPATE=off takes that out.
const { checkInPrompt } = await import('./scheduler.js')
ok(checkInPrompt().includes('כבר שמתי לך תזכורת') && checkInPrompt().includes('SKIP'), 'a check-in may do a safe step and still SKIP when there is nothing')
config.anticipate = false
ok(!checkInPrompt().includes('כבר שמתי') && checkInPrompt().includes('SKIP'), 'ANTICIPATE=off: the check-in as before')
config.anticipate = true

console.log(`OK: ${n} prep checks passed`)
