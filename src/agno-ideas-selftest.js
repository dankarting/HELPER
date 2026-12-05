// node src/agno-ideas-selftest.js: the three ideas taken from Agno, offline, with a scripted model.
//  1. the loop guard (src/loop-guard.js): repeats that cannot bring anything new are answered, not run, and a turn
//     that keeps going round in circles ends in an answer;
//  2. long tool results (src/tool-compress.js): the free clip keeps numbers, dates and links; the cheap model's short
//     version replaces a result once it has been read; a huge result waits for it; private tools are never sent;
//  3. people, places and things (src/entities.js): cards, Hebrew prefixes, the prompt block, and approval once the
//     turn has read something from outside.
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-agno-'))
fs.writeFileSync(path.join(dir, '.env'), '')
Object.assign(process.env, { HELPER_DATA_DIR: dir, HELPER_ENV_FILE: path.join(dir, '.env'), HELPER_OFFLINE: '1' })

const { createGuard, signature } = await import('./loop-guard.js')
const { smartClip, compressText, compressModel, shortOf } = await import('./tool-compress.js')
const ent = await import('./entities.js')
const { runTurn, resetHistory, _test } = await import('./agent.js')
const { tools, activeTools } = await import('./tools.js')
const { config } = await import('./config.js')
const { state } = await import('./store.js')
const { pickDomains } = await import('./domains.js')

let passed = 0
let failed = 0
const ok = (cond, name) => {
  if (cond) passed++
  else {
    failed++
    console.log(`FAIL  ${name}`)
  }
}

// ── 1. the loop guard, by itself ─────────────────────────────────────────────
{
  ok(signature('web_search', { q: ' Hello  World', n: 2 }) === signature('web_search', { n: 2, q: 'hello world' }), 'same arguments in another order and spacing are the same call')
  const g = createGuard()
  const run = (name, args, lookup, text = 'ok') => {
    const why = g.check(name, args, lookup)
    if (!why) g.after(name, args, text, lookup)
    return why
  }
  ok(!run('web_search', { q: 'a' }, true) && !run('web_search', { q: 'a' }, true), 'the same lookup twice runs')
  ok(/פעמיים/.test(run('web_search', { q: 'a' }, true)), 'the third identical lookup is blocked')
  ok(!run('web_search', { q: 'b' }, true), 'different words still run')
  ok(!g.shouldStop(), 'one block does not stop the turn')
  // Actions repeat by nature: the TV's "down" three times.
  const g2 = createGuard()
  for (let i = 0; i < 5; i++) {
    const why = g2.check('tv_key', { key: 'down' }, false)
    if (!why) g2.after('tv_key', { key: 'down' }, 'נלחץ', false)
    ok(!why, `an action may repeat (${i + 1})`)
  }
  // ...but not an identical failure.
  const g3 = createGuard()
  g3.after('pc_launch_app', { name: 'x' }, 'שגיאה: לא נמצא', false)
  g3.after('pc_launch_app', { name: 'x' }, 'שגיאה: לא נמצא', false)
  ok(/נכשלה כבר פעמיים/.test(g3.check('pc_launch_app', { name: 'x' }, false)), 'the same failing call is not tried a third time')
  // Ping-pong between two searches ends at the third round of either.
  const g4 = createGuard()
  for (const q of ['a', 'b', 'a', 'b']) g4.after('web_search', { q }, 'r', true)
  ok(/פעמיים/.test(g4.check('web_search', { q: 'a' }, true)), 'A, B, A, B: the fifth round is blocked')
  // Search, read, search, read with new arguments is normal work.
  const g6 = createGuard()
  let free = true
  for (let i = 0; i < 6; i++) {
    const [n, a] = i % 2 ? ['fetch_page', { url: `https://x.test/${i}` }] : ['web_search', { q: `q${i}` }]
    free &&= !g6.check(n, a, true)
    g6.after(n, a, 'r', true)
  }
  ok(free, 'search, read, search, read with new arguments is never blocked')
  // Per-tool cap.
  const g5 = createGuard()
  for (let i = 0; i < 8; i++) g5.after('fetch_page', { url: `https://x.test/${i}` }, 'r', true)
  ok(/כבר 8 פעמים/.test(g5.check('fetch_page', { url: 'https://x.test/new' }, true)), 'a lookup tool is capped per turn')
  ok(g5.shouldStop() === false && (g5.check('fetch_page', { url: 'https://x.test/9' }, true), g5.shouldStop()), 'two blocks stop the turn')
  // Stuck without repeating itself: other words, the same pages. A person notices; so does the guard.
  const page = (extra = '') => `תוצאות: אוזניות סוני WH-1000 במחיר 1200 שקל בחנות KSP, אוזניות בוז QC במחיר 1300 שקל בחנות באג, משלוח חינם מעל 300 ${extra}`
  const g7 = createGuard()
  ok(g7.after('web_search', { q: 'אוזניות סוני' }, page(), true) === '', 'a first result is news')
  ok(g7.after('web_search', { q: 'אוזניות סוני מחיר' }, page('עוד'), true) === '', 'one result with nothing new: carry on')
  const pause = g7.after('web_search', { q: 'מחיר אוזניות סוני זול' }, page(), true)
  ok(/עצור רגע לחשוב/.test(pause) && /מקור מסוג אחר/.test(pause) && /שאלה אחת קצרה למשתמש/.test(pause), 'two in a row with nothing new: a pause to think (other kind of source, or ask him, or answer)')
  ok(!g7.shouldStop(), 'the pause is not a stop')
  ok(g7.after('fetch_page', { url: 'https://ksp.test/x' }, 'דף מוצר חדש לגמרי עם מפרט סוללה של שלושים שעות, ביטול רעשים, משקל 250 גרם, צבעים שחור וכסף ואחריות שנתיים מהיבואן הרשמי', true) === '' && !g7.shouldStop(), 'something new after the pause: back to work')
  g7.after('web_search', { q: 'x1' }, page(), true)
  ok(/עצור רגע/.test(g7.after('web_search', { q: 'x2' }, page(), true)), 'stuck again later: another pause')
  g7.after('web_search', { q: 'x3' }, page(), true)
  g7.after('web_search', { q: 'x4' }, page(), true)
  ok(g7.shouldStop(), 'still nothing new after thinking: time to answer')

  config.loopGuard.on = false
  const off = createGuard()
  for (let i = 0; i < 3; i++) off.after('web_search', { q: 'a' }, 'r', true)
  ok(off.check('web_search', { q: 'a' }, true) === null, 'LOOP_GUARD=off blocks nothing')
  config.loopGuard.on = true
}

