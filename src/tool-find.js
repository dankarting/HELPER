// The smart tool warehouse: finding the right one of Helper's 230+ extra tools from how he says it in Hebrew.
// tool_search used to match the words of the request as they are against each tool's description, so "תמיר לי
// דולרים לשקלים" found base converters (every description has "לי"-like short words in it) and "ערך תזונתי של בננה"
// found a hangman game. Here the words are first brought to a common form, the way a Hebrew reader would read them:
// - the little words that say nothing about the tool are dropped (של, לי, מה, תעשה, please...);
// - a prefix letter (ו, ה, ב, ל, מ, ש, כ) and a plural or feminine ending (ים, ות, ה) are read through, and final
//   letters are written as regular ones, so "לשקלים", "השקל" and "שקל" are one word;
// - a short list of everyday concepts adds the words the descriptions use for them (דולר -> מטבע, USD; תזונתי ->
//   קלוריות, מזון; עגול -> עיגול...);
// - a word found in few tools counts for more than a word found in many (IDF), and a word in the tool's name or
//   area counts for more than one in its description.
// No model call and no network: it runs every time tool_search runs. SMART_TOOL_SEARCH=off goes back to the old
// matching.

export const smartFindOn = () => String(process.env.SMART_TOOL_SEARCH || 'on').toLowerCase() !== 'off'

const STOP = new Set(
  `של לי לו לה לך לנו להם את אתה אני הוא היא הם זה זאת זו מה מי איך איפה כמה למה מתי אם או גם רק עוד כל כבר עם על אל
  בבקשה תעשה תעשי תן תני תביא תגיד תבדוק תבדקי תחשב תחשבי תמצא תראה תראי צריך רוצה אפשר יש אין בוא תוכל יכול
  משהו דבר הזה הזאת הזו אותו אותה שלי שלו שלה שלך היום עכשיו מאוד ממש פה כאן אחד אחת שני שתי
  the a an of to for me my is are do does can could please what how which with and or in on at it this that i you`
    .split(/\s+/)
    .filter(Boolean)
)

const FINALS = { ך: 'כ', ם: 'מ', ן: 'נ', ף: 'פ', ץ: 'צ' }
const HEB = /^[א-ת]+$/
const plain = (w) =>
  w
    .toLowerCase()
    .replace(/[֑-ׇ]/g, '')
    .replace(/[ךםןףץ]/g, (c) => FINALS[c])

// Every form a word may stand for: itself, without one or two prefix letters, without a plural or feminine ending.
export function forms(word) {
  const w = plain(word)
  const out = new Set([w])
  if (!HEB.test(w)) {
    if (w.length > 4 && w.endsWith('s')) out.add(w.slice(0, -1))
    return [...out]
  }
  const bases = [w]
  for (let i = 1; i <= 2 && w.length - i >= 3 && 'והבלמשכ'.includes(w[i - 1]); i++) bases.push(w.slice(i))
  for (const b of bases) {
    out.add(b)
    for (const end of ['ימ', 'ות', 'ה', 'ת', 'י']) if (b.endsWith(end) && b.length - end.length >= 3) out.add(b.slice(0, -end.length))
  }
  return [...out]
}

