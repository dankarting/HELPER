// node src/approvals-selftest.js: fewer "כן?" questions without losing the gates that matter.
// One yes covers the same tool for the rest of the turn, "תמיד" covers it for good, and neither ever applies to
// sending in his name, money, admin or anything not on the TRUSTABLE list. Offline, no WhatsApp.
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-approvals-'))
fs.writeFileSync(path.join(dir, '.env'), '')
Object.assign(process.env, { HELPER_DATA_DIR: dir, HELPER_ENV_FILE: path.join(dir, '.env'), HELPER_OFFLINE: '1', COMPUTER_MODE: 'ask' })

const ap = await import('./approvals.js')
const { runCall } = await import('./agent.js')

let passed = 0
let failed = 0
const ok = (cond, name) => {
  if (cond) passed++
  else {
    failed++
    console.log(`FAIL  ${name}`)
  }
}

// Answers
ok(ap.parseAnswer('כן') === 'yes', 'כן is yes')
ok(ap.parseAnswer('👍') === 'yes', 'thumbs up is yes')
ok(ap.parseAnswer('סבבה') === 'yes', 'סבבה is yes')
ok(ap.parseAnswer('תמיד') === 'always', 'תמיד is always')
ok(ap.parseAnswer('כן תמיד') === 'always', 'כן תמיד is always')
ok(ap.parseAnswer('אל תשאל אותי יותר') === 'always', 'אל תשאל is always')
ok(ap.parseAnswer('לא') === 'no', 'לא is no')
ok(ap.parseAnswer('כנראה') === null, 'כנראה is not yes')
ok(ap.parseAnswer('מה השעה?') === null, 'other text is not an answer')

// The confirm the WhatsApp side uses, reduced to its decision logic.
const state = { trust: [] }
let asked = []
let reply = 'yes'
const confirm = async (q) => {
  const scope = ap.approvalScope.getStore()
  if (ap.preApproved(state, scope)) return true
  asked.push(scope?.key)
  ap.remember(state, scope, reply)
  return reply !== 'no'
}
const ran = []
const tool = (name, selfAsk = false) => ({
  name,
  risk: 'write',
  parameters: { type: 'object', properties: {} },
  run: async (args, ctx) => {
    if (selfAsk && !(await ctx.confirm('again?'))) return 'no'
    ran.push(name)
    return 'done'
  },
})
const tools = [tool('pc_type'), tool('send_whatsapp_to', true), tool('gmail_send'), tool('run_command')]
const call = (name) => ({ id: 'c' + Math.random(), function: { name, arguments: '{}' } })

// One yes per turn for a trustable tool
let turn = { source: 'test', confirm }
for (let i = 0; i < 4; i++) await runCall(call('pc_type'), tools, turn)
ok(asked.filter((k) => k === 'pc_type').length === 1, 'pc_type asked once in a turn of four calls')
ok(ran.filter((k) => k === 'pc_type').length === 4, 'all four pc_type calls ran')

// A new turn asks again
asked = []
turn = { source: 'test', confirm }
await runCall(call('pc_type'), tools, turn)
ok(asked.length === 1, 'a new turn asks again')

// Sending in his name: asked every time, the gate and the tool's own question both
asked = []
turn = { source: 'test', confirm }
await runCall(call('send_whatsapp_to'), tools, turn)
await runCall(call('send_whatsapp_to'), tools, turn)
ok(asked.length === 4, `send_whatsapp_to asks every time, gate and inner (asked ${asked.length})`)

// "תמיד" on a send does nothing
asked = []
reply = 'always'
await runCall(call('gmail_send'), tools, { source: 'test', confirm })
await runCall(call('gmail_send'), tools, { source: 'test', confirm })
ok(asked.length === 2 && !state.trust.includes('gmail_send'), 'תמיד never trusts gmail_send')
await runCall(call('run_command'), tools, { source: 'test', confirm })
ok(!state.trust.includes('run_command'), 'תמיד never trusts run_command')

// "תמיד" on a trustable tool stops asking for good
asked = []
await runCall(call('pc_type'), tools, { source: 'test', confirm })
reply = 'yes'
await runCall(call('pc_type'), tools, { source: 'test', confirm })
await runCall(call('pc_type'), tools, { source: 'test', confirm })
ok(asked.length === 1 && state.trust.includes('pc_type'), 'תמיד on pc_type: asked once across turns')

// A "no" stops it and is not remembered
state.trust = []
asked = []
reply = 'no'
ran.length = 0
turn = { source: 'test', confirm }
await runCall(call('pc_type'), tools, turn)
await runCall(call('pc_type'), tools, turn)
ok(ran.length === 0 && asked.length === 2, 'no is not remembered as a grant')

// No scope (a confirm called outside a tool call) never pre-approves
ok(ap.preApproved({ trust: ['pc_type'] }, undefined) === false, 'no scope, no pre-approval')
ok(ap.preApproved({ trust: ['send_whatsapp_to'] }, { key: 'send_whatsapp_to' }) === false, 'a hand-edited trust list cannot unlock sends')

// /trust
const s2 = { trust: ['pc_type', 'claude_code'] }
ok(/הקלדה במחשב/.test(ap.trustCommand(s2, '/trust')), '/trust lists in Hebrew')
ok(/הסרתי/.test(ap.trustCommand(s2, '/trust off pc_type')) && !s2.trust.includes('pc_type'), '/trust off removes')
ap.trustCommand(s2, '/trust reset')
ok(s2.trust.length === 0, '/trust reset clears')
ok(ap.trustCommand(s2, 'trust me') === null, 'not a command')
ok(/תמיד/.test(ap.answerHint('pc_type')) && !/תמיד/.test(ap.answerHint('gmail_send')), 'hint offers תמיד only where allowed')

// Phone taps: once per turn, never for good
{
  const st = { trust: [] }
  const t = {}
  ap.remember(st, { key: 'phone_tap', turn: t }, 'always')
  ok(ap.preApproved(st, { key: 'phone_tap', turn: t }) && !st.trust.includes('phone_tap'), 'phone_tap: turn grant yes, always no')
  ok(!ap.preApproved(st, { key: 'phone_tap', turn: {} }), 'phone_tap asks again next turn')
  ok(!ap.preApproved(st, { key: 'phone_shell', turn: t }), 'phone_shell never pre-approved')
}

// Audit outcome
ok(ap.auditApproval({ outcomes: ['approved'] }, 'none') === 'approved', 'a tool that asked by itself is audited approved')
ok(ap.auditApproval({ outcomes: ['approved', 'declined'] }, 'approved') === 'declined', 'any no makes it declined')
ok(ap.auditApproval({ outcomes: ['trusted'] }, 'none') === 'trusted', 'no question asked is audited trusted')
ok(ap.auditApproval({}, 'none') === 'none', 'no confirm keeps none')

console.log(`approvals: ${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
