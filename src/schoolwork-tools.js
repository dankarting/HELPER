// The model's handle on the homework list (src/schoolwork.js). Reading it never needs approval. "done" only marks
// the item in Helper's own list, on his word; nothing is changed in Classroom, Webtop or a group.
import * as schoolwork from './schoolwork.js'
import * as groups from './groups.js'
import { saveSettings } from './config.js'
import { obj } from './tool-helpers.js'

const nums = (list) => [].concat(list || []).map(Number).filter(Number.isInteger)
const OFF = 'מעקב שיעורי הבית עוד לא הופעל. כשהוא מבקש ("תפעיל מעקב שיעורי בית"): action=turn_on. עד אז אפשר classroom_assignments ל-Classroom בלבד.'

export const schoolworkTools = [
  {
    name: 'school_homework',
    description:
      'שיעורי בית ומטלות פתוחות מכל מקורות בית הספר יחד: Classroom, Webtop וקבוצות הוואטסאפ של בית הספר שהוא בחר. ' +
      'list = מה פתוח עכשיו, עם מועד, מקור, כמה בטוח, ומה לא נבדק ("מה יש לי להגיש?", "יש שיעורי בית?"). ' +
      'status = אילו מקורות מחוברים, מתי נבדקו, ומה חסר. done = הוא אמר שסיים מטלה (לפי מספר, או "עשיתי" / "סיימתי את המתמטיקה"): מסומן רק אצל Helper ובגיליון ב-V. ' +
      'undo = להחזיר מטלה שסומנה בטעות. forget = למחוק את כל מה שנשמר (רק כשהוא מבקש). ' +
      'groups = אילו קבוצות וואטסאפ של בית הספר נקראות, ואילו נראות של בית הספר ולא נקראות. watch = להתחיל לקרוא קבוצת כיתה/מקצוע שהוא ביקש (group = חלק מהשם). ' +
      'unwatch = להפסיק לקרוא אותה לשיעורי בית. turn_on = להפעיל את המעקב, רק כשהוא ביקש במפורש. site = הקישור לאתר שיעורי הבית (רשימה לפי מקצוע ותאריך, רק בשבילו: לא לשלוח לאף אחד אחר). ' +
      'אסור להגיד "אין שיעורי בית" כשמקור לא נבדק: להגיד מה לא נבדק.',
    parameters: obj(
      {
        action: { type: 'string', enum: ['list', 'status', 'done', 'undo', 'forget', 'groups', 'watch', 'unwatch', 'turn_on', 'site'] },
        group: { type: 'string', description: 'watch/unwatch: שם הקבוצה או חלק ממנו, למשל "יב 3" או "מתמטיקה"' },
        items: { type: 'array', items: { type: 'number' }, description: 'done/undo: מספרי המטלות מהרשימה' },
        said: { type: 'string', description: 'מה שהוא אמר, למשל "עשיתי מתמטיקה" או "סיימתי את 3"' },
      },
      ['action']
    ),
    async run({ action, items, said, group }) {
      if (action === 'status') return schoolwork.statusText()
      if (action === 'turn_on') return turnOn()
      if (action === 'groups') return groupsText()
      if (action === 'watch') return watch(group)
      if (action === 'unwatch') return unwatch(group)
      if (action === 'site') return siteText()
      if (!schoolwork.enabled()) return OFF
      if (action === 'list') return schoolwork.summaryText()
      if (action === 'done') return (items && nums(items).length) ? schoolwork.markDone(nums(items)) : schoolwork.markSaidDone(said || 'עשיתי')
      if (action === 'undo') return schoolwork.reopen(nums(items))
      if (action === 'forget') return schoolwork.forget()
      return 'פעולה לא מוכרת'
    },
  },
]

// He asked to turn it on: SCHOOLWORK=on in .env (applied at once and kept after a restart), and group reading if it is
// off, since the school groups are half of what this list is for.
function turnOn() {
  const lines = []
  if (!schoolwork.enabled()) {
    saveSettings({ SCHOOLWORK: 'on' })
    lines.push('הפעלתי את מעקב שיעורי הבית: Classroom, Webtop וקבוצות בית הספר שתבחר, ברשימה אחת.')
  } else lines.push('מעקב שיעורי הבית כבר פעיל.')
  if (!groups.groupsOn()) lines.push(groups.setEnabled(true))
  lines.push(groupsText())
  if (schoolwork.siteLink()) lines.push(`האתר: ${schoolwork.siteLink()}`)
  return lines.join('\n\n')
}

function groupsText() {
  const watched = groups.schoolGroupQueries()
  const suggestions = groups.groupsOn() ? groups.schoolGroupSuggestions() : []
  const lines = [watched.length ? `קבוצות בית הספר שאני קורא לשיעורי בית: ${watched.join(', ')}` : 'עוד לא נבחרה אף קבוצה של בית הספר.']
  if (!groups.groupsOn()) lines.push('קריאת הקבוצות כבויה. "תפעיל מעקב שיעורי בית" מפעיל גם אותה.')
  if (suggestions.length) lines.push(`קבוצות שנראות של בית הספר ואני לא קורא: ${suggestions.join(', ')}. להוסיף? "תעקוב אחרי קבוצת ..."`)
  return lines.join('\n')
}

function watch(group) {
  const q = String(group || '').trim()
  if (!q) return 'איזו קבוצה? תגיד חלק מהשם שלה.'
  const r = groups.watchSchoolGroup(q)
  if (r.unknown) return `לא מצאתי קבוצה בשם "${q}" בוואטסאפ שלך.${groups.groupsOn() ? '' : ' (קריאת הקבוצות כבויה, אז אני עוד לא מכיר את השמות. "תפעיל מעקב שיעורי בית" מפעיל אותה.)'}`
  if (r.already) return `כבר קורא את "${q}" לשיעורי בית.`
  return `מעכשיו אני קורא את ${r.added.join(', ')} ומוסיף משם שיעורי בית, מבחנים ומטלות לרשימה. אני רק קורא, לא כותב בקבוצה.${schoolwork.enabled() ? '' : ' (המעקב עצמו עוד כבוי: "תפעיל מעקב שיעורי בית".)'}`
}

function unwatch(group) {
  const q = String(group || '').trim()
  if (!q) return 'איזו קבוצה להפסיק לקרוא?'
  const removed = groups.unwatchSchoolGroup(q)
  return removed.length ? `הפסקתי לקרוא לשיעורי בית: ${removed.join(', ')}.` : `לא קראתי קבוצה בשם "${q}" לשיעורי בית.`
}

function siteText() {
  const link = schoolwork.siteLink()
  if (!link) return 'אתר שיעורי הבית כבוי (SCHOOLWORK_SITE=off) או שהשרת עוד לא עלה.'
  return `אתר שיעורי הבית, לפי מקצוע ותאריך, עם המקור של כל מטלה: ${link}\nהקישור אישי ופותח רק את הדף הזה. לא לשתף אותו.`
}
