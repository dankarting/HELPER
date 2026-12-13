// Self-test for the low AI-credit line in the morning message (src/ai-credit.js). No network: a fake fetch.
import assert from 'node:assert/strict'

process.env.HELPER_OFFLINE = '1'
delete process.env.BRIEF_CREDIT_WARN
const { creditSentence, creditLine, warnAt } = await import('./ai-credit.js')
const { todayText } = await import('./monitoring/delivery.js')

let n = 0
const ok = (cond, name) => {
  assert.ok(cond, name)
  n++
}

ok(warnAt() === 3, 'warns from 3 dollars by default')
ok(creditSentence({ left: 9.04, perDay: 1.5 }) === '', 'enough credit: nothing')
const low = creditSentence({ left: 2.4, perDay: 1.2 })
ok(low.includes('2.40 דולר') && low.includes('בערך יומיים') && low.includes('Credits'), `low: amount, days left and where to add: ${low}`)
ok(!creditSentence({ left: 2.4, perDay: 0 }).includes('בקצב'), 'no pace known: no guess at days')
ok(creditSentence({ left: 0 }).startsWith('נגמר הקרדיט'), 'run out')
ok(creditSentence({ left: 1, perDay: 2 }).includes('פחות מיומיים'), 'half a day left reads as less than two days')
ok(creditSentence({ left: 'x' }) === '', 'nonsense in, nothing out')
process.env.BRIEF_CREDIT_WARN = 'off'
ok(creditSentence({ left: 0.5 }) === '' && (await creditLine({ key: 'k', fetchFn: async () => assert.fail('no call when off') })) === '', 'off: no line and no call')
process.env.BRIEF_CREDIT_WARN = '10'
ok(creditSentence({ left: 9.04, perDay: 1.5 }).includes('9.04 דולר') && creditSentence({ left: 9.04, perDay: 1.5 }).includes('בערך 6 ימים'), 'a higher threshold set by him')
delete process.env.BRIEF_CREDIT_WARN

// What OpenRouter answers.
const seen = []
const fake = (credits, key) => async (url, opts) => {
  seen.push([url, opts.headers.Authorization])
  const body = url.endsWith('/credits') ? credits : key
  return body ? { ok: true, json: async () => body } : { ok: false, json: async () => ({}) }
}
let line = await creditLine({ key: 'sk-test', fetchFn: fake({ data: { total_credits: 20, total_usage: 18.5 } }, { data: { limit_remaining: null, usage_weekly: 10.5 } }) })
ok(line.includes('1.50 דולר') && line.includes('פחות מיומיים'), `account low, key unlimited: ${line}`)
ok(seen.every(([u, a]) => u.startsWith('https://openrouter.ai/api/v1/') && a === 'Bearer sk-test'), 'only OpenRouter, with the key')
line = await creditLine({ key: 'k', fetchFn: fake({ data: { total_credits: 20, total_usage: 5 } }, { data: { limit_remaining: 0.8, usage_weekly: 7 } }) })
ok(line.includes('0.80 דולר'), 'the key\'s own limit counts when it is lower')
line = await creditLine({ key: 'k', fetchFn: fake({ data: { total_credits: 20, total_usage: 11 } }, null) })
ok(line === '', 'enough on the account: nothing')
line = await creditLine({ key: 'k', fetchFn: async () => { throw new Error('down') } })
ok(line === '', 'OpenRouter down: nothing, no error')
ok((await creditLine({ key: null, fetchFn: async () => assert.fail('no call without a key') })) === '', 'no OpenRouter key: nothing')

// In the morning message.
const date = new Date(2026, 11, 14, 8, 0)
const text = todayText({ events: [{ when: '09:00', title: 'פגישה' }], credit: 'הקרדיט של מודל ה-AI ב-OpenRouter נמוך: נשארו 1.50 דולר.' }, date)
ok(text.endsWith('הקרדיט של מודל ה-AI ב-OpenRouter נמוך: נשארו 1.50 דולר.'), 'the line closes the morning message')
ok(todayText({ credit: 'נגמר הקרדיט' }, date).includes('נגמר הקרדיט'), 'a credit warning goes out even on an empty day')

console.log(`${n} בדיקות עברו`)
