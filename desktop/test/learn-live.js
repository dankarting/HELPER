// Live check on this PC: opens the test game (learn-game.html) in its own Edge window, lets learn.js take it over twice
// (the first run learns, the second must reuse the skill), and prints the timing. It types into that window only and
// stops if another window comes to the front, or on Esc. Skills go to a temp folder, not the real one.
// Run: node desktop/test/learn-live.js [rounds]
'use strict'
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawn } = require('child_process')
const learn = require('../src/learn')
const win32 = require('../src/win32')

const rounds = Number(process.argv[2]) || 8
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

;(async () => {
  const page = 'file:///' + path.join(__dirname, 'learn-game.html').replace(/\\/g, '/')
  const edge = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find((p) => fs.existsSync(p))
  if (!edge) throw new Error('no Edge')
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'learn-edge-'))
  spawn(edge, [`--app=${page}`, `--user-data-dir=${profile}`, '--window-size=900,700', '--no-first-run', '--no-default-browser-check', '--disable-sync', '--inprivate'], { detached: true, stdio: 'ignore' }).unref()
  let w = null
  for (let i = 0; i < 40 && !w; i++) { await sleep(250); w = win32.windows().find((x) => /Picture Rush/.test(x.title)) }
  if (!w) throw new Error('the game window did not open')
  await sleep(1200)
  const skills = new learn.Skills(path.join(profile, 'skills'))
  for (const run of [1, 2]) {
    win32.focus(w.hwnd); await sleep(400)
    win32.click(w.bounds.x + w.bounds.width / 2, w.bounds.y + w.bounds.height * 0.62) // the input box
    await sleep(200)
    const fresh = win32.windows().find((x) => /Picture Rush/.test(x.title)) || w
    const t0 = Date.now()
    const res = await learn.takeOver('תחליף אותי במשחק הזה: יש תמונה וצריך להקליד מה זה הכי מהר', {
      skills, rounds, seconds: 90, win: fresh, deps: undefined,
      onLine: (l) => console.log(`  [${run}] ${l}`),
      onRound: (r) => console.log(`  [${run}] round ${r.i}: "${r.answer}" ${r.ms} ms ${r.advanced ? 'moved on' : 'no change'}`),
    })
    console.log(`run ${run}: ok=${res.ok} learned=${res.learned} reused=${res.reused} total ${Date.now() - t0} ms\n  ${res.text}`)
    if (res.recipe) console.log('  recipe:', JSON.stringify({ target: res.recipe.target, input: res.recipe.input, submit: res.recipe.submit, answer: res.recipe.answer }))
    await sleep(800)
  }
  const shot = path.join(os.tmpdir(), 'learn-live-end.png')
  console.log('skills saved:', skills.all().map((s) => s.title).join(', '), '| end screenshot hint:', shot)
  win32.close(w.hwnd)
  process.exit(0)
})().catch((e) => { console.error('learn-live:', e.message); process.exit(1) })
