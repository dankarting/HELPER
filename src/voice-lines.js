// Lines that the code sends to Naor by itself, with no model in between: notices, restarts, failures, the TV and
// device outcomes. persona.md cannot reach these, so they are written here, once, in Helper's voice (calm, direct,
// plain spoken Hebrew, the fact first). Each line keeps every fact and number the old wording had; only the words
// around them changed. Security, money and approval wording is not here on purpose: it stays as it was.
//
// VOICE_LINES=old brings back the earlier wording of every line in this file, without a code change.
// src/voice-quality-selftest.js checks both versions: the new ones must pass the voice checks, and the old ones
// are kept so the difference stays visible.

import { spokenAgo } from './when-text.js'

export const voiceLinesOld = () => String(process.env.VOICE_LINES || '').toLowerCase() === 'old'

const q = (s) => `"${s}"`

// name: [old, new]. Each is a function of the same arguments.
export const LINES = {
  // src/scheduler.js: a scheduled check threw.
  taskFailed: [
    (what, why) => `⚠️ המשימה המתוזמנת ${q(what)} נכשלה: ${why}`,
    (what, why) => `⚠️ הבדיקה המתוזמנת ${q(what)} לא רצה: ${why}`,
  ],
  // src/scheduler.js: a source that was down works again.
  serviceBack: [
    (label) => `✅ ${label} חזר לעבוד. אני ממשיך מאיפה שהפסקתי ואעדכן אם פספסנו משהו.`,
    (label) => `${label} חזר לעבוד. ממשיך משם, ואם פספסנו משהו בינתיים אגיד לך.`,
  ],
  // src/scheduler.js: a source stopped working (plain, it is a broken connection).
  serviceDown: [
    (label, fix) => `⚠️ ${label} לא עובד כרגע, אז אני לא רואה משם דברים חדשים. ${fix}`,
    (label, fix) => `⚠️ ${label} לא עובד, אז אני לא רואה משם דברים חדשים. ${fix}`,
  ],
  serviceDownKeepTrying: ['אני ממשיך לנסות.', 'ממשיך לנסות לבד.'],
  // src/scheduler.js: watches.
  watchEnded: [
    (name, last) => `👀 המעקב ${q(name)} הגיע לסוף התקופה שקבענו וסגרתי אותו. ערך אחרון: ${last}.`,
    (name, last) => `סגרתי את המעקב ${q(name)}, נגמרה התקופה שקבענו. ערך אחרון: ${last}.`,
  ],
  watchBack: [(name) => `✅ המעקב ${q(name)} חזר לעבוד.`, (name) => `המעקב ${q(name)} חזר לעבוד.`],
  watchStuck: [
    (name) => `⚠️ המעקב ${q(name)} לא עובד כרגע: לא הצלחתי לקרוא את הדף 3 פעמים ברצף. אני ממשיך לנסות ואעדכן כשיחזור.`,
    (name) => `⚠️ המעקב ${q(name)} תקוע: 3 פעמים ברצף לא הצלחתי לקרוא את הדף. ממשיך לנסות, ואגיד כשזה חוזר.`,
  ],
  // src/index.js: commands.
  newChat: ['שיחה חדשה. הזיכרון, התזכורות והמעקבים נשארו.', 'דף חדש. מה שאני זוכר, התזכורות והמעקבים נשארו.'],
  compacted: ['סיכמתי את השיחה עד עכשיו ופיניתי מקום.', 'קיצרתי את השיחה עד עכשיו, יש מקום.'],
  nothingToCompact: ['אין מה לסכם כרגע.', 'עוד אין מה לקצר.'],
  // src/index.js: the reply may not have reached him in full.
  deliveryUnsure: [
    'לא הצלחתי לאשר שהתשובה הגיעה אליך במלואה. זה לא אומר שהפעולות שביקשת לא בוצעו. לא אבצע אותן שוב אוטומטית.',
    'לא בטוח שהתשובה האחרונה הגיעה אליך שלמה. מה שביקשת אולי כבר נעשה, אז אני לא מריץ אותו שוב לבד.',
  ],
  // src/index.js: a message of his could not be decrypted.
  unreadable: [
    (more) => `⚠️ הגיעה ממך הודעה שלא הצלחתי לפתוח (תקלת הצפנה של וואטסאפ). אם לא עניתי על משהו, שלח אותו שוב.${more}`,
    (more) => `⚠️ הודעה אחת שלך הגיעה נעולה (תקלת הצפנה של וואטסאפ) ולא הצלחתי לקרוא אותה. אם לא עניתי על משהו, תשלח שוב.${more}`,
  ],
  // src/index.js: background tasks cut by a restart.
  tasksCut: [
    (titles, many) => `${many ? 'המשימות' : 'המשימה'} ${titles} ${many ? 'נקטעו' : 'נקטעה'} כי הופעלתי מחדש. אם עדיין צריך, תבקש שוב.`,
    (titles, many) => `הופעלתי מחדש באמצע ${titles}, אז ${many ? 'הן לא הסתיימו' : 'היא לא הסתיימה'}. אם עדיין צריך, תגיד ואתחיל שוב.`,
  ],
  // src/index.js: WhatsApp was down and is back.
  whatsappBack: [
    (minutes) => `וואטסאפ היה מנותק כ-${minutes} דקות וחזר. הודעות שנשלחו לי בזמן הזה אולי לא הגיעו, אז שווה לשלוח שוב את מה שחשוב.`,
    (minutes) => `וואטסאפ היה מנותק בערך ${spokenAgo(minutes * 60)} וחזר. מה ששלחת לי בזמן הזה אולי לא הגיע, אז אם זה חשוב תשלח שוב.`,
  ],
  // src/agent.js: the model ended a turn with no text.
  emptyTurn: [
    'לא הצלחתי לסיים את הבדיקה. נסה לשאול שאלה ממוקדת יותר.',
    'נתקעתי באמצע ולא הגעתי לתשובה. תגיד לי מה הכי חשוב לך מזה ואתחיל משם.',
  ],
  // src/agent.js: a background task finished. He gets the result as from a person, not under a bold title.
  jobDone: [(name, result) => `*${name}*\n${result}`, (name, result) => `סיימתי את ${q(name)}.\n\n${result}`],
  // src/agent.js: a background task failed.
  jobFailed: [(name, why) => `המשימה ${q(name)} לא הסתיימה: ${why}`, (name, why) => `לא סיימתי את ${q(name)}: ${why}`],
  // src/inbox.js: the watchdog over his messages.
  stillWorking: ['עוד עובד על זה, לוקח יותר זמן מהרגיל. אני כאן.', 'עדיין עליו, לוקח קצת יותר זמן מהרגיל.'],
  cutMidAnswer: [
    (at, quote) => `ההודעה שלך מ-${at}${quote} הייתה באמצע טיפול כשהופעלתי מחדש. ייתכן שעניתי עליה וייתכן שלא. אם עדיין צריך, תשלח אותה שוב?`,
    (at, quote) => `הופעלתי מחדש באמצע ההודעה שלך מ-${at}${quote}, אז לא בטוח שעניתי. אם עדיין צריך, תשלח שוב.`,
  ],
  queued: [
    (at, quote) => `עוד עובד על משהו קודם, ההודעה שלך מ-${at}${quote} בתור ואני עונה עליה מיד אחריו.`,
    (at, quote) => `עוד באמצע משהו קודם. ההודעה שלך מ-${at}${quote} בתור, אני עליה מיד אחריו.`,
  ],
  stuck: [
    (at, quote) => `ההודעה שלך מ-${at}${quote} נתקעה אצלי ולא עניתי עליה. תשלח אותה שוב?`,
    (at, quote) => `ההודעה שלך מ-${at}${quote} נתקעה אצלי ולא עניתי. תשלח שוב?`,
  ],
  // src/tv-tools.js: the TV agent's outcome, shown in the chat and on the TV.
  tvDone: ['בוצע בטלוויזיה.', 'סיימתי בטלוויזיה.'],
  tvNeedUser: [(t) => `צריך אותך: ${t}`, (t) => `צריך אותך רגע: ${t}`],
  tvFailed: [(t) => `לא הצלחתי בטלוויזיה: ${t}`, (t) => `לא הלך בטלוויזיה: ${t}`],
  // src/fast-commands.js: the instant TV, PC and lights commands.
  fastDone: ['בוצע', 'סגור'],
  tvNoAnswerOn: ['המקרן לא ענה בזמן. לא ידוע אם נדלק.', 'המקרן לא ענה בזמן, אז אני לא יודע אם נדלק.'],
  tvNoAnswerOff: ['הטלוויזיה לא ענתה בזמן. לא ידוע אם כבתה.', 'הטלוויזיה לא ענתה בזמן, אז אני לא יודע אם כבתה.'],
  pcNoAnswer: ['המחשב לא ענה בזמן. לא ידוע אם כבה.', 'המחשב לא ענה בזמן, אז אני לא יודע אם כבה.'],
  // src/style.js humanError(): failures as he reads them.
  errBusy: ['המודל עמוס כרגע ולא ענה. נסה שוב בעוד דקה.', 'ספק ה-AI שלי עמוס כרגע ולא ענה. תנסה שוב עוד דקה.'],
  errService: [
    'שירות חיצוני לא ענה, אז לא הצלחתי לסיים. נסה שוב בעוד רגע.',
    'שירות חיצוני שאני צריך לזה לא ענה, אז לא סיימתי. תנסה שוב עוד רגע.',
  ],
  errUnknown: [
    'משהו השתבש ולא הצלחתי לסיים. נסה שוב, ואם זה חוזר, תגיד לי מה ביקשת.',
    'משהו נתקע אצלי ולא סיימתי. תנסה שוב, ואם זה חוזר תגיד לי מה ביקשת.',
  ],
}

// The line in force: new by default, old with VOICE_LINES=old. A function line is called with the arguments.
export function line(name, ...args) {
  const pair = LINES[name]
  if (!pair) throw new Error(`no voice line ${name}`)
  const v = pair[voiceLinesOld() ? 0 : 1]
  return typeof v === 'function' ? v(...args) : v
}
