// NotebookLM, straight from the exam prep: a new notebook with the summary and the quiz as its source, in the cloud
// Gemini browser (the Google account is signed in there once, on the cloud desktop). NotebookLM has no API for
// personal accounts, so this drives the page like a person would, in a tab of its own that is closed afterwards.
// It never types a password and never passes a CAPTCHA: signed out, a CAPTCHA, the notebook limit or a page it does
// not recognise stop it with a clear message, and the Drive doc stays the way in.
//
// NOTEBOOKLM=off: never tried. On by default when the cloud Gemini browser is on (GEMINI_CLOUD or CLOUD_DESKTOP).
import WebSocket from 'ws'
import { config } from './config.js'
import { ensureCloudBrowser } from './webtop-browser.js'

export const NOTEBOOK_HOME = 'https://notebooklm.google.com/'
const TOTAL_MS = 180000
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export const notebookOn = () => String(process.env.NOTEBOOKLM || '').toLowerCase() !== 'off' && Boolean(config.gemini.cloud)

export class NotebookError extends Error {
  constructor(kind, message) {
    super(message)
    this.kind = kind
  }
}

// What to press, by its words in English or Hebrew. The most specific words come first.
export const WORDS = {
  create: ['^\\+?\\s*create new notebook$', '^\\+?\\s*create new$', '^\\+?\\s*new notebook$', 'יצירת מחברת', '^\\+?\\s*מחברת חדשה$', '^\\+?\\s*יצירה חדשה$', '^\\+?\\s*יצירה$'],
  paste: ['^copied text$', '^paste text$', 'טקסט שהועתק', 'טקסט מועתק', 'הדבקת טקסט', '^text$', '^טקסט$'],
  insert: ['^insert$', '^add$', '^הוספה$', '^הכנסה$', '^הוסף$', '^הכנס$'],
}
const BLOCK = {
  captcha: /captcha|unusual traffic|not a robot|תנועה חריגה|אני לא רובוט/i,
  limit: /reached (the|your) (maximum|limit)[^.]{0,40}notebook|notebook limit|הגעת למגבלה|מגבלת המחברות/i,
}

export const LOGIN_TEXT = 'NotebookLM לא מחובר. צריך להיכנס לחשבון Google פעם אחת בחלון Gemini בשולחן העבודה בענן (אתר ההגדרות, שולחן העבודה, תפריט Gemini).'

// Signed out, a CAPTCHA or the notebook limit, read from the page's address and words.
export function blockedBy({ url = '', text = '' } = {}) {
  if (BLOCK.captcha.test(url) || BLOCK.captcha.test(text)) return new NotebookError('captcha', 'NotebookLM מבקש אימות (CAPTCHA). צריך לעבור אותו בעצמך בחלון Gemini בשולחן העבודה בענן.')
  let host = ''
  try {
    host = new URL(url).hostname
  } catch {}
  if (host && host !== 'notebooklm.google.com') return new NotebookError('login', LOGIN_TEXT)
  if (BLOCK.limit.test(text)) return new NotebookError('limit', 'הגעת למספר המחברות המרבי ב-NotebookLM. אפשר למחוק מחברת ישנה ואז לנסות שוב.')
  return null
}

const notebookLink = (url = '') => {
  const m = String(url).match(/^https:\/\/notebooklm\.google\.com\/notebook\/[\w-]+/)
  return m ? m[0] : ''
}

async function until(fn, ms, every = 1000) {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() >= end) return null
    await sleep(every)
  }
}

// The steps, on a page that can go to an address, say what it shows, press words and type into a box. Kept apart from
// the browser so the self-test can walk them with a fake page.
// -> { link }
export async function makeNotebook(page, { text }, { wait = 1 } = {}) {
  const t = (ms) => Math.max(50, ms * wait)
  const stop = async () => {
    const e = blockedBy(await page.info())
    if (e) throw e
  }
  await page.goto(NOTEBOOK_HOME)
  await until(async () => (await page.info()).text?.trim(), t(30000))
  await stop()
  if (!(await until(() => page.press(WORDS.create), t(20000)))) {
    await stop()
    throw new NotebookError('ui', 'לא מצאתי ב-NotebookLM את הכפתור למחברת חדשה.')
  }
  // A new notebook usually opens the "add source" window by itself.
  if (!(await until(() => page.press(WORDS.paste), t(20000)))) {
    await stop()
    throw new NotebookError('ui', 'לא מצאתי ב-NotebookLM את האפשרות להדביק טקסט כמקור.')
  }
  if (!(await until(() => page.type(['textarea'], text), t(15000)))) throw new NotebookError('ui', 'לא מצאתי ב-NotebookLM את התיבה להדבקת הטקסט.')
  await sleep(t(800))
  if (!(await until(() => page.press(WORDS.insert), t(10000)))) throw new NotebookError('ui', 'לא מצאתי ב-NotebookLM את הכפתור להוספת המקור.')
  const link = await until(async () => notebookLink((await page.info()).url), t(30000))
  await stop()
  if (!link) throw new NotebookError('ui', 'המחברת לא נפתחה ב-NotebookLM.')
  // Let the source finish loading before the tab closes.
  await sleep(t(5000))
  return { link }
}

