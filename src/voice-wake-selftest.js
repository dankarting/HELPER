// node src/voice-wake-selftest.js: "היי הלפר" / "היי בוט" in a Discord call with other people (src/voice-wake.js).
process.env.LLM_API_KEY = 'fake-test-key-0123456789abcdef0123456789abcdef'
const { wakeWord, wakeGate } = await import('./voice-wake.js')
const { config } = await import('./config.js')

let passed = 0
let failed = 0
const ok = (cond, name) => {
  if (cond) passed++
  else {
    failed++
    console.log(`FAIL  ${name}`)
  }
}

for (const [said, rest] of [
  ['היי הלפר מה השעה', 'מה השעה'],
  ['הלפר, תדליק אור', 'תדליק אור'],
  ['היי בוט מה מזג האוויר', 'מה מזג האוויר'],
  ['בוט תזכיר לי מחר', 'תזכיר לי מחר'],
  ['אלפר שומע אותי?', 'שומע אותי?'],
  ['Hey helper what time is it', 'what time is it'],
  ['היי הלפר', ''],
  ['אוקיי בוט, כמה זה עולה', 'כמה זה עולה'],
])
  ok(wakeWord(said).called && wakeWord(said).rest === rest, `called: "${said}" -> "${wakeWord(said).rest}"`)
for (const said of ['מה אתה עושה מחר', 'שאלתי את הבוט אתמול', 'הבוטים בשרת שלך', 'אני אצל אלפרד', 'בוטנים או במבה'])
  ok(!wakeWord(said).called, `not called: "${said}"`)

ok(wakeGate('מה השעה', { others: 0 }).answer, 'alone: every sentence is for Helper')
ok(!wakeGate('מה השעה', { others: 1 }).answer, 'with a friend: not without the name')
ok(wakeGate('היי הלפר מה השעה', { others: 1 }).text === 'מה השעה', 'with a friend: the name, then the question')
ok(wakeGate('ומחר?', { others: 1, until: 2000, now: 1000 }).answer, 'a follow-up inside the window')
ok(!wakeGate('ומחר?', { others: 1, until: 2000, now: 3000 }).answer, 'and not after it')
config.discordWake = false
ok(wakeGate('מה השעה', { others: 2 }).answer, 'DISCORD_WAKE=off: every sentence')
config.discordWake = true

console.log(`voice-wake: ${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
