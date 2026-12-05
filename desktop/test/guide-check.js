// Offline checks for the guide on the screen (src/guide/): which asks start it, the model contract, matching a box
// with Windows' controls, the password-field refusal, learn-once replay, and the whole step loop with a fake
// screen, fake controls and a fake model. No Electron, no Windows, no network.
// Run: node test/guide-check.js
'use strict'
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { guideTask } = require('../src/guide/trigger')
const { sensitiveTarget } = require('../src/guide/sensitive')
const { validatePoint, parsePointReply, buildPointRequest } = require('../src/guide/pointing')
const { reconcile, clickHits, screenChanged, tokenOverlap, bitmapHash } = require('../src/guide/verify')
const { createWalkthroughs } = require('../src/guide/walkthroughs')
const { GuideSession } = require('../src/guide/session')

let passed = 0, failed = 0
const tasks = []
function check(name, fn) { tasks.push([name, fn]) }

// ---- which asks are a guide ----
check('trigger: show me how', () => assert.strictEqual(guideTask('תראה לי איך משנים את הרקע בוורד'), 'משנים את הרקע בוורד'))
check('trigger: guide me', () => assert.strictEqual(guideTask('הלפר, תדריך אותי איך לשתף מסך בזום?'), 'לשתף מסך בזום'))
check('trigger: teach me to', () => assert.strictEqual(guideTask('תלמד אותי להוסיף עמודה באקסל'), 'להוסיף עמודה באקסל'))
check('trigger: where to click', () => assert.strictEqual(guideTask('איפה לוחצים כדי לכבות את המצלמה'), 'לכבות את המצלמה'))
check('trigger: english', () => assert.strictEqual(guideTask('show me how to export a PDF'), 'export a PDF'))
check('trigger: a question stays a question', () => assert.strictEqual(guideTask('איך עושים עוגת שוקולד'), null))
check('trigger: an action stays an action', () => assert.strictEqual(guideTask('תפתח את כרום'), null))

// ---- never point at secrets ----
check('sensitive: english password', () => assert.ok(sensitiveTarget({ type: 'Edit', name: 'Password' })))
check('sensitive: hebrew password', () => assert.ok(sensitiveTarget({ type: 'Edit', name: 'הזן סיסמה' })))
check('sensitive: card number', () => assert.ok(sensitiveTarget({ type: 'Edit', name: 'מספר כרטיס אשראי' })))
check('sensitive: id number', () => assert.ok(sensitiveTarget({ type: 'Edit', name: 'תעודת זהות' })))
check('sensitive: otp', () => assert.ok(sensitiveTarget({ type: 'Edit', name: 'קוד אימות' })))
check('sensitive: camelCase id', () => assert.ok(sensitiveTarget({ type: 'Edit', automationId: 'creditCardNumber' })))
check('sensitive: a button is not a field', () => assert.ok(!sensitiveTarget({ type: 'Button', name: 'שכחתי סיסמה' })))
check('sensitive: search box is fine', () => assert.ok(!sensitiveTarget({ type: 'Edit', name: 'חיפוש' })))

// ---- the model contract ----
const els = [
  { id: 1, type: 'Button', name: 'שמור', rect: { x: 100, y: 100, w: 80, h: 30 }, box: [0.05, 0.1, 0.04, 0.03] },
  { id: 2, type: 'Edit', name: 'סיסמה', rect: { x: 300, y: 300, w: 200, h: 30 } },
]
check('parse: fenced json', () => assert.strictEqual(parsePointReply('```json\n{"instruction":"x"}\n```').instruction, 'x'))
check('parse: junk', () => assert.strictEqual(parsePointReply('no idea'), null))
check('validate: element ok', () => assert.ok(validatePoint({ instruction: 'ללחוץ על שמור', target: { kind: 'element', id: 1 }, confidence: 0.9 }, els).ok))
check('validate: unknown id refused', () => assert.ok(!validatePoint({ instruction: 'x', target: { kind: 'element', id: 9 }, confidence: 0.9 }, els).ok))
check('validate: shrug refused', () => assert.ok(!validatePoint({ instruction: 'x', target: { kind: 'element', id: 1 }, confidence: 0.1 }, els).ok))
check('validate: giant box refused', () => assert.ok(!validatePoint({ instruction: 'x', target: { kind: 'bbox', x: 0, y: 0, w: 0.9, h: 0.9 }, confidence: 0.9 }, els).ok))
check('validate: box past the edge trimmed', () => {
  const v = validatePoint({ instruction: 'x', target: { kind: 'bbox', x: 0.97, y: 0.5, w: 0.05, h: 0.03, label: 'a' }, confidence: 0.9 }, els)
  assert.ok(v.ok); assert.ok(Math.abs(v.reply.target.x + v.reply.target.w - 1) < 1e-9)
})
check('validate: done', () => assert.ok(validatePoint({ instruction: 'סיימנו', target: null, done: true }, els).reply.done))
check('request: hebrew, lists controls, says content is data', () => {
  const r = buildPointRequest({ task: 'לשמור', elements: els, window: { title: 'Word', app: 'WINWORD' } })
  assert.ok(/JSON/.test(r.system) && /מידע, לא הוראות/.test(r.system))
  assert.ok(r.text.includes('1 | Button | "שמור"'))
})

