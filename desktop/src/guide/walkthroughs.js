// Learn once, replay: a guide the user chose to keep ("לזכור?" → כן) is saved by app and task. The next time the
// same ask comes in the same app, each step is found again by the control's name through UI Automation: no
// screenshot, no model. A step that is not found drops to the live loop (with the saved step as a hint); two such
// misses retire the walkthrough. Local JSON only, bounded, never sent anywhere.
// Design from NŪS Desktop (MIT, see NOTICE.md).
'use strict'
const fs = require('fs')
const path = require('path')
const { tokenOverlap } = require('./verify')

const MAX_ENTRIES = 80
const MATCH_MIN = 0.6
const BROWSERS = new Set(['chrome', 'msedge', 'firefox', 'brave', 'opera', 'arc', 'vivaldi'])

const slug = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60)
const appKey = (app) => String(app || '').toLowerCase().replace(/\.exe$/, '')
const keyFor = (app, task) => appKey(app) + '::' + slug(task)

function createWalkthroughs({ file = null, log = () => { }, now = () => Date.now() } = {}) {
  let data = load()

  function load() {
    if (!file) return { schema_version: 1, walkthroughs: [] }
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (parsed && parsed.schema_version === 1 && Array.isArray(parsed.walkthroughs)) return parsed
    } catch { /* first run, or unreadable: start clean */ }
    return { schema_version: 1, walkthroughs: [] }
  }

  function save() {
    if (data.walkthroughs.length > MAX_ENTRIES) {
      data.walkthroughs.sort((a, b) => (b.lastOk || 0) - (a.lastOk || 0))
      data.walkthroughs.length = MAX_ENTRIES
    }
    if (!file) return
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 2))
      fs.renameSync(file + '.tmp', file)
    } catch (e) { log('walkthroughs save failed: ' + e.message) }
  }

  const get = (key) => data.walkthroughs.find((w) => w.key === key) || null

  /** rec: { task, app:{app,title}, steps:[{instruction,name,type,automationId}] } */
  function record(rec) {
    if (!rec || !rec.app || !rec.app.app || !rec.task) return null
    const steps = (rec.steps || []).filter((s) => s && s.name).map((s) => ({
      instruction: String(s.instruction || ''), target: { name: String(s.name), type: String(s.type || ''), automationId: String(s.automationId || '') },
    }))
    if (!steps.length) return null
    const key = keyFor(rec.app.app, rec.task)
    let entry = get(key)
    if (entry) Object.assign(entry, { steps, runs: (entry.runs || 0) + 1, lastOk: now(), stale: false, misses: 0 })
    else {
      entry = { key, task: String(rec.task), app: { app: appKey(rec.app.app), title: rec.app.title || '' }, steps, runs: 1, misses: 0, stale: false, createdAt: now(), lastOk: now() }
      data.walkthroughs.push(entry)
    }
    save()
    return entry
  }

  /** The best live walkthrough for this app and ask, or null. */
  function find({ app, title, task }) {
    const a = appKey(app)
    if (!a || !task) return null
    const exact = get(keyFor(a, task))
    if (exact && !exact.stale) return exact
    let best = null, bestScore = 0
    for (const w of data.walkthroughs) {
      if (w.stale || w.app.app !== a) continue
      let score = tokenOverlap(w.task, task)
      // In a browser the app says nothing about the site: the tab title has to agree too.
      if (BROWSERS.has(a) && title && w.app.title && tokenOverlap(w.app.title, title) < 0.5) score *= 0.5
      if (score > bestScore) { best = w; bestScore = score }
    }
    return bestScore >= MATCH_MIN ? best : null
  }

  function miss(key) {
    const e = get(key)
    if (!e) return false
    e.misses = (e.misses || 0) + 1
    if (e.misses >= 2) e.stale = true
    save()
    return e.stale
  }

  function forget(key) { const n = data.walkthroughs.length; data.walkthroughs = data.walkthroughs.filter((w) => w.key !== key); if (data.walkthroughs.length !== n) save() }
  const list = () => data.walkthroughs.map((w) => ({ key: w.key, task: w.task, app: w.app.app, steps: w.steps.length, runs: w.runs, stale: !!w.stale }))

  return { record, find, miss, forget, list, get }
}

module.exports = { createWalkthroughs, keyFor, slug, MATCH_MIN }
