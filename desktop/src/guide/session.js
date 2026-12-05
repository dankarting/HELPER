// The guide: "תראה לי איך…" becomes one step at a time on the screen. HELPER reads the screen, draws a box around
// the ONE control to press with a short line saying what and why, and waits. The user clicks it themselves (or
// presses Ctrl+Alt+N for "next"); HELPER re-reads the screen and points at the next one. It never clicks.
//
//   idle → reading → pointing → [click on the box, or next] → reading → … → done → (keep?) → idle
//   any state + stop (Esc) → idle
//
// Pure JS with injected parts, so the tests run it in Node without Electron or Windows:
//   foreground()              → { hwnd, title, app } | null   (HELPER's own windows already left out)
//   capture()                 → { dataUrl, pxWidth, pxHeight, origin:{x,y}, hash(rect) → {whole,crop} } | null
//   controls(hwnd)            → [{ id, name, type, automationId, rect:{x,y,w,h} }]   (physical px)
//   llm({system,text,imageDataUrl}) → raw text;  llmReady() → bool
//   ui.point({rect, step, kicker, instruction, why, hint}) / ui.say(text, {error}) / ui.clear() / ui.askKeep(q) → bool
//   walkthroughs (createWalkthroughs) | null, log, sleep, now
// State machine after NŪS Desktop's guide session (MIT, see NOTICE.md).
'use strict'
const { buildPointRequest, parsePointReply, validatePoint, CONF_SURE } = require('./pointing')
const { normRect, reconcile, screenChanged, clickHits, tokenOverlap } = require('./verify')
const { sensitiveTarget } = require('./sensitive')

const MAX_STEPS = 12
const MODEL_TIMEOUT_MS = 60000
const SETTLE_MS = 450     // let the app react to a click before reading again

function withTimeout(p, ms, label) {
  let t
  const timeout = new Promise((_, reject) => { t = setTimeout(() => reject(new Error(label + ' timed out')), ms); if (t.unref) t.unref() })
  return Promise.race([p, timeout]).finally(() => clearTimeout(t))
}

