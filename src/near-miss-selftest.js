// node src/near-miss-selftest.js
// Offline. The cases where it almost works (Naor, 13 Dec 2026): two contacts with the same name, a send that got
// stuck, the same message twice, and a PC command that never answered. No WhatsApp, no PC, no model.
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'

process.env.HELPER_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-nearmiss-'))
const { tools } = await import('./tools.js')
const nm = await import('./near-miss.js')
const { PC_NO_ANSWER } = await import('./pc-bridge.js')

let passed = 0
const check = (cond, name) => {
  assert.ok(cond, name)
  passed++
}
const send = tools.find((t) => t.name === 'send_whatsapp_to')
const DANI = { jid: '972500000001@s.whatsapp.net', name: 'דני', number: '+972500000001' }
const ctxOf = ({ find, sendAs = async () => 'ID1', confirm = async () => true }) => {
  const log = { confirms: [], sends: 0 }
  return {
    log,
    ctx: {
      findContact: find,
      sendAs: async (...a) => (log.sends++, sendAs(...a)),
      confirm: async (text) => (log.confirms.push(text), confirm(text)),
    },
  }
}

// Two contacts with the same name: nothing is asked or sent, the model is told to ask which one.
{
  const { ctx, log } = ctxOf({ find: async () => ({ matches: ['דני כהן', 'דני לוי'] }) })
  const r = await send.run({ to: 'דני', text: 'מגיע בעוד עשר' }, ctx)
  check(/דני כהן/.test(r) && /דני לוי/.test(r) && /למי מהם/.test(r), 'same name -> asks which one')
  check(log.confirms.length === 0 && log.sends === 0, 'same name -> no card, no send')
}

// A send that threw: unverified, not retried, and the next card for the same text says so.
{
  const { ctx, log } = ctxOf({ find: async () => DANI, sendAs: async () => { throw new Error('timed out') } })
  const r = await send.run({ to: 'דני', text: 'מגיע בעוד עשר' }, ctx)
  check(/לא אומתה/.test(r) && /אל תשלח שוב/.test(r) && /בדוק/.test(r), 'stuck send -> check first, say unverified')
  check(log.sends === 1, 'stuck send is not retried by the tool')
  const again = ctxOf({ find: async () => DANI, confirm: async () => false })
  await send.run({ to: 'דני', text: 'מגיע  בעוד עשר' }, again.ctx)
  check(/לא אומת אם זה יצא/.test(again.log.confirms[0]), 'the next card warns it may have gone out')
  check(again.log.sends === 0, 'declined -> nothing sent')
}

// A send that worked, then the same text again within the hour: the card warns; another text does not.
{
  const ok = ctxOf({ find: async () => DANI })
  check((await send.run({ to: 'דני', text: 'תביא חלב' }, ok.ctx)) === 'נשלח ל-דני', 'normal send')
  const twice = ctxOf({ find: async () => DANI })
  await send.run({ to: 'דני', text: 'תביא חלב' }, twice.ctx)
  check(/כבר שלחתי לו בדיוק את זה/.test(twice.log.confirms[0]), 'same text twice -> warning on the card')
  check(twice.log.sends === 1, 'his yes still sends it')
  const other = ctxOf({ find: async () => DANI })
  await send.run({ to: 'דני', text: 'ותביא גם לחם' }, other.ctx)
  check(!/שים לב/.test(other.log.confirms[0]), 'a different text -> no warning')
  check(nm.repeatWarning(DANI.jid, 'תביא חלב', Date.now() + 2 * 3600000) === '', 'after an hour -> no warning')
}

// A PC command that never answered may have run: look first, never "try again".
check(/ייתכן שהיא כבר רצה/.test(PC_NO_ANSWER) && /בדוק קודם/.test(PC_NO_ANSWER) && /לא אומתה/.test(PC_NO_ANSWER), 'PC no answer -> check first')
check(!/נסה שוב/.test(PC_NO_ANSWER), 'never a blind retry')

console.log(`near-miss-selftest: ${passed} checks passed`)
