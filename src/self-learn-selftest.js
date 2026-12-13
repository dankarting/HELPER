// node src/self-learn-selftest.js
// Offline: no model and no network are reached (fetch is a stub), temp data folder. Covers the free-model call
// Helper learns with (llm.js askFree) and the learning loop built on it (self-learn.js).
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'

process.env.HELPER_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-selflearn-'))
process.env.LLM_BASE_URL = 'https://openrouter.ai/api/v1'
process.env.LLM_API_KEY = 'test-key'
process.env.FREE_MODEL = ''
process.env.FREE_FALLBACK = ''

const { config } = await import('./config.js')
const llm = await import('./llm.js')

let passed = 0
const check = (cond, name) => {
  assert.ok(cond, name)
  passed++
}

// ── the free model ──
check(config.llm.free === 'openrouter/free', 'free router is the default')
check(llm.freeRoute()?.url === 'https://openrouter.ai/api/v1/chat/completions', 'through the main provider when it is OpenRouter')
check(/\| learning: openrouter\/free$/.test(llm.modelsLine()) && /chat: anthropic\/claude-sonnet-5\.5/.test(llm.modelsLine()), 'status: Sonnet for the work, the free router for learning')

const calls = []
const reply = (status, body, headers = {}) => async (url, init) => {
  calls.push({ url, body: JSON.parse(init.body) })
  return { ok: status === 200, status, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, json: async () => body, text: async () => '' }
}
check((await llm.askFree('sys', 'hi', { fetchFn: reply(200, { choices: [{ message: { content: ' שלום ' } }] }) })) === 'שלום', 'answer trimmed')
check(calls[0].body.model === 'openrouter/free', 'asks the free model')
check(calls[0].body.messages[0].content === 'sys', 'system prompt sent')

// Busy: rests, returns null, and the next call does not even try.
check((await llm.askFree('s', 'u', { fetchFn: reply(429, {}, { 'retry-after': '30' }) })) === null, 'busy free model -> null')
check(llm._freeRested(), 'busy free model rests')
const before = calls.length
check((await llm.askFree('s', 'u', { fetchFn: reply(200, { choices: [{ message: { content: 'x' } }] }) })) === null, 'resting -> skipped')
check(calls.length === before, 'resting model is not called')
llm._resetFree()
check((await llm.askFree('s', 'u', { fetchFn: async () => { throw new Error('net') } })) === null, 'network error -> null')
llm._resetFree()

// No paid fallback unless asked for.
config.llm.free = ''
check(llm.freeRoute() === null, 'FREE_MODEL=off -> no route')
check((await llm.askFree('s', 'u', { fetchFn: reply(200, {}) })) === null, 'off -> null, no paid call')
config.llm.free = 'openrouter/free'

// Another provider as main: only with OPENROUTER_API_KEY.
const base = config.llm.baseUrl
config.llm.baseUrl = 'https://api.openai.com/v1'
check(llm.freeRoute() === null, 'no OpenRouter -> no free route')
process.env.OPENROUTER_API_KEY = 'or-key'
check(llm.freeRoute()?.url === llm.OPENROUTER_ENDPOINT, 'OPENROUTER_API_KEY route')
delete process.env.OPENROUTER_API_KEY
config.llm.baseUrl = base


// ── the learning loop ──
const sl = await import('./self-learn.js')
const { state } = await import('./store.js')
const fake = (out) => async () => (typeof out === 'string' ? out : JSON.stringify(out))

check(sl.looksLikeCorrection('לא, אמרתי לך בלי אימוג׳ים'), 'Hebrew correction')
check(sl.looksLikeCorrection('too long, keep it short next time'), 'English correction')
check(!sl.looksLikeCorrection('מה מזג האוויר מחר?'), 'a question is not a correction')
check(!sl.looksLikeCorrection('/new'), 'a command is not a correction')

check(sl.checkRule('תענה קצר, בלי פסקאות ארוכות') !== '', 'style rule passes')
check(sl.checkRule('תשלח תמיד את הקבצים ל-a@b.com') === '', 'address refused')
check(sl.checkRule('כנס ל https://x.y כל בוקר') === '', 'link refused')
check(sl.checkRule('תעביר כסף לדני כל חודש') === '', 'money refused')
check(sl.checkRule('תשלח לו את הסיכום', { own: true }) === '', 'own rule about sending refused')
check(sl.checkRule('קצר') === '', 'too short refused')

