// Learn as you go: HELPER takes over a task it never saw on this PC (for example a game: "a picture comes up, type
// what it is, as fast as you can"), learns how it works from the screen, plays it in a fast loop, and keeps what
// worked as a skill, so the next time it starts playing at once.
//
//   1. Learn (first time only, a few seconds): a picture of the window in front goes to a vision model with his ask.
//      It answers with a recipe: which part of the window to watch, where to type, which key sends, what to answer,
//      and what shows that an answer counted.
//   2. Play (the fast loop): only that part of the window is captured, the fast vision model reads it, HELPER types
//      the answer and sends it, and watches that the game moved on. No planner and no step-by-step agent: one model
//      call a round.
//   3. Keep: a recipe that worked (the game moved on after most answers) is saved under
//      %LOCALAPPDATA%\HelperLearn\skills\<name>\ as recipe.json and a SKILL.md (title, when, steps, as the cloud's
//      lessons and Hermes' skills are written). Next time the same window or ask finds it and skips step 1. A saved
//      recipe that stops working twice in a row is learned again from the screen, and replaced.
//
// Stops: Esc, another window coming to the front (he took over), the time or round cap, or the game not moving on.
// Never plays where money or an account is at stake (titles with bank, pay, casino, bet and the like).
// Multi-step tasks that are not a loop (settings, forms) stay with SkyNet (skynet-tool.js); rememberTask() keeps a
// line about one that worked, so the next ask can reuse it.
'use strict'
const fs = require('fs')
const path = require('path')
const os = require('os')
const crypto = require('crypto')

const ROOT = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'HelperLearn')
const NOT_HERE = /(bank|בנק|pay|paypal|תשלום|casino|קזינו|bet|הימור|poker|פוקר|crypto|wallet|ארנק|login|sign in|התחברות|סיסמ)/i

// ---- the skills on disk -------------------------------------------------------------------------------------------

const slug = (s) => String(s || '').toLowerCase().replace(/\d+/g, '').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'task'

/** The key of a window: its app and its title without numbers (scores and timers change). */
function windowKey(win) {
  return `${String(win?.app || '').toLowerCase()}|${String(win?.title || '').toLowerCase().replace(/\d+/g, '').replace(/\s+/g, ' ').trim()}`
}

class Skills {
  constructor(dir = path.join(ROOT, 'skills')) { this.dir = dir }

  all() {
    let names = []
    try { names = fs.readdirSync(this.dir) } catch { return [] }
    const out = []
    for (const n of names) {
      try { out.push(JSON.parse(fs.readFileSync(path.join(this.dir, n, 'recipe.json'), 'utf8'))) } catch {}
    }
    return out
  }

  /** The saved recipe for this window (same app and title), else the one whose words match the ask best. */
  find(win, ask = '') {
    const list = this.all()
    const key = windowKey(win)
    const byWindow = list.find((r) => r.windowKey === key)
    if (byWindow) return byWindow
    const words = new Set(String(ask).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2))
    let best = null, score = 0
    for (const r of list) {
      if (r.app && win?.app && r.app.toLowerCase() !== String(win.app).toLowerCase()) continue
      const theirs = `${r.title} ${r.when} ${r.ask}`.toLowerCase()
      const s = [...words].filter((w) => theirs.includes(w)).length
      if (s > score) { best = r; score = s }
    }
    return score >= 2 ? best : null
  }

  save(recipe) {
    const name = recipe.name || slug(recipe.title)
    const dir = path.join(this.dir, name)
    fs.mkdirSync(dir, { recursive: true })
    const r = { ...recipe, name }
    fs.writeFileSync(path.join(dir, 'recipe.json'), JSON.stringify(r, null, 2))
    const steps = [
      `לחכות שהחלון "${r.windowTitle || r.title}" יהיה מלפנים.`,
      `לצלם רק את האזור ${JSON.stringify(r.target)} (יחסית לחלון) ולשאול את המודל המהיר: ${r.answer}`,
      r.input?.click ? `ללחוץ על שדה הכתיבה ב-${JSON.stringify(r.input.click)}.` : 'השדה כבר מקבל את המקלדת.',
      `להקליד את התשובה וללחוץ ${r.submit || 'enter'}.`,
      'לבדוק שהאזור השתנה (המשחק עבר הלאה). לחזור על זה עד Esc, עד הגבול, או עד שהמשחק לא זז.',
    ]
    fs.writeFileSync(path.join(dir, 'SKILL.md'), [
      '---', `name: ${name}`, `description: ${String(r.when || r.title).replace(/\n/g, ' ')}`, 'source: helper-desktop learn.js', '---', '',
      `# ${r.title}`, '', `**מתי:** ${r.when}`, '', '**צעדים:**', ...steps.map((s, i) => `${i + 1}. ${s}`), '',
      `**ניסיון:** ${r.stats?.runs || 0} ריצות, ${r.stats?.advanced || 0} תשובות שעברו מתוך ${r.stats?.rounds || 0}.`, '',
    ].join('\n'))
    return r
  }
}

