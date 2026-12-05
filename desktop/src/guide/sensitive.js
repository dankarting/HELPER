// Never point at a password, card, code or ID field. Enforced here, in code: a prompt is not a safety line, and a
// replayed walkthrough uses no model at all. Looks at the control's name and type only, never at what is in it.
// Idea from NŪS Desktop (MIT, see NOTICE.md); the Hebrew words are HELPER's.
'use strict'

const FIELD_TYPES = new Set(['edit', 'combobox', 'textbox', 'password', 'document'])
const EN = /\b(password|passcode|passwd|pwd|pin|cvv|cvc|ssn|passport|otp|iban)\b|\b(?:card|credit|debit|account|routing|social security|national id|government id|tax id|driver.?s? licen[cs]e)\s*(?:number|no|num)?\b|\b(?:security|verification|one time|2fa|auth(?:entication)?)\s*code\b/
const HE = /סיסמ|סיסמא|קוד\s*(?:סודי|אימות|אבטחה|חד.?פעמי|כניסה)|מספר\s*(?:כרטיס|חשבון|זהות|דרכון)|כרטיס\s*(?:אשראי|חיוב)|תעודת\s*זהות|ת"ז|ת״ז|תוקף\s*כרטיס|שלוש\s*ספרות|3\s*ספרות|קוד\s*סודי|מספר\s*סניף/

function sensitiveTarget(el) {
  if (!el) return false
  if (el.isPassword === true || el.sensitive === true) return true
  const type = String(el.type || '').toLowerCase()
  if (type && !FIELD_TYPES.has(type)) return false
  const text = [el.name, el.label, el.automationId].filter(Boolean).join(' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ').toLowerCase()
  return EN.test(text) || HE.test(text)
}

module.exports = { sensitiveTarget }
