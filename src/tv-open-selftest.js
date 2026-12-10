// node src/tv-open-selftest.js
// Offline replay of the real 8 Dec 2026 case: he asked Helper only to "open the streamer" (Stremio) on the TV while he
// wanted to watch a film. "סטרימר" was not a known name, so the plain open failed, tv_do started the screen agent in
// the background, and its closing line popped up on the TV over the film. Now: the app opens at once, no agent, and a
// success never puts a line on the TV screen.
const { matchApp } = await import('./tv-app.js')
const tools = await import('./tv-tools.js')
// Run against older code too (before/after): what is missing there counts as failed checks, not a crash.
const plainOpenApp = tools.plainOpenApp || (() => null)
const tvDo = tools.tvDo || (async () => 'MISSING')

let passed = 0
let failed = 0
const ok = (cond, name) => (cond ? passed++ : (failed++, console.log('FAIL', name)))

const APPS = [
  { pkg: 'com.stremio.one', label: 'Stremio' },
  { pkg: 'com.netflix.ninja', label: 'Netflix' },
  { pkg: 'com.google.android.youtube.tv', label: 'YouTube' },
]

function fakeTv() {
  const calls = []
  const call = async (op, args = {}) => {
    calls.push({ op, args })
    if (op === 'apps') return { apps: APPS }
    return {}
  }
  return { call, calls }
}

// 1. The words he used reach Stremio.
for (const said of ['סטרימר', 'הסטרימר', 'את הסטרימר', 'סטרימיו', 'Stremio', 'הנטפליקס']) {
  ok(matchApp(APPS, said), `matchApp knows "${said}"`)
}
ok(matchApp(APPS, 'סטרימר')?.pkg === 'com.stremio.one', '"סטרימר" is Stremio')
ok(matchApp(APPS, 'ה') === null, 'a one-letter leftover matches nothing')

// 2. Which requests are only "open an app".
const plain = {
  'תפתח לי סטרימר': 'סטרימר',
  'תפתח את הסטרימר בטלוויזיה': 'הסטרימר',
  'תפתח סטרימר (Stremio)': 'Stremio',
  'פתח נטפליקס': 'נטפליקס',
  'open stremio on the tv': 'stremio',
}
for (const [goal, words] of Object.entries(plain)) ok(plainOpenApp(goal) === words, `plain open: "${goal}" -> "${plainOpenApp(goal)}"`)
for (const goal of ['תפתח בסטרימיו את נפוליאון ותבחר מקור', 'תפתח את יוטיוב ותחפש שיר של עומר אדם', 'תמצא את הפרק הבא של הסדרה', 'תדליק כתוביות']) {
  ok(plainOpenApp(goal) === '', `not plain: "${goal}"`)
}

// 3. The exact 8 Dec request: opens Stremio at once; no agent, no background job, nothing shown on the TV.
{
  const tv = fakeTv()
  let agentRuns = 0
  let jobs = 0
  const ctx = { background: () => (jobs++, { title: 'x' }) }
  const out = await tvDo('תפתח לי סטרימר', ctx, { call: tv.call, run: async () => (agentRuns++, 'DONE: x') })
  ok(out.startsWith('DONE: Stremio'), 'replay "תפתח לי סטרימר": ' + out.split('\n')[0])
  ok(tv.calls.some((c) => c.op === 'open_app' && c.args.pkg === 'com.stremio.one'), 'replay: Stremio opened on the TV')
  ok(agentRuns === 0 && jobs === 0, 'replay: no screen agent, no background job')
  ok(!tv.calls.some((c) => c.op === 'show'), 'replay: nothing popped up on the TV')
}

// 4. A real task still goes to the agent in the background; on success the TV screen stays clean.
async function background(result) {
  const tv = fakeTv()
  let job
  const ctx = { background: (title, goal, fn) => ((job = fn(new AbortController().signal)), { title }) }
  const out = await tvDo('תפעיל בסטרימיו את נפוליאון ותבחר מקור', ctx, { call: tv.call, run: async () => result })
  const line = job ? await job : ''
  return { out, line, shown: tv.calls.filter((c) => c.op === 'show') }
}
{
  const r = await background('DONE: נפוליאון מתנגן')
  ok(/רץ ברקע/.test(r.out), 'a real task runs in the background')
  ok(r.line === 'נפוליאון מתנגן', 'the chat still gets the outcome line')
  ok(r.shown.length === 0, 'DONE: nothing popped up over the film')
}
{
  const r = await background('NEED_USER: צריך להתחבר ל-Stremio בשלט')
  ok(r.shown.length === 1 && /צריך אותך/.test(r.shown[0].args.text), 'NEED_USER: shown on the TV, he must act')
}
{
  const r = await background('FAIL: Stremio לא נטען')
  ok(r.shown.length === 1 && /לא הצלחתי|לא הלך/.test(r.shown[0].args.text), 'FAIL: shown on the TV')
}

// 5. An app that is not installed is not "opened": the agent gets the request as before.
{
  const tv = fakeTv()
  let agentRuns = 0
  const out = await tvDo('תפתח לי דיסני', {}, { call: tv.call, run: async () => (agentRuns++, 'FAIL: אין דיסני') })
  ok(agentRuns === 1 && out.startsWith('FAIL'), 'unknown app falls through to the agent')
}

console.log(`tv-open: ${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
