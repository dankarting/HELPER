// node src/homework-site-selftest.js
// The homework site (src/homework-site.js), offline, through its real HTTP handler with stand-in requests: who may
// open it (the homework key, its cookie, the settings sign-in, nothing else), what the list shows (subject, due
// bucket, every source, the "said in a group" note, coverage), marking done and back from the page (header, Origin,
// bad numbers), SCHOOLWORK off, SCHOOLWORK_SITE=off, and the summary's link line.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-hw-'))
process.env.HELPER_DATA_DIR = tmp
process.env.HELPER_ENV_FILE = path.join(tmp, '.env')
process.env.HELPER_OFFLINE = '1'
for (const k of ['SCHOOLWORK', 'SCHOOLWORK_GROUPS', 'SCHOOLWORK_SITE', 'SCHOOLWORK_SUBJECTS', 'SCHOOLWORK_TZ', 'WHATSAPP_GROUPS']) delete process.env[k]

let ok = true
const check = (name, cond, info = '') => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${info && !cond ? '  ' + String(info).slice(0, 400) : ''}`)
  if (!cond) ok = false
}

// Thursday 17 Dec 2026, 18:00 in Israel.
const NOW = Date.parse('2026-12-17T16:00:00Z')
const DAY = 86400000
const item = (n, over) => ({ id: `x:${n}`, n, source: 'classroom', link: '', title: `מטלה ${n}`, course: '', due: null, status: 'open', confidence: 'medium', also: [], evidence: [], reported: null, firstSeen: NOW - DAY, lastSeen: NOW, alerted: true, ...over })
fs.writeFileSync(
  path.join(tmp, 'schoolwork.json'),
  JSON.stringify({
    items: [
      item(1, { title: 'דף עבודה Unit 4', course: 'English 11', subject: 'אנגלית', due: { day: '2026-12-16', time: null }, link: 'https://classroom.google.com/c/1/a/2' }),
      item(2, { source: 'groups', course: 'י3 מתמטיקה', title: 'עמ\' 45 תרגילים 1-6', subject: 'מתמטיקה', due: { day: '2026-12-18', time: null }, dateGuessed: true, also: [{ source: 'webtopHomework', link: 'javascript:alert(1)' }] }),
      item(3, { source: 'webtop', title: 'מבחן בהיסטוריה', due: { day: '2026-12-22', time: '08:00' } }),
      item(4, { source: 'groups', course: 'י3 הורים', title: 'עבודה בתנ"ך <b>חשוב</b>', due: null, confidence: 'low', reported: { kind: 'change', at: NOW, due: { day: '2026-12-29' } } }),
      item(5, { title: 'הוגש כבר', status: 'done', closedAt: NOW - DAY }),
      item(6, { title: 'ישן', status: 'done', closedAt: NOW - 30 * DAY }),
    ],
    sources: { classroom: { lastOk: NOW - 5 * 60000 } },
    nextNum: 7,
  })
)

const SW = await import('./schoolwork.js')
SW._setProbes({ classroom: async () => true, webtop: async () => false })
const site = await import('./homework-site.js')
const KEY = site.homeworkKey('settings-token')

function request(method, url, { headers = {}, body = '' } = {}) {
  const req = Readable.from(body ? [Buffer.from(body)] : [])
  req.method = method
  req.url = url
  req.headers = { host: '1.2.3.4:3210', ...headers }
  return req
}
async function call(method, url, opts = {}, ctx = {}) {
  const req = request(method, url, opts)
  const out = { status: 0, headers: {}, body: '' }
  const res = {
    writeHead(status, headers) {
      out.status = status
      out.headers = headers
    },
    end(b) {
      out.body = String(b || '')
    },
  }
  const handled = await site.handleHomeworkSite(req, res, new URL(url, 'http://1.2.3.4:3210'), { signedIn: () => false, key: KEY, origins: ['http://1.2.3.4:3210'], now: () => NOW, ...ctx })
  out.handled = handled
  try {
    out.json = JSON.parse(out.body)
  } catch {}
  return out
}
const cookie = { cookie: `other=1; ${site.HW_COOKIE}=${KEY}` }

// ── the key and who may open it ──────────────────────────────────────────────────────────────────────
check('the key is 32 hex characters', /^[0-9a-f]{32}$/.test(KEY), KEY)
check('the key is not the settings token', KEY !== 'settings-token' && !KEY.includes('settings'))
check('the key follows the token', site.homeworkKey('other-token') !== KEY && site.homeworkKey('settings-token') === KEY)
check('other paths are not the site', (await call('GET', '/dash')).handled === false && (await call('GET', '/hwx')).handled === false)
let r = await call('GET', `/hw?k=${KEY}`)
check('the link sets a cookie for /hw only and drops the key from the address', r.status === 302 && r.headers.Location === '/hw' && /helper_hw=[0-9a-f]{32}; HttpOnly; SameSite=Lax; Path=\/hw;/.test(r.headers['Set-Cookie']), JSON.stringify(r.headers))
r = await call('GET', '/hw?k=wrong')
check('a wrong key: 403, no cookie', r.status === 403 && !r.headers['Set-Cookie'])
r = await call('GET', `/hw?k=${KEY}`, {}, { key: '' })
check('with no key set, no link works', r.status === 403)
check('no cookie: 403', (await call('GET', '/hw')).status === 403)
check('no cookie: the list is 403 too', (await call('GET', '/hw/api/list')).status === 403)
check('a wrong cookie: 403', (await call('GET', '/hw/api/list', { headers: { cookie: `${site.HW_COOKIE}=${'0'.repeat(32)}` } })).status === 403)
check('the settings token as the homework cookie: 403', (await call('GET', '/hw/api/list', { headers: { cookie: `${site.HW_COOKIE}=settings-token` } })).status === 403)
r = await call('GET', '/hw', { headers: cookie })
check('the cookie opens the page', r.status === 200 && r.body.includes('שיעורי בית') && r.body.includes('dir="rtl"'))
check('the page cannot be framed or cached', r.headers['X-Frame-Options'] === 'DENY' && r.headers['Cache-Control'] === 'no-store' && /frame-ancestors 'none'/.test(r.headers['Content-Security-Policy'] || ''))
check('the page writes text, never HTML', !/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(r.body))
check('the settings sign-in opens it too', (await call('GET', '/hw/api/list', {}, { signedIn: () => true })).status === 200)

// ── what it shows ────────────────────────────────────────────────────────────────────────────────────
process.env.SCHOOLWORK = 'on'
r = await call('GET', '/hw/api/list', { headers: cookie })
const v = r.json || {}
const byN = (n) => (v.open || []).find((i) => i.n === n)
check('the list answers', r.status === 200 && v.on === true, r.body)
check('open items only, by due date, undated last', JSON.stringify((v.open || []).map((i) => i.n)) === '[1,2,3,4]', JSON.stringify((v.open || []).map((i) => i.n)))
check('yesterday is late', byN(1)?.bucket === 'late')
check('tomorrow is tomorrow', byN(2)?.bucket === 'tomorrow' && byN(2)?.dueLabel === 'מחר')
check('next Tuesday is this week', byN(3)?.bucket === 'week')
check('no date is its own bucket', byN(4)?.bucket === 'nodate')
check('the subject is shown', byN(1)?.subject === 'אנגלית' && byN(2)?.subject === 'מתמטיקה')
check('a subject is found from the title when none was stored', byN(3)?.subject === 'היסטוריה' && byN(4)?.subject === 'תנ"ך', `${byN(3)?.subject} ${byN(4)?.subject}`)
check('a group item names its group and the other sources', JSON.stringify(byN(2)?.sources) === JSON.stringify([{ kind: 'whatsapp', label: 'וואטסאפ · י3 מתמטיקה' }, { kind: 'webtop', label: 'לוח שיעורי בית (Webtop)' }]), JSON.stringify(byN(2)?.sources))
check('Classroom is named', byN(1)?.sources?.[0]?.label === 'Classroom' && byN(1)?.sources?.[0]?.kind === 'classroom')
check('only https links are passed on', byN(1)?.link === 'https://classroom.google.com/c/1/a/2' && byN(2)?.link === '')
check('a date read from the text is marked', byN(2)?.dateGuessed === true && byN(1)?.dateGuessed === false)
check('an unsure item says so', byN(4)?.unsure === true && byN(1)?.unsure === false)
check('a change said in a group comes with its new date', byN(4)?.reported?.kind === 'change' && /29/.test(byN(4)?.reported?.dueLabel || ''), JSON.stringify(byN(4)?.reported))
check('titles are passed as plain text, for the page to show as text', byN(4)?.title.includes('<b>חשוב</b>'))
check('done this week is listed, older is not', JSON.stringify((v.closed || []).map((i) => i.n)) === '[5]', JSON.stringify((v.closed || []).map((i) => i.n)))
check('the subjects for the filter', JSON.stringify(v.subjects) === JSON.stringify(['אנגלית', 'היסטוריה', 'מתמטיקה', 'תנ"ך'].sort((a, b) => a.localeCompare(b, 'he'))), JSON.stringify(v.subjects))
check('coverage says what was and was not checked', (v.coverage || []).some((c) => c.ok && /Classroom/.test(c.text)) && (v.coverage || []).some((c) => !c.ok && /Webtop/.test(c.text)), JSON.stringify(v.coverage))

// ── done and back from the page ──────────────────────────────────────────────────────────────────────
const post = (what, body, headers = {}) => call('POST', `/hw/api/${what}`, { headers: { ...cookie, 'x-helper-hw': '1', origin: 'http://1.2.3.4:3210', ...headers }, body: JSON.stringify(body) })
check('a write without the page header: 403', (await post('done', { n: 1 }, { 'x-helper-hw': '' })).status === 403)
check('a write from another site: 403', (await post('done', { n: 1 }, { origin: 'http://evil.example' })).status === 403)
check('a write with no sign-in: 403', (await call('POST', '/hw/api/done', { headers: { 'x-helper-hw': '1' }, body: '{"n":1}' })).status === 403)
check('a GET cannot mark done', (await call('GET', '/hw/api/done', { headers: cookie })).status === 405)
check('a bad number: 400', (await post('done', { n: 'x' })).status === 400 && (await post('done', { n: -1 })).status === 400)
check('a body that is not JSON: 400', (await call('POST', '/hw/api/done', { headers: { ...cookie, 'x-helper-hw': '1' }, body: '{' })).status === 400)
r = await post('done', { n: 1 })
check('done marks it in Helper only and returns the new list', r.status === 200 && /סימנתי/.test(r.json?.message) && /Classroom/.test(r.json?.message) && !r.json.view.open.some((i) => i.n === 1) && r.json.view.closed.some((i) => i.n === 1), r.body)
SW._reload()
check('done is saved', SW.load().items.find((i) => i.n === 1)?.status === 'done')
r = await post('undo', { n: 1 })
check('undo puts it back', r.status === 200 && r.json.view.open.some((i) => i.n === 1), r.body)
r = await post('done', { n: 99 })
check('a number that is not open says so', r.status === 200 && /לא מצאתי/.test(r.json?.message))

// ── off ──────────────────────────────────────────────────────────────────────────────────────────────
process.env.SCHOOLWORK = 'off'
r = await call('GET', '/hw/api/list', { headers: cookie })
check('with tracking off the list says so', r.status === 200 && r.json?.on === false)
check('with tracking off nothing can be marked', (await post('done', { n: 2 })).status === 409)
process.env.SCHOOLWORK = 'on'
process.env.SCHOOLWORK_SITE = 'off'
r = await call('GET', `/hw?k=${KEY}`)
check('SCHOOLWORK_SITE=off: every /hw address is 404', r.status === 404 && r.handled === true && (await call('GET', '/hw/api/list', { headers: cookie })).status === 404)
delete process.env.SCHOOLWORK_SITE

// ── the link in the summary ──────────────────────────────────────────────────────────────────────────
check('no link set: no site line', !(await SW.summaryText(NOW)).includes('/hw?k='))
SW.setSiteLink(() => `http://1.2.3.4:3210/hw?k=${KEY}`)
check('with a link: the summary ends with it', (await SW.summaryText(NOW)).includes(`http://1.2.3.4:3210/hw?k=${KEY}`))
SW.setSiteLink(() => 'javascript:alert(1)')
check('a link that is not http(s) is not used', SW.siteLink() === '')
SW.setSiteLink(() => {
  throw new Error('no server yet')
})
check('a link that fails is no link', SW.siteLink() === '')
SW.setSiteLink(null)

fs.rmSync(tmp, { recursive: true, force: true })
console.log(ok ? '\nhomework-site: all passed' : '\nhomework-site: FAILED')
process.exit(ok ? 0 : 1)
