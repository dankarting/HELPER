// The last pass over every reply before it is sent: removes the stock phrases that make a message read like a bot
// (call-center openers, "anything else?" closers), and turns Markdown the model sometimes writes into WhatsApp
// formatting. It only trims and reformats; it never rewrites what the reply says. The voice itself is in persona.md.
//
// STYLE_GUARD=off keeps only the earlier passes (openers, closers, Markdown, spaced dashes) and turns off the ones
// added for the Instinct voice (see EXTRA below). Code-written lines are in src/voice-lines.js (VOICE_LINES=old).
import { line } from './voice-lines.js'

export const styleGuardOn = () => String(process.env.STYLE_GUARD || 'on').toLowerCase() !== 'off'

// Whole openers, at the very start of a reply, with the punctuation after them.
const OPENERS = [
  'בטח', 'כמובן', 'בהחלט', 'בשמחה', 'בכיף', 'אין בעיה', 'אשמח לעזור', 'אשמח לעזור לך', 'שאלה מצוינת', 'שאלה טובה', 'שאלה מעולה',
  'הבנתי', 'הבנתי אותך', 'קיבלתי', 'בוצע', 'Sure', 'Of course', 'Certainly', 'Absolutely', 'Great question', 'Good question',
]
const OPENER = new RegExp(`^(?:${OPENERS.map(escape).join('|')})(?:\\s*[!.,:]+\\s*(?:😊|🙂)?|\\s+(?:😊|🙂))\\s*`, 'u')

// A last line made only of an offer to keep chatting, or of hoping it helped.
const CLOSER = new RegExp(
  '^(?:' +
    [
      'עוד משהו', 'יש עוד משהו(?: ש)?(?:אוכל|אפשר)(?: לעזור| לעשות)?(?: בו| לך)?', 'במה עוד אוכל לעזור(?: לך)?', 'צריך עוד משהו',
      '(?:אם )?(?:תצטרך|צריך|תרצה) (?:עוד )?(?:משהו|עזרה)(?: נוסף| נוספת)?,? (?:אני כאן|תגיד|רק תגיד|אני פה|אשמח לעזור)',
      'תגיד(?: לי)? אם (?:צריך|תצטרך|תרצה) (?:עוד )?(?:משהו|עזרה)(?: נוסף| נוספת)?', 'אשמח לעזור (?:בכל|עם כל) (?:דבר|שאלה) (?:נוסף|נוספת)',
      'מקווה שזה (?:עוזר|עזר|עוזר לך|עזר לך)', 'Let me know if you need anything else', 'Hope this helps', 'Anything else',
    ].join('|') +
    ')\\s*[!?.]*\\s*(?:😊|🙂|🙏)?\\s*$',
  'u'
)

