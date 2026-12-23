// "/doctor" or "מה לא עובד": what is broken right now and what fixes it, without a model call.
// The owner kept asking threads "what failed?" and getting log greps. This answers from what Helper already knows:
// the connections, the source health, the last day of tool failures (audit), and known fixes for known errors.
import { state } from './store.js'
import { searchAudit } from './audit.js'
import { spokenAgo } from './when-text.js'

// Known errors -> one Hebrew line that says what fixes them. The first match wins. These are the "protocols":
// every failure seen in real logs gets a fix line here, so the next time it shows up he reads the fix, not the error.
export const FIXES = [
  [/invalid_grant|expired or revoked|token.*(expired|revoked)|פג תוקף/i, 'החיבור לחשבון Google פג. באתר ההגדרות → Google → לחבר מחדש את החשבון (או npm run google במחשב והעתקה לשרת).'],
  [/127\.0\.0\.1:5555|ECONNREFUSED.*5555|adb.*(refused|offline|unauthorized)|protocol fault/i, 'הטלפון לא מחובר ל-ADB. Tailscale בטלפון צריך להיות דלוק, ואז בוואטסאפ: "חבר טלפון <פורט>" מתוך ניפוי באגים אלחוטי.'],
  [/no app named|לא מצאתי אפליקציה|אין בטלוויזיה אפליקציה/i, 'שם האפליקציה לא זוהה. אפשר לכתוב את השם באנגלית כמו שהוא מופיע בטלפון/טלוויזיה.'],
  [/home browser|הדפדפן הביתי|google_home.*not running|Google Home.*sign/i, 'החלון של Google Home במחשב/בשרת סגור או לא מחובר. להיכנס פעם אחת דרך /desktop/ באתר ההגדרות.'],
  [/webtop|smartschool|cloudfront|403.*webtop/i, 'Webtop חוסם את השרת. היציאה עוברת דרך הטלפון ב-Tailscale, אז Tailscale בטלפון צריך להיות דלוק (בלי חיסכון סוללה).'],
  [/LLM HTTP 40[23]\b.*(?:key limit|limit exceeded|spend(?:ing)? limit)/i, 'המפתח של מודל ה-AI הגיע למגבלת ההוצאה שהוגדרה לו. להעלות את המגבלה או להוסיף קרדיט אצל הספק (ב-OpenRouter: דף Keys).'],
  [/LLM HTTP 402|more credits|out of credits/i, 'נגמר הקרדיט אצל ספק המודל. להוסיף קרדיט אצל הספק (ב-OpenRouter: דף Credits), או /model עם שם של מודל חינמי.'],
  [/LLM HTTP 40[13]|invalid api key|unauthorized.*(openrouter|anthropic|openai)/i, 'המפתח של מודל ה-AI לא עובד. לעדכן באתר ההגדרות → מודל AI.'],
  [/LLM HTTP 429|rate.?limit|quota|insufficient.?(credit|balance)/i, 'נגמרה המכסה או הקרדיט של המודל. לבדוק את החשבון אצל הספק, או /model לעבור למודל אחר.'],
  [/pc.?bridge|גשר.*מנותק|home PC is disconnected|המחשב (לא מחובר|מנותק)/i, 'המחשב בבית לא מחובר לשרת. להדליק את המחשב (או /wake) ולוודא ש-HELPER רץ בו.'],
  [/livekit|401.*sip|voice.?agent/i, 'השיחות הקוליות לא מחוברות ל-LiveKit. לבדוק את מפתחות LiveKit באתר ההגדרות.'],
  [/tv.*(not connected|disconnected)|הטלוויזיה (לא מחוברת|מנותקת)/i, 'הטלוויזיה לא מחוברת. להדליק אותה ולפתוח את מסך הבית של HELPER, או להריץ שוב tv/connect-tv.ps1.'],
]
export function fixFor(text) {
  const t = String(text || '')
  for (const [re, fix] of FIXES) if (re.test(t)) return fix
  return ''
}

// Failures of the last `hours`, grouped by tool: how many, the last error, and its fix line.
export function recentFailures({ hours = 24, now = new Date(), search = searchAudit } = {}) {
  const from = new Date(now.getTime() - hours * 3600000).toISOString()
  const rows = search({ from, to: now.toISOString(), limit: 200 })
  const by = new Map()
  for (const r of rows) {
    if (r.ok || r.approval === 'declined' || r.approval === 'denied') continue
    const g = by.get(r.tool) || { tool: r.tool, n: 0, last: '', at: '' }
    g.n++
    if (!g.at || r.t > g.at) Object.assign(g, { at: r.t, last: String(r.error || r.result || '').replace(/^שגיאה:\s*/, '').slice(0, 140) })
    by.set(r.tool, g)
  }
  return [...by.values()].sort((a, b) => b.n - a.n)
}

