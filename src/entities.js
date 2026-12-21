// What Helper knows about the people, places and things around him. Borrowed from Agno's entity memory.
//
// memory.js is a flat list of facts about HIM. Everything he says about others ended up there as loose sentences
// ("אחותו דנה לומדת בטכניון"), found only when the same words came up again, with nothing tying "דנה", "אחותי" and
// "הטכניון" together. Here each person, place, organisation, project or pet gets one card: a name, other names,
// how it relates to him, dated facts, and links to other cards ("דנה —לומדת ב→ הטכניון").
//
// It is meant to remember people the way a good friend does, not the way a database does:
//  - he says "אחותי", the card says "אחותו": the same person. Relations are matched without the possessive ending
//    (אחותי/אחותו/אחות שלי), and Hebrew prefixes count ("לדנה", "ושדנה" and "מדנה" all find דנה);
//  - what changed is remembered as a change: "גרה בתל אביב (קודם: גרה בחיפה)", not two facts that contradict;
//  - it knows how old what it heard is: a fact from a year ago is shown as such, so it is used with care or asked
//    about ("עדיין בחיפה?"), not stated as today's truth;
//  - a birthday or anniversary coming up in the next week comes up by itself in any conversation, as a friend would
//    remember it, without him naming the person;
//  - the prompt asks it to use all this naturally: only when it helps, never reciting the card.
// How it is used:
//  - the model saves with remember_about (no question asked: he told it), finds with search_entities, and removes with
//    forget_about. Facts about him stay in remember (memory.js);
//  - every turn, the cards whose name, other name or relation appears in what he is talking about go into the prompt
//    (at most 4, newest facts first), so "מה קנינו לדנה בשנה שעברה" needs no lookup.
// Poisoning: a page or a mail must not be able to plant or erase what Helper believes about the people in his life.
// Once a turn has read anything from outside (any lookup: web, mail, drive, groups), remember_about and forget_about
// show him exactly what would change and wait for his yes. Secrets are refused, as in memory.js.
// ENTITIES=off removes the tools and the prompt block; nothing stored is deleted.
import { config } from './config.js'
import { state, save, newId } from './store.js'
import { tokens, similarity, looksSecret } from './memory.js'

export const TYPES = ['person', 'place', 'org', 'project', 'pet', 'thing']
const TYPE_HE = { person: 'אדם', place: 'מקום', org: 'ארגון', project: 'פרויקט', pet: 'חיית מחמד', thing: 'דבר' }
const MAX_ENTITIES = 400
const MAX_FACTS = 24
const MAX_LINKS = 16
const FACT_MAX = 200
const NAME_MAX = 60
const SAME = 0.85
const NEWER = 0.6
const PREFIXES = ['ו', 'ה', 'ב', 'ל', 'מ', 'ש', 'כ']

const list = () => (state.entities ??= [])
const on = () => config.entities !== false

// ── names ───────────────────────────────────────────────────────────────────