// Everyday words he uses and the words the tool descriptions use for the same thing.
const CONCEPTS = [
  [/^(דולר|יורו|שקל|ש"ח|ליש|מטבע|המרה|להמיר|תמיר|ממיר|usd|eur|ils|exchange|currency)/, 'מטבע מטבעות שער המרה usd ils'],
  [/^(תזונ|קלורי|חלבונ|פחמימ|מזונ|אוכל|ארוחה|food)/, 'מזון קלוריות חלבון תזונה'],
  [/^(אחוז|percent|%)/, 'אחוז percent'],
  [/^(שבת|כניסת|הדלקת|הבדלה|זמני)/, 'שבת זמני הדלקת'],
  [/^(חג|חגים|לוח|עברי|עברית|תאריכ)/, 'תאריך עברי חג'],
  [/^(סיסמ|סיסמא|password)/, 'סיסמה password'],
  [/^(משקל|גובה|bmi|השמנה|רזיה|דיאטה)/, 'משקל bmi קלוריות'],
  [/^(מעמ|מע"מ|מס)/, 'מע"מ vat'],
  [/^(חשבון|טיפ|לחלק|תחלק|מסעדה)/, 'חשבון טיפ חלוקה'],
  [/^(זריחה|שקיעה|sunrise|sunset)/, 'זריחה שקיעה'],
  [/^(ת"ז|תעודת|זהות)/, 'זהות ת"ז'],
  [/^(בית|ספר|מבחנ|ציונ|ממוצע|בגרות|לימוד)/, 'ציון מבחן לימודים'],
  [/^(קריפטו|ביטקוינ|bitcoin|crypto)/, 'קריפטו crypto'],
  [/^(מרחק|קילומטר|ק"מ|רחוק)/, 'מרחק קילומטר'],
  [/^(יחידות|להמיר|ממיר|convert)/, 'המרה יחידות'],
  [/^(רשימה|רשימת|קניות)/, 'רשימה'],
  [/^(תזכורת|תזכיר)/, 'תזכורת'],
  [/^(שורפ|שרפ|שריפ|נשרפ|ריצה|הליכה|אימונ|ספורט)/, 'שנשרפו פעילות'],
  [/^(טקסט|מילים|אותיות|ניקוד)/, 'טקסט מילים'],
]

const tokens = (s) => String(s).split(/[^\p{L}\p{N}_"%]+/u).map((w) => w.replace(/^"+|"+$/g, '')).filter((w) => w.length > 1)

// The words of a query, each as the set of its forms, with concept words added. Stop words go.
export function queryTerms(query) {
  const terms = []
  for (const w of tokens(query)) {
    const p = plain(w)
    if (STOP.has(p) || STOP.has(w.toLowerCase())) continue
    terms.push({ forms: forms(w), weight: 1 })
    for (const [re, add] of CONCEPTS) {
      if (forms(w).some((f) => re.test(f))) for (const a of add.split(' ')) terms.push({ forms: forms(a), weight: 0.6 })
    }
  }
  return terms
}

// Each tool's words, read once and kept until the tool list changes.
const index = new WeakMap()
function docOf(t) {
  const cached = index.get(t)
  if (cached && cached.d === t.description) return cached
  const set = (s) => new Set(tokens(s).flatMap(forms))
  const doc = { d: t.description, name: set(t.name.replace(/_/g, ' ')), cat: set(t.category || ''), body: set(`${t.description} ${paramText(t.parameters)}`) }
  index.set(t, doc)
  return doc
}
const paramText = (p) => (p?.properties ? Object.entries(p.properties).map(([k, v]) => `${k.replace(/_/g, ' ')} ${v?.description || ''}`).join(' ') : '')

const has = (set, forms) => forms.some((f) => set.has(f))

export function findTools(query, active, limit = 8) {
  const terms = queryTerms(query)
  if (!terms.length || !active.length) return []
  const docs = active.map(docOf)
  const N = active.length
  const scored = active.map((t, i) => {
    const d = docs[i]
    let score = 0
    for (const term of terms) {
      const df = docs.filter((x) => has(x.body, term.forms) || has(x.name, term.forms)).length
      if (!df) continue
      const idf = Math.log(1 + N / df)
      if (has(d.name, term.forms)) score += 3 * idf * term.weight
      else if (has(d.body, term.forms)) score += idf * term.weight
      if (has(d.cat, term.forms)) score += 2 * term.weight
    }
    return { t, score }
  })
  const best = Math.max(0, ...scored.map((x) => x.score))
  if (!best) return []
  return scored
    .filter((x) => x.score >= best * 0.35)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.t)
}