// Added for the Instinct voice, on unless STYLE_GUARD=off. Each pass only removes words; none adds or reorders.
// Every pattern has a near miss in src/style-selftest.js that must pass untouched.
const EXTRA_OPENERS = ['בוודאי', 'אשמח לסייע', 'אשמח לסייע לך', 'בשמחה רבה', 'שאלה נהדרת', 'יופי של שאלה', 'שאלה חשובה', 'Great']
const EXTRA_OPENER = new RegExp(`^(?:${EXTRA_OPENERS.map(escape).join('|')})(?:\\s*[!.,:]+\\s*(?:😊|🙂)?|\\s+(?:😊|🙂))\\s*`, 'u')
// A first sentence that only repeats his request back ("הבנתי שאתה רוצה ש..."), when something follows it.
const REPEAT_BACK = /^(?:הבנתי|אני מבין|אני מבינה|אוקיי|אוקי),? ש(?:אתה|את) (?:רוצה|מבקש|מבקשת|מחפש|מחפשת|צריך|צריכה|מתכוון|מתכוונת)(?=[\s,])[^.!?\n]*[.!]\s+(?=\S)/u
// "להלן ...:" alone on its line, above the content it announces.
const ANNOUNCE_LINE = /^(?:להלן|הנה להלן)[^\n:]{0,60}:[ \t]*\n+(?=\S)/u
// "חשוב לציין ש..." at the start of a sentence: the words go, the sentence stays. Only when what follows ש is
// clearly the start of a clause, so "חשוב לציין שם מלא" is left alone.
const NOTE_THAT = /(^|[.!?]\s+|\n)(?:חשוב|יש|ראוי|כדאי) לציין,? (?:כי |ש(?=ה|אתה|אני|זה|זו|יש|אין|לא|גם|רק|כל|הוא|היא|הם|הן|ב|ל|מ|כ|\d))/gu
// A spaced hyphen that joins two clauses in prose (people write a comma there): only when the word after it opens
// a clause, so a route ("תל אביב - לונדון") or a range keeps its hyphen. Never in list lines ("• כימיה - מבוטל").
const SPACED_HYPHEN = /([\u05d0-\u05ea]) - (?=(?:אבל|אז|כי|כדאי|זה|זו|יש|אין|לא|רק|גם|ואז|ולכן|לכן|כלומר|בעצם|שווה|עדיף|אני|אתה|הוא|היא)[\s,.])/g
const LIST_LINE = /^\s*(?:•|\*|\d{1,2}[.)]|[-–])/
// A cheerful emoji tacked on after something serious (money, a password, a deadline, a failure).
const SERIOUS = /סיסמ|קוד אימות|תשלום|שילמתי|לשלם|חיוב|חויב|כרטיס אשראי|הונאה|פישינג|חשוד|נכשל|לא עובד|מנותק|דדליין|אין לי אישור שהוגש|עד \d{1,2}:\d{2}/
const CHEERY_TAIL = /\s*(?:😊|🙂|😄|😁|😉|🤗|✨|🎉|😎|🥳|😃|😀)+\s*$/u
// Night of 12 Dec 2026 (Naor: "sounds like a bot"): three more tells, each only removes words.
// "האם" opening a question is written Hebrew; people just ask ("לקבוע לך?"). Only before words that start a question
// to him, and only when the sentence ends in "?", so "האם ובתה" (the mother) stays.
const ASK_HAAM = /(^|[.!?]\s+|\n)האם (?=(?:תרצה|תרצי|אתה|את|יש|אפשר|כדאי|צריך|זה|תוכל|רוצה|ל[א-ת]+)\s[^\n?]*\?)/gu
// "...בהצלחה" after a done verb is the system-message voice ("בוצע בהצלחה"): the verb stays.
const SUCCESS = /(?<![א-ת])(בוצע|בוצעה|נשמר|נשמרה|נשמרו|נוסף|נוספה|נוספו|נשלח|נשלחה|נשלחו|עודכן|עודכנה|עודכנו|נמחק|נמחקה|נמחקו|נקבע|נקבעה) בהצלחה(?![א-ת])/gu
// "לסיכום," opening a line that has more after it.
const IN_SUM = /(^|\n)(?:לסיכום|בסיכומו של דבר|לסיכומו של דבר),\s+(?=\S)/gu
const EXTRA_CLOSER = new RegExp(
  '^(?:' +
    [
      'אני כאן אם (?:תצטרך|צריך|תרצה)(?: עוד)?(?: משהו| עזרה)?', 'מקווה שעזרתי', 'תרגיש חופשי לשאול(?: עוד)?(?: שאלות)?',
      'אם יש (?:לך )?(?:עוד )?שאלות(?: נוספות)?,? (?:אני כאן|תשאל|תגיד|אשמח לעזור)', 'אני תמיד כאן(?: בשבילך)?', 'Feel free to ask(?: if you have (?:any )?(?:more )?questions)?',
    ].join('|') +
    ')\\s*[!?.]*\\s*(?:😊|🙂|🙏)?\\s*$',
  'u'
)