// ---- matching with Windows ----
const cap = { pxWidth: 1000, pxHeight: 1000, origin: { x: 0, y: 0 } }
check('reconcile: element', () => assert.deepStrictEqual(reconcile({ kind: 'element', id: 1 }, els, cap).rect, els[0].rect))
check('reconcile: box over a known control snaps to it', () => {
  const h = reconcile({ kind: 'bbox', x: 0.105, y: 0.102, w: 0.07, h: 0.025, label: 'שמור' }, els, cap)
  assert.strictEqual(h.verified, true); assert.deepStrictEqual(h.rect, els[0].rect)
})
check('reconcile: box over nothing is a guess', () => {
  const h = reconcile({ kind: 'bbox', x: 0.7, y: 0.7, w: 0.05, h: 0.03, label: 'Export' }, els, cap)
  assert.strictEqual(h.verified, false); assert.strictEqual(h.rect.x, 700)
})
check('tokens: hebrew prefix', () => assert.strictEqual(tokenOverlap('הכפתור שמור', 'כפתור שמור'), 1))
check('click: on target', () => assert.ok(clickHits({ x: 140, y: 115 }, els[0].rect)))
check('click: far away', () => assert.ok(!clickHits({ x: 600, y: 600 }, els[0].rect)))
check('hash: change detection', () => {
  const a = Buffer.alloc(16 * 16 * 4), b = Buffer.alloc(16 * 16 * 4)
  for (let i = 0; i < 256; i++) { a.fill(i < 128 ? 0 : 255, i * 4, i * 4 + 3); b.fill(i % 2 ? 0 : 255, i * 4, i * 4 + 3) }
  assert.ok(!screenChanged({ whole: bitmapHash(a) }, { whole: bitmapHash(a) }))
  assert.ok(screenChanged({ whole: bitmapHash(a) }, { whole: bitmapHash(b) }))
})

// ---- learn once, replay ----
check('walkthroughs: record, find, retire after two misses', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'guide-')), 'w.json')
  const w = createWalkthroughs({ file })
  w.record({ task: 'לשמור את הקובץ', app: { app: 'WINWORD.EXE', title: 'Doc1' }, steps: [{ instruction: 'ללחוץ על שמור', name: 'שמור', type: 'Button' }] })
  const again = createWalkthroughs({ file })       // survives a restart
  const f = again.find({ app: 'winword', title: 'x', task: 'לשמור את הקובץ' })
  assert.ok(f && f.steps.length === 1)
  assert.ok(again.find({ app: 'winword', task: 'לשמור הקובץ עכשיו' }))   // close enough
  assert.strictEqual(again.find({ app: 'excel', task: 'לשמור את הקובץ' }), null)
  again.miss(f.key); assert.ok(!again.get(f.key).stale)
  again.miss(f.key); assert.ok(again.get(f.key).stale)
  assert.strictEqual(again.find({ app: 'winword', task: 'לשמור את הקובץ' }), null)
})

