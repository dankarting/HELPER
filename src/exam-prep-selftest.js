// node src/exam-prep-selftest.js: offline checks of exam prep (finding exams, the material, the summary and quiz, the
// doc, the notice, the scheduler job and the tool). No network, no model.
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'

process.env.HELPER_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-exam-'))
process.env.HELPER_ENV_FILE = '/nonexistent/.env'
delete process.env.EXAM_PREP
delete process.env.EXAM_PREP_DAYS
const x = await import('./exam-prep.js')
const { state } = await import('./store.js')
const { tools } = await import('./tools.js')

let passed = 0
let failed = 0
const ok = (cond, name) => {
  if (cond) passed++
  else {
    failed++
    console.log(`FAIL  ${name}`)
  }
}

// Sunday 13 December 2026, 10:00.
const now = new Date(2026, 11, 13, 10, 0)

ok(x.subjectOf('מבחן בהיסטוריה') === 'היסטוריה', 'subject: מבחן בהיסטוריה')
ok(x.subjectOf('בוחן מתמטיקה פרק 3') === 'מתמטיקה פרק 3', 'subject: בוחן מתמטיקה פרק 3')
ok(x.subjectOf('מבחן ב-ביולוגיה') === 'ביולוגיה', 'subject with a hyphen')
ok(x.subjectOf('מבחן') === 'מבחן', 'a bare word stays')
ok(JSON.stringify(x.searchWords({ subject: 'מתמטיקה פרק 3' })) === '["מתמטיקה"]', 'search words drop filler and numbers')

// Webtop: exams yes; assignments, returned exams and dateless ones no.
const read = {
  changes: {
    exams: [
      { id: 1, textualType: 'מבחן', title: 'היסטוריה', subject: 'היסטוריה', date: '2026-12-16T00:00:00' },
      { id: 2, textualType: 'מטלה', title: 'עבודה באנגלית', date: '2026-12-15' },
      { id: 3, textualType: 'הודעה', title: 'החזרת מבחנים בביולוגיה', date: '2026-12-15' },
      { id: 4, textualType: 'בוחן', title: 'בוחן פיזיקה' },
    ],
  },
  school: [{ date: '2026-12-17', data: { classes: [{ hours: [{ exams: [{ id: 5, title: 'בוחן בכימיה' }] }] }] } }],
}
const fromWeb = x.examsFromWebtop(read)
ok(fromWeb.length === 2, `webtop: two exams (${fromWeb.length})`)
ok(fromWeb[0].title === 'מבחן: היסטוריה' && fromWeb[0].date === '2026-12-16' && fromWeb[0].subject === 'היסטוריה', 'webtop exam fields')
ok(fromWeb[1].date === '2026-12-17' && /כימיה/.test(fromWeb[1].title), 'webtop exam from the school board')

const events = [
  { id: 'a', title: 'מבחן במתמטיקה', start: new Date(2026, 11, 15, 8, 0) },
  { id: 'b', title: 'ארוחת ערב', start: new Date(2026, 11, 15, 19, 0) },
  { id: 'c', title: 'מבחן בהיסטוריה', start: new Date(2026, 11, 16, 8, 0) },
  { id: 'd', title: 'מבחן אנגלית בוטל', start: new Date(2026, 11, 16, 8, 0) },
]
const fromCal = x.examsFromCalendar(events)
ok(fromCal.length === 2 && fromCal[0].subject === 'מתמטיקה' && fromCal[0].date === '2026-12-15', 'calendar: exam events only, not a cancelled one')

state.owner = { jid: 'me' }
const list = x.rememberExams([...fromWeb, ...fromCal, { key: 'old', title: 'מבחן ישן', date: '2026-12-01' }], now)
ok(list.length === 3, `remembered: the same history exam from two places once, past dropped (${list.length})`)
ok(list[0].date === '2026-12-15', 'soonest first')

const due = x.dueExams(now, { days: 4 })
ok(due.length === 3, 'due within 4 days')
ok(x.dueExams(now, { days: 3 }).length === 2, 'not before the window')
ok(x.dueExams(now, { days: 4, done: { [due[0].key]: {} } }).length === 2, 'a prepared exam is not due again')

