// The loop guard: notices when a turn has stopped learning anything, and makes it stop and think, like a person would.
//
// Before this the only brake was the step cap (12, or 24 with a plan): a model that searched the same thing in other
// words, or bounced between two lookups, burned every step and then answered from whatever it had. A counter alone
// (Agno's per-tool limits, OpenJarvis' loop guard) catches only the exact repeat. A person who is stuck notices
// something else: "the last two things I checked told me nothing new". So:
//  - every lookup result is compared with everything this turn has already read. Two lookups in a row that add almost
//    nothing new (under 15% new words) mean it is stuck, even if the words of the search were different;
//  - when stuck, the next tool result carries a short pause to think: what do I already know, what exactly is
//    missing, and the best way to get it: a different KIND of source (not another wording of the same search), one
//    short question to him when only he knows, or an answer now that says what was not checked;
//  - still stuck after that pause (two more lookups with nothing new), the turn stops calling tools and answers;
//  - hard limits stay as a safety net: the same lookup with the same arguments a third time, a call that already
//    failed twice the same way, and more than LOOP_TOOL_MAX (8) calls of one lookup tool are answered, not run.
// Actions (a key on the TV remote, a click on the PC, a message) may repeat: pressing "down" three times is normal.
// Only their identical failures are stopped. LOOP_GUARD=off turns the whole thing off.
import { config } from './config.js'

const FAILED = /^שגיאה:/

// The same arguments in any key order are the same call.
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((k) => [k, canonical(value[k])]))
  if (typeof value === 'string') return value.trim().replace(/\s+/g, ' ').toLowerCase()
  return value
}

export const signature = (name, args) => `${name}:${JSON.stringify(canonical(args ?? {}))}`

const settings = () => ({
  on: config.loopGuard?.on !== false,
  toolMax: config.loopGuard?.toolMax || 8,
  stopAfter: config.loopGuard?.stopAfter || 2,
})

// Words of a result, for "did this tell me anything new". Short words and numbers-only noise are left out.
const words = (text) =>
  new Set(
    String(text || '')
      .toLowerCase()
      .replace(/https?:\/\/\S+/g, (u) => ` ${u} `)
      .split(/[^\p{L}\p{N}:/.\-]+/u)
      .filter((w) => w.length > 2)
  )
const STALE_NEW = 0.15 // less than this share of new words: nothing learned
const MIN_WORDS = 15 // a result this short is judged by being identical, not by its words

export const PAUSE = 'עצור רגע לחשוב לפני הצעד הבא: הבדיקות האחרונות כמעט לא הוסיפו מידע חדש. (1) מה כבר ידוע לך שמספיק כדי לענות? (2) מה בדיוק חסר? (3) הדרך הכי טובה להשיג את מה שחסר: מקור מסוג אחר (לא עוד ניסוח של אותו חיפוש), או שאלה אחת קצרה למשתמש אם רק הוא יודע את זה, או לענות עכשיו עם מה שיש ולהגיד בדיוק מה לא נבדק.'

// One guard per turn. lookup: is this tool read-only (see agent.js isLookup)?
export function createGuard() {
  const s = settings()
  const seen = new Map() // signature -> { times, failures }
  const perTool = new Map() // tool name -> lookups this turn
  const known = new Set() // every word this turn's lookups have brought
  let stale = 0 // lookups in a row that brought nothing new
  let paused = false // the pause to think was already given in this stuck stretch
  let blocked = 0
  let stuck = false

  // Returns null when the call may run, or the text to send the model instead of running it.
  function check(name, args, lookup) {
    if (!s.on) return null
    const sig = signature(name, args)
    const prev = seen.get(sig) || { times: 0, failures: 0 }
    let why = ''
    if (prev.failures >= 2) why = `הקריאה הזאת ל-${name} נכשלה כבר פעמיים באותה צורה, אז לא ניסיתי שוב. תחשוב למה היא נכשלת ונסה דרך אחרת, או אמור למשתמש מה לא עובד.`
    else if (lookup && prev.times >= 2) why = `כבר בדקת את זה פעמיים בדיוק באותה צורה, והתשובה לא תשתנה. ${PAUSE}`
    else if (lookup && (perTool.get(name) || 0) >= s.toolMax) why = `כבר ${s.toolMax} פעמים ${name} בהודעה הזאת. מספיק לחפש: ענה ממה שמצאת ואמור מה לא הספקת לבדוק.`
    if (why) {
      blocked++
      return why
    }
    return null
  }

  // After a call ran. Returns the pause to think, to add to this result, or ''.
  function after(name, args, text, lookup) {
    const sig = signature(name, args)
    const prev = seen.get(sig) || { times: 0, failures: 0 }
    prev.times++
    const failedNow = FAILED.test(String(text || ''))
    if (failedNow) prev.failures++
    seen.set(sig, prev)
    if (!lookup || !s.on) return ''
    perTool.set(name, (perTool.get(name) || 0) + 1)
    const got = words(text)
    let fresh = 0
    for (const w of got) if (!known.has(w)) fresh++
    const nothingNew = failedNow || (got.size >= MIN_WORDS ? fresh / got.size < STALE_NEW : prev.times > 1)
    for (const w of got) known.add(w)
    if (!nothingNew) {
      stale = 0
      paused = false
      return ''
    }
    stale++
    if (stale >= 2 && !paused) {
      paused = true
      stale = 0
      return PAUSE
    }
    // Thought about it, and the next two lookups still brought nothing: time to answer.
    if (stale >= 2 && paused) stuck = true
    return ''
  }

  return {
    check,
    after,
    get blocked() {
      return blocked
    },
    // Stop calling tools and answer: still stuck after the pause, or too many refused calls.
    shouldStop: () => s.on && (stuck || blocked >= s.stopAfter),
  }
}
