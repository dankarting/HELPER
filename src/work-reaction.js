// How a WhatsApp message shows that Helper is working on it.
// A person doesn't stamp a check mark on every message: a quick answer needs no sign at all, and a slow one
// gets a thinking face that comes off once the answer lands.
//   always (default; Naor, 13 Dec 2026: "תחזיר את התגובות, זה היה נחמד"): 🤔 at once and ✅ after the answer.
//   slow: 🤔 only if the turn is still running after `delayMs`; removed when it ends.
//   off: no reaction from here (an emoji the model picks as its answer still goes through).
export const MODES = ['slow', 'always', 'off']
export const SLOW_AFTER_MS = 6000

export function workReaction({ mode = 'always', react, delayMs = SLOW_AFTER_MS, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const m = MODES.includes(mode) ? mode : 'always'
  const put = (emoji) => Promise.resolve().then(() => react(emoji)).catch(() => {})
  let shown = false
  let timer = null
  let done = false
  if (m === 'always') {
    shown = true
    put('🤔')
  } else if (m === 'slow') {
    timer = setTimer(() => {
      timer = null
      if (done) return
      shown = true
      put('🤔')
    }, delayMs)
    timer?.unref?.()
  }
  const stopTimer = () => {
    if (timer) clearTimer(timer)
    timer = null
  }
  return {
    // The model reacted with its own emoji: that reaction stays, so nothing more from here.
    yield() {
      done = true
      stopTimer()
    },
    // The turn ended. answered: an answer was sent.
    finish(answered) {
      if (done) return Promise.resolve()
      done = true
      stopTimer()
      if (m === 'always') return put(answered ? '✅' : '')
      return shown ? put('') : Promise.resolve()
    },
  }
}
