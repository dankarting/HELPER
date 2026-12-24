// node src/homework-eve-selftest.js: the evening-before homework reminder, offline (no network, no model).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-hw-eve-'))
process.env.HELPER_DATA_DIR = tmp
process.env.HELPER_ENV_FILE = path.join(tmp, '.env')
process.env.HELPER_OFFLINE = '1'
for (const k of ['SCHOOLWORK', 'SCHOOLWORK_TZ', 'HOMEWORK_EVE', 'QUIET_HOURS']) delete process.env[k]

const SW = await import('./schoolwork.js')
const E = await import('./homework-eve.js')
const { state } = await import('./store.js')

let passed = 0
let failed = 0
const ok = (cond, name, info = '') => {
  if (cond) passed++
  else {
    failed++
    console.log(`FAIL  ${name}${info ? `  ${String(info).slice(0, 400)}` : ''}`)
  }
}

// Israel wall clock in December is UTC+2.
const at = (iso) => Date.parse(iso)
const T0 = at('2026-12-15T08:00:00Z') // Tuesday 10:00
const EVE = at('2026-12-15T17:30:00Z') // Tuesday 19:30
const sent = []
const notify = async (text, urgent, key) => sent.push({ text, key })

state.owner = { jid: 'owner@s.whatsapp.net' }
ok((await E.homeworkEveJob(notify, EVE)) === null && !sent.length, 'off while the homework list is off')

process.env.SCHOOLWORK = 'on'
SW.ingest('groups', [{ sourceId: 'g0', title: 'ישן', course: 'ט2' }], T0 - 3600000) // first read of a source is a baseline
SW.ingest('groups', [
  { sourceId: 'g1', title: 'לפתור עמ\' 45 שאלות 1-5', course: 'ט2', subject: 'מתמטיקה', due: { day: '2026-12-16' } },
  { sourceId: 'g2', title: 'לקרוא את הסיפור', course: 'ט2', subject: 'ספרות', due: { day: '2026-12-16', time: '08:00' } },
  { sourceId: 'g3', title: 'עבודה בהיסטוריה', course: 'ט2', subject: 'היסטוריה', due: { day: '2026-12-18' } },
], T0)
SW.ingest('classroom', [{ sourceId: 'c1', title: 'Unit 4 worksheet', course: 'אנגלית', due: { day: '2026-12-16', time: '23:59' } }], T0 - 3600000)
SW.ingest('classroom', [{ sourceId: 'c1', title: 'Unit 4 worksheet', course: 'אנגלית', due: { day: '2026-12-16', time: '23:59' } }], T0)

const due = SW.dueTomorrow(EVE)
ok(due.length === 2, 'two group items due tomorrow', JSON.stringify(due))
ok(!due.some((i) => /Unit 4/.test(i.title)), 'Classroom work is left to its own reminder')
ok(!due.some((i) => /היסטוריה/.test(i.title)), 'later work is not tomorrow')

ok((await E.homeworkEveJob(notify, at('2026-12-15T15:00:00Z'))) === null, 'not before 19:00')
const text = await E.homeworkEveJob(notify, EVE)
ok(sent.length === 1 && sent[0].key === 'homework-eve:2026-12-15', 'sent once with a day key', JSON.stringify(sent))
ok(/למחר יש 2 דברים להגיש/.test(text) && /לפתור עמ' 45/.test(text) && /לקרוא את הסיפור .*עד 08:00/.test(text), 'the text lists both, with the time', text)
ok(/סיימתי את/.test(text), 'says how to mark done')
ok((await E.homeworkEveJob(notify, EVE + 600000)) === null && sent.length === 1, 'once a day')

// Marked done: not reminded the next evening for it; cancelled in a group: left out.
sent.length = 0
const wed = at('2026-12-16T17:30:00Z')
SW.ingest('groups', [{ sourceId: 'g4', title: 'דף עבודה בפיזיקה', course: 'ט2', subject: 'פיזיקה', due: { day: '2026-12-17' } }], wed - 3600000)
const n4 = SW.load().items.find((i) => i.title === 'דף עבודה בפיזיקה').n
SW.markDone([n4], wed - 1000)
ok((await E.homeworkEveJob(notify, wed)) === null && !sent.length, 'nothing open for tomorrow: nothing sent')

// One item: singular wording.
ok(/למחר יש להגיש את זה/.test(E.eveHomeworkText([{ title: 'x', where: 'קבוצת ט2' }])), 'one item: singular')
ok(E.eveHomeworkText([]) === '', 'none: empty')
const many = E.eveHomeworkText(Array.from({ length: 8 }, (_, i) => ({ title: `מטלה ${i}`, where: 'w' })))
ok(/ועוד 2/.test(many) && (many.match(/^•/gm) || []).length === 6, 'many: six lines and the rest counted')

// An evening daily summary that already went out today covers tomorrow's work: no second message.
{
  sent.length = 0
  state.homeworkEve = {}
  process.env.SCHOOLWORK_DAILY_TIME = '18:00'
  const thu = at('2026-12-17T17:30:00Z')
  SW.ingest('groups', [{ sourceId: 'g9', title: 'סיכום פרק בביולוגיה', course: 'ט2', subject: 'ביולוגיה', due: { day: '2026-12-18' } }], thu - 7200000)
  SW.load().lastDaily = '2026-12-17'
  ok((await E.homeworkEveJob(notify, thu)) === null && !sent.length, 'evening summary already sent today: no second message')
  SW.load().lastDaily = '2026-12-16'
  state.homeworkEve = {}
  ok(/סיכום פרק בביולוגיה/.test((await E.homeworkEveJob(notify, thu)) || ''), 'evening summary not sent yet today: reminder goes')
  process.env.SCHOOLWORK_DAILY_TIME = '15:00'
  SW.load().lastDaily = '2026-12-17'
  state.homeworkEve = {}
  ok(/סיכום פרק בביולוגיה/.test((await E.homeworkEveJob(notify, thu)) || ''), 'afternoon summary: reminder still goes')
  delete process.env.SCHOOLWORK_DAILY_TIME
}

// Off switch.
process.env.HOMEWORK_EVE = 'off'
state.homeworkEve = {}
ok((await E.homeworkEveJob(notify, at('2026-12-17T17:30:00Z'))) === null, 'HOMEWORK_EVE=off')
delete process.env.HOMEWORK_EVE

// In the scheduler round.
const sched = fs.readFileSync(new URL('./scheduler.js', import.meta.url), 'utf8')
ok(/homeworkEveJob\(n\)/.test(sched), 'the job is in the scheduler')

console.log(`homework eve selftest: ${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