function guardPass(text, { first, last }) {
  let out = text
    .split('\n')
    .map((l) => (LIST_LINE.test(l) ? l : l.replace(SPACED_HYPHEN, '$1, ')))
    .join('\n')
    .replace(NOTE_THAT, '$1')
    .replace(ASK_HAAM, '$1')
    .replace(SUCCESS, '$1')
    .replace(IN_SUM, '$1')
    // Written-Hebrew connectors nobody says in a chat, in the words people use.
    .replace(/(?<![א-ת])אני (?:מצטער|מצטערת|מתנצל|מתנצלת),? אך(?![א-ת])/gu, 'סליחה, אבל')
    .replace(/(?<![א-ת])במידה ו(?=[א-ת])/gu, 'אם ')
    .replace(/(?<![א-ת])על מנת (?=[לש][א-ת])/gu, 'כדי ')
    // "!!!" reads as shouting or as a bot trying to sound excited; one is enough.
    .replace(/!{2,}/g, '!')
    // "אינני יכול" / "המחיר הינו": the formal forms; mid-sentence only for הינו/הינם, since "הינו" opening a sentence
    // can mean "here he is".
    .replace(/(?<![א-ת])(?:אינני|איני)(?= [א-ת])/gu, 'אני לא')
    .replace(/(?<=[א-ת0-9\)] )הינו(?![א-ת])/gu, 'הוא')
    .replace(/(?<=[א-ת0-9\)] )הינם(?![א-ת])/gu, 'הם')
  if (first) {
    out = out.replace(EXTRA_OPENER, '')
    const cut = out.replace(REPEAT_BACK, '')
    if (cut.trim()) out = cut
    out = out.replace(ANNOUNCE_LINE, '')
  }
  if (last) {
    const lines = out.replace(/\s+$/, '').split('\n')
    while (lines.length > 1 && EXTRA_CLOSER.test(lines.at(-1).trim())) lines.pop()
    out = lines.join('\n')
    if (SERIOUS.test(out)) out = out.replace(CHEERY_TAIL, '')
  }
  return out
}

function escape(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// Markdown that WhatsApp shows as raw symbols, turned into what WhatsApp renders.
// A markdown table shows in WhatsApp as rows of pipes. Each row becomes a bullet: its first cell, then the rest
// (with their column names when there are more than two columns).
const cellsOf = (row) => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim())
function tables(text) {
  return text.replace(/^[ \t]*\|.*\|[ \t]*\n[ \t]*\|?[ \t]*:?-{2,}:?[ \t]*(?:\|[ \t]*:?-{2,}:?[ \t]*)*\|?[ \t]*\n(?:[ \t]*\|.*\|[ \t]*(?:\n|$))*/gm, (block) => {
    const [head, , ...rows] = block.trimEnd().split('\n')
    const names = cellsOf(head)
    const lines = rows.map(cellsOf).filter((r) => r.some(Boolean)).map((r) => {
      const rest = r.slice(1).map((c, i) => (names.length > 2 && names[i + 1] && c ? `${names[i + 1]} ${c}` : c)).filter(Boolean)
      return `• ${r[0]}${rest.length ? `: ${rest.join(', ')}` : ''}`
    })
    return `${lines.join('\n')}${/\n$/.test(block) ? '\n' : ''}`
  })
}