// Material: Classroom first, Drive after; Helper's own prep docs skipped; files read in full up to the cap.
const calls = []
const fakeGoogle = {
  googleAccounts: () => ['me@x.com'],
  classroomWork: async () => [
    { id: 'w1', courseId: 'c1', course: 'מתמטיקה', title: 'דף חזרה' },
    { id: 'w2', courseId: 'c2', course: 'ספרות', title: 'שיר' },
  ],
  classroomAssignment: async (_a, courseId, id) => ({ course: 'מתמטיקה', title: 'דף חזרה', description: 'חזרה למבחן: משוואות ריבועיות, נוסחת השורשים, פירוק לגורמים, דוגמאות פתורות ושאלות.', link: 'https://classroom/w1', materials: [{ kind: 'drive', id: 'f1', title: 'סיכום משוואות', link: 'https://drive/f1' }] }),
  driveSearch: async (_a, q) => (calls.push(q), [
    { id: 'f2', name: 'מתמטיקה פרק 3', webViewLink: 'https://drive/f2', modifiedTime: '2026-12-10' },
    { id: 'f3', name: 'הכנה למבחן: ישן', webViewLink: 'https://drive/f3', modifiedTime: '2026-12-12' },
    { id: 'f1', name: 'סיכום משוואות', webViewLink: 'https://drive/f1', modifiedTime: '2026-12-01' },
  ]),
  driveRead: async (_a, id) => `${id} ` + 'תוכן החומר '.repeat(20),
}
const mat = await x.gatherMaterial({ title: 'מבחן במתמטיקה', subject: 'מתמטיקה', date: '2026-12-15' }, fakeGoogle)
ok(calls[0] === 'מתמטיקה', 'drive searched with the subject')
ok(mat.length === 3, `three sources (${mat.length})`)
ok(mat[0].title.startsWith('מתמטיקה: דף חזרה') && mat[1].title === 'סיכום משוואות' && mat[2].title === 'מתמטיקה פרק 3', 'classroom first, then drive, no duplicate')
ok(!mat.some((m) => m.title.startsWith('הכנה למבחן')), 'own prep docs are not material')
ok((await x.gatherMaterial({ title: 'מבחן', subject: 'מתמטיקה', date: '2026-12-15' }, { ...fakeGoogle, googleAccounts: () => [] })).length === 0, 'no Google account: no material')
const broken = await x.gatherMaterial({ title: 'מבחן', subject: 'מתמטיקה', date: '2026-12-15' }, { ...fakeGoogle, classroomWork: async () => { throw new Error('403') }, driveRead: async () => { throw new Error('x') } })
ok(Array.isArray(broken) && broken.length === 0, 'errors leave the material empty, not a crash')

const msgs = x.prepMessages({ title: 'מבחן במתמטיקה', date: '2026-12-15' }, mat)
ok(/<material n="1"/.test(msgs[1].content) && /לא ממלאים/.test(msgs[0].content), 'material is wrapped and marked as data')
ok(/הידע הכללי/.test(x.prepMessages({ title: 'מבחן', date: '2026-12-15' }, [])[0].content), 'no material: says it is general')

const md = '# סיכום\n- נוסחת השורשים\n\n# בוחן תרגול\n1. מה הפתרון?\nא. 1\nב. 2\n\n# תשובות\n1. ב, כי...'
const sp = x.splitPrep(md)
ok(sp.summary.includes('נוסחת') && sp.quiz.startsWith('1. מה') && sp.answers.startsWith('1. ב'), 'split into summary, quiz, answers')
ok(x.splitPrep('שלום').quiz === '', 'nothing to split')

