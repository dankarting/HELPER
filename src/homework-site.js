// The homework site: one page, on Helper's own settings server (ui.js, port 3210), that shows every open assignment
// from every school source together: what, which subject, due when, and where it came from (Classroom, Webtop, the
// Webtop homework board or a school WhatsApp group), plus what was checked and when.
//
//   GET  /hw?k=KEY        the link Helper sends him. KEY is swapped for a cookie scoped to /hw and dropped from the URL.
//   GET  /hw              the page (homework.html)
//   GET  /hw/api/list     the list as JSON
//   POST /hw/api/done     { n } mark item n as done in Helper's own list (nothing changes in Classroom or Webtop)
//   POST /hw/api/undo     { n } put it back
//
// Who can open it: whoever is signed in to the settings site, or holds the homework key. The key is derived from the
// settings token (HMAC), so it opens the homework page and nothing else, and changes whenever that token changes.
// No key, a wrong key or a cookie from somewhere else: 403. Writes need the same sign-in, a same-origin request and a
// custom header a plain form or a link on another site cannot send.
// SCHOOLWORK_SITE=off: every /hw address answers 404, as if this file were not there.
import fs from 'node:fs'
import path from 'node:path'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import * as schoolwork from './schoolwork.js'
import * as groups from './groups.js'
import { subjectOf } from './school-subject.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const PAGE = path.join(here, 'homework.html')
export const HW_COOKIE = 'helper_hw'
const DAY = 86400000

const off = (v) => ['off', '0', 'false', 'no'].includes(String(v || '').trim().toLowerCase())
export const siteOn = () => !off(process.env.SCHOOLWORK_SITE)

export const homeworkKey = (token) => createHmac('sha256', String(token || '')).update('homework-site:v1').digest('hex').slice(0, 32)

const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && a.length > 0 && timingSafeEqual(Buffer.from(a), Buffer.from(b))
const cookieOf = (req, name) => {
  for (const c of String(req.headers.cookie || '').split(/;\s*/)) if (c.startsWith(name + '=')) return c.slice(name.length + 1)
  return ''
}

// ── the view: plain data, no HTML, so the page puts every value in as text ───────────────────────────
const LABEL = { classroom: 'Classroom', webtop: 'Webtop', webtopHomework: 'לוח שיעורי בית (Webtop)', groups: 'וואטסאפ' }
const KIND = { classroom: 'classroom', webtop: 'webtop', webtopHomework: 'webtop', groups: 'whatsapp' }

function dayDiff(day, today) {
  const n = (d) => Date.UTC(...d.split('-').map((x, i) => Number(x) - (i === 1 ? 1 : 0))) / DAY
  return Math.round(n(day) - n(today))
}

// Which bucket on the page: late, today, tomorrow, this week (next 7 days), later, or no date.
export function bucketOf(due, today, time) {
  if (!due?.day) return 'nodate'
  const d = dayDiff(due.day, today)
  if (d < 0 || (d === 0 && due.time && time && due.time < time)) return 'late'
  if (d === 0) return 'today'
  if (d === 1) return 'tomorrow'
  if (d <= 7) return 'week'
  return 'later'
}