// LaTeX (homework answers: \frac{3}{4}, x^2) shows in WhatsApp as raw code. Math between \( \), \[ \], $$ $$, or $ $
// with a math sign inside (not prices) becomes plain text: 3/4, x², √16, ×.
const SUP = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹', '-': '⁻', '+': '⁺', n: 'ⁿ' }
const SYMBOLS = { times: '×', cdot: '·', div: '÷', pm: '±', mp: '∓', leq: '≤', le: '≤', geq: '≥', ge: '≥', neq: '≠', ne: '≠', approx: '≈', infty: '∞', pi: 'π', alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', Delta: 'Δ', theta: 'θ', lambda: 'λ', mu: 'μ', sigma: 'σ', Sigma: 'Σ', omega: 'ω', degree: '°', circ: '°', to: '→', rightarrow: '→', Rightarrow: '⇒', cdots: '…', ldots: '…', angle: '∠', perp: '⊥', parallel: '∥', in: '∈', sum: 'Σ', int: '∫' }
const group = (x) => (/^[\w.]+$/u.test(x) ? x : `(${x})`)
function plainMath(m) {
  let t = m.replace(/\\(?:text|mathrm|textbf|mathbf|operatorname)\{([^{}]*)\}/g, '$1').replace(/\\left|\\right/g, '')
  for (let i = 0; i < 5 && /\\[dt]?frac|\\sqrt/.test(t); i++)
    t = t
      .replace(/\\[dt]?frac\{([^{}]*)\}\{([^{}]*)\}/g, (_, a, b) => `${group(a.trim())}/${group(b.trim())}`)
      .replace(/\\sqrt\[([^\]]+)\]\{([^{}]*)\}/g, (_, n, x) => `${n}√${group(x.trim())}`)
      .replace(/\\sqrt\{([^{}]*)\}/g, (_, x) => `√${group(x.trim())}`)
  return t
    .replace(/\^\{?\\circ\}?/g, '°')
    .replace(/\\([A-Za-z]+)/g, (all, name) => SYMBOLS[name] ?? (/^(?:sin|cos|tan|log|ln|lim|max|min)$/.test(name) ? name : all.slice(1)))
    .replace(/\\[,;:! ]|\\quad|\\qquad/g, ' ')
    .replace(/\^\{([0-9n+-]+)\}|\^([0-9n])/g, (_, a, b) => [...(a ?? b)].map((c) => SUP[c] ?? c).join(''))
    .replace(/\^\{([^{}]*)\}/g, '^($1)')
    .replace(/_\{([^{}]*)\}/g, '_$1')
    .replace(/[{}]/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}
const MATH = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\$([^$\n]+?)\$/g
const math = (text) => text.split(/(`[^`\n]+`)/).map((part) => (part.startsWith('`') ? part : mathIn(part))).join('')
const mathIn = (text) => text.replace(MATH, (all, a, b, c, d) => (d !== undefined && !/[\\^_=]/.test(d) && !/^[A-Za-z]$/.test(d.trim()) ? all : plainMath(a ?? b ?? c ?? d)))

const TRACKING = /^(?:utm_[a-z]+|fbclid|gclid|igshid)$/i
function cleanLink(url) {
  const q = url.indexOf('?')
  if (q < 0) return url
  const hash = url.indexOf('#', q)
  const query = url.slice(q + 1, hash < 0 ? undefined : hash)
  // "si" is a share tag on YouTube and Spotify links only.
  const share = /^https?:\/\/(?:[\w-]+\.)*(?:youtube\.com|youtu\.be|spotify\.com)\//i.test(url)
  const kept = query.split('&').filter((p) => p && !TRACKING.test(p.split('=')[0]) && !(share && p.split('=')[0] === 'si'))
  if (kept.length === query.split('&').filter(Boolean).length) return url
  return url.slice(0, q) + (kept.length ? `?${kept.join('&')}` : '') + (hash < 0 ? '' : url.slice(hash))
}

function whatsappFormat(text) {
  return math(tables(text))
    .replace(/^#{1,6}\s+(.+?)\s*#*\s*$/gm, (_, title) => `*${title.replace(/\*+/g, '')}*`)
    .replace(/\*\*(.+?)\*\*/g, '*$1*')
    .replace(/__(.+?)__/g, '_$1_')
    .replace(/~~([^~\n]+)~~/g, '~$1~')
    .replace(/^(\s*)[-*]\s+(?=\S)/gm, '$1• ')
    // A markdown picture is only its link in a chat: "![מפה](url)" reads as "מפה: url", not "!מפה: url".
    .replace(/!\[([^\]\n]*)\]\((https?:\/\/[^)\s]+)\)/g, (_, alt, url) => (alt.trim() ? `${alt.trim()}: ${url}` : url))
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, label, url) => (label === url ? url : `${label}: ${url}`))
    .replace(/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/gm, '')
    // Other bullet marks, and a bullet glued to its text, become WhatsApp's one bullet: "• item".
    .replace(/^(\s*)(?:[◦▪●▫■□➤➢►‣·]|•)\s*(?=\S)/gm, '$1• ')
    // Tracking tails (utm_*, fbclid, gclid) only make a link long; the page is the same without them.
    .replace(/https?:\/\/[^\s)<>]+/g, cleanLink)
    // A to-do list ("- [ ] item") shows as boxes, not brackets.
    .replace(/^(\s*)• \[ \]\s*(?=\S)/gm, '$1☐ ')
    .replace(/^(\s*)• \[[xX]\]\s*(?=\S)/gm, '$1☑ ')
    // HTML a model slips in (often inside tables): a line break and the common entities, as WhatsApp would show them.
    .replace(/[ \t]*<br\s*\/?>[ \t]*/gi, '\n')
    .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    // "1)" steps read as "1."
    .replace(/^(\s*)(\d{1,2})\)\s+(?=\S)/gm, '$1$2. ')
    // A bold title line in the middle of text gets air above it, so groups read apart.
    .replace(/([^\n])\n(\*[^*\n]{1,60}\*:?)(?=\n)/g, '$1\n\n$2')
}

