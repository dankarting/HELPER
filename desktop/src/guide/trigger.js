// Which asks are "guide me on the screen" and what the task is. Only explicit ones: "תראה לי איך…",
// "תדריך אותי…", "איפה לוחצים כדי…". A plain "איך עושים X" stays a question for the brain.
'use strict'

const RULES = [
  /^(?:תראה|תראי|הראה|תראו)\s+לי\s+(?:איך|איפה)\s+(.+)$/,
  /^(?:תדריך|תדריכי|תנחה|תנחי|תלמד|תלמדי|תוביל|תובילי)\s+אותי\s+(?:איך\s+)?(.+)$/,
  /^(?:הדרכה|מצב\s+הדרכה)\s*[:,-]?\s*(.+)$/,
  /^איפה\s+(?:לוחצים|ללחוץ|אני\s+לוחץ)\s+(?:כדי\s+|בשביל\s+)?(.+)$/,
  /^(?:guide\s+me|show\s+me\s+how|walk\s+me\s+through)\s+(?:to\s+|how\s+to\s+)?(.+)$/i,
]

function guideTask(text) {
  const t = String(text || '').trim().replace(/^(?:הלפר|helper)[,\s]+/i, '').replace(/[?.!\s]+$/, '')
  for (const re of RULES) {
    const m = t.match(re)
    if (m && m[1] && m[1].trim().length >= 3) return m[1].trim()
  }
  return null
}

module.exports = { guideTask }