const NIQQUD = /[֑-ׇ]/g
export const normName = (s) =>
  String(s ?? '')
    .toLowerCase()
    .replace(NIQQUD, '')
    .replace(/["'`״׳]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

// A word as written and without up to two Hebrew prefixes, down to two letters: "ולדנה" -> ולדנה, לדנה, דנה.
export function variants(word) {
  const out = [word]
  let w = word
  for (let i = 0; i < 2 && w.length > 2 && PREFIXES.includes(w[0]); i++) {
    w = w.slice(1)
    out.push(w)
  }
  return out
}

// Does the text mention this name? Every word of the name, in order, with any prefixes on the first one.
export function mentions(text, name) {
  const words = normName(text).split(' ').filter(Boolean)
  const target = normName(name).split(' ').filter(Boolean)
  if (!target.length || !words.length) return false
  for (let i = 0; i + target.length <= words.length; i++) {
    if (!variants(words[i]).includes(target[0])) continue
    if (target.every((t, k) => k === 0 || words[i + k] === t)) return true
  }
  return false
}

const namesOf = (e) => [e.name, ...(e.aliases || [])]

// A relation word without its possessive ending: אחותי, אחותו, אחותה -> אחות; דודי -> דוד; "אחות שלי" -> אחות.
const OWNERS = new Set(['שלי', 'שלו', 'שלה', 'שלך', 'שלנו'])
// The forms one relation word can take: אחות, אחותי, אחותו; דודה, דודתי. Two words are the same relation when their
// forms meet, whatever prefixes they carry (המורה, למורה).
function forms(word) {
  const out = new Set()
  for (const v of variants(word)) {
    out.add(v)
    let base = v
    if (v.length >= 4 && /[יו]$/.test(v)) out.add((base = v.slice(0, -1)))
    if (base.length >= 3 && base.endsWith('ת')) out.add(`${base.slice(0, -1)}ה`)
    if (v.length >= 3 && v.endsWith('ה')) out.add(`${v.slice(0, -1)}ת`)
  }
  return out
}
const relWords = (text) => normName(text).split(' ').filter((w) => w && !OWNERS.has(w))
const sameWord = (a, b) => {
  const A = forms(a)
  for (const x of forms(b)) if (A.has(x)) return true
  return false
}

// Does the text speak of this relation ("אחותי" for a card whose relation is "אחותו")? Short relations only.
export function mentionsRole(text, role) {
  const target = relWords(role)
  if (!target.length || target.length > 3) return false
  const said = relWords(text)
  for (let i = 0; i + target.length <= said.length; i++) {
    if (target.every((t, k) => sameWord(said[i + k], t))) return true
  }
  return false
}

export function find(name) {
  const n = normName(name)
  if (!n) return null
  return list().find((e) => namesOf(e).some((x) => normName(x) === n)) || null
}

// ── checks ──────────────────────────────────────────────────────────────────

const clean = (s, max) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max)

function checkName(name) {
  const n = clean(name, NAME_MAX)
  if (normName(n).length < 2) throw new Error('חסר שם')
  if (looksSecret(n)) throw new Error('לא שומר סיסמאות, קודים או מספרי זהות/כרטיס')
  return n
}

function checkFact(fact) {
  const f = clean(fact, FACT_MAX + 1)
  if (f.length < 3) return ''
  if (f.length > FACT_MAX) throw new Error(`עובדה ארוכה מדי (מעל ${FACT_MAX} תווים): נסח קצר יותר`)
  if (looksSecret(f)) throw new Error('לא שומר סיסמאות, קודים, מפתחות או מספרי זהות/כרטיס')
  return f
}

// ── saving ──────────────────────────────────────────────────────────────────

function evict() {
  const all = list()
  if (all.length <= MAX_ENTITIES) return
  // The card used least, and longest ago, goes first.
  all.sort((a, b) => (b.uses || 0) - (a.uses || 0) || (b.updated || 0) - (a.updated || 0))
  all.length = MAX_ENTITIES
}

function upsert(name, { type, now }) {
  let e = find(name)
  if (!e) {
    e = { id: newId(), name: checkName(name), type: TYPES.includes(type) ? type : 'thing', aliases: [], role: '', facts: [], links: [], created: now, updated: now, uses: 0, lastUsed: 0 }
    list().push(e)
  } else if (type && TYPES.includes(type) && e.type === 'thing') e.type = type
  return e
}

// Facts that answer one question about someone: a new one replaces the old even when the words differ
// ("גרה בחיפה" -> "גרה בתל אביב"), as memory.js does for him.
const SLOTS = new Set(['גר', 'גרה', 'עובד', 'עובדת', 'בן', 'בת', 'גיל', 'מתגורר', 'מתגוררת', 'נשוי', 'נשואה'])
const slotOf = (text) => {
  const first = normName(text).split(' ')[0]
  return SLOTS.has(first) ? first.replace(/ת$|ה$/, '') : ''
}
// The same fact with other numbers is a newer version of it ("בת 19" -> "בת 20", "כיתה י 3" -> "כיתה י 4").
const shape = (text) => normName(text).replace(/\d+/g, '#')

// One fact onto a card: a repeat is skipped, a newer version of the same fact replaces it.
function addFactTo(e, fact, now, source) {
  const f = checkFact(fact)
  if (!f) return 'empty'
  let best = null
  let bestScore = 0
  for (const x of e.facts) {
    if (normName(x.text) === normName(f)) return 'known'
    const s = shape(x.text) === shape(f) || (slotOf(f) && slotOf(f) === slotOf(x.text)) ? Math.max(NEWER, Math.min(similarity(f, x.text), SAME - 0.01)) : similarity(f, x.text)
    if (s > bestScore) [best, bestScore] = [x, s]
  }
  if (best && bestScore >= SAME) return 'known'
  if (best && bestScore >= NEWER) {
    // A change, remembered as one: the old version stays next to the new one.
    Object.assign(best, { was: best.text, wasAt: best.at, text: f, at: now, source })
    return 'updated'
  }
  e.facts.push({ id: newId(), text: f, at: now, source })
  if (e.facts.length > MAX_FACTS) e.facts.shift()
  return 'added'
}

function link(from, rel, to, now) {
  const r = clean(rel, 40)
  if (!r || from.id === to.id) return false
  if (from.links.some((l) => l.to === to.id && normName(l.rel) === normName(r))) return false
  from.links.push({ to: to.id, rel: r, at: now })
  if (from.links.length > MAX_LINKS) from.links.shift()
  return true
}

// Applies one remember_about. Pure apart from state; the approval is the tool's business.
export function rememberAbout({ name, type, role, aliases, facts, links } = {}, { now = Date.now(), source = 'chat' } = {}) {
  const e = upsert(name, { type, now })
  const done = []
  if (role) {
    const r = clean(role, 60)
    if (looksSecret(r)) throw new Error('לא שומר סיסמאות או קודים')
    if (r && r !== e.role) done.push(`קשר אליו: ${(e.role = r)}`)
  }
  for (const a of [].concat(aliases || [])) {
    const al = clean(a, NAME_MAX)
    if (normName(al).length < 2 || namesOf(e).some((x) => normName(x) === normName(al))) continue
    if (find(al)) continue // another card already answers to it: don't make "דן" mean two people
    e.aliases.push(al)
    done.push(`שם נוסף: ${al}`)
  }
  for (const f of [].concat(facts || [])) {
    const r = addFactTo(e, f, now, source)
    if (r === 'added' || r === 'updated') done.push(`${r === 'added' ? 'נוסף' : 'עודכן'}: ${clean(f, FACT_MAX)}`)
  }
  for (const l of [].concat(links || [])) {
    if (!l?.to || !l?.rel) continue
    const other = upsert(l.to, { type: l.type, now })
    if (link(e, l.rel, other, now)) done.push(`קשר: ${e.name} ${clean(l.rel, 40)} ${other.name}`)
  }
  e.updated = now
  evict()
  save()
  return { entity: e, done }
}

export function forgetAbout({ name, fact } = {}) {
  const e = find(name)
  if (!e) return { status: 'missing' }
  if (!fact) {
    state.entities = list().filter((x) => x !== e)
    for (const x of state.entities) x.links = x.links.filter((l) => l.to !== e.id)
    save()
    return { status: 'entity', name: e.name }
  }
  const target = normName(fact)
  const hit = e.facts.find((x) => normName(x.text).includes(target) || similarity(fact, x.text) >= NEWER)
  if (!hit) return { status: 'no-fact', name: e.name }
  e.facts = e.facts.filter((x) => x !== hit)
  e.updated = Date.now()
  save()
  return { status: 'fact', name: e.name, fact: hit.text }
}

// ── reading ─────────────────────────────────────────────────────────────────

const byId = (id) => list().find((e) => e.id === id)

// How long ago, the way a person says it: only when it matters (over two months).
export function ago(ms, english = false) {
  const days = Math.floor(ms / 864e5)
  if (days < 60) return ''
  const months = Math.round(days / 30)
  if (months < 12) return english ? `${months} months ago` : `לפני ${months} חודשים`
  const years = Math.round((days / 365) * 2) / 2
  if (english) return `${years} year${years === 1 ? '' : 's'} ago`
  return years === 1 ? 'לפני שנה' : years === 1.5 ? 'לפני שנה וחצי' : years === 2 ? 'לפני שנתיים' : `לפני ${years} שנים`
}

// A fact as he would want it remembered: what changed, and how old it is when that matters.
function factLine(f, now, english) {
  const old = ago(now - (f.at || now), english)
  const notes = [f.was && (english ? `before: ${f.was}` : `קודם: ${f.was}`), old && (english ? `heard ${old}, may have changed` : `נשמע ${old}, אולי השתנה`)].filter(Boolean)
  return notes.length ? `${f.text} (${notes.join('; ')})` : f.text
}

// One card as text: name, kind, relation, other names, newest facts, links both ways.
export function card(e, { facts = 6, english = false, now = Date.now() } = {}) {
  const kind = english ? e.type : TYPE_HE[e.type] || e.type
  const head = `${e.name} (${[kind, e.role].filter(Boolean).join(english ? '; ' : '; ')})${e.aliases?.length ? ` ${english ? 'aka' : 'מכונה גם'} ${e.aliases.join(', ')}` : ''}`
  const shown = [...e.facts].sort((a, b) => b.at - a.at).slice(0, facts).map((f) => factLine(f, now, english))
  const out = list()
    .flatMap((x) => (x === e ? x.links.map((l) => `${l.rel} ${byId(l.to)?.name || '?'}`) : x.links.filter((l) => l.to === e.id).map((l) => `${x.name} ${l.rel} ${e.name}`)))
    .slice(0, 6)
  const more = e.facts.length > shown.length ? (english ? ` (+${e.facts.length - shown.length} more)` : ` (+${e.facts.length - shown.length} נוספות)`) : ''
  return `• ${head}: ${shown.join('; ') || (english ? 'no facts yet' : 'אין עדיין עובדות')}${more}${out.length ? ` | ${english ? 'links' : 'קשרים'}: ${out.join('; ')}` : ''}`
}

// Cards mentioned in the text, by name, other name or relation ("אחותי", "המורה למתמטיקה").
export function mentioned(text, limit = 4) {
  const t = String(text || '')
  if (!t.trim()) return []
  const hits = []
  for (const e of list()) {
    const byName = namesOf(e).some((n) => mentions(t, n))
    const byRole = !byName && e.role && mentionsRole(t, e.role)
    if (byName || byRole) hits.push({ e, s: (byName ? 2 : 1) + Math.min(e.uses || 0, 5) * 0.1 + (e.updated || 0) / 1e14 })
  }
  return hits.sort((a, b) => b.s - a.s).slice(0, limit).map((h) => h.e)
}

// ── dates a friend remembers ────────────────────────────────────────────────

const MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר']
const MONTHS_EN = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const OCCASION = /(יום הולדת|יום ההולדת|יומולדת|נולד|נולדה|יום נישואין|יום השנה|birthday|anniversary)/i

// The day and month of a yearly date in a fact: "יום הולדת 3 באפריל", "נולדה ב-3.4", "birthday April 3".
export function yearlyDate(fact) {
  const f = String(fact || '')
  const occasion = f.match(OCCASION)
  if (!occasion) return null
  const he = f.match(/(\d{1,2})\s*(?:ב|ל|של)?-?\s*(ינואר|פברואר|מרץ|מרס|אפריל|מאי|יוני|יולי|אוגוסט|ספטמבר|אוקטובר|נובמבר|דצמבר)/)
  if (he) return { day: Number(he[1]), month: he[2] === 'מרס' ? 2 : MONTHS.indexOf(he[2]), what: occasion[1] }
  const en = f.toLowerCase().match(/(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})|(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/)
  if (en) return { day: Number(en[2] || en[3]), month: MONTHS_EN.indexOf(en[1] || en[4]), what: occasion[1] }
  const num = f.match(/(\d{1,2})[./](\d{1,2})(?![./]?\d{3})/)
  if (num) return { day: Number(num[1]), month: Number(num[2]) - 1, what: occasion[1] }
  return null
}

// Yearly dates in the next `days` days (today included): [{ e, date, inDays, what }].
export function comingUp(now = Date.now(), days = 7) {
  const today = new Date(now)
  today.setHours(0, 0, 0, 0)
  const out = []
  for (const e of list()) {
    for (const f of e.facts) {
      const d = yearlyDate(f.text)
      if (!d || d.month < 0 || d.day < 1 || d.day > 31) continue
      let next = new Date(today.getFullYear(), d.month, d.day)
      if (next < today) next = new Date(today.getFullYear() + 1, d.month, d.day)
      const inDays = Math.round((next - today) / 864e5)
      if (inDays <= days) out.push({ e, date: next, inDays, what: d.what })
    }
  }
  return out.sort((a, b) => a.inDays - b.inDays)
}

// For the week-ahead message (src/study.js): birthdays and anniversaries of people he told Helper about, from `from`
// up to `to` (Dates). [{ name, role, kind, date }], soonest first.
export function occasionsBetween(from, to, now = Date.now()) {
  if (!on()) return []
  const days = Math.ceil((to - new Date(now).setHours(0, 0, 0, 0)) / 864e5)
  return comingUp(now, Math.max(0, days))
    .filter(({ date }) => date >= from && date < to)
    .map(({ e, date, what }) => ({ name: e.name, role: e.role || '', kind: kindOf(what), date }))
}

// For the morning message: a birthday or anniversary today or tomorrow, one sentence each. BRIEF_OCCASIONS=off: none.
const kindOf = (what) => (/הולד|יומולדת|נולד|birthday/i.test(what) ? 'יום הולדת' : /נישואין|anniversary/i.test(what) ? 'יום נישואין' : what)
export function occasionLines(now = Date.now()) {
  if (!on() || String(process.env.BRIEF_OCCASIONS || '').toLowerCase() === 'off') return []
  // A birthday today comes with an offer to write the greeting; he sends it himself. OCCASION_OFFER=off: the bare line.
  const offer = String(process.env.OCCASION_OFFER || '').toLowerCase() !== 'off'
  return comingUp(now, 1).map(({ e, inDays, what }) => {
    const line = `${inDays === 0 ? 'היום' : 'מחר'} ${kindOf(what)} של ${e.name}${e.role ? ` (${e.role})` : ''}.`
    return offer && inDays === 0 && kindOf(what) === 'יום הולדת' ? `${line} אם תרצה, אנסח לך ברכה.` : line
  })
}

const whenHe = (n, date) => (n === 0 ? 'היום' : n === 1 ? 'מחר' : `ביום ${date.toLocaleDateString('he-IL', { weekday: 'long' })} (עוד ${n} ימים)`)
const whenEn = (n, date) => (n === 0 ? 'today' : n === 1 ? 'tomorrow' : `on ${date.toLocaleDateString('en-GB', { weekday: 'long' })} (in ${n} days)`)

// The prompt block for this turn, or '' when nothing he is talking about has a card and no date is near.
export function entityBlock(text, { english = false, now = Date.now() } = {}) {
  if (!on() || !list().length) return ''
  const found = mentioned(text)
  for (const e of found) {
    e.uses = (e.uses || 0) + 1
    e.lastUsed = now
  }
  const lines = found.map((e) => card(e, { english, now }))
  const soon = comingUp(now).slice(0, 3)
  if (soon.length) {
    lines.push(
      ...soon.map(({ e, date, inDays, what }) =>
        english
          ? `Coming up: ${e.name}${e.role ? ` (${e.role})` : ''}, ${what} ${whenEn(inDays, date)}. Mention it once, naturally, if it fits the conversation; offer help (a reminder, a gift idea) only if he seems to want it.`
          : `בקרוב: ${what} של ${e.name}${e.role ? ` (${e.role})` : ''} ${whenHe(inDays, date)}. אם זה מתאים לשיחה, הזכר את זה פעם אחת בטבעיות; עזרה (תזכורת, רעיון למתנה) רק אם נראה שהוא רוצה.`
      )
    )
  }
  return lines.join('\n')
}

// For search_entities: by name first, then by words in the relation, other names and facts.
export function searchEntities(query, limit = 5) {
  const q = tokens(query)
  const direct = mentioned(query, limit)
  if (direct.length >= limit || !q.length) return direct
  const rest = list()
    .filter((e) => !direct.includes(e))
    .map((e) => {
      const own = new Set(tokens([e.name, e.role, ...(e.aliases || []), ...e.facts.map((f) => f.text)].join(' ')))
      return { e, s: q.filter((t) => own.has(t)).length }
    })
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .map((x) => x.e)
  return [...direct, ...rest].slice(0, limit)
}

// ── outside content in this turn ────────────────────────────────────────────

// agent.js calls this after every lookup that worked: from then on, this turn's changes to the cards need his yes.
export function noteExternalRead(ctx, tool) {
  if (!ctx || tool === 'search_entities' || tool === 'memory_search' || tool === 'skill_search' || tool === 'audit_search') return
  ctx.externalRead ??= tool
}

async function allowed(ctx, text) {
  if (!ctx?.externalRead) return true
  if (typeof ctx.confirm !== 'function') return false
  return Boolean(await ctx.confirm(text))
}

// ── tools ───────────────────────────────────────────────────────────────────

const str = (description) => ({ type: 'string', description })
const strList = (description) => ({ type: 'array', items: { type: 'string' }, description })

const preview = (a) =>
  [
    `לשמור על ${clean(a.name, NAME_MAX)}?`,
    a.role && `קשר אליך: ${clean(a.role, 60)}`,
    ...[].concat(a.aliases || []).map((x) => `שם נוסף: ${clean(x, NAME_MAX)}`),
    ...[].concat(a.facts || []).map((f) => `• ${clean(f, FACT_MAX)}`),
    ...[].concat(a.links || []).filter((l) => l?.to && l?.rel).map((l) => `• ${clean(l.rel, 40)} ${clean(l.to, NAME_MAX)}`),
  ]
    .filter(Boolean)
    .join('\n')

export const entityTools = [
  {
    name: 'remember_about',
    description:
      'שומר מה שהמשתמש מספר על אדם, מקום, ארגון, פרויקט או חיית מחמד בחייו (לא עליו עצמו: זה remember). כרטיס אחד לכל אחד: שם, מה הקשר אליו, שמות נוספים, עובדות וקשרים לכרטיסים אחרים. בלי לשאול; כפילויות מסוננות ועובדה חדשה מחליפה ישנה.',
    parameters: {
      type: 'object',
      properties: {
        name: str('השם כמו שהוא קורא לו ("דנה", "הטכניון", "רקסי")'),
        type: { type: 'string', enum: TYPES, description: 'person, place, org, project, pet או thing' },
        role: str('מה הקשר למשתמש, קצר: "אחותו", "המורה למתמטיקה", "בית הספר שלו". ריק אם לא ידוע'),
        aliases: strList('שמות נוספים או כינויים, אם הוזכרו'),
        facts: strList('עובדות קצרות, משפט אחד כל אחת, למשל "לומדת הנדסה", "יום הולדת 3 באפריל"'),
        links: {
          type: 'array',
          description: 'קשרים לאחרים: {rel: "לומדת ב", to: "הטכניון", type: "org"}',
          items: { type: 'object', properties: { rel: { type: 'string' }, to: { type: 'string' }, type: { type: 'string', enum: TYPES } }, required: ['rel', 'to'] },
        },
      },
      required: ['name'],
    },
    enabled: on,
    async run(args, ctx) {
      if (!(await allowed(ctx, preview(args)))) return 'לא נשמר: המשתמש לא אישר. (בהודעה הזאת נקרא תוכן מבחוץ, ולכן שמירה על אנשים מחכה לאישור שלו.)'
      const { entity, done } = rememberAbout(args, { source: ctx?.externalRead ? 'approved' : 'chat' })
      return done.length ? `נשמר על ${entity.name}:\n${done.join('\n')}` : `כבר ידוע על ${entity.name}, אין שינוי`
    },
  },
  {
    name: 'search_entities',
    description: 'מחפש בכרטיסים של אנשים, מקומות ודברים שהמשתמש סיפר עליהם (שם, כינוי, קשר או מילה מתוך עובדה). ריק = האחרונים שעודכנו.',
    parameters: { type: 'object', properties: { query: str('שם, קשר ("אחותי") או נושא') }, required: [] },
    enabled: on,
    run({ query = '' } = {}) {
      const found = query.trim() ? searchEntities(query) : [...list()].sort((a, b) => b.updated - a.updated).slice(0, 8)
      return found.length ? found.map((e) => card(e, { facts: 12 })).join('\n') : 'אין כרטיס כזה'
    },
  },
  {
    name: 'forget_about',
    description: 'מוחק עובדה אחת מכרטיס (fact), או את כל הכרטיס כשאין fact. רק כשהמשתמש ביקש לשכוח.',
    parameters: { type: 'object', properties: { name: str('שם הכרטיס'), fact: str('העובדה למחיקה, או ריק למחיקת הכרטיס כולו') }, required: ['name'] },
    enabled: on,
    async run(args, ctx) {
      const e = find(args.name)
      if (!e) return 'אין כרטיס בשם הזה'
      if (!(await allowed(ctx, args.fact ? `למחוק מהכרטיס של ${e.name}: ${clean(args.fact, FACT_MAX)}?` : `למחוק את כל הכרטיס של ${e.name}?`))) return 'לא נמחק: המשתמש לא אישר.'
      const r = forgetAbout(args)
      if (r.status === 'entity') return `הכרטיס של ${r.name} נמחק`
      if (r.status === 'fact') return `נמחק מהכרטיס של ${r.name}: ${r.fact}`
      return `לא מצאתי עובדה כזאת בכרטיס של ${r.name}`
    },
  },
]