// One block of prose (never code).
function polishProse(text, { first, last }) {
  let out = whatsappFormat(text)
    // A spaced dash between clauses is the clearest machine tell in Hebrew text; people write a comma there.
    .replace(/ [—–] /g, ', ')
  if (first) out = out.replace(OPENER, '')
  if (last) {
    const lines = out.replace(/\s+$/, '').split('\n')
    while (lines.length > 1 && CLOSER.test(lines.at(-1).trim())) lines.pop()
    // The same offer tacked onto the end of the last sentence.
    lines[lines.length - 1] = lines.at(-1).replace(/\s+(?:עוד משהו|צריך עוד משהו|במה עוד אוכל לעזור)\s*\?\s*(?:😊|🙂)?\s*$/u, '')
    out = lines.join('\n')
  }
  return styleGuardOn() ? guardPass(out, { first, last }) : out
}

export function polish(reply) {
  if (typeof reply !== 'string' || !reply.trim() || /^SKIP\b/.test(reply.trim())) return reply
  // Code blocks pass through untouched.
  const parts = reply.split(/(```[\s\S]*?```)/g)
  const prose = parts.map((p, i) => ({ p, i })).filter(({ p }) => !p.startsWith('```'))
  const firstProse = prose[0]?.i
  const lastProse = prose.at(-1)?.i
  const out = parts
    .map((p, i) => (p.startsWith('```') ? p : polishProse(p, { first: i === firstProse && i === 0, last: i === lastProse && i === parts.length - 1 })))
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  // Never polish a reply into nothing.
  return out || reply.trim()
}

// A failure as Naor should read it: plain words and what to do, never a raw HTTP code or stack message.
// Messages already written in Hebrew for him pass through.
export function humanError(e) {
  const msg = String(e?.message || e || '')
  if (/LLM HTTP (?:5\d\d|429)/.test(msg)) return line('errBusy')
  // Out of money is not a broken key: he set a spending limit on the key, or the credit ran out. Saying "the key
  // does not work" sent him to replace a key that was fine.
  if (/LLM HTTP 40[23]\b.*(?:key limit|limit exceeded|spend(?:ing)? limit)/i.test(msg))
    return 'המפתח של מודל ה-AI הגיע למגבלת ההוצאה שהוגדרה לו, ולכן כרגע אין לי איך לענות. אפשר להעלות את המגבלה או להוסיף קרדיט אצל הספק (ב-OpenRouter זה בדף Keys).'
  if (/LLM HTTP 402|LLM HTTP 4\d\d\b.*(?:insufficient.?(?:credit|balance|funds)|more credits|out of credits)/i.test(msg))
    return 'נגמר הקרדיט אצל ספק מודל ה-AI, ולכן כרגע אין לי איך לענות. אפשר להוסיף קרדיט אצל הספק (ב-OpenRouter זה בדף Credits).'
  if (/LLM HTTP 40[13]/.test(msg)) return 'המפתח של מודל ה-AI לא עובד (פג או שגוי). אפשר לעדכן אותו באתר ההגדרות, בכרטיס "מודל AI".'
  if (/HTTP \d{3}|fetch failed|ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|aborted due to timeout|TimeoutError/i.test(msg))
    return line('errService')
  if (/[\u0590-\u05FF]/.test(msg)) return msg
  return line('errUnknown')
}

// What still reads like a bot after polishing, for the style check set (src/style-selftest.js).
const TELLS = [/כמודל שפה/, /אני (?:רק )?(?:מודל|בינה מלאכותית|AI)\b/, /חשוב לציין ש/, /בסופו של דבר,/, /לסיכום,/, /אשמח לעזור/, /במה אוכל לעזור/, /^#{1,6} /m, /\*\*/, / [—–] /, /להלן/, /בוצע בהצלחה/, /נשלחה בהצלחה/, /אני מצטער,? אך/, /^בוצע[.!]/m, /^הבנתי שאתה/m, /^(?:תיקון|עדכון|הבהרה)\s*:/m, /^מה שראיתי/m, /לא יעזור לך/, /אני לא יכול לתת/, /שווה לפתוח (?:כבר )?עכשיו/, /אז אני לא יכול/]
export const styleTells = (text) => TELLS.filter((r) => r.test(text)).map((r) => r.source)