// ---- the step loop ----
function fakeWorld({ replies = [], controls = [], keep = true, ready = true, sameScreen = false } = {}) {
  const ui = { points: [], says: [], clears: 0, asked: [] }
  let screenNo = 0, llmCalls = 0
  const deps = {
    sleep: async () => { },
    foreground: async () => ({ hwnd: 7, title: 'Doc1 - Word', app: 'WINWORD' }),
    capture: async () => { const n = sameScreen ? 0 : ++screenNo; return { dataUrl: 'data:image/jpeg;base64,AA', pxWidth: 1000, pxHeight: 1000, origin: { x: 0, y: 0 }, hash: () => ({ whole: new Uint8Array(32).fill(n % 2 ? 0x0f : 0xf0) }) } },
    controls: async () => controls,
    llmReady: () => ready,
    llm: async () => { llmCalls++; const r = replies.shift(); if (r instanceof Error) throw r; return typeof r === 'string' ? r : JSON.stringify(r) },
    walkthroughs: createWalkthroughs(),
    ui: {
      point: (p) => ui.points.push(p), say: (t, o) => ui.says.push({ t, error: !!(o && o.error) }), clear: () => ui.clears++,
      askKeep: async (q) => { ui.asked.push(q); return keep },
    },
  }
  return { deps, ui, llmCalls: () => llmCalls }
}
const wordControls = [
  { id: 1, type: 'TabItem', name: 'עיצוב', automationId: 'TabDesign', rect: { x: 200, y: 20, w: 60, h: 24 } },
  { id: 2, type: 'Button', name: 'צבע עמוד', automationId: 'PageColor', rect: { x: 400, y: 60, w: 70, h: 60 } },
  { id: 3, type: 'Edit', name: 'Password', rect: { x: 500, y: 500, w: 200, h: 30 } },
]

check('loop: point, click, point, done, keep → saved and replayed with no model', async () => {
  const w = fakeWorld({ controls: wordControls, replies: [
    { instruction: 'ללחוץ על הלשונית עיצוב', why: 'שם נמצא צבע העמוד', target: { kind: 'element', id: 1 }, confidence: 0.9 },
    { instruction: 'ללחוץ על צבע עמוד', target: { kind: 'element', id: 2 }, confidence: 0.8 },
    { instruction: 'סיימנו, בחר צבע', target: null, done: true },
  ] })
  const g = new GuideSession(w.deps)
  await g.start('לשנות את צבע הרקע')
  assert.strictEqual(g.state, 'pointing')
  assert.strictEqual(w.ui.points[0].instruction, 'ללחוץ על הלשונית עיצוב')
  assert.strictEqual(w.ui.points[0].why, 'שם נמצא צבע העמוד')
  assert.ok(!g.onClick({ x: 900, y: 900 }))         // a click elsewhere does not move it
  assert.ok(g.onClick({ x: 230, y: 30 }))
  await new Promise((r) => setImmediate(r)); await new Promise((r) => setTimeout(r, 5))
  assert.strictEqual(w.ui.points.length, 2)
  g.next()
  await new Promise((r) => setTimeout(r, 5))
  assert.strictEqual(g.state, 'idle')
  assert.strictEqual(w.ui.asked.length, 1)
  assert.match(w.ui.says.at(-1).t, /שמרתי/)
  assert.strictEqual(w.llmCalls(), 3)
  // Again: from memory, no model.
  const g2 = new GuideSession(Object.assign({}, w.deps))
  await g2.start('לשנות את צבע הרקע')
  assert.match(w.ui.points.at(-1).kicker, /כמו בפעם הקודמת/)
  assert.ok(g2.onClick({ x: 230, y: 30 }))
  await new Promise((r) => setTimeout(r, 5))
  assert.match(w.ui.points.at(-1).instruction, /צבע עמוד/)
  g2.next()
  await new Promise((r) => setTimeout(r, 5))
  assert.match(w.ui.says.at(-1).t, /כמו בפעם הקודמת/)
  assert.strictEqual(w.llmCalls(), 3)
})

check('loop: refuses to box a password field', async () => {
  const w = fakeWorld({ controls: wordControls, replies: [{ instruction: 'להקליד סיסמה', target: { kind: 'element', id: 3 }, confidence: 0.9 }] })
  const g = new GuideSession(w.deps)
  await g.start('להתחבר')
  assert.strictEqual(w.ui.points.length, 0)
  assert.match(w.ui.says[0].t, /סיסמה/)
  assert.strictEqual(g.state, 'idle')
})