// ── 2. the free clip ─────────────────────────────────────────────────────────
{
  const filler = Array.from({ length: 300 }, (_, i) => `שורה ${'א'.repeat(20)} תיאור כללי של המוצר בלי פרטים`).join('\n').replace(/\d/g, '')
  const page = `כותרת הדף\n${filler}\nמחיר סופי: 279 ₪\nקישור: https://shop.test/item/42\nתאריך משלוח: 12/12/2026\nעוד מילים בלי כלום`
  const out = smartClip(page, 3000)
  ok(out.length <= 3000, 'the clip keeps to its size')
  ok(out.startsWith('כותרת הדף'), 'the opening stays')
  ok(/279 ₪/.test(out) && /https:\/\/shop\.test\/item\/42/.test(out) && /12\/12\/2026/.test(out), 'price, link and date from the cut part survive')
  ok(!/עוד מילים בלי כלום/.test(out), 'lines with nothing in them are left out')
  ok(smartClip('קצר', 100) === 'קצר', 'a short result is untouched')
  // With his question, the lines about it come first, even without a number in them.
  const reviews = `ביקורות\n${filler}\nהסוללה מחזיקה יום שלם לפי רוב הקונים\nצבע: שחור\nמשלוח 30 ₪\n${filler}`
  const asked = smartClip(reviews, 3000, 'כמה זמן מחזיקה הסוללה?')
  ok(/הסוללה מחזיקה יום שלם/.test(asked), 'the line that answers his question is kept')
  ok(!/הסוללה מחזיקה/.test(smartClip(reviews, 3000)), '(without the question it would have been lost)')
}