// ── the browser ──────────────────────────────────────────────────────────────

const base = () => `http://127.0.0.1:${config.gemini.port}`

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl, { perMessageDeflate: false, maxPayload: 16 * 1024 * 1024 })
    let id = 0
    const pending = new Map()
    ws.on('message', (raw) => {
      let msg
      try {
        msg = JSON.parse(String(raw))
      } catch {
        return
      }
      const p = msg.id && pending.get(msg.id)
      if (!p) return
      pending.delete(msg.id)
      if (msg.error) p.reject(new Error(msg.error.message || 'CDP'))
      else p.resolve(msg.result || {})
    })
    ws.on('close', () => {
      for (const p of pending.values()) p.reject(new Error('הדפדפן נסגר'))
      pending.clear()
    })
    ws.once('error', reject)
    ws.once('open', () => {
      const call = (method, params = {}) =>
        new Promise((res, rej) => {
          const n = ++id
          pending.set(n, { resolve: res, reject: rej })
          ws.send(JSON.stringify({ id: n, method, params }))
          setTimeout(() => {
            if (pending.delete(n)) rej(new Error(`${method}: אין תשובה`))
          }, 20000)
        })
      resolve({ call, close: () => ws.close() })
    })
  })
}

// Finds a visible control by its words (aria-label first, then its text) and presses it. Returns the words pressed.
export const PRESS = `(function (words) {
  const res = words.map((w) => new RegExp(w, 'i'))
  const seen = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' }
  const all = [...document.querySelectorAll('button, [role=button], [role=tab], [role=option], [role=menuitem], a, mat-chip, mat-chip-option, .mdc-evolution-chip, label')].filter(seen)
  for (const re of res) {
    let best = null
    for (const e of all) {
      if (e.disabled || e.getAttribute('aria-disabled') === 'true') continue
      const c = e.cloneNode(true)
      c.querySelectorAll('mat-icon, .material-icons, .material-symbols-outlined, .google-symbols, [aria-hidden=true]').forEach((i) => i.remove())
      const words = [(e.getAttribute('aria-label') || '').trim(), (c.textContent || '').replace(/\\s+/g, ' ').trim()]
      for (const w of words) if (w && re.test(w) && (!best || w.length < best.len)) best = { e, len: w.length, w }
    }
    if (best) { best.e.scrollIntoView({ block: 'center' }); best.e.click(); return best.w }
  }
  return ''
})`

async function browserPage() {
  await ensureCloudBrowser('gemini')
  const res = await fetch(`${base()}/json/new?about:blank`, { method: 'PUT', signal: AbortSignal.timeout(5000) })
  const tab = await res.json()
  if (!tab?.webSocketDebuggerUrl) throw new NotebookError('ui', 'לא הצלחתי לפתוח לשונית בדפדפן Gemini בענן.')
  const cdp = await connect(tab.webSocketDebuggerUrl)
  await cdp.call('Page.enable').catch(() => {})
  await cdp.call('Runtime.enable').catch(() => {})
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await cdp.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (exceptionDetails) throw new Error(exceptionDetails.text || 'evaluate')
    return result?.value
  }
  return {
    goto: (url) => cdp.call('Page.navigate', { url }),
    info: () => evaluate(`({ url: location.href, text: (document.body && document.body.innerText || '').slice(0, 6000) })`).catch(() => ({})),
    press: (words) => evaluate(`${PRESS}(${JSON.stringify(words)})`).catch(() => ''),
    async type(selectors, text) {
      const found = await evaluate(`(() => { for (const s of ${JSON.stringify(selectors)}) { const e = [...document.querySelectorAll(s)].find((x) => x.getBoundingClientRect().width > 0); if (e) { e.focus(); return true } } return false })()`).catch(() => false)
      if (!found) return false
      await cdp.call('Input.insertText', { text })
      return true
    },
    async close() {
      cdp.close()
      await fetch(`${base()}/json/close/${tab.id}`, { signal: AbortSignal.timeout(5000) }).catch(() => {})
    },
  }
}

// One notebook with this text as its source. -> { link }, or throws a NotebookError with a message for Naor.
export async function addNotebook(text, deps = {}) {
  const page = await (deps.page || browserPage)()
  let timer
  try {
    const timeout = new Promise((_, rej) => {
      timer = setTimeout(() => rej(new NotebookError('ui', 'NotebookLM לא סיים בזמן.')), deps.totalMs || TOTAL_MS)
    })
    return await Promise.race([makeNotebook(page, { text }, deps), timeout])
  } finally {
    clearTimeout(timer)
    try {
      await page.close?.()
    } catch {}
  }
}
