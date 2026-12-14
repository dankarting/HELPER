// node src/when-text-selftest.js: times said the way a person says them, and reminders that answer that way.
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-when-'))
process.env.HELPER_DATA_DIR = tmp
process.env.HELPER_OFFLINE = '1'
const { spokenWhen, lateNote, spokenAgo } = await import('./when-text.js')

let passed = 0
let failed = 0
const ok = (cond, name) => {
  if (cond) passed++
  else {
    failed++
    console.log(`FAIL  ${name}`)
  }
}
const eq = (a, b, name) => ok(a === b, `${name}: got "${a}", want "${b}"`)

// Saturday 12 Dec 2026, 21:05 local.
const now = new Date(2026, 11, 12, 21, 5)
eq(spokenWhen(new Date(2026, 11, 12, 21, 25), now), 'בעוד 20 דקות (21:25)', 'in 20 minutes')
eq(spokenWhen(new Date(2026, 11, 12, 21, 6), now), 'בעוד דקה (21:06)', 'in one minute')
eq(spokenWhen(new Date(2026, 11, 12, 23, 0), now), 'היום ב-23:00', 'later today')
eq(spokenWhen(new Date(2026, 11, 13, 8, 0), now), 'מחר ב-08:00', 'tomorrow')
eq(spokenWhen(new Date(2026, 11, 15, 9, 30), now), 'ביום שלישי ב-09:30', 'this week by day name')
eq(spokenWhen(new Date(2026, 11, 24, 9, 0), now), 'ב-24.12 ב-09:00', 'later this year by date')
eq(spokenWhen(new Date(2027, 0, 3, 9, 0), now), 'ב-3.1.2027 ב-09:00', 'next year with the year')
eq(spokenWhen(new Date(2026, 11, 11, 9, 0), now), 'אתמול ב-09:00', 'yesterday')
eq(spokenWhen(new Date(2026, 11, 13, 0, 30), now), 'מחר ב-00:30', 'past midnight is tomorrow, not in 205 minutes')
eq(spokenWhen('2026-12-13T08:00', now), 'מחר ב-08:00', 'a string is read too')
eq(spokenWhen('not a date', now), '', 'nonsense gives nothing')
for (const t of [new Date(2026, 11, 13, 8, 0), new Date(2026, 11, 24, 9, 0)]) ok(!/:\d\d:\d\d/.test(spokenWhen(t, now)), 'no seconds')

const { tools } = await import('./tools.js')
const { state } = await import('./store.js')
const tool = (name) => tools.find((t) => t.name === name)
state.reminders = []
const future = new Date(Date.now() + 26 * 3600000)
const pad = (n) => String(n).padStart(2, '0')
const local = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
const said = await tool('add_reminder').run({ text: 'לקחת כביסה', when: local(future) })
ok(said.startsWith('נקבעה: ') && !said.includes('לביום') && !said.includes('לבעוד') && !said.includes('#') && !/:\d\d:\d\d/.test(said), `the reminder answer reads like speech: ${said}`)
ok(said.includes('לא לכתוב לו'), 'the id is marked as not for him')
{
  const soon = await tool('add_reminder').run({ text: 'לכבות את הגז', when: local(new Date(Date.now() + 10 * 60000)) })
  ok(soon.startsWith('נקבעה: בעוד'), `in ten minutes reads "נקבעה: בעוד", not "לבעוד": ${soon}`)
  process.env.STYLE_GUARD = 'off'
  ok((await tool('add_reminder').run({ text: 'x', when: local(future) })).startsWith('נקבעה ל'), 'STYLE_GUARD=off: as before')
  delete process.env.STYLE_GUARD
  state.reminders = state.reminders.slice(0, 1)
}
ok(state.reminders.length === 1, 'the reminder is kept')
const daily = await tool('add_reminder').run({ text: 'כדור', when: local(future), repeat: 'daily' })
ok(daily.includes('כל יום'), 'a daily reminder says so')
const past = await tool('add_reminder').run({ text: 'ישן', when: local(new Date(Date.now() - 3 * 3600000)) })
ok(past.startsWith('הזמן הזה כבר עבר') && past.includes('בלי לשאול'), 'a past time tells the model to take the next one, not to ask')
const task = await tool('schedule_task').run({ instruction: 'בדוק את מחיר הביטקוין', when: local(future), repeat: 'weekly' })
ok(task.startsWith('המשימה תרוץ') && task.includes('כל שבוע') && !task.includes('#'), `a scheduled task answers the same way: ${task}`)
const tasks = JSON.parse(await tool('list_tasks').run({}))
ok(tasks.length >= 1 && tasks.every((t) => t.when && !/:\d\d:\d\d/.test(t.when)), 'scheduled tasks carry a spoken time')
const list = JSON.parse(await tool('list_reminders').run({}))
ok(list.every((r) => r.when && !/:\d\d:\d\d/.test(r.when)), 'the list carries a spoken time')

fs.rmSync(tmp, { recursive: true, force: true })
// A reminder that fires late says when it was meant for, in words. Times are offsets from a fixed moment, since
// importing the tools above set the process time zone.
{
  const at = new Date(2026, 11, 12, 21, 5)
  const ago = (min) => new Date(at.getTime() - min * 60000)
  const clock = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  eq(lateNote(ago(2), at), '', 'two minutes late is on time')
  eq(lateNote(ago(65), at), ` (באיחור, הייתה אמורה להגיע ${spokenWhen(ago(65), at)})`, 'late: when it was meant for')
  ok(lateNote(ago(65), at).includes(clock(ago(65))) && !/:\d\d:\d\d/.test(lateNote(ago(65), at)), 'with the clock time, no seconds')
  eq(lateNote(ago(65).toISOString(), at.getTime()), lateNote(ago(65), at), 'an ISO string and a number work too')
}

// How long ago, for the late-answer note.
eq(spokenAgo(30), 'דקה', 'under a minute is a minute')
eq(spokenAgo(12 * 60), '12 דקות', 'minutes')
eq(spokenAgo(60 * 60), 'שעה', 'an hour')
eq(spokenAgo(125 * 60), 'שעתיים', 'two hours')
eq(spokenAgo(180 * 60), '3 שעות', 'not 180 minutes')
eq(spokenAgo(26 * 3600), 'יום', 'a day')

console.log(`${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
