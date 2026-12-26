// node src/notebooklm-selftest.js: offline checks of the NotebookLM steps with a fake page (no browser, no network),
// and of how the exam prep uses them.
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'

process.env.HELPER_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-nlm-'))
process.env.HELPER_ENV_FILE = '/nonexistent/.env'
delete process.env.NOTEBOOKLM
const n = await import('./notebooklm.js')
const x = await import('./exam-prep.js')

let passed = 0
let failed = 0
const ok = (cond, name) => {
  if (cond) passed++
  else {
    failed++
    console.log(`FAIL  ${name}`)
  }
}

// A fake NotebookLM: home page, then a new notebook with the "add source" window, then the pasted text.
function fakePage({ home = 'https://notebooklm.google.com/', homeText = 'Create new notebook', create = 'Create new', paste = 'Copied text', insert = 'Insert', textarea = true } = {}) {
  const s = { url: '', text: '', step: 'none', typed: '', pressed: [], closed: false }
  const find = (words, label) => words.some((w) => new RegExp(w, 'i').test(label))
  return {
    s,
    async goto(url) {
      s.url = url === n.NOTEBOOK_HOME ? home : url
      s.text = homeText
      s.step = 'home'
    },
    async info() {
      return { url: s.url, text: s.text }
    },
    async press(words) {
      const at = { home: create, source: paste, typed: insert }[s.step]
      if (!at || !find(words, at)) return ''
      s.pressed.push(at)
      if (s.step === 'home') {
        s.step = 'source'
        s.url = 'https://notebooklm.google.com/notebook/abc-123?addSource=true'
        s.text = 'Add sources'
      } else if (s.step === 'source') s.step = textarea ? 'paste' : 'stuck'
      else if (s.step === 'typed') {
        s.step = 'done'
        s.text = 'Sources 1'
      }
      return at
    },
    async type(sel, text) {
      if (s.step !== 'paste') return false
      s.typed = text
      s.step = 'typed'
      return true
    },
    async close() {
      s.closed = true
    },
  }
}
const fast = { wait: 0.001 }

// English page, the whole way.
let p = fakePage()
let r = await n.addNotebook('summary text', { ...fast, page: async () => p })
ok(r.link === 'https://notebooklm.google.com/notebook/abc-123', 'link without the query')
ok(p.s.typed === 'summary text', 'the text is pasted')
ok(p.s.pressed.join('|') === 'Create new|Copied text|Insert', 'presses create, copied text, insert')
ok(p.s.closed, 'the tab is closed')

// Hebrew page.
p = fakePage({ homeText: 'יצירת מחברת חדשה', create: 'יצירת מחברת חדשה', paste: 'טקסט שהועתק', insert: 'הוספה' })
r = await n.addNotebook('סיכום', { ...fast, page: async () => p })
ok(r.link.endsWith('/notebook/abc-123'), 'hebrew page works')

// Signed out: Google's sign-in page, nothing pressed.
p = fakePage({ home: 'https://accounts.google.com/v3/signin/identifier', homeText: 'Sign in' })
let err = await n.addNotebook('x', { ...fast, page: async () => p }).catch((e) => e)
ok(err?.kind === 'login' && /להיכנס לחשבון Google/.test(err.message), 'signed out: login message')
ok(!p.s.pressed.length && p.s.closed, 'signed out: nothing pressed, tab closed')

// The marketing site (signed out) is not NotebookLM itself.
ok(n.blockedBy({ url: 'https://notebooklm.google/', text: 'Try NotebookLM' })?.kind === 'login', 'marketing site counts as signed out')
ok(n.blockedBy({ url: 'https://notebooklm.google.com/', text: 'Our systems have detected unusual traffic' })?.kind === 'captcha', 'captcha')
ok(n.blockedBy({ url: 'https://notebooklm.google.com/', text: "You've reached the maximum number of notebooks" })?.kind === 'limit', 'notebook limit')
ok(n.blockedBy({ url: 'https://notebooklm.google.com/', text: 'Create new' }) === null, 'normal page is not blocked')

// A page it does not know: clear message, no guessing.
p = fakePage({ create: 'Something else' })
err = await n.addNotebook('x', { ...fast, page: async () => p }).catch((e) => e)
ok(err?.kind === 'ui' && /מחברת חדשה/.test(err.message), 'unknown home page: ui error')
p = fakePage({ textarea: false })
err = await n.addNotebook('x', { ...fast, page: async () => p }).catch((e) => e)
ok(err?.kind === 'ui' && /התיבה/.test(err.message), 'no text box: ui error')