// prepareExam: writes, saves the doc, remembers the quiz.
const exam = list[0]
const created = []
const deps = { gather: async () => mat, write: async () => md, writable: () => 'me@x.com', create: async (email, doc) => (created.push({ email, doc }), { link: 'https://docs/prep1' }) }
const r = await x.prepareExam(exam, deps)
ok(r.link === 'https://docs/prep1' && created[0].doc.name.startsWith('הכנה למבחן: מבחן במתמטיקה (15.12)'), 'doc saved with a clear name')
ok(/# החומר שהסתמכתי עליו/.test(created[0].doc.content) && /# בוחן תרגול/.test(created[0].doc.content), 'doc has the quiz and the sources')
ok(state.examPrep.done[exam.key]?.quiz.startsWith('1.'), 'quiz remembered for the chat')
const noDoc = await x.prepareExam({ ...exam, key: 'k2' }, { ...deps, create: async () => { throw new Error('403') } })
ok(noDoc.link === '' && state.examPrep.done.k2, 'a failed doc still keeps the prep')
let threw = false
try {
  await x.prepareExam({ ...exam, key: 'k3' }, { ...deps, write: async () => 'סתם' })
} catch {
  threw = true
}
ok(threw && !state.examPrep.done.k3, 'no quiz from the model: nothing saved')

const note = x.prepNotice(exam, r, now)
ok(/מחרתיים/.test(note) && /https:\/\/docs\/prep1/.test(note) && /NotebookLM/.test(note) && /תבחן אותי/.test(note), 'notice: when, link, NotebookLM, quiz offer')
ok(/הידע הכללי/.test(x.prepNotice(exam, { ...r, general: true, sources: [] }, now)), 'notice says when there was no material')
ok(x.whenText('2026-12-14', now) === 'מחר' && /ביום שישי \(18\.12\)/.test(x.whenText('2026-12-18', now)), 'when text')

// The job: off switch, quiet hours, once an hour, one exam a run, retries.
delete state.examPrep
x.rememberExams(fromCal, now)
const sent = []
const notify = async (text, urgent, key) => sent.push({ text, key })
const jobDeps = { events: [], write: async () => md, gather: async () => [], writable: () => 'me@x.com', create: async () => ({ link: 'https://docs/p' }) }
process.env.EXAM_PREP = 'off'
ok((await x.examPrepJob(notify, now, jobDeps)) === null && !sent.length, 'EXAM_PREP=off does nothing')
delete process.env.EXAM_PREP
const first = await x.examPrepJob(notify, now, jobDeps)
ok(first?.exam.date === '2026-12-15' && sent.length === 1 && sent[0].key.startsWith('exam-prep:'), 'prepares the nearest exam and tells him')
ok((await x.examPrepJob(notify, new Date(now.getTime() + 600000), jobDeps)) === null, 'not again within the hour')
const second = await x.examPrepJob(notify, new Date(now.getTime() + 3700000), jobDeps)
ok(second?.exam.date === '2026-12-16' && sent.length === 2, 'next run: the next exam')
ok((await x.examPrepJob(notify, new Date(now.getTime() + 7400000), jobDeps)) === null, 'all prepared: nothing more')
const failing = { ...jobDeps, write: async () => 'x' }
delete state.examPrep
x.rememberExams(fromCal, now)
await x.examPrepJob(notify, now, failing)
ok(state.examPrep.tried[fromCal[0].key]?.n === 1 && sent.length === 2, 'a failure is counted and nothing is sent')
const retryTooSoon = await x.examPrepJob(notify, new Date(now.getTime() + 2 * 3600000), jobDeps)
ok(retryTooSoon?.exam.date === '2026-12-16', 'a failed exam waits six hours; the next one goes first')

// Quiet hours: nothing.
const { config } = await import('./config.js')
const quiet = config.quiet
config.quiet = { from: 0, to: 24 * 60 }
delete state.examPrep
x.rememberExams(fromCal, now)
ok((await x.examPrepJob(notify, now, jobDeps)) === null, 'quiet hours: waits')
config.quiet = quiet

// The tool.
const tool = tools.find((t) => t.name === 'exam_prep')
ok(tool && x.examPrepTool === tool, 'exam_prep is one of Helper\'s tools')
delete state.examPrep
const prepared = await tool.run({ action: 'prepare', title: 'מבחן בתנ"ך', date: '2026-12-17' }, {}, { ...jobDeps, now })
ok(/מוכנה/.test(prepared) && /https:\/\/docs\/p/.test(prepared) && /action=quiz/.test(prepared), 'prepare now')
ok(/צריך שם מבחן/.test(await tool.run({ action: 'prepare', title: 'x' }, {}, { now })), 'prepare needs a date')
const quiz = await tool.run({ action: 'quiz', title: 'תנ"ך' }, {}, { now })
ok(/שאלה אחת בכל פעם/.test(quiz) && /תשובות \(רק בשבילך\)/.test(quiz), 'quiz: one question at a time, answers kept back')
ok(/מבחן בתנ"ך/.test(await tool.run({ action: 'list' }, {}, { now })), 'list shows it')
// /status lists the upcoming exams and whether each is ready.
{
  const lines = x.examLines(now)
  ok(lines.some((l) => /מבחן בתנ"ך/.test(l) && /מוכנים/.test(l)), `status: the prepared exam says ready: ${lines.join(' | ')}`)
  const { status } = await import('./status.js')
  ok(/\*מבחנים קרובים \(\d\)\*/.test(status(null)) || x.examLines().length === 0, 'status has the exams section when there are upcoming exams')
  process.env.EXAM_PREP = 'off'
  ok(x.examLines(now).length === 0, 'EXAM_PREP=off: no exams in /status')
  delete process.env.EXAM_PREP
}
// The morning message: the exam the day before and on the day, with what is ready.
{
  const b = state.examPrep
  const e = b.exams.find((x) => b.done[x.key])
  const dayBefore = new Date(new Date(`${e.date}T08:00`).getTime() - 86400000)
  const lines = x.examBriefLines(dayBefore)
  ok(lines.length >= 1 && lines.some((l) => l.startsWith('מחר') && l.includes('תבחן אותי')), `the day before: ${lines.join(' | ')}`)
  ok(x.examBriefLines(new Date(`${e.date}T08:00`)).some((l) => l.startsWith('היום')), 'on the day: today')
  ok(x.examBriefLines(new Date(new Date(`${e.date}T08:00`).getTime() - 5 * 86400000)).every((l) => !l.includes(e.title)), 'days before: not in the morning message')
  const { todayText } = await import('./monitoring/delivery.js')
  ok(todayText({ events: [], exams: lines }, dayBefore).includes(lines[0]), 'the morning message carries it')
  process.env.BRIEF_EXAMS = 'off'
  ok(x.examBriefLines(dayBefore).length === 0, 'BRIEF_EXAMS=off: none')
  delete process.env.BRIEF_EXAMS
}
// The afternoon of the exam: one question, how did it go.
{
  const e = state.examPrep.exams[0]
  const day = (h) => new Date(`${e.date}T${String(h).padStart(2, '0')}:00`)
  const sent = []
  const notify = async (text, urgent, key) => sent.push({ text, key })
  state.owner ??= { jid: 'me' }
  const had = state.examPrep.askedDay
  delete state.examPrep.askedDay
  ok((await x.examFollowUpJob(notify, day(12))) === null && !sent.length, 'not before 16:00')
  const t = await x.examFollowUpJob(notify, day(17))
  ok(sent.length === 1 && t.startsWith('איך הלך') && t.includes(e.title) && t.endsWith('?'), `asked once: ${t}`)
  ok((await x.examFollowUpJob(notify, day(19))) === null && sent.length === 1, 'once a day')
  ok(x.followUpText([{ title: 'מבחן בתנ"ך' }, { title: 'בוחן אנגלית' }]) === 'איך הלכו היום במבחן בתנ"ך ובבוחן אנגלית?', 'two exams in one question')
  delete state.examPrep.askedDay
  process.env.EXAM_FOLLOWUP = 'off'
  ok((await x.examFollowUpJob(notify, day(17))) === null && sent.length === 1, 'EXAM_FOLLOWUP=off: not asked')
  delete process.env.EXAM_FOLLOWUP
  state.examPrep.askedDay = had
}
// The evening before: one line, with the quiz ready to go through now.
{
  const e = state.examPrep.exams[0]
  const eve = (h) => new Date(new Date(`${e.date}T${String(h).padStart(2, '0')}:00`).getTime() - 86400000)
  const sent = []
  const notify = async (text, urgent, key) => sent.push({ text, key })
  delete state.examPrep.eveDay
  const keepAt = state.examPrep.done[e.key]?.at
  if (state.examPrep.done[e.key]) state.examPrep.done[e.key].at = eve(10).getTime()
  ok((await x.examEveJob(notify, eve(15))) === null && !sent.length, 'not before 18:00')
  const t = await x.examEveJob(notify, eve(19))
  ok(sent.length === 1 && t.startsWith('מחר ') && t.includes(e.title), `said the evening before: ${t}`)
  ok(!state.examPrep.done[e.key] || t.includes('תבחן אותי'), 'with the quiz ready, offers it now')
  ok((await x.examEveJob(notify, eve(20))) === null && sent.length === 1, 'once an evening')
  ok(x.eveText([{ key: 'a', title: 'מבחן בתנ"ך' }], {}).includes('אכין לך עכשיו'), 'nothing ready: offers to prepare')
{
  const nb = { a: { notebook: 'https://notebooklm.google.com/notebook/z1' } }
  const one = x.eveText([{ key: 'a', title: 'מבחן בתנ"ך' }], nb)
  ok(/תבחן אותי/.test(one) && /הסיכום הקולי במחברת ב-NotebookLM: https:\/\/notebooklm\.google\.com\/notebook\/z1/.test(one), 'eve: notebook link when there is one')
  ok(!/NotebookLM/.test(x.eveText([{ key: 'a', title: 'מבחן' }], { a: { link: 'd' } })), 'eve: no notebook, no line')
  const two = x.eveText([{ key: 'a', title: 'מבחן א' }, { key: 'b', title: 'מבחן ב' }], { a: nb.a, b: { notebook: 'https://notebooklm.google.com/notebook/z2' } })
  ok(/• מבחן א: .*z1/.test(two) && /• מבחן ב: .*z2/.test(two), 'eve: two notebooks listed')
  process.env.EXAM_EVE_NOTEBOOK = 'off'
  ok(!/NotebookLM/.test(x.eveText([{ key: 'a', title: 'מבחן' }], nb)), 'EXAM_EVE_NOTEBOOK=off')
  delete process.env.EXAM_EVE_NOTEBOOK
}
  delete state.examPrep.eveDay
  if (state.examPrep.done[e.key]) {
    state.examPrep.done[e.key].at = eve(19).getTime() - 3600000
    ok((await x.examEveJob(notify, eve(19))) === null && sent.length === 1, 'the summary went out an hour ago: not again')
  }
  delete state.examPrep.eveDay
  process.env.EXAM_EVE = 'off'
  ok((await x.examEveJob(notify, eve(19))) === null && sent.length === 1, 'EXAM_EVE=off: none')
  delete process.env.EXAM_EVE
  if (state.examPrep.done[e.key]) state.examPrep.done[e.key].at = keepAt
}
delete state.examPrep
ok(/עוד לא הכנתי/.test(await tool.run({ action: 'quiz' }, {}, { now })), 'quiz with nothing prepared says so')

// Gone from the calendar: dropped; moved: keeps its prep under the new day; today and beyond the window stay.
{
  const n0 = new Date(2026, 11, 20, 10, 0)
  const b = state.examPrep
  b.exams = []
  b.done = {}
  b.tried = {}
  x.rememberExams([
    { key: 'cal:ev1:2026-12-22', title: 'מבחן בגאוגרפיה', date: '2026-12-22', from: 'calendar' },
    { key: 'cal:ev2:2026-12-23', title: 'מבחן בכימיה', date: '2026-12-23', from: 'calendar' },
    { key: 'cal:ev3:2026-12-20', title: 'מבחן באזרחות', date: '2026-12-20', from: 'calendar' },
    { key: 'cal:ev4:2027-01-20', title: 'מבחן בספרות', date: '2027-01-20', from: 'calendar' },
    { key: 'manual:תנך:2026-12-22', title: 'מבחן בתנך', date: '2026-12-22', from: 'manual' },
  ], n0)
  b.done['cal:ev2:2026-12-23'] = { date: '2026-12-23', title: 'מבחן בכימיה', quiz: 'q', answers: 'a', notebook: 'nb' }
  const moved = { key: 'cal:ev2:2026-12-24', title: 'מבחן בכימיה', date: '2026-12-24', from: 'calendar' }
  x.rememberExams([moved], n0)
  const r = x.dropGoneExams([moved], n0, 6)
  const keys = b.exams.map((e) => e.key)
  ok(r.dropped.length === 1 && r.dropped[0].title === 'מבחן בגאוגרפיה' && !keys.includes('cal:ev1:2026-12-22'), 'gone: dropped')
  ok(r.moved.length === 1 && !keys.includes('cal:ev2:2026-12-23') && keys.includes('cal:ev2:2026-12-24'), 'moved: the new day stays')
  ok(b.done['cal:ev2:2026-12-24']?.notebook === 'nb' && b.done['cal:ev2:2026-12-24'].date === '2026-12-24' && !b.done['cal:ev2:2026-12-23'], 'moved: prep carried over')
  ok(!x.dueExams(n0, { days: 6 }).some((e) => e.key === 'cal:ev2:2026-12-24'), 'moved: not prepared twice')
  ok(keys.includes('cal:ev3:2026-12-20'), 'today: kept (may have started)')
  ok(keys.includes('cal:ev4:2027-01-20'), 'beyond the look: kept')
  ok(keys.includes('manual:תנך:2026-12-22'), 'one he named: kept')
  process.env.EXAM_DROP_GONE = 'off'
  x.rememberExams([{ key: 'cal:ev5:2026-12-22', title: 'מבחן בפיזיקה', date: '2026-12-22', from: 'calendar' }], n0)
  ok(x.dropGoneExams([], n0, 6).dropped.length === 0 && b.exams.some((e) => e.key === 'cal:ev5:2026-12-22'), 'EXAM_DROP_GONE=off')
  delete process.env.EXAM_DROP_GONE
}

console.log(`exam prep: ${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
