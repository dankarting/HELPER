// What HELPER for Windows keeps on this PC, under %APPDATA%\helper-desktop: settings, what you asked it to remember,
// the shortcuts it learned, and a log of each ask (what was asked, what ran, how long it took).
'use strict'
const fs = require('fs')
const path = require('path')

let dir = null

const DEFAULTS = {
  helperUrl: 'http://77.216.190.99:3210',   // the Contabo server since Dec 2026 (the old 37.60.240.231 is gone)
  helperToken: '',
  model: 'haiku',              // haiku: fast; sonnet: for harder work
  micName: 'voicemod',         // part of the microphone's name; empty: Windows' default
  speakAnswers: true,          // a spoken answer to a spoken ask: HELPER's voice from the cloud, Windows' Hebrew voice offline
  talkKey: 'pagedown',         // hold or press PageDown (PD) / Ctrl+Alt+Q
  dictationKey: 'rightctrl',   // hold to dictate
  pointKey: 'ctrl+alt+p',
  startAtLogin: true,
  bridgeAtStart: true,         // open the bridge to this PC (Claude Code's Remote Control) when HELPER starts
  // The live avatar on the screen (ui/avatar.html). Off until the owner turns it on in the tray.
  avatarEnabled: false,
  // The guide on the screen ("תראה לי איך…", src/guide/): a box around the control to press, step by step. Off
  // until turned on in the tray. hideFromShare keeps HELPER's windows out of screen shares and recordings.
  guideEnabled: false,
  hideFromShare: false,
  // Read the window in front (its controls by name) while the user talks, so a question about the screen arrives
  // already understood (src/front-peek.js). Only sent with asks that already carry a screenshot.
  screenPeek: true,
  avatarPos: null,             // {x, y} where it was dragged to; null: the bottom corner of the main screen
  avatarDesign: 'orb',         // the look: orb | chip | figure (tray: "אווטאר על המסך" → "עיצוב")
  // Events from HELPER on the cloud (a message went out, a task, an urgent alert): types only, never content.
  // Off until turned on, and it needs the panel address and the avatar's own credential (avatar-link.ps1).
  avatarEvents: false,
  avatarPanelUrl: '',          // e.g. https://naor-helper.duckdns.org
  avatarCredential: '',        // hpn_… made on the settings site ("credential לאווטאר במחשב")
  // Dance to music from any app on this PC (Windows' "now playing" list), and move with its loudness and beat
  // (Windows' own peak meter). Both off until turned on in the tray. Nothing is recorded or sent: see audio-watch.js.
  avatarSystemMusic: false,
  avatarBeat: false,
  avatarMusicIgnore: [],       // app ids not to dance for, e.g. ["teams", "vlc"] (a part of the id is enough)
  // Spoken WhatsApp messages (src/wa-announce.js): who and what, from WhatsApp Desktop's own Windows notification,
  // said by the voice on this PC. Off until the owner turns it on (tray: "הקראת הודעות וואטסאפ"). Nothing goes to the
  // cloud, and the text is never logged or kept.
  waAnnounce: false,
  waMode: 'allowlist',         // allowlist: only the chats below; all: every chat but waBlock (groups only with waGroups)
  waChats: [],                 // [{name, kind: 'direct'|'group'}], the name as WhatsApp shows it ("תקריא לי הודעות מדנה")
  waBlock: [],                 // names never said in "all" mode
  waGroups: false,             // "all" mode: groups too
  waQuiet: { on: true, from: '22:00', to: '07:00' },
  waVoice: 'windows',          // windows: Windows' Hebrew voice, on this PC only; edge: edge-tts (Microsoft's online service)
  waMaxChars: 160,
  waPerMinute: 4,
  // "הלפר" from across the room (ui/ear.js, src/wake.js): the room is heard and read on this PC only, and only what
  // starts with the name goes on. Off until the owner turns it on in the tray ("לקרוא לי הלפר מכל החדר").
  wakeWord: false,
  wakeNames: [],               // more names to answer to, e.g. ["ג'רוויס"]
}

function init(dataDir) {
  dir = dataDir
  fs.mkdirSync(dir, { recursive: true })
  fs.mkdirSync(path.join(dir, 'work'), { recursive: true })
}

function readJson(name, fallback) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) } catch { return fallback }
}

function writeJson(name, value) {
  const file = path.join(dir, name)
  fs.writeFileSync(file + '.tmp', JSON.stringify(value, null, 2))
  fs.renameSync(file + '.tmp', file)
}

const settings = () => Object.assign({}, DEFAULTS, readJson('settings.json', {}))
const saveSettings = (patch) => writeJson('settings.json', Object.assign(settings(), patch))

// ---- memory: short facts, said with "תזכור ש..." -------------------------------------------------

function memory() {
  return readJson('memory.json', [])
}

function remember(fact) {
  const list = memory().filter((m) => m.text !== fact)
  list.push({ text: fact, at: new Date().toISOString() })
  writeJson('memory.json', list.slice(-200))
}

function forget(words) {
  const before = memory()
  const after = before.filter((m) => !m.text.includes(words))
  writeJson('memory.json', after)
  return before.length - after.length
}

// ---- learned shortcuts: a phrase → the steps that did it --------------------------------------------

/** Lowercase, no punctuation, no polite words: "תפתח בבקשה את כרום!" → "תפתח את כרום". */
function normalize(s) {
  return String(s).toLowerCase()
    .replace(/[״"'׳.,!?:;()\[\]{}]/g, ' ')
    .replace(/(^|\s)(בבקשה|אפשר|תוכל|תוכלי|רגע|יאללה|בוא|תעשה לי|לי)(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ').trim()
}

function learned() {
  return readJson('learned.json', {})
}

/** steps: [{cmd, args}] for the hands (hands.js), or {say} for a phrase that is another command. */
function learn(phrase, steps, source) {
  const all = learned()
  all[normalize(phrase)] = { phrase, steps, source, at: new Date().toISOString(), uses: 0 }
  writeJson('learned.json', all)
}

function unlearn(phrase) {
  const all = learned()
  const key = normalize(phrase)
  if (!all[key]) return false
  delete all[key]
  writeJson('learned.json', all)
  return true
}

function lookup(phrase) {
  const all = learned()
  const hit = all[normalize(phrase)]
  if (!hit) return null
  hit.uses = (hit.uses || 0) + 1
  writeJson('learned.json', all)
  return hit
}

function log(entry) {
  try {
    fs.appendFileSync(path.join(dir, 'asks.jsonl'), JSON.stringify(Object.assign({ at: new Date().toISOString() }, entry)) + '\n')
  } catch { /* the log is a convenience */ }
}

module.exports = { init, settings, saveSettings, memory, remember, forget, learned, learn, unlearn, lookup, normalize, log, dir: () => dir, workDir: () => path.join(dir, 'work') }