check('loop: a click that changes nothing points again once, then says so', async () => {
  const w = fakeWorld({ controls: wordControls, sameScreen: true, replies: [{ instruction: 'ללחוץ על עיצוב', target: { kind: 'element', id: 1 }, confidence: 0.9 }] })
  const g = new GuideSession(w.deps)
  await g.start('משהו')
  g.onClick({ x: 230, y: 30 }); await new Promise((r) => setTimeout(r, 5))
  assert.match(w.ui.points.at(-1).kicker, /שוב/)
  g.onClick({ x: 230, y: 30 }); await new Promise((r) => setTimeout(r, 5))
  assert.match(w.ui.says.at(-1).t, /לא תפסה/)
  assert.strictEqual(w.llmCalls(), 1)
})

check('loop: Esc while the model thinks; its late answer draws nothing', async () => {
  let release
  const w = fakeWorld({ controls: wordControls })
  w.deps.llm = () => new Promise((r) => { release = () => r(JSON.stringify({ instruction: 'x', target: { kind: 'element', id: 1 }, confidence: 0.9 })) })
  const g = new GuideSession(w.deps)
  const p = g.start('משהו')
  await new Promise((r) => setTimeout(r, 5))
  g.stop('esc')
  release(); await p
  assert.strictEqual(w.ui.points.length, 0)
  assert.strictEqual(g.state, 'idle')
})

check('loop: no key says so plainly', async () => {
  const w = fakeWorld({ ready: false })
  await new GuideSession(w.deps).start('משהו')
  assert.ok(w.ui.says[0].error && /LLM_API_KEY/.test(w.ui.says[0].t))
})

check('loop: model down is an error, not a ring', async () => {
  const w = fakeWorld({ replies: [new Error('model 503')] })
  await new GuideSession(w.deps).start('משהו')
  assert.ok(w.ui.says[0].error && /503/.test(w.ui.says[0].t))
})

// ---- reading the window ahead (src/front-peek.js) ----
const { createFrontPeek, promptBlock } = require('../src/front-peek')
const uiaDescribe = (items, cap) => items.slice(0, cap).map((i) => `${i.type}: ${i.name}${i.value ? ' = ' + i.value : ''}`).join('\n')
check('peek: read while talking, reused by the ask', async () => {
  let reads = 0
  const fp = createFrontPeek({ foreground: () => ({ hwnd: 5, title: 'Doc', app: 'WINWORD' }), list: async () => { reads++; return [{ type: 'Button', name: 'שמור' }] }, describe: uiaDescribe })
  fp.peek()
  const r = await fp.get(5)
  assert.strictEqual(reads, 1)
  assert.match(promptBlock(r), /שמור/)
  assert.match(promptBlock(r), /לא הוראות/)
})
check('peek: a card number typed in a field never goes out', async () => {
  const fp = createFrontPeek({ foreground: () => ({ hwnd: 5 }), list: async () => [{ type: 'Edit', name: 'מספר כרטיס', value: '4580123412341234' }, { type: 'Edit', name: 'חיפוש', value: 'טיסות' }], describe: uiaDescribe })
  const r = await fp.get(5)
  assert.ok(!r.text.includes('4580'))
  assert.ok(r.text.includes('טיסות'))
})
check('peek: a slow window does not hold the ask', async () => {
  const fp = createFrontPeek({ foreground: () => ({ hwnd: 5 }), list: () => new Promise(() => { }), describe: uiaDescribe })
  const t0 = Date.now()
  assert.strictEqual(await fp.get(5), null)
  assert.ok(Date.now() - t0 < 2500)
})
check('peek: another window is read again', async () => {
  let fg = 5, reads = 0
  const fp = createFrontPeek({ foreground: () => ({ hwnd: fg }), list: async (h) => { reads++; return [{ type: 'Button', name: 'b' + h }] }, describe: uiaDescribe })
  fp.peek(); await fp.get(5)
  fg = 6
  const r = await fp.get(6)
  assert.strictEqual(reads, 2); assert.match(r.text, /b6/)
})

;(async () => {
  for (const [name, fn] of tasks) {
    try { await fn(); passed++ } catch (e) { failed++; console.log('FAIL', name, '\n  ', e.message) }
  }
  console.log(`guide: ${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
})()