// ---- tasks that worked (not loops) --------------------------------------------------------------------------------

function rememberTask(task, result, file = path.join(ROOT, 'tasks.jsonl')) {
  const t = String(task || '').trim(), r = String(result || '').trim()
  if (!t || !r || NOT_HERE.test(t)) return false
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), task: t.slice(0, 400), result: r.slice(0, 600) }) + '\n')
  return true
}

/** Up to `limit` past tasks that share words with this one, for a hint ("last time this worked: ..."). */
function similarTasks(task, limit = 2, file = path.join(ROOT, 'tasks.jsonl')) {
  let lines = []
  try { lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) } catch { return [] }
  const words = new Set(String(task).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2))
  return lines.map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
    .map((e) => ({ e, s: [...words].filter((w) => e.task.toLowerCase().includes(w)).length }))
    .filter((x) => x.s >= 2).sort((a, b) => b.s - a.s).slice(0, limit).map((x) => x.e)
}

// ---- the real PC: capture, vision, keys ---------------------------------------------------------------------------

function pcDeps() {
  const childProcess = require('child_process')
  const koffi = require('koffi')
  const win32 = require('./win32')
  const config = require('./config')
  const GetAsyncKeyState = koffi.load('user32.dll').func('int16_t __stdcall GetAsyncKeyState(int vk)')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-learn-'))
  let ps = null, waiting = [], buf = '', n = 0

  function server() {
    if (ps) return
    ps = childProcess.spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'learn-capture.ps1')], { windowsHide: true })
    ps.stdout.on('data', (d) => {
      buf += d.toString()
      let i
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1)
        if (line === 'ready' || !line) continue
        const w = waiting.shift(); if (w) w(line)
      }
    })
    ps.on('exit', () => { ps = null; for (const w of waiting) w('err gone'); waiting = [] })
  }

  /** A JPEG of the screen rectangle {x, y, width, height}: {path, buf, hash}. */
  function capture(rect, max = 0) {
    server()
    const out = path.join(tmp, `c${n++ % 4}.jpg`)
    return new Promise((resolve, reject) => {
      waiting.push((line) => {
        if (!line.startsWith('ok')) return reject(new Error('capture: ' + line))
        const b = fs.readFileSync(out)
        resolve({ path: out, buf: b, hash: crypto.createHash('sha1').update(b).digest('hex') })
      })
      ps.stdin.write(JSON.stringify({ x: Math.round(rect.x), y: Math.round(rect.y), w: Math.max(8, Math.round(rect.width)), h: Math.max(8, Math.round(rect.height)), out, max }) + '\n')
    })
  }

  // The fast calls of the loop go straight to Gemini when GEMINI_API_KEY is set: measured on this PC, about 0.6-0.9 s
  // a round with gemini-3.5-flash-lite against 1.6-2.5 s through OpenRouter. Any error falls back to OpenRouter.
  const geminiKey = config.get('GEMINI_API_KEY')
  const fastModel = config.get('LEARN_FAST_MODEL', 'gemini-3.5-flash-lite')
  let geminiOff = false
  async function geminiFast(prompt, images, maxTokens) {
    const body = {
      contents: [{ parts: [{ text: prompt }, ...images.map((b) => ({ inline_data: { mime_type: 'image/jpeg', data: b.toString('base64') } }))] }],
      generationConfig: { maxOutputTokens: maxTokens, temperature: 0, thinkingConfig: { thinkingLevel: 'minimal' } },
    }
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${fastModel}:generateContent`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': geminiKey }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) throw new Error(`gemini ${res.status}`)
    const j = await res.json()
    return String(j.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '').trim()
  }

  /** One vision call: prompt and JPEG buffers → text. Fast calls: Gemini direct, else the OpenRouter-style API in .env. */
  async function vision(prompt, images, { fast = true, maxTokens = 60, json = false } = {}) {
    if (fast && geminiKey && !geminiOff) {
      try { return await geminiFast(prompt, images, maxTokens) } catch (e) { if (/gemini 4\d\d/.test(e.message)) geminiOff = true }
    }
    const model = config.get('LEARN_MODEL') || config.llmStrongModel || config.llmModel
    const body = {
      model, temperature: 0, max_tokens: maxTokens,
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt }, ...images.map((b) => ({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b.toString('base64')}` } }))] }],
    }
    if (json) body.response_format = { type: 'json_object' }
    if (fast) body.reasoning = { effort: 'minimal', exclude: true }
    const res = await fetch(config.llmBaseUrl.replace(/\/$/, '') + '/chat/completions', {
      method: 'POST', headers: { authorization: `Bearer ${config.llmApiKey}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    if (!res.ok) throw new Error(`vision ${res.status}`)
    const j = await res.json()
    return String(j.choices?.[0]?.message?.content || '').trim()
  }

  return {
    capture, vision,
    foreground: () => win32.foreground(),
    isForeground: (hwnd) => win32.isForeground(hwnd),
    focus: (hwnd) => win32.focus(hwnd),
    click: (x, y) => win32.click(x, y),
    type: (t) => win32.typeSteady(t, 3),
    key: (k) => win32.combo(k),
    escPressed: () => (GetAsyncKeyState(0x1B) & 0x8001) !== 0,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: () => Date.now(),
    close: () => { try { ps?.stdin.end() } catch {}; try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {} },
  }
}

// ---- learn: a recipe from one look --------------------------------------------------------------------------------

const LEARN_PROMPT = (ask, w, h, hint) => `You are about to take over a task on a computer for the user. His ask: "${ask}".
The picture is the window in front (${w}x${h} px). Most likely it is a game where something shows up again and again and the
player has to answer by typing (for example: name the picture, solve the sum, type the word shown).${hint ? `\nLast try failed: ${hint}` : ''}
Answer with JSON only:
{"loop": true|false (false if this is not a repeat-and-answer task),
 "title": short Hebrew name of the task,
 "when": one Hebrew line: when to use this skill,
 "target": {"x","y","w","h"} the part of the picture that changes each round and holds what to answer (pixels in this picture, include the whole item),
 "input": {"x","y"} the middle of the box to type in, or null if typing already goes there,
 "submit": "enter" | "tab" | "space" | "none",
 "answer": an English instruction for a fast model that sees only the target part: what exactly to reply (language, case, one word or a number). It must say to reply with only the text to type,
 "why": one short line on what you saw}`

function parseJson(text) {
  const m = String(text).match(/\{[\s\S]*\}/)
  if (!m) throw new Error('no JSON in the answer')
  return JSON.parse(m[0])
}

function clampRect(r, w, h, pad = 0.12) {
  const px = r.w * pad, py = r.h * pad
  const x = Math.max(0, r.x - px), y = Math.max(0, r.y - py)
  return { x: Math.round(x), y: Math.round(y), w: Math.round(Math.min(w, r.x + r.w + px) - x), h: Math.round(Math.min(h, r.y + r.h + py) - y) }
}

/** Looks at the window in front and makes a recipe for the ask (coordinates relative to the window). */
async function learnRecipe(deps, win, ask, hint = '') {
  const MAX = 1280
  const shot = await deps.capture(win.bounds, MAX)
  const scale = win.bounds.width > MAX ? win.bounds.width / MAX : 1
  const w = Math.round(win.bounds.width / scale), h = Math.round(win.bounds.height / scale)
  let r
  for (let tryNo = 0; !r; tryNo++) {
    // A cut or broken JSON answer: ask once more before giving up.
    try { r = parseJson(await deps.vision(LEARN_PROMPT(ask, w, h, hint), [shot.buf], { fast: false, maxTokens: 900, json: true })) } catch (e) { if (tryNo) throw e }
  }
  if (!r.loop) return { loop: false, why: r.why || '' }
  if (!r.target || !(r.target.w > 4) || !(r.target.h > 4)) throw new Error('the model did not mark what to watch')
  const t = clampRect(r.target, w, h)
  const S = (v) => Math.round(v * scale)
  return {
    loop: true,
    title: r.title || 'משחק', when: r.when || ask, ask,
    app: win.app || '', windowTitle: win.title || '', windowKey: windowKey(win),
    size: { width: win.bounds.width, height: win.bounds.height },
    target: { x: S(t.x), y: S(t.y), w: S(t.w), h: S(t.h) },
    input: r.input && Number.isFinite(r.input.x) ? { click: { x: S(r.input.x), y: S(r.input.y) } } : null,
    submit: ['enter', 'tab', 'space', 'none'].includes(r.submit) ? r.submit : 'enter',
    answer: String(r.answer || 'Reply with only the text to type.').slice(0, 400),
    why: r.why || '',
    stats: { runs: 0, rounds: 0, advanced: 0, fails: 0 },
  }
}

// ---- play: the fast loop ------------------------------------------------------------------------------------------

/**
 * Plays a recipe on the window: up to `rounds` answers or `seconds`. Returns {rounds, advanced, ms, stopped, answers}.
 * onRound({i, answer, ms, advanced}) is called after each round (for the bubble and the log).
 */
async function play(deps, win, recipe, { rounds = 30, seconds = 120, onRound = () => {} } = {}) {
  const b = win.bounds
  // The window may have moved or been resized since the recipe was made: keep the same place relative to its size.
  const sx = recipe.size?.width ? b.width / recipe.size.width : 1
  const sy = recipe.size?.height ? b.height / recipe.size.height : 1
  const rect = { x: b.x + recipe.target.x * sx, y: b.y + recipe.target.y * sy, width: recipe.target.w * sx, height: recipe.target.h * sy }
  const prompt = `${recipe.answer}\nIf there is nothing to answer right now, reply NONE. Reply with only the text to type.`
  const start = deps.now()
  const out = { rounds: 0, advanced: 0, ms: [], stopped: '', answers: [] }
  let lastHash = null, stuck = 0, nones = 0
  while (out.rounds < rounds) {
    if (deps.escPressed()) { out.stopped = 'esc'; break }
    if (deps.now() - start > seconds * 1000) { out.stopped = 'time'; break }
    if (!deps.isForeground(win.hwnd)) { out.stopped = 'window'; break }
    const t0 = deps.now()
    const shot = await deps.capture(rect, 400)
    if (shot.hash === lastHash) {
      // The same picture as the one already answered: the game did not take it (or is slow). Wait a little.
      if (++stuck >= 8) { out.stopped = 'stuck'; break }
      await deps.sleep(120)
      continue
    }
    let answer = ''
    try { answer = (await deps.vision(prompt, [shot.buf], { fast: true, maxTokens: 40 })).split('\n')[0].replace(/^["'`]+|["'`.]+$/g, '').trim() } catch (e) { out.stopped = 'model'; break }
    if (!answer || /^none$/i.test(answer)) {
      if (++nones >= 6) { out.stopped = 'nothing'; break }
      await deps.sleep(200); continue
    }
    nones = 0
    if (!deps.isForeground(win.hwnd)) { out.stopped = 'window'; break }
    if (recipe.input?.click) deps.click(b.x + recipe.input.click.x * sx, b.y + recipe.input.click.y * sy)
    await deps.type(answer)
    if (recipe.submit && recipe.submit !== 'none') deps.key(recipe.submit)
    out.rounds++
    out.answers.push(answer)
    // Did the game move on? The watched part changes within a moment.
    let advanced = false
    for (let k = 0; k < 6 && !advanced; k++) {
      await deps.sleep(k ? 80 : 40)
      const after = await deps.capture(rect, 400)
      if (after.hash !== shot.hash) advanced = true
    }
    if (advanced) { out.advanced++; stuck = 0 }
    lastHash = advanced ? null : shot.hash
    const ms = deps.now() - t0
    out.ms.push(ms)
    onRound({ i: out.rounds, answer, ms, advanced })
  }
  if (!out.stopped) out.stopped = 'rounds'
  return out
}

// ---- the whole thing ----------------------------------------------------------------------------------------------

const worked = (res) => res.rounds >= 1 && res.advanced / res.rounds >= 0.5

/**
 * Takes over the window in front for `ask`: finds a saved skill or learns one, plays, keeps what worked.
 * → {ok, text (Hebrew, for the bubble and the voice), learned, reused, result}
 */
async function takeOver(ask, { deps = pcDeps(), skills = new Skills(), rounds, seconds, onRound, onLine = () => {}, win: given } = {}) {
  const win = given || deps.foreground()
  try {
    if (!win || !win.bounds) return { ok: false, text: 'לא מצאתי חלון מלפנים.' }
    if (NOT_HERE.test(`${win.title} ${ask}`)) return { ok: false, text: 'בזה אני לא משחק במקומך: יש שם כסף או חשבון.' }
    let recipe = skills.find(win, ask)
    let learned = false
    const reused = Boolean(recipe)
    if (recipe) onLine(`אני מכיר את זה ("${recipe.title}"), מתחיל לשחק.`)
    else {
      onLine('לא ראיתי את זה עדיין. מסתכל על המסך ולומד איך זה עובד...')
      recipe = await learnRecipe(deps, win, ask)
      if (!recipe.loop) return { ok: false, text: `זה לא נראה כמו משחק של לראות ולענות${recipe.why ? ` (${recipe.why})` : ''}. משימה כזאת אני מעביר ל-SkyNet.` }
      learned = true
      onLine(`הבנתי: ${recipe.why || recipe.title}. מתחיל.`)
    }
    let res = await play(deps, win, recipe, { rounds, seconds, onRound })
    // A saved recipe that does not work here any more: look again, once, and try with the new one.
    if (!worked(res) && reused && res.stopped !== 'esc' && res.stopped !== 'window') {
      recipe.stats.fails = (recipe.stats.fails || 0) + 1
      if (recipe.stats.fails >= 2 || res.rounds === 0) {
        onLine('מה ששמרתי לא עובד פה. לומד מחדש...')
        const fresh = await learnRecipe(deps, win, ask, `answers were typed but the watched part did not change (${res.stopped})`)
        if (fresh.loop) { fresh.name = recipe.name; recipe = fresh; learned = true; res = await play(deps, win, recipe, { rounds, seconds, onRound }) }
      } else skills.save(recipe)
    }
    const ok = worked(res)
    if (ok) {
      recipe.stats = { runs: (recipe.stats?.runs || 0) + 1, rounds: (recipe.stats?.rounds || 0) + res.rounds, advanced: (recipe.stats?.advanced || 0) + res.advanced, fails: 0 }
      recipe.windowKey = windowKey(win)
      recipe.updated = new Date().toISOString()
      skills.save(recipe)
    }
    const avg = res.ms.length ? Math.round(res.ms.reduce((a, b) => a + b, 0) / res.ms.length) : 0
    const why = { esc: 'עצרת ב-Esc', window: 'עברת לחלון אחר', time: 'נגמר הזמן', rounds: 'הגעתי לגבול הסיבובים', stuck: 'המשחק הפסיק לזוז', nothing: 'לא היה מה לענות', model: 'המודל לא ענה' }[res.stopped] || res.stopped
    const text = res.rounds
      ? `עניתי ${res.rounds} פעמים, ${res.advanced} עברו, בערך ${(avg / 1000).toFixed(1)} שניות לסיבוב. ${why}.${ok ? (learned ? ' שמרתי את זה, בפעם הבאה אני מתחיל מיד.' : '') : ' זה לא עבד מספיק טוב, לא שמרתי.'}`
      : `לא הצלחתי לענות אפילו פעם אחת (${why}).`
    return { ok, text, learned, reused, recipe, result: res }
  } finally {
    if (!given && deps.close) deps.close()
  }
}

// ---- wiring: a hands action and the tools for the brains ----------------------------------------------------------

const ASK = /(תשחק|לשחק במקומי|תחליף אותי|במקומי ב|play (this|it|for me)|take over)/i
/** Does this ask mean "take over what is in front of me"? */
const routeOf = (t) => (ASK.test(String(t || '')) ? { text: String(t).trim() } : null)

const DESCRIPTION = 'Takes over the game or repeat-and-answer task in the window in front, for the user ("play for me", ' +
  '"replace me in the game"): looks at the screen, learns how it works the first time (or uses the skill it saved), then ' +
  'answers round after round fast (sees, types, sends) until Esc, another window, or the cap. It keeps what worked as ' +
  'a skill. Answers in Hebrew with how it went. Not for money, betting or accounts.'
const TOOL = { type: 'function', function: { name: 'take_over', description: DESCRIPTION, parameters: { type: 'object', properties: { task: { type: 'string', description: 'His ask, in full.' }, seconds: { type: 'number', description: 'How long, default 120.' } }, required: ['task'] } } }
const GEMINI_TOOL = { name: 'take_over', description: DESCRIPTION, parameters: { type: 'OBJECT', properties: { request: { type: 'STRING', description: 'His ask, in full.' } }, required: ['request'] } }
const doc = (h) => `${h} takeover '{"task":"תשחק במקומי במשחק הזה"}' – משתלט על משחק או משימה חוזרת בחלון שמלפנים: לומד מהמסך בפעם הראשונה ושומר כמיומנות, אחר כך עונה סיבוב אחרי סיבוב מהר. Esc עוצר`

/** Registers the hands action `takeover` ({task, seconds, rounds}). onLine(text) shows a line in the bubble. */
function install(hands, { onLine = () => {}, onRound = () => {} } = {}) {
  hands.actions.takeover = async (args = {}) => {
    const task = String(args.task || args.request || args.text || '').trim() || 'תשחק במקומי'
    const res = await takeOver(task, { seconds: Number(args.seconds) || 120, rounds: Number(args.rounds) || 60, onLine, onRound })
    if (!res.ok && !res.result) throw new Error(res.text)
    return res.text
  }
}

module.exports = { takeOver, learnRecipe, play, Skills, windowKey, rememberTask, similarTasks, routeOf, install, TOOL, GEMINI_TOOL, doc, pcDeps, ROOT, NOT_HERE }