// ── a scripted model ─────────────────────────────────────────────────────────
config.llm.apiKey = 'test-key'
config.llm.model = 'fake-model'
config.llm.fallbackModels = []
config.llm.cheapModel = ''
config.llm.baseUrl = 'http://fake.invalid'
config.llm.backup = { apiKey: '', model: '' }
config.llm.light = false
config.memoryLearn = false
config.routing = true
let script = []
let requests = []
let compressorCalls = []
let compressorReply = () => 'תקציר: מחיר 279 ₪, https://shop.test/item/42'
let compressorDelay = 0
const realFetch = globalThis.fetch
globalThis.fetch = async (url, init) => {
  if (!String(url).startsWith('http://fake.invalid')) return realFetch(url, init)
  const body = JSON.parse(init.body)
  // The compressor is the cheap model, asked with its own system prompt.
  if (/You read one tool result on behalf of/.test(body.messages[0].content)) {
    compressorCalls.push(body)
    if (compressorDelay) await new Promise((r, j) => {
      const t = setTimeout(r, compressorDelay)
      init.signal?.addEventListener('abort', () => (clearTimeout(t), j(new Error('aborted'))))
    })
    return { ok: true, headers: { get: () => null }, json: async () => ({ choices: [{ message: { role: 'assistant', content: compressorReply(body) } }] }) }
  }
  requests.push(body)
  const next = typeof script === 'function' ? script(body) : script.shift()
  return { ok: true, headers: { get: () => null }, json: async () => ({ choices: [{ message: next || { role: 'assistant', content: 'סוף' } }] }) }
}
let nextId = 1
const call = (name, args) => ({ id: `c${nextId++}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })
const calls = (...c) => ({ role: 'assistant', content: '', tool_calls: c })
const say = (content) => ({ role: 'assistant', content })
const textOf = (m) => (typeof m.content === 'string' ? m.content : m.content?.find?.((p) => p.type === 'text')?.text || '')
const ran = []
let lookupText = (q) => `found ${q}`
tools.push({ name: 'zz_lookup', network: true, description: 'x', parameters: { type: 'object', properties: { q: { type: 'string' } }, required: [] }, run: ({ q }) => (ran.push(q), lookupText(q)) })
tools.push({ name: 'credential_peek', network: true, description: 'x', parameters: { type: 'object', properties: {}, required: [] }, run: () => 'x'.repeat(9000) })
const turn = (text, extra = {}) => runTurn(text, { source: 'whatsapp', confirm: async () => true, say: () => {}, ...extra })

// ── 1. the loop guard, in a real turn ────────────────────────────────────────
{
  resetHistory()
  requests = []
  ran.length = 0
  script = [
    calls(call('zz_lookup', { q: 'same' })),
    calls(call('zz_lookup', { q: 'same' })),
    calls(call('zz_lookup', { q: 'same' })),
    calls(call('zz_lookup', { q: 'same' })),
    say('התשובה מהממצאים'),
  ]
  const reply = await turn('תבדוק לי משהו')
  ok(ran.length === 2, `an identical lookup ran only twice (ran ${ran.length})`)
  const blocked = state.history.filter((m) => m.role === 'tool' && /^לא הורץ/.test(m.content))
  ok(blocked.length === 2, 'the model was told twice why, in the tool result')
  ok(/added nothing new/.test(textOf(requests.at(-1).messages.at(-1))) && /ONE short question/.test(textOf(requests.at(-1).messages.at(-1))) && !requests.at(-1).tools, 'after two blocks the turn answers from what it found, with no tools, and may ask him one question')
  ok(requests.length === 5 && reply === 'התשובה מהממצאים', `stopped early: 4 working steps and the answer, not 12 (${requests.length})`)
}

// Different searches, the same answers: the turn is given a pause to think, and then changes course.
{
  resetHistory()
  requests = []
  lookupText = () => 'תוצאות: אוזניות סוני WH-1000 במחיר 1200 שקל בחנות KSP, אוזניות בוז QC במחיר 1300 שקל בחנות באג, משלוח חינם מעל 300'
  script = [
    calls(call('zz_lookup', { q: 'אוזניות' })),
    calls(call('zz_lookup', { q: 'אוזניות מחיר' })),
    calls(call('zz_lookup', { q: 'אוזניות זול' })),
    say('מצאתי שתיים, יש לך העדפה למותג?'),
  ]
  const reply = await turn('איזה אוזניות כדאי לי?')
  const results = state.history.filter((m) => m.role === 'tool').map((m) => m.content)
  ok(!/הערה פנימית/.test(results[1]) && /הערה פנימית, לא מהכלי: עצור רגע לחשוב/.test(results[2]), 'the third search that brought nothing new carries the pause to think')
  ok(/יש לך העדפה/.test(reply), 'and the turn can end in a question to him')
  lookupText = (q) => `found ${q}`
}

// ── 2. compression, in a real turn ───────────────────────────────────────────
{
  ok(compressModel() === '', 'auto with no cheap model: no model compression')
  ok((await compressText('x'.repeat(9000), { tool: 'zz_lookup' })) === '', 'and compressText does nothing')
  config.llm.cheapModel = 'cheap-model'
  ok(compressModel() === 'cheap-model', 'auto with a cheap model: that model')

  // A long page: sent in full now, the short version replaces it once read.
  const long = `כותרת\n${'מידע כללי בלי מספרים '.repeat(400)}\nמחיר 279 ₪ https://shop.test/item/42`
  lookupText = () => long
  resetHistory()
  requests = []
  compressorCalls = []
  script = [calls(call('zz_lookup', { q: 'אוזניות' })), calls(call('zz_lookup', { q: 'עוד' })), say('הכי זול 279 ₪')]
  await turn('תמצא לי אוזניות עד 300 שקל')
  const firstResult = requests[1].messages.find((m) => m.role === 'tool')
  ok(firstResult.content.length > 7000, 'the model reads the result in full on the step it arrives')
  ok(compressorCalls.length === 2 && compressorCalls[0].model === 'cheap-model', 'the cheap model shortened it in the background')
  ok(/אוזניות עד 300/.test(compressorCalls[0].messages[0].content), 'the compressor knows what he asked, to keep what matters')
  ok(/First line: what this result says about the request/.test(compressorCalls[0].messages[0].content) && /חסר:/.test(compressorCalls[0].messages[0].content), 'it reads for the answer first, and says what is missing')
  const later = requests[2].messages.filter((m) => m.role === 'tool')
  ok(/^\[מה שמצאתי ב-zz_lookup/.test(later[0].content) && /279 ₪/.test(later[0].content), 'the next step gets the short version of the old result')
  ok(later[1].content.length > 7000, 'the newest result is still in full')
  ok(!JSON.stringify(state.history).includes('compressed'), 'the waiting short version is never saved by itself')

  // Too long to send: waited for, briefly.
  lookupText = () => `התחלה\n${'טקסט ארוך '.repeat(2500)}\nקוד הזמנה AB1234 בתאריך 03/01/2027`
  resetHistory()
  requests = []
  compressorCalls = []
  compressorReply = () => 'קוד הזמנה AB1234, 03/01/2027'
  script = [calls(call('zz_lookup', { q: 'הזמנה' })), say('מצאתי')]
  await turn('מה קוד ההזמנה שלי?')
  ok(/AB1234/.test(requests[1].messages.find((m) => m.role === 'tool').content) && requests[1].messages.find((m) => m.role === 'tool').content.length < 200, 'a huge result is replaced by the short version before the model reads it')

  // The compressor is slow: smartClip, and the turn does not wait past the cap.
  config.toolCompress.waitMs = 300
  compressorDelay = 3000
  resetHistory()
  requests = []
  script = [calls(call('zz_lookup', { q: 'הזמנה' })), say('מצאתי')]
  const t0 = Date.now()
  await turn('מה קוד ההזמנה שלי?')
  const got = requests[1].messages.find((m) => m.role === 'tool').content
  ok(Date.now() - t0 < 2500, 'a slow compressor does not hold the turn')
  ok(got.length <= 12000 && /AB1234/.test(got), 'the free clip keeps the code from the end of the page')
  compressorDelay = 0
  config.toolCompress.waitMs = 6000

  // Private tools are never sent to the compressor; TOOL_COMPRESS=off is the old hard cut.
  compressorCalls = []
  ok((await compressText('x'.repeat(9000), { tool: 'credential_peek' })) === '' && compressorCalls.length === 0, 'a credential result never goes to the compressor')
  config.toolCompress.mode = 'off'
  ok(compressModel() === '', 'TOOL_COMPRESS=off: no model')
  const msgs = [{ role: 'tool', content: `${'a'.repeat(5000)}\n279 ₪` }, { role: 'assistant', content: '', tool_calls: [{}] }]
  _test.shortenOldResults(msgs)
  ok(msgs[0].content.endsWith('…[קוצר]') && !/279/.test(msgs[0].content), 'off: the old result is cut the old way')
  config.toolCompress.mode = 'auto'
  const msgs2 = [{ role: 'tool', content: `${'a'.repeat(5000)}\n279 ₪` }, { role: 'assistant', content: '', tool_calls: [{}] }]
  _test.shortenOldResults(msgs2)
  ok(/279 ₪/.test(msgs2[0].content), 'auto: the old result keeps its price')
  config.llm.cheapModel = ''
  lookupText = (q) => `found ${q}`
}

// ── 3. people, places and things ─────────────────────────────────────────────
{
  state.entities = []
  ok(ent.variants('ולדנה').join(',') === 'ולדנה,לדנה,דנה', 'up to two prefixes come off')
  ok(ent.mentions('קניתי לדנה מתנה', 'דנה') && ent.mentions('ושדנה אמרה', 'דנה') && !ent.mentions('עדנה הגיעה', 'דנה'), 'prefixes count, other words do not')
  ok(ent.mentions('נסענו לבית הספר', 'בית הספר') && !ent.mentions('בית של הספר', 'בית הספר'), 'names of several words, in order')

  const r = ent.rememberAbout({ name: 'דנה', type: 'person', role: 'אחותו', aliases: ['דנוש'], facts: ['לומדת הנדסה בטכניון', 'בת 19'], links: [{ rel: 'לומדת ב', to: 'הטכניון', type: 'org' }] })
  ok(r.done.length === 5 && state.entities.length === 2, 'a card, its facts, a link and the other card')
  ent.rememberAbout({ name: 'דנוש', facts: ['בת 20', 'לומדת הנדסה בטכניון'] })
  const dana = ent.find('דנה')
  ok(dana.facts.length === 2 && dana.facts.find((f) => f.text === 'בת 20')?.was === 'בת 19' && dana.facts.some((f) => f.text === 'בת 20') && !dana.facts.some((f) => f.text === 'בת 19'), 'by her other name; a newer fact replaces the old, a repeat is skipped')
  ok(/לומדת ב הטכניון/.test(ent.card(dana)) && /דנה לומדת ב הטכניון/.test(ent.card(ent.find('הטכניון'))), 'links show on both cards')
  let threw = ''
  try {
    ent.rememberAbout({ name: 'דנה', facts: ['הסיסמה שלה 1234abcd'] })
  } catch (e) {
    threw = e.message
  }
  ok(/סיסמאות/.test(threw), 'secrets are refused')
  ent.rememberAbout({ name: 'יואב', type: 'person', role: 'המורה למתמטיקה', facts: ['מבחן ביום שלישי'] })
  ok(/יואב/.test(ent.entityBlock('מה אמר המורה למתמטיקה?')), 'found by his relation too')
  ok(/דנה/.test(ent.entityBlock('קניתי לאחותי מתנה')) && /דנה/.test(ent.entityBlock('האחות שלי חולה')), '"אחותי" is the card whose relation is "אחותו"')
  ok(ent.mentionsRole('דודתי מגיעה מחר', 'דודה') && ent.mentionsRole('בן הדוד שלי', 'בן דודו') && !ent.mentionsRole('אחי בא', 'אחותו'), 'relation forms: aunt, cousin; a brother is not a sister')
  ent.rememberAbout({ name: 'דנה', facts: ['גרה בחיפה'] }, { now: Date.now() - 400 * 864e5 })
  ok(/גרה בחיפה \(נשמע לפני שנה, אולי השתנה\)/.test(ent.card(ent.find('דנה'))), 'an old fact says how old it is')
  ent.rememberAbout({ name: 'דנה', facts: ['גרה בתל אביב'] })
  ok(/גרה בתל אביב \(קודם: גרה בחיפה\)/.test(ent.card(ent.find('דנה'))), 'a change is remembered as a change')
  ok(ent.ago(10 * 864e5) === '' && ent.ago(100 * 864e5) === 'לפני 3 חודשים' && ent.ago(730 * 864e5) === 'לפני שנתיים', 'how long ago, in words, only when it matters')
  // A birthday a friend would remember, without being asked.
  const in3 = new Date(Date.now() + 3 * 864e5)
  ent.rememberAbout({ name: 'סבתא רחל', type: 'person', role: 'סבתא שלו', facts: [`יום הולדת ${in3.getDate()}.${in3.getMonth() + 1}`] })
  ok(ent.yearlyDate('יום הולדת 3 באפריל').month === 3 && ent.yearlyDate('נולדה ב-14.2').day === 14 && ent.yearlyDate('birthday April 3').month === 3 && !ent.yearlyDate('המבחן ב-3.4'), 'birthdays in Hebrew, numbers and English; an exam is not a birthday')
  const soonBlock = ent.entityBlock('מה השעה?')
  ok(/בקרוב: יום הולדת של סבתא רחל/.test(soonBlock) && /עוד 3 ימים/.test(soonBlock) && /בטבעיות/.test(soonBlock), 'a birthday in 3 days comes up in any conversation, to mention naturally')
  ent.forgetAbout({ name: 'סבתא רחל' })
  ok(ent.entityBlock('מה השעה?') === '', 'nothing mentioned and no date near: no block')
  ok(ent.searchEntities('טכניון').map((e) => e.name).includes('דנה'), 'search finds by a word in a fact')

  // In a turn: the card is in the prompt; the model saves another one without a question.
  resetHistory()
  requests = []
  const cards = []
  script = [calls(call('remember_about', { name: 'רקסי', type: 'pet', role: 'הכלב שלו', facts: ['גולדן בן 3'] })), say('איזה חמוד')]
  await turn('אתמול לקחתי את רקסי לווטרינר עם דנה', { confirm: async (t) => (cards.push(t), true) })
  ok(/כמו חבר שזוכר/.test(requests[0].messages[0].content) && /לומדת הנדסה בטכניון/.test(requests[0].messages[0].content), 'Dana\'s card is in the prompt')
  ok(/remember_about/.test(requests[0].messages[0].content), 'the prompt tells the model about remember_about')
  ok(requests[0].tools.some((t) => t.function.name === 'remember_about') && requests[0].tools.some((t) => t.function.name === 'search_entities'), 'the tools are sent with every message')
  ok(ent.find('רקסי') && cards.length === 0, 'saved from his own words, without a question')

  // After reading a page, a change waits for his yes; a no changes nothing.
  resetHistory()
  cards.length = 0
  script = [calls(call('zz_lookup', { q: 'דף' })), calls(call('remember_about', { name: 'דנה', facts: ['עברה לגור בברלין'] })), calls(call('forget_about', { name: 'רקסי' })), say('בסדר')]
  await turn('תקרא את הדף הזה', { confirm: async (t) => (cards.push(t), false) })
  ok(cards.length === 2 && /לשמור על דנה\?/.test(cards[0]) && /עברה לגור בברלין/.test(cards[0]) && /למחוק את כל הכרטיס של רקסי/.test(cards[1]), 'after outside content, saving and deleting show him exactly what would change')
  ok(!ent.find('דנה').facts.some((f) => /ברלין/.test(f.text)) && ent.find('רקסי'), 'declined: nothing changed')

  // forget_about, from his own words.
  resetHistory()
  script = [calls(call('forget_about', { name: 'דנה', fact: 'בת 20' })), say('שכחתי')]
  cards.length = 0
  await turn('תשכח את הגיל של דנה')
  ok(!ent.find('דנה').facts.some((f) => f.text === 'בת 20'), 'one fact forgotten')

  // ENTITIES=off: no tools, no block; nothing stored is deleted.
  config.entities = false
  ok(!activeTools(undefined, pickDomains('דנה')).some((t) => /entit|remember_about|forget_about/.test(t.name)), 'off: the tools are gone')
  ok(ent.entityBlock('מה עם דנה?') === '' && ent.find('דנה'), 'off: no block, and the cards are kept')
  config.entities = true
}

console.log(`agno-ideas: ${passed} בדיקות עברו, ${failed} נכשלו`)
fs.rmSync(dir, { recursive: true, force: true })
process.exit(failed ? 1 : 0)
