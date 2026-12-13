// When an action almost worked (Naor, 13 Dec 2026: "אם פעולה נתקעה, בדוק אם היא כבר קרתה לפני שאתה מנסה שוב").
// A send that threw may still have gone out, and a PC command that never answered may still have run. So neither is
// retried blindly: the message to the model says to check first, and if it can't be checked, to say it is unverified.
// (The PC side of it is PC_NO_ANSWER in src/pc-bridge.js.)
// A message to the same person with the same text, within the hour, is flagged on the approval card.
import { state, save } from './store.js'

const HOUR = 3600000
const KEEP = 30

const sends = () => (state.sentAs ??= [])
const same = (a, b) => String(a || '').replace(/\s+/g, ' ').trim() === String(b || '').replace(/\s+/g, ' ').trim()

// status: 'sent' | 'unverified'
export function noteSend(jid, text, status, now = Date.now()) {
  const list = sends()
  list.push({ jid, text: String(text).slice(0, 2000), status, at: now })
  if (list.length > KEEP) list.splice(0, list.length - KEEP)
  save()
}

// The last send of this exact text to this person within the hour, or null.
export const recentSend = (jid, text, now = Date.now()) => sends().findLast((s) => s.jid === jid && now - s.at < HOUR && same(s.text, text)) || null

// The line added to the approval card when the same text already went (or may have gone) to the same person.
export function repeatWarning(jid, text, now = Date.now()) {
  const s = recentSend(jid, text, now)
  if (!s) return ''
  const min = Math.max(1, Math.round((now - s.at) / 60000))
  return s.status === 'sent' ? `שים לב: כבר שלחתי לו בדיוק את זה לפני ${min} דק'.` : `שים לב: ניסיתי לשלוח לו בדיוק את זה לפני ${min} דק', ולא אומת אם זה יצא.`
}

export const UNVERIFIED_SEND = (name) =>
  `השליחה ל-${name} לא אומתה: ייתכן שההודעה כבר יצאה. אל תשלח שוב מעצמך. אם אפשר, בדוק קודם בצ'אט איתו אם היא שם; אם אי אפשר לבדוק, תגיד לנאור שהשליחה לא אומתה ותשאל אם לשלוח שוב.`