// Too slow: the whole thing stops.
const slow = { goto: () => new Promise(() => {}), info: async () => ({}), press: async () => '', type: async () => false, close: async () => {} }
err = await n.addNotebook('x', { page: async () => slow, totalMs: 50 }).catch((e) => e)
ok(/בזמן/.test(err?.message || ''), 'times out')

// Words that must not be pressed by mistake.
const hit = (list, label) => list.some((w) => new RegExp(w, 'i').test(label))
ok(!hit(n.WORDS.create, 'Create audio overview'), 'create: not audio overview')
ok(!hit(n.WORDS.insert, 'Add source'), 'insert: not "Add source"')
ok(hit(n.WORDS.paste, 'Paste text'), 'paste: Paste text')

// The page-side presser is valid JavaScript.
let parses = true
try {
  new Function(`return ${n.PRESS}`)
} catch {
  parses = false
}
ok(parses, 'press script parses')

// Off by default here (no cloud Gemini browser), and NOTEBOOKLM=off.
ok(n.notebookOn() === false, 'off without the cloud Gemini browser')
process.env.NOTEBOOKLM = 'off'
ok(n.notebookOn() === false, 'NOTEBOOKLM=off')
delete process.env.NOTEBOOKLM

// The exam prep: notebook link in the notice; a failure leaves the Drive doc and says why.
const exam = { key: 'k-nlm', title: 'מבחן בביולוגיה', subject: 'ביולוגיה', date: '2026-12-15' }
const now = new Date(2026, 11, 13, 10, 0)
const reply = '# סיכום\nתאים ורקמות.\n\n# בוחן\n1. מה זה תא?\n\n# תשובות\n1. יחידת החיים.'
let sent = ''
const deps = {
  gather: async () => [],
  write: async () => reply,
  writable: () => 'me@example.com',
  create: async () => ({ link: 'https://docs.google.com/document/d/1/edit' }),
  notebook: async (text) => {
    sent = text
    return { link: 'https://notebooklm.google.com/notebook/n1' }
  },
}
let prep = await x.prepareExam(exam, deps).catch((e) => e)
if (prep instanceof Error) console.log('prep error', prep.message)
ok(prep.notebook === 'https://notebooklm.google.com/notebook/n1', 'prep: notebook link')
ok(/^מבחן בביולוגיה \(15\.12\)/.test(sent) && /# בוחן תרגול/.test(sent), 'prep: source has the title and the quiz')
let notice = x.prepNotice(exam, prep, now)
ok(/מחברת ב-NotebookLM עם הכול: https:\/\/notebooklm/.test(notice), 'notice: notebook link')
ok(!/מקור חדש ← Google Drive/.test(notice), 'notice: no manual steps when the notebook is there')
ok(/המסמך: https:\/\/docs/.test(notice), 'notice: doc link still there')

prep = await x.prepareExam({ ...exam, key: 'k-nlm2' }, { ...deps, notebook: async () => { throw new n.NotebookError('login', n.LOGIN_TEXT) } })
notice = x.prepNotice(exam, prep, now)
ok(!prep.notebook && /מקור חדש ← Google Drive/.test(notice), 'failure: manual steps stay')
ok(/מחברת ב-NotebookLM לא נפתחה: NotebookLM לא מחובר/.test(notice), 'failure: says why')

// Again later, for an exam already prepared: from what was saved, no model call.
const { tools } = await import('./tools.js')
const tool = tools.find((t) => t.name === 'exam_prep')
let got = ''
const again = await tool.run({ action: 'notebook', title: 'ביולוגיה' }, {}, { now, notebook: async (text) => ((got = text), { link: 'https://notebooklm.google.com/notebook/n2' }) })
ok(/פתחתי מחברת ב-NotebookLM למבחן בביולוגיה: https:\/\/notebooklm\.google\.com\/notebook\/n2/.test(again), 'retry: opens and says the link')
ok(/תאים ורקמות/.test(got) && /יחידת החיים/.test(got), 'retry: uses the saved summary and answers')
ok(/כבר יש מחברת.*n[12]/.test(await tool.run({ action: 'notebook', title: 'ביולוגיה' }, {}, { now, notebook: async () => ({ link: 'x' }) })), 'retry: says when one is already there')
ok(/לא נפתחה: NotebookLM לא מחובר/.test(await x.retryNotebook('ביולוגיה', now, { again: true, notebook: async () => { throw new n.NotebookError('login', n.LOGIN_TEXT) } })), 'retry: failure says why')
ok(/תכתוב "תפתח מחברת NotebookLM"/.test(notice), 'failure notice: says how to try again')
process.env.NOTEBOOK_RETRY = 'off'
ok(/כבויה/.test(await tool.run({ action: 'notebook' }, {}, { now })), 'NOTEBOOK_RETRY=off')
ok(!/תפתח מחברת/.test(x.prepNotice(exam, prep, now)), 'NOTEBOOK_RETRY=off: no hint')
delete process.env.NOTEBOOK_RETRY
ok(/אין מה לשים/.test(await x.retryNotebook('', new Date(2027, 5, 1))), 'retry: nothing prepared')

// The last try is kept for /doctor; off here (no cloud Gemini browser), so /doctor shows no line.
const { state: st } = await import('./store.js')
ok(st.examPrep?.notebookLast?.ok === false && /לא מחובר/.test(st.examPrep.notebookLast.error), 'last try kept for /doctor')
ok(x.notebookStatus() === null, 'notebookStatus: null while NotebookLM is off')

// The morning line and /status mention the notebook when there is one.
{
  const st2 = (await import('./store.js')).state
  const b = st2.examPrep
  b.exams = [{ key: 'k-nlm', title: 'מבחן בביולוגיה', date: '2026-12-15', from: 'manual' }]
  b.done['k-nlm'].notebook = 'https://notebooklm.google.com/notebook/n1'
  const morning = x.examBriefLines(new Date(2026, 11, 14, 8, 0))
  ok(/מחר מבחן בביולוגיה/.test(morning[0]) && /המחברת ב-NotebookLM, עם הסיכום הקולי: https:\/\/notebooklm\.google\.com\/notebook\/n1/.test(morning[0]), 'morning: notebook link', morning[0])
  process.env.BRIEF_EXAM_NOTEBOOK = 'off'
  ok(!/NotebookLM/.test(x.examBriefLines(new Date(2026, 11, 14, 8, 0))[0]), 'BRIEF_EXAM_NOTEBOOK=off')
  delete process.env.BRIEF_EXAM_NOTEBOOK
  ok(/ויש מחברת ב-NotebookLM/.test(x.examLines(new Date(2026, 11, 13, 8, 0)).join('\n')), '/status: says a notebook is there')

  // Catch-up: a prepared exam without a notebook gets one on its own, at most twice, 12 hours apart.
  b.done['k-auto'] = { date: '2026-12-16', title: 'מבחן בכימיה', summary: 'סיכום כימיה', quiz: 'q', answers: 'a', notebook: '' }
  b.notebookLast = { at: 0, ok: false, kind: 'login' }
  const told = []
  const say = async (text, urgent, key) => told.push({ text, key })
  let calls = 0
  const fail = { notebook: async () => { calls++; throw new n.NotebookError('login', n.LOGIN_TEXT) } }
  const t1 = new Date(2026, 11, 13, 12, 0)
  ok((await x.notebookCatchUp(say, t1, fail)) === null && calls === 1 && !told.length, 'catch-up: a failure is quiet')
  ok((await x.notebookCatchUp(say, new Date(t1.getTime() + 3600000), fail)) === null && calls === 1, 'catch-up: not again within 12 hours')
  const okBook = { notebook: async (text) => { calls++; return /סיכום כימיה/.test(text) ? { link: 'https://notebooklm.google.com/notebook/auto1' } : {} } }
  const r = await x.notebookCatchUp(say, new Date(t1.getTime() + 13 * 3600000), okBook)
  ok(r?.notebook?.endsWith('auto1') && told.length === 1 && /פתחתי לך עכשיו מחברת ב-NotebookLM למבחן בכימיה/.test(told[0].text) && told[0].key === 'exam-notebook:k-auto', 'catch-up: success is said once', JSON.stringify(told))
  ok(b.done['k-auto'].notebook.endsWith('auto1'), 'catch-up: link saved')
  b.done['k-auto2'] = { date: '2026-12-17', title: 'מבחן בפיזיקה', summary: 's', quiz: 'q', answers: 'a', notebook: '' }
  b.notebookLast = { at: t1.getTime() + 13 * 3600000, ok: false, kind: 'captcha' }
  ok((await x.notebookCatchUp(say, new Date(t1.getTime() + 14 * 3600000), okBook)) === null, 'catch-up: not after a CAPTCHA (needs him)')
  b.notebookLast = { at: 0, ok: false, kind: 'login' }
  process.env.NOTEBOOK_AUTO_RETRY = 'off'
  ok((await x.notebookCatchUp(say, new Date(t1.getTime() + 40 * 3600000), okBook)) === null, 'NOTEBOOK_AUTO_RETRY=off')
  delete process.env.NOTEBOOK_AUTO_RETRY
  ok((await x.notebookCatchUp(say, new Date(t1.getTime() + 40 * 3600000), {})) === null, 'catch-up: nothing while NotebookLM is off here')
}

console.log(`notebooklm selftest: ${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
