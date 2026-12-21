// Offline check of desktop/src/learn.js: a fake game and a fake vision model, a temp skills folder. No screen, no
// network, no keys pressed. Run: node desktop/test/learn-check.js
'use strict'
const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const learn = require('../src/learn')

let pass = 0, fail = 0
const ok = (c, m) => { if (c) { pass++ } else { fail++; console.log('FAIL', m) } }

/** A fake game: shows a word picture; the right answer + Enter moves on. `broken` = it never moves on. */
function fakeGame({ broken = false, words = ['apple', 'dog', 'car', 'tree', 'cat', 'fish', 'moon', 'key'] } = {}) {
  let i = 0, typed = '', clock = 0, learnCalls = 0, fastCalls = 0, esc = false
  const win = { hwnd: 7, app: 'msedge', title: 'Picture Rush - Score 0', bounds: { x: 100, y: 50, width: 1000, height: 700 } }
  const pic = (s) => { const b = Buffer.from(s); return { buf: b, path: '', hash: crypto.createHash('sha1').update(b).digest('hex') } }
  const deps = {
    foreground: () => win,
    isForeground: () => true,
    focus: () => true,
    capture: async (rect) => (rect.width >= 1000 ? pic('whole window') : pic('item:' + words[i % words.length])),
    vision: async (prompt, [img], o) => {
      if (!o.fast) {
        learnCalls++
        return JSON.stringify({ loop: true, title: 'משחק תמונות', when: 'משחק שמראה תמונה וצריך להקליד מה היא', target: { x: 380, y: 100, w: 260, h: 220 }, input: { x: 500, y: 420 }, submit: 'enter', answer: 'Name the object in one English word. Reply with only the text to type.', why: 'תמונה במרכז ושדה כתיבה מתחת' })
      }
      fastCalls++
      clock += 400
      return img.toString().replace('item:', '')
    },
    click: () => {},
    type: async (t) => { typed = t },
    key: (k) => { if (k === 'enter' && !broken && typed === words[i % words.length]) i++ },
    escPressed: () => esc,
    sleep: async (ms) => { clock += ms },
    now: () => clock,
  }
  return { deps, win, get learnCalls() { return learnCalls }, get fastCalls() { return fastCalls }, get moved() { return i }, stopNow() { esc = true } }
}

;(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'learn-check-'))
  const skills = new learn.Skills(path.join(dir, 'skills'))

  // 1. First time: learns from the screen, plays, saves.
  const g1 = fakeGame()
  const r1 = await learn.takeOver('תחליף אותי במשחק הזה', { deps: g1.deps, skills, rounds: 6 })
  ok(r1.ok, 'first run works: ' + r1.text)
  ok(r1.learned && !r1.reused, 'first run learned')
  ok(g1.learnCalls === 1, 'one learn call')
  ok(r1.result.rounds === 6 && r1.result.advanced === 6, 'six rounds, all moved on')
  const saved = skills.all()
  ok(saved.length === 1 && saved[0].stats.runs === 1, 'one skill saved')
  const skillDir = path.join(dir, 'skills', saved[0].name)
  ok(fs.existsSync(path.join(skillDir, 'SKILL.md')) && /^---\nname: /.test(fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8')), 'SKILL.md written Hermes-style')
  ok(/שמרתי/.test(r1.text), 'says it saved')

  // 2. Second time, the title has another score: reuses the skill, no learn call.
  const g2 = fakeGame()
  g2.win.title = 'Picture Rush - Score 14'
  const r2 = await learn.takeOver('תשחק במקומי', { deps: g2.deps, skills, rounds: 4 })
  ok(r2.ok && r2.reused && !r2.learned, 'second run reuses')
  ok(g2.learnCalls === 0, 'no learn call the second time')
  ok(skills.all()[0].stats.runs === 2, 'stats grow')

  // 3. The window moved and got bigger: the watched part scales with it.
  const g3 = fakeGame()
  g3.win.bounds = { x: 0, y: 0, width: 2000, height: 1400 }
  let rect = null
  const cap = g3.deps.capture
  g3.deps.capture = async (r) => { if (r.width < 2000) rect = r; return cap({ width: 10 }) }
  await learn.takeOver('תשחק במקומי', { deps: g3.deps, skills, rounds: 1 })
  ok(rect && rect.x > 380 * 2 - 80 && rect.width > 260 * 2, 'target scales with the window')

  // 4. A game that never moves on: not saved as a new skill.
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'learn-check-'))
  const skills2 = new learn.Skills(path.join(dir2, 'skills'))
  const g4 = fakeGame({ broken: true })
  const r4 = await learn.takeOver('תשחק במקומי', { deps: g4.deps, skills: skills2, rounds: 5 })
  ok(!r4.ok && skills2.all().length === 0, 'a run that did not work is not saved: ' + r4.text)
  ok(r4.result.stopped === 'stuck', 'stops when the game does not move: ' + r4.result.stopped)

  // 5. A saved skill that stopped working twice: learned again.
  const g5 = fakeGame({ broken: true })
  await learn.takeOver('תשחק במקומי', { deps: g5.deps, skills, rounds: 3 })
  const g6 = fakeGame({ broken: true })
  await learn.takeOver('תשחק במקומי', { deps: g6.deps, skills, rounds: 3 })
  ok(g5.learnCalls === 0 && g6.learnCalls === 1, 'relearns after the second failure: ' + g5.learnCalls + ' ' + g6.learnCalls)

  // 6. Esc stops at once; another window stops too.
  const g7 = fakeGame(); g7.stopNow()
  const r7 = await learn.takeOver('תשחק במקומי', { deps: g7.deps, skills, rounds: 5 })
  ok(r7.result.stopped === 'esc' && r7.result.rounds === 0, 'Esc stops')
  const g8 = fakeGame(); g8.deps.isForeground = () => false
  const r8 = await learn.takeOver('תשחק במקומי', { deps: g8.deps, skills, rounds: 5 })
  ok(r8.result.stopped === 'window', 'another window stops')

  // 7. Money and accounts: refuses.
  const g9 = fakeGame(); g9.win.title = 'Online Casino - Poker'
  const r9 = await learn.takeOver('תשחק במקומי', { deps: g9.deps, skills, rounds: 5 })
  ok(!r9.ok && g9.fastCalls === 0, 'no playing where money is')

  // 8. Routing and tasks memory.
  ok(learn.routeOf('תחליף אותי במשחק') && learn.routeOf('תשחק במקומי') && !learn.routeOf('מה השעה'), 'routeOf')
  const tf = path.join(dir, 'tasks.jsonl')
  learn.rememberTask('תיכנס להגדרות של כרום ותכבה התראות', 'כיביתי התראות בהגדרות > פרטיות', tf)
  ok(learn.similarTasks('תכבה התראות בכרום בהגדרות', 2, tf).length === 1, 'similar task found')
  ok(!learn.rememberTask('תיכנס לבנק ותעביר', 'x', tf), 'no money tasks kept')

  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(dir2, { recursive: true, force: true })
  console.log(`learn-check: ${pass} passed, ${fail} failed`)
  process.exit(fail ? 1 : 0)
})().catch((e) => { console.error(e); process.exit(1) })