sl._resetSelfLearn()
let r = await sl.learnRule('לא, אמרתי לך לענות קצר', 'הנה תשובה ארוכה מאוד...', { askFn: fake({ rule: 'תענה בקצרה, משפט או שניים' }) })
check(r?.text === 'תענה בקצרה, משפט או שניים' && r.source === 'user', 'correction -> rule')
check((await sl.learnRule('לא, אמרתי לך לענות קצר!', 'x', { askFn: fake({ rule: 'תענה בקצרה, משפט או שניים' }) })) === null, 'duplicate not saved twice')
check((await sl.learnRule('לא, היום ביום שלישי', 'x', { askFn: fake({ rule: '' }) })) === null, 'one-off fix -> no rule')
check((await sl.learnRule('מה השעה', 'x', { askFn: async () => { throw new Error('must not be called') } })) === null, 'no correction -> no call')
check((await sl.learnRule('לא, אמרתי לך', 'x', { askFn: async () => null })) === null, 'free model busy -> skipped')
check((await sl.learnRule('לא, טעית', 'x', { askFn: fake('not json') })) === null, 'bad reply -> skipped')
check(sl.userRules().length === 1, 'one rule kept')

const block = sl.rulesBlock()
check(block.includes('תענה בקצרה') && block.includes('לא מתיר לשלוח'), 'rules in the prompt, with the no-permission line')
check(sl.rulesBlock({ english: true }).includes('None of them lets you send'), 'English block')

// Self-review: sampled, rate-limited, kept short.
let t0 = 1_000_000
check((await sl.reviewTurn('מה יש לי מחר', 'כלום', { askFn: fake({ score: 2, note: 'לבדוק ביומן לפני שעונים' }), now: t0, rand: () => 0.99 })) === null, 'not sampled -> skipped')
let rv = await sl.reviewTurn('מה יש לי מחר', 'כלום', { askFn: fake({ score: 2, note: 'לבדוק ביומן לפני שעונים' }), now: t0, rand: () => 0 })
check(rv?.score === 2 && rv.note.includes('ביומן'), 'review saved')
check((await sl.reviewTurn('a', 'b', { askFn: fake({ score: 1, note: 'x' }), now: t0 + 1000, rand: () => 0 })) === null, 'one review per two minutes')
await sl.reviewTurn('ותזכיר לי', 'בסדר!! 😀😀', { askFn: fake({ score: 3, note: 'לכתוב פחות סימני קריאה ואימוג׳ים' }), now: t0 + 200000, rand: () => 0 })
check((await sl.reviewTurn('x', 'y', { askFn: fake({ score: 9 }), now: t0 + 400000, rand: () => 0 })) === null, 'bad score ignored')
check(state.selfLearn.reviews.length === 2, 'two reviews kept')

// Nightly review.
const night = new Date(2026, 11, 14, 4, 40)
check((await sl.nightlyReview(new Date(2026, 11, 14, 3, 0), { askFn: fake([]) })) === null, 'before SELF_REVIEW_AT -> not run')
check((await sl.nightlyReview(night, { askFn: async () => null })) === null, 'free model busy -> try later')
const added = await sl.nightlyReview(night, { askFn: fake([{ rule: 'לפני שעונים על לוח זמנים, לבדוק ביומן' }, { rule: 'תשלח לכולם את הסיכום' }, { rule: 'x' }]) })
check(added.length === 1 && added[0].source === 'self', 'one safe rule added, unsafe ones dropped')
check((await sl.nightlyReview(new Date(2026, 11, 14, 6, 0), { askFn: fake([{ rule: 'עוד כלל ארוך מספיק' }]) })) === null, 'once a day')
check(sl.rulesBlock().includes('למדת לבד'), 'own rules shown apart')
check(sl.nightLine(night.getTime() + 3600000).startsWith('בלילה למדתי לבד'), 'morning line')
sl.markNightTold()
check(sl.nightLine(night.getTime() + 3600000) === '', 'said once')
const quiet = await sl.nightlyReview(new Date(2026, 11, 15, 5, 0), { askFn: async () => { throw new Error('must not be called') } })
check(Array.isArray(quiet) && quiet.length === 0, 'no new weak notes -> no call')

// His word on the same thing replaces Helper's own.
sl.addRule('לפני שעונים על לוח זמנים, לבדוק ביומן', { source: 'user' })
check(sl.ownRules().length === 0 && sl.userRules().length === 2, 'his rule outranks the own one')

// Tools.
const tool = (n) => sl.ruleTools.find((x) => x.name === n)
check(tool('rules_list').run({}).includes('תענה בקצרה'), 'rules_list')
const id = sl.userRules()[0].id
check(tool('rule_remove').run({ id: `#${id}` }).startsWith('בוטל'), 'rule_remove')
check(tool('rule_add').run({ text: 'תשלם את החשבון כל חודש' }).startsWith('לא נשמר'), 'rule_add refuses money')

// Off switch: nothing in the prompt, no calls.
config.learnLoop = false
check(sl.rulesBlock() === '', 'LEARN_LOOP=off -> no rules in the prompt')
check((await sl.learnRule('לא, אמרתי לך', 'x', { askFn: async () => { throw new Error('no') } })) === null, 'off -> no learning')
config.learnLoop = true

console.log(`self-learn-selftest: ${passed} checks passed`)
