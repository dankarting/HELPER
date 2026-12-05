'use strict'
let picking = false, start = null, box = null, ringTimer = null

function clear() {
  document.body.innerHTML = ''
  document.body.className = ''
  picking = false
  box = null
}

helper.on('overlay', (o) => {
  if (o.mode === 'clear') return clear()
  if (o.mode === 'guide-clear') return document.querySelectorAll('.gbox, .gcard').forEach((e) => e.remove())
  if (o.mode === 'guide') {
    // The guide: a box around the one control to press, and a card saying what and why. Nothing is clicked here.
    document.querySelectorAll('.gbox, .gcard').forEach((e) => e.remove())
    const pad = 6
    const b = document.createElement('div')
    b.className = 'gbox' + (o.verified ? '' : ' guess')
    b.style.left = (o.x - pad) + 'px'; b.style.top = (o.y - pad) + 'px'
    b.style.width = (o.w + 2 * pad) + 'px'; b.style.height = (o.h + 2 * pad) + 'px'
    document.body.appendChild(b)
    const c = document.createElement('div')
    c.className = 'gcard'
    for (const [cls, t] of [['k', o.kicker], ['i', o.instruction], ['w', o.why], ['h', o.hint]]) {
      if (!t) continue
      const d = document.createElement('div')
      d.className = cls
      d.textContent = t
      c.appendChild(d)
    }
    document.body.appendChild(c)
    // Below the box when there is room, else above it; kept inside the screen.
    const cw = c.offsetWidth, ch = c.offsetHeight, W = window.innerWidth, H = window.innerHeight
    let top = o.y + o.h + pad + 12
    if (top + ch > H - 8) top = Math.max(8, o.y - pad - 12 - ch)
    let left = Math.min(Math.max(8, o.x + o.w / 2 - cw / 2), W - cw - 8)
    c.style.left = left + 'px'; c.style.top = top + 'px'
    return
  }
  if (o.mode === 'ring') {
    document.querySelectorAll('.ring, .label').forEach((e) => e.remove())
    const r = document.createElement('div')
    r.className = 'ring'
    r.style.left = o.x + 'px'
    r.style.top = o.y + 'px'
    document.body.appendChild(r)
    if (o.label) {
      const l = document.createElement('div')
      l.className = 'label'
      l.style.left = o.x + 'px'
      l.style.top = o.y + 'px'
      l.textContent = o.label
      document.body.appendChild(l)
    }
    clearTimeout(ringTimer)
    ringTimer = setTimeout(() => document.querySelectorAll('.ring, .label').forEach((e) => e.remove()), 12000)
  }
  if (o.mode === 'pick') {
    clear()
    picking = true
    document.body.className = 'pick'
    const h = document.createElement('div')
    h.className = 'hint'
    h.textContent = 'לחיצה על משהו, או גרירה סביבו · Esc לביטול'
    document.body.appendChild(h)
  }
})

document.addEventListener('mousedown', (e) => {
  if (!picking) return
  start = { x: e.clientX, y: e.clientY }
  box = document.createElement('div')
  box.className = 'box'
  document.body.appendChild(box)
  move(e)
})
function move(e) {
  if (!picking || !start || !box) return
  const x = Math.min(start.x, e.clientX), y = Math.min(start.y, e.clientY)
  box.style.left = x + 'px'; box.style.top = y + 'px'
  box.style.width = Math.abs(e.clientX - start.x) + 'px'; box.style.height = Math.abs(e.clientY - start.y) + 'px'
}
document.addEventListener('mousemove', move)
document.addEventListener('mouseup', (e) => {
  if (!picking || !start) return
  let x = Math.min(start.x, e.clientX), y = Math.min(start.y, e.clientY)
  let w = Math.abs(e.clientX - start.x), h = Math.abs(e.clientY - start.y)
  if (w < 12 && h < 12) {   // a click: a box around the spot
    x = start.x - 70; y = start.y - 45; w = 140; h = 90
    box.style.left = x + 'px'; box.style.top = y + 'px'; box.style.width = w + 'px'; box.style.height = h + 'px'
  }
  picking = false
  start = null
  document.body.className = ''
  document.querySelectorAll('.hint').forEach((n) => n.remove())
  helper.send('mark', { x, y, width: w, height: h })
})
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && picking) { clear(); helper.send('mark-cancel') }
})
