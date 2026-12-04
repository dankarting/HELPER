// Fewer "כן?" questions, same safety (owner complaint, 4 Dec 2026: "too many yes confirmations").
//
// Three rules, applied by the WhatsApp confirm in index.js before it asks anything:
//  1. One yes per turn. Once he approved tool X in a turn, the same tool asks no more in that turn (typing a
//     sentence with pc_type five times is one approval, not five). Only for TRUSTABLE tools.
//  2. "תמיד". Answering an approval with "תמיד" (or "כן תמיד") approves it and stops asking about that tool
//     for good. /trust lists them, "/trust off <tool>" or "/trust reset" takes them back. Only TRUSTABLE tools.
//  3. Never for what reaches other people, money, or the machine's safety: sending a message or mail in his name,
//     paying, ordering, admin commands, power, deleting, installing code, passwords. Those ask every time,
//     whatever was answered before. Anything not on the TRUSTABLE list falls here, so a new tool asks by default.
//
// The tool name reaches confirm through AsyncLocalStorage (agent.js runs each call inside approvalScope), so tools
// that call ctx.confirm themselves need no change, and a tool cannot claim another tool's name.
import { AsyncLocalStorage } from 'node:async_hooks'

export const approvalScope = new AsyncLocalStorage()

// Tools that may be approved once per turn or for good. Everything else asks every time.
export const TRUSTABLE = new Set([
  'pc_type', 'pc_press_key', 'pc_clipboard_set', 'pc_close_app',
  'pc_organize_downloads', 'write_file', 'claude_code', 'create_music', 'create_video', 'study_plan',
  'memory_confirm', 'skill_confirm', 'calendar_update', 'phone_open_app', 'phone_key', 'phone_swipe',
])
// Approved once per turn, never "for good": a tap or typed text on the phone can land on a Send button, unlocking
// the PC and reading its clipboard (passwords live there) stay a fresh question every time he asks.
export const TURN_ONLY = new Set(['phone_tap', 'phone_type_text', 'pc_unlock', 'pc_clipboard_get'])

// Hebrew display names for /trust and for the "תמיד" line. Unknown tools show their own name.
const NAMES = {
  pc_type: 'הקלדה במחשב', pc_press_key: 'לחיצת מקשים במחשב', pc_unlock: 'פתיחת נעילת המחשב',
  pc_clipboard_get: 'קריאת הלוח במחשב', pc_clipboard_set: 'כתיבה ללוח במחשב', pc_close_app: 'סגירת תוכנות',
  pc_organize_downloads: 'סידור ההורדות', write_file: 'כתיבת קבצים במחשב', claude_code: 'העברה ל-Claude Code',
  create_music: 'יצירת מוזיקה', create_video: 'יצירת סרטון', study_plan: 'תוכנית לימודים ביומן',
  memory_confirm: 'שמירה בזיכרון', skill_confirm: 'שמירת מיומנות', calendar_update: 'עדכון אירוע ביומן',
  phone_open_app: 'פתיחת אפליקציות בטלפון', phone_key: 'כפתורים בטלפון', phone_swipe: 'גלילה בטלפון',
  phone_tap: 'לחיצות בטלפון', phone_type_text: 'הקלדה בטלפון',
}
export const toolLabel = (name) => NAMES[name] || name

export const isTrustable = (name) => Boolean(name) && TRUSTABLE.has(name)
const turnGrantable = (name) => isTrustable(name) || TURN_ONLY.has(name)

// "כן" / "תמיד" / "לא" / null (something else: cancels, and is handled as a new message).
const YES = /^(כן|אשר|מאשר|סבבה|יאללה|קדימה|yes|y|ok|אוקיי|אוקי|👍|✅)(?=$|[\s.,!])/i
const ALWAYS = /^((כן[\s,]*)?(תמיד|אל תשאל( אותי)?( יותר)?|בלי לשאול|לא צריך לשאול)|always)(?=$|[\s.,!])/i
const NO = /^(לא|בטל|ביטול|עזוב|no|n|👎|❌)(?=$|[\s.,!])/i
export function parseAnswer(text) {
  const t = String(text || '').trim()
  if (ALWAYS.test(t)) return 'always'
  if (YES.test(t)) return 'yes'
  if (NO.test(t)) return 'no'
  return null
}

// Grants that last one turn. Keyed by the turn's ctx object, so they disappear with it.
const turnGrants = new WeakMap()

// state: the persisted state object (state.trust = [tool names]). Returns true when no question is needed.
export function preApproved(state, scope) {
  const key = scope?.key
  if (!turnGrantable(key)) return false
  if (isTrustable(key) && (state?.trust || []).includes(key)) return true
  return Boolean(scope.turn && turnGrants.get(scope.turn)?.has(key))
}

// Called after he answered. 'always' saves the trust; any yes grants the rest of the turn.
export function remember(state, scope, answer) {
  const key = scope?.key
  if (!turnGrantable(key) || (answer !== 'yes' && answer !== 'always')) return false
  if (scope.turn) {
    const set = turnGrants.get(scope.turn) || new Set()
    set.add(key)
    turnGrants.set(scope.turn, set)
  }
  if (answer === 'always' && isTrustable(key)) {
    state.trust = [...new Set([...(state.trust || []), key])]
    return true
  }
  return false
}

// The text under an approval question. Short: one line, and "תמיד" only where it is allowed.
export function answerHint(key) {
  return isTrustable(key) ? '*כן* / 👍 לאישור · *תמיד* כדי שלא אשאל שוב על ' + toolLabel(key) + ' · כל דבר אחר מבטל.' : '*כן* או 👍 לאישור, כל דבר אחר מבטל.'
}

// "/trust", "/trust reset", "/trust off pc_type". Returns the reply, or null when the text is not this command.
export function trustCommand(state, text) {
  const m = String(text || '').trim().match(/^\/trust(?:\s+(.+))?$/i)
  if (!m) return null
  const arg = (m[1] || '').trim()
  if (/^(reset|clear|אפס)$/i.test(arg)) {
    state.trust = []
    return 'איפסתי. מעכשיו אשאל שוב לפני כל פעולה שדורשת אישור.'
  }
  const off = arg.match(/^(off|remove|הסר)\s+(\S+)$/i)
  if (off) {
    const before = (state.trust || []).length
    state.trust = (state.trust || []).filter((k) => k !== off[2] && toolLabel(k) !== off[2])
    return before === state.trust.length ? `אין אישור קבוע על ${off[2]}.` : `הסרתי. אשאל שוב לפני ${toolLabel(off[2])}.`
  }
  const list = state.trust || []
  return list.length
    ? `לא שואל לפני: ${list.map(toolLabel).join(', ')}.\nלהחזיר שאלה: /trust off <שם>, או /trust reset לכולם.\nשליחה לאנשים אחרים, מיילים, תשלומים ופקודות מנהל תמיד נשאלות.`
    : 'אין אישורים קבועים. כשאני שואל, אפשר לענות *תמיד* כדי שלא אשאל שוב על אותו סוג פעולה.'
}

// The audit used to say approval "none" for tools that ask by themselves (phone, mail, sends): the question was asked
// inside tool.run, out of the gate's sight. Every confirm now notes its outcome on the call's scope, and agent.js
// writes it to the audit: approved / declined / trusted (no question, approved earlier).
export function noteOutcome(scope, outcome) {
  if (!scope) return
  ;(scope.outcomes ||= []).push(outcome)
}
export function auditApproval(scope, gate) {
  const o = scope?.outcomes || []
  if (!o.length) return gate
  if (o.includes('declined')) return 'declined'
  if (o.includes('approved')) return 'approved'
  return 'trusted'
}