// checks: { whatsapp: bool, phone: bool|null, tv: bool|null, pc: bool|null, voice: bool|null } (null = not set up)
export function doctorReport(checks = {}, { failures = recentFailures(), health = state.health || {}, unreadable = state.waUnreadable, hearing, notebook } = {}) {
  const bad = []
  const okList = []
  const line = (name, on, fix) => (on === null || on === undefined ? null : on ? okList.push(name) : bad.push(`• *${name}* לא מחובר. ${fix}`))
  line('וואטסאפ', checks.whatsapp, 'אם זה לא חוזר תוך כמה דקות: לקשר מחדש מאתר ההגדרות.')
  line('הטלפון', checks.phone, fixFor('adb refused 127.0.0.1:5555'))
  line('הטלוויזיה', checks.tv, fixFor('tv not connected'))
  line('המחשב', checks.pc, fixFor('pc bridge'))
  line('שיחות קוליות', checks.voice, fixFor('livekit'))
  for (const [key, h] of Object.entries(health)) if (h?.down) bad.push(`• *${key}* לא עונה. ${fixFor(key) || fixFor(h.error) || 'אבדוק שוב בעצמי בסבב הבא.'}`)
  if (unreadable?.count && Date.now() - (unreadable.at || 0) < 86400000)
    bad.push(`• ${unreadable.count === 1 ? 'הודעה אחת שלך היום לא נפתחה' : `${unreadable.count} הודעות שלך היום לא נפתחו`} (הצפנה של וואטסאפ). אם זה חוזר: מכשירים מקושרים → לנתק את HELPER ולסרוק מחדש.`)
  const fails = failures.slice(0, 6).map((f) => `• ${f.tool} נכשל ${f.n === 1 ? 'פעם אחת' : `${f.n} פעמים`}: ${f.last || 'בלי פירוט'}${fixFor(f.last) ? `\n  ← ${fixFor(f.last)}` : ''}`)
  const parts = []
  parts.push(bad.length ? `*מה לא עובד עכשיו*\n${bad.join('\n')}` : '*הכול מחובר* ✅')
  if (okList.length) parts.push(`עובד: ${okList.join(', ')}`)
  // Which model turns his voice into text: the first thing to know when Helper mishears him.
  if (hearing === null) parts.push('תמלול: לא מוגדר, אז הודעות קוליות לא נשמעות.')
  else if (hearing) parts.push(`תמלול: ${hearing.engine}, דגם ${hearing.model}${hearing.old ? ' (הדגם הראשון, שהספק כבר החליף בחדשים ומדויקים יותר)' : ''}${hearing.fallback ? ` (החשבון לא קיבל אותו, אז התמלול עובד עכשיו עם ${hearing.fallback})` : ''}`)
  // NotebookLM is driven in the cloud Gemini browser: whether the last try worked says whether that window is signed in.
  if (notebook) {
    const ago = notebook.at ? `לפני ${spokenAgo((Date.now() - notebook.at) / 1000)}` : ''
    if (!notebook.at) parts.push('NotebookLM: פעיל, עוד לא נוסה. בהכנה למבחן הבא אפתח שם מחברת.')
    else if (notebook.ok) parts.push(`NotebookLM: עובד, המחברת האחרונה נפתחה ${ago}.`)
    else parts.push(`NotebookLM: הניסיון האחרון (${ago}) לא הצליח: ${notebook.error || 'בלי פירוט'} כשזה מסודר, "תפתח מחברת NotebookLM" ינסה שוב.`)
  }
  if (fails.length) parts.push(`*נכשל ב-24 השעות האחרונות*\n${fails.join('\n')}`)
  else parts.push('אין כישלונות של כלים ב-24 השעות האחרונות.')
  return parts.join('\n\n')
}

// Whole message only, so "מה לא עובד לך בקוד?" still goes to the model.
export function parseDoctor(text) {
  const t = String(text || '').trim().replace(/[?!.\s]+$/u, '')
  return /^(\/doctor|\/health|מה לא עובד|מה שבור|מה תקוע|מה נכשל|מה לא מחובר|בדיקת מערכת|תעשה בדיקת מערכת)$/i.test(t)
}
