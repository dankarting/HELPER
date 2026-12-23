// node src/doctor-selftest.js: "/doctor" says what is broken and what fixes it, from known facts, no model.
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-doctor-'))
fs.writeFileSync(path.join(dir, '.env'), '')
Object.assign(process.env, { HELPER_DATA_DIR: dir, HELPER_ENV_FILE: path.join(dir, '.env'), HELPER_OFFLINE: '1' })
const d = await import('./doctor.js')
const { record } = await import('./audit.js')

let passed = 0
let failed = 0
const ok = (c, n) => (c ? passed++ : (failed++, console.log('FAIL', n)))

// The errors seen in the 4 Dec 2026 server log each get a fix line.
ok(/Google/.test(d.fixFor('invalid_grant: Token has been expired or revoked.')), 'revoked Google token -> reconnect')
ok(/חבר טלפון/.test(d.fixFor('connect ECONNREFUSED 127.0.0.1:5555')), 'phone 5555 refused -> reconnect phone')
ok(/באנגלית/.test(d.fixFor('no app named YouTube Music')), 'unknown app name -> English name')
ok(/desktop/.test(d.fixFor('home browser is not running')), 'Google Home browser -> /desktop/')
ok(/מגבלת ההוצאה/.test(d.fixFor('LLM HTTP 403: Key limit exceeded (total limit)')), 'key spending limit -> raise the limit, not a new key')
ok(/נגמר הקרדיט/.test(d.fixFor('LLM HTTP 402: This request requires more credits')), 'no credit -> add credit')
ok(d.fixFor('something new') === '', 'unknown error: no made-up fix')

// Parsing: the whole message only
for (const t of ['/doctor', 'מה לא עובד?', 'מה שבור', 'בדיקת מערכת', '/health']) ok(d.parseDoctor(t), `command: ${t}`)
for (const t of ['מה לא עובד לך בקוד?', 'תבדוק מה לא עובד בטלוויזיה', 'doctor who']) ok(!d.parseDoctor(t), `not a command: ${t}`)

// Failures from the audit, grouped, with the fix
const now = new Date()
record({ tool: 'gmail_search', args: {}, ok: false, error: 'invalid_grant expired or revoked', now })
record({ tool: 'gmail_search', args: {}, ok: false, error: 'invalid_grant expired or revoked', now })
record({ tool: 'phone_open_app', args: {}, ok: true, result: 'נפתח', now })
record({ tool: 'send_whatsapp_to', args: {}, ok: false, approval: 'declined', result: 'לא אושר', now })
const f = d.recentFailures({ now: new Date(now.getTime() + 1000) })
ok(f.length === 1 && f[0].tool === 'gmail_search' && f[0].n === 2, 'declined is not a failure; failures grouped by tool')

const r = d.doctorReport({ whatsapp: true, phone: false, tv: null, pc: true, voice: null }, { failures: f, health: { 'gmail a@b.c': { down: true, error: 'invalid_grant' } }, unreadable: { count: 3, at: Date.now() } })
ok(/הטלפון\* לא מחובר/.test(r) && /חבר טלפון/.test(r), 'phone down with its fix')
ok(!/טלוויזיה/.test(r), 'a part that is not set up is not reported')
ok(/gmail_search נכשל 2 פעמים/.test(r) && /לחבר מחדש/.test(r), 'tool failures with fix')
ok(/3 הודעות שלך/.test(r), 'undecryptable messages reported')
ok(/עובד: וואטסאפ, המחשב/.test(r), 'what works is listed in one line')
const clean = d.doctorReport({ whatsapp: true }, { failures: [], health: {}, unreadable: null })
ok(/הכול מחובר/.test(clean) && /אין כישלונות/.test(clean), 'all good says so')

// Which model hears him: shown, and an old one is named as old.
const heard = d.doctorReport({ whatsapp: true }, { failures: [], health: {}, unreadable: null, hearing: { engine: 'ElevenLabs', model: 'scribe_v1', old: true } })
ok(/תמלול: ElevenLabs, דגם scribe_v1/.test(heard) && /החליף/.test(heard), 'the transcription model is shown, and an old one is called old')
const fell = d.doctorReport({ whatsapp: true }, { failures: [], health: {}, unreadable: null, hearing: { engine: 'ElevenLabs', model: 'scribe_v3', old: false, fallback: 'scribe_v2' } })
ok(/דגם scribe_v3/.test(fell) && /עובד עכשיו עם scribe_v2/.test(fell) && !/החליף/.test(fell), 'a fallback model is named in /doctor')
const heardNew = d.doctorReport({ whatsapp: true }, { failures: [], health: {}, unreadable: null, hearing: { engine: 'Groq', model: 'whisper-large-v3', old: false } })
ok(/Groq, דגם whisper-large-v3/.test(heardNew) && !/החליף/.test(heardNew), 'a current model is not called old')
ok(/לא מוגדר/.test(d.doctorReport({ whatsapp: true }, { failures: [], health: {}, unreadable: null, hearing: null })), 'no transcription is said plainly')
{
  const base = { failures: [], health: {}, unreadable: null }
  ok(!/NotebookLM/.test(d.doctorReport({ whatsapp: true }, base)), 'notebook: no line when off')
  ok(/NotebookLM: פעיל, עוד לא נוסה/.test(d.doctorReport({ whatsapp: true }, { ...base, notebook: {} })), 'notebook: on, not tried yet')
  ok(/NotebookLM: עובד, המחברת האחרונה נפתחה לפני שעתיים/.test(d.doctorReport({ whatsapp: true }, { ...base, notebook: { at: Date.now() - 2 * 3600000, ok: true } })), 'notebook: worked')
  const bad = d.doctorReport({ whatsapp: true }, { ...base, notebook: { at: Date.now() - 600000, ok: false, error: 'NotebookLM לא מחובר.' } })
  ok(/הניסיון האחרון \(לפני 10 דקות\) לא הצליח: NotebookLM לא מחובר\./.test(bad) && /תפתח מחברת NotebookLM/.test(bad), 'notebook: failed, says why and how to retry')
}
ok(!/תמלול/.test(d.doctorReport({ whatsapp: true }, { failures: [], health: {}, unreadable: null })), 'left out when not asked')
const media = await import('./media.js')
ok(typeof media.transcriber === 'function', 'media reports its transcriber')
console.log(`doctor: ${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