class GuideSession {
  constructor(deps) {
    this.d = Object.assign({ log: () => { }, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), now: () => Date.now(), walkthroughs: null, llmReady: () => true }, deps)
    this.state = 'idle'
    this.gen = 0          // bumps on every stop; late async work checks it and goes quiet
    this.s = null         // { task, app, steps:[], target, hashes, unchanged, replay }
  }

  status() { return { state: this.state, task: this.s ? this.s.task : null, steps: this.s ? this.s.steps.length : 0 } }
  active() { return this.state !== 'idle' }

  async start(task) {
    task = String(task || '').trim()
    if (!task) return false
    if (this.active()) { this.d.ui.say('אני עוד באמצע הדרכה. Esc כדי לעצור אותה.'); return false }
    const gen = ++this.gen
    this.s = { task, app: null, steps: [], target: null, hashes: null, unchanged: 0, replay: null }
    this.d.log('guide start: ' + task)
    this.state = 'reading'
    const fg = await this.d.foreground()
    if (gen !== this.gen) return true
    this.s.app = fg ? { hwnd: fg.hwnd, title: fg.title || '', app: fg.app || '' } : null
    const wt = fg && this.d.walkthroughs ? this.d.walkthroughs.find({ app: fg.app, title: fg.title, task }) : null
    if (wt && wt.steps.length) {
      this.s.replay = { key: wt.key, steps: wt.steps, index: 0 }
      this.d.log('guide replay ' + wt.key)
      await this.replayStep(gen)
    } else await this.readAndPoint(gen)
    return true
  }

  stop(reason = 'stop') {
    if (!this.active()) return false
    this.d.log('guide stop: ' + reason)
    this.gen++
    this.state = 'idle'
    this.s = null
    this.d.ui.clear()
    return true
  }

  /** A mouse click anywhere (physical px). On the box: the step is done. */
  onClick(point) {
    if (this.state !== 'pointing' || !this.s || !this.s.target) return false
    if (!clickHits(point, this.s.target.rect)) return false
    this.advance('click')
    return true
  }

  /** "Next" without clicking (Ctrl+Alt+N, or the user did it some other way). */
  next() { if (this.state === 'pointing') { this.advance('next'); return true } return false }

  // ---- the loop ------------------------------------------------------------------------------------

  async advance(how) {
    const s = this.s
    if (!s) return
    const gen = this.gen
    const t = s.target || {}
    s.steps.push({ instruction: t.instruction || '', name: t.name || '', type: t.type || '', automationId: t.automationId || '', outcome: how === 'click' ? 'נלחץ' : 'דילג' })
    this.state = 'reading'
    this.d.ui.clear()
    await this.d.sleep(SETTLE_MS)
    if (gen !== this.gen) return
    if (s.steps.length >= MAX_STEPS) return this.finish('עד כאן אני מדריך בפעם אחת. אפשר לבקש שוב מהנקודה הזאת.')
    if (s.replay) {
      s.replay.index++
      if (s.replay.index >= s.replay.steps.length) return this.finish('סיימנו, כמו בפעם הקודמת.')
      return this.replayStep(gen)
    }
    return this.readAndPoint(gen, how)
  }

  async replayStep(gen) {
    const s = this.s
    if (!s || !s.replay || gen !== this.gen) return
    const saved = s.replay.steps[s.replay.index]
    const fg = await this.d.foreground()
    if (gen !== this.gen) return
    if (fg) s.app = { hwnd: fg.hwnd, title: fg.title || '', app: fg.app || '' }
    let found = null
    if (fg && saved && saved.target && saved.target.name) {
      let els = []
      try { els = await this.d.controls(fg.hwnd) } catch (e) { this.d.log('guide replay list failed: ' + e.message) }
      if (gen !== this.gen) return
      const want = saved.target
      const scored = els.filter((e) => e.rect && e.name).map((e) => ({ e, sc: (e.automationId && e.automationId === want.automationId ? 1 : 0) + tokenOverlap(e.name, want.name) + (e.type === want.type ? 0.2 : 0) }))
        .filter((x) => x.sc >= 0.8).sort((a, b) => b.sc - a.sc)
      found = scored[0] ? scored[0].e : null
    }
    if (!found || sensitiveTarget(found)) {
      const stale = this.d.walkthroughs ? this.d.walkthroughs.miss(s.replay.key) : false
      this.d.log('guide replay miss on step ' + (s.replay.index + 1) + (stale ? ' (retired)' : ''))
      s.replay = null
      return this.readAndPoint(gen, 'miss', saved ? { instruction: saved.instruction, name: saved.target && saved.target.name } : null)
    }
    s.target = { rect: found.rect, name: found.name, type: found.type || '', automationId: found.automationId || '', instruction: saved.instruction, why: '', verified: true }
    s.hashes = null
    this.pointAt({ replay: true })
  }

  async readAndPoint(gen, how, hint) {
    const s = this.s
    if (!s || gen !== this.gen) return
    this.state = 'reading'
    const fg = await this.d.foreground()
    if (gen !== this.gen) return
    s.app = fg ? { hwnd: fg.hwnd, title: fg.title || '', app: fg.app || '' } : null

    let cap = null
    try { cap = await this.d.capture() } catch (e) { this.d.log('guide capture failed: ' + e.message) }
    if (gen !== this.gen) return
    if (!cap || !cap.dataUrl) return this.explain('לא הצלחתי לצלם את המסך.', true)

    // The same screen after a click on the box: it didn't take. Point again once, then say so.
    if (how === 'click' && s.hashes && cap.hash) {
      const now = safe(() => cap.hash(s.target ? s.target.rect : null))
      if (now && !screenChanged(s.hashes, now)) {
        s.unchanged++
        s.steps.pop()
        if (s.unchanged >= 2) return this.explain('נראה שהלחיצה לא תפסה. נסה ללחוץ שוב, או תגיד לי מה אתה רואה.')
        s.hashes = now
        return this.pointAt({ again: true })
      }
      s.unchanged = 0
    }

    let elements = []
    if (fg && fg.hwnd) {
      try {
        elements = (await this.d.controls(fg.hwnd)).filter((e) => e.rect && e.rect.w > 0 && e.rect.h > 0)
          .map((e) => Object.assign({}, e, { box: (() => { const n = normRect(e.rect, cap); return [n.x, n.y, n.w, n.h] })() }))
          .filter((e) => e.box[0] >= -0.01 && e.box[1] >= -0.01 && e.box[0] < 1 && e.box[1] < 1)   // on this screen
      } catch (e) { this.d.log('guide list failed: ' + e.message) }
    }
    if (gen !== this.gen) return

    if (!this.d.llmReady()) return this.explain('חסר מפתח LLM_API_KEY בקובץ ‎.env, אז אני לא יכול להדריך על המסך.', true)
    const req = buildPointRequest({ task: s.task, history: s.steps, window: s.app || {}, elements, hint })
    let raw = null
    const t0 = this.d.now()
    try {
      raw = await withTimeout(this.d.llm({ system: req.system, text: req.text, imageDataUrl: cap.dataUrl }), MODEL_TIMEOUT_MS, 'model')
    } catch (e) {
      this.d.log('guide model failed: ' + e.message)
      if (gen !== this.gen) return
      return this.explain('לא הצלחתי להגיע למודל (' + String(e.message || 'שגיאה').slice(0, 80) + ').', true)
    }
    if (gen !== this.gen) return
    const v = validatePoint(parsePointReply(raw), elements)
    this.d.log(`guide model ${this.d.now() - t0}ms: ${v.ok ? 'ok' : 'rejected'} (${v.reason})`)
    if (!v.ok || !v.reply) return this.explain('לא הצלחתי להבין מה הצעד הבא במסך הזה. תפתח את האפליקציה הנכונה, או תפרט קצת יותר.')
    const r = v.reply
    if (r.done) return this.finish(r.instruction)
    if (!r.target) return this.explain(r.instruction + (r.note ? ' ' + r.note : ''))

    const hit = reconcile(r.target, elements, cap)
    if (!hit) return this.explain('אני חושב שהצעד הבא הוא: ' + r.instruction + ' אבל לא מצאתי את הפקד בוודאות, אז לא אצביע עליו.')
    const chosen = r.target.kind === 'element' ? elements.find((e) => Number(e.id) === Number(r.target.id)) : null
    if (sensitiveTarget(chosen) || sensitiveTarget({ name: hit.name || r.target.label, type: hit.type, automationId: hit.automationId })) {
      this.d.log('guide refused a sensitive field')
      return this.explain('זה נראה כמו שדה סיסמה, כרטיס או קוד. על זה אני לא מצביע: תמלא אותו בעצמך ותבקש שוב.')
    }
    s.target = { rect: hit.rect, name: hit.name, type: hit.type, automationId: hit.automationId, instruction: r.instruction, why: r.why, note: r.note, verified: hit.verified && r.confidence >= CONF_SURE }
    s.hashes = safe(() => cap.hash ? cap.hash(hit.rect) : null)
    this.pointAt({})
  }

  pointAt(opts) {
    const s = this.s
    if (!s || !s.target) return
    const t = s.target
    const step = s.steps.length + 1
    this.state = 'pointing'
    this.d.ui.point({
      rect: t.rect, step,
      kicker: 'צעד ' + step + (opts.again ? ' · שוב' : opts.replay ? ' · כמו בפעם הקודמת' : t.verified ? '' : ' · ניחוש'),
      instruction: t.instruction,
      why: t.why || '',
      hint: (t.note ? t.note + ' ' : '') + 'תלחץ על המסומן ואמשיך. Ctrl+Alt+N לדלג, Esc לעצור.',
    })
  }

  explain(text, error = false) {
    this.state = 'idle'
    this.s = null
    this.gen++
    this.d.ui.clear()
    this.d.ui.say(text, { error })
  }

  async finish(closing) {
    const s = this.s
    if (!s) return
    const gen = ++this.gen
    this.state = 'done'
    this.d.ui.clear()
    const record = { task: s.task, app: s.app, steps: s.steps.slice() }
    const canKeep = this.d.walkthroughs && !s.replay && record.app && record.app.app && record.steps.some((x) => x.name)
    if (!canKeep) { this.state = 'idle'; this.s = null; this.d.ui.say(closing || 'סיימנו.'); return }
    let keep = false
    try { keep = await this.d.ui.askKeep((closing || 'סיימנו.') + ' לזכור את הדרך, כדי שבפעם הבאה אראה אותה בלי לצלם את המסך?') } catch { }
    if (gen !== this.gen) return
    if (keep) { try { this.d.walkthroughs.record(record) } catch (e) { this.d.log('walkthrough save failed: ' + e.message) } }
    this.state = 'idle'
    this.s = null
    this.d.ui.say(keep ? 'שמרתי 👍' : 'בסדר, לא שמרתי.')
  }
}

function safe(fn) { try { return fn() } catch { return null } }

module.exports = { GuideSession, MAX_STEPS, SETTLE_MS }