const sourcesOf = (i) => {
  const out = [{ kind: KIND[i.source] || 'other', label: i.source === 'groups' ? `וואטסאפ · ${i.course || 'קבוצה'}` : LABEL[i.source] || i.source }]
  for (const a of i.also || []) {
    const label = LABEL[a.source] || a.source
    if (!out.some((o) => o.label.startsWith(label))) out.push({ kind: KIND[a.source] || 'other', label })
  }
  return out
}
const linkOf = (i) => [i.link, ...(i.also || []).map((a) => a.link)].find((l) => /^https:\/\//.test(l || '')) || ''

export async function homeworkView(nowMs = Date.now()) {
  const s = schoolwork.load()
  const { day: today, time } = schoolwork.wall(nowMs)
  const row = (i) => ({
    n: i.n,
    title: i.title,
    subject: i.subject || subjectOf(i.title, i.course) || '',
    course: i.source === 'groups' ? '' : i.course || '',
    due: i.due ? { day: i.due.day, time: i.due.time || null } : null,
    dueLabel: schoolwork.dueLabel(i.due, nowMs),
    bucket: bucketOf(i.due, today, time),
    sources: sourcesOf(i),
    link: linkOf(i),
    unsure: i.confidence === 'low',
    dateGuessed: Boolean(i.dateGuessed),
    reported: i.reported ? { kind: i.reported.kind, dueLabel: i.reported.due ? schoolwork.dueLabel(i.reported.due, nowMs) : '' } : null,
    status: i.status,
    firstSeen: i.firstSeen || 0,
  })
  const sortKey = (i) => (i.due?.day ? `${i.due.day}T${i.due.time || '23:59'}` : '9999')
  const open = s.items.filter((i) => i.status === 'open').sort((a, b) => sortKey(a).localeCompare(sortKey(b))).map(row)
  const closed = s.items
    .filter((i) => i.status !== 'open' && nowMs - (i.closedAt || 0) < 7 * DAY)
    .sort((a, b) => (b.closedAt || 0) - (a.closedAt || 0))
    .slice(0, 40)
    .map(row)
  let coverage = []
  try {
    coverage = (await schoolwork.coverage(nowMs)).map((c) => ({ label: c.label, ok: c.ok, text: c.text }))
  } catch (e) {
    coverage = [{ label: 'מקורות', ok: false, text: `לא הצלחתי לבדוק את המקורות: ${String(e.message || e).slice(0, 120)}` }]
  }
  const subjects = [...new Set(open.map((i) => i.subject).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'he'))
  let watched = []
  let suggestions = []
  try {
    watched = groups.schoolGroupQueries()
    suggestions = groups.groupsOn() ? groups.schoolGroupSuggestions() : []
  } catch {}
  return {
    on: schoolwork.enabled(),
    today,
    time,
    open,
    closed,
    subjects,
    coverage,
    groups: { watched, suggestions, reading: groups.groupsOn() },
    sheet: /^https:\/\//.test(s.sheet?.link || '') ? s.sheet.link : '',
  }
}

// ── HTTP ─────────────────────────────────────────────────────────────────────────────────────────────
const HEADERS = {
  'Cache-Control': 'no-store',
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
}
const PAGE_CSP = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

function send(res, status, body, extra = {}) {
  const json = typeof body !== 'string'
  res.writeHead(status, { 'Content-Type': json ? 'application/json; charset=utf-8' : 'text/html; charset=utf-8', ...HEADERS, ...extra })
  res.end(json ? JSON.stringify(body) : body)
}
const note = (text) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body dir="rtl" style="font-family:system-ui;padding:40px 24px;background:#f6f4ef;color:#222"><h2 style="font-weight:600">${text}</h2></body>`

async function readJson(req, max = 2000) {
  let raw = ''
  for await (const chunk of req) {
    raw += chunk
    if (raw.length > max) throw Object.assign(new Error('גדול מדי'), { status: 413 })
  }
  try {
    return JSON.parse(raw || '{}')
  } catch {
    throw Object.assign(new Error('לא JSON'), { status: 400 })
  }
}

// ctx: { signedIn(req) -> bool, key: the homework key ('' = only the settings sign-in works), origins?: allowed Origin
// headers for writes (ui.js passes its own list), now?: () => ms }
// Returns true when the request was for /hw (and has been answered).
export async function handleHomeworkSite(req, res, url, ctx = {}) {
  if (url.pathname !== '/hw' && !url.pathname.startsWith('/hw/')) return false
  if (!siteOn()) return send(res, 404, note('לא נמצא')), true
  const key = String(ctx.key || '')
  // First visit from the link: the key becomes a cookie for /hw only, and leaves the address bar.
  if (url.pathname === '/hw' && url.searchParams.has('k')) {
    if (!key || !same(url.searchParams.get('k'), key)) return send(res, 403, note('הקישור לא תקף. אפשר לבקש מ-Helper קישור חדש: "תשלח לי את אתר שיעורי הבית".')), true
    return send(res, 302, '', { Location: '/hw', 'Set-Cookie': `${HW_COOKIE}=${key}; HttpOnly; SameSite=Lax; Path=/hw; Max-Age=31536000` }), true
  }
  const allowed = Boolean((typeof ctx.signedIn === 'function' && ctx.signedIn(req)) || (key && same(cookieOf(req, HW_COOKIE), key)))
  if (!allowed) return send(res, 403, note('כדי לראות את שיעורי הבית, פתח את הקישור ש-Helper שלח לך בוואטסאפ.')), true
  const now = typeof ctx.now === 'function' ? ctx.now() : Date.now()

  if (url.pathname === '/hw' || url.pathname === '/hw/') {
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'GET בלבד' }), true
    return send(res, 200, fs.readFileSync(PAGE, 'utf8'), { 'Content-Security-Policy': PAGE_CSP }), true
  }
  if (url.pathname === '/hw/api/list') {
    if (req.method !== 'GET') return send(res, 405, { error: 'GET בלבד' }), true
    return send(res, 200, await homeworkView(now)), true
  }
  if (url.pathname === '/hw/api/done' || url.pathname === '/hw/api/undo') {
    if (req.method !== 'POST') return send(res, 405, { error: 'POST בלבד' }), true
    // A page on another site cannot send this header without the browser asking first, and it would be refused.
    if (req.headers['x-helper-hw'] !== '1') return send(res, 403, { error: 'בקשה לא מהדף' }), true
    const origin = req.headers.origin
    const okOrigins = Array.isArray(ctx.origins) && ctx.origins.length ? ctx.origins : [`http://${req.headers.host}`, `https://${req.headers.host}`]
    if (origin && !okOrigins.includes(origin)) return send(res, 403, { error: 'מקור לא מורשה' }), true
    if (!schoolwork.enabled()) return send(res, 409, { error: 'מעקב שיעורי הבית כבוי' }), true
    let body
    try {
      body = await readJson(req)
    } catch (e) {
      return send(res, e.status || 400, { error: e.message }), true
    }
    const n = Number(body.n)
    if (!Number.isInteger(n) || n < 1) return send(res, 400, { error: 'מספר מטלה לא תקין' }), true
    const message = url.pathname.endsWith('/done') ? schoolwork.markDone([n], now) : schoolwork.reopen([n], now)
    return send(res, 200, { ok: true, message, view: await homeworkView(now) }), true
  }
  return send(res, 404, { error: 'לא נמצא' }), true
}
