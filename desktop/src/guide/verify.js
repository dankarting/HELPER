// Between "the model said" and "the ring moves": rect conversions, matching a model box with what Windows UI
// Automation reports, "did the screen change", and "was that click on the target". Pure functions.
// Idea and thresholds from NŪS Desktop (MIT, see NOTICE.md); tokens here understand Hebrew.
'use strict'

const CHANGE_THRESHOLD = 6   // hamming bits out of 256

/** Physical rect {x,y,w,h} → fractions of the captured screen. */
function normRect(rect, cap) {
  return { x: (rect.x - cap.origin.x) / cap.pxWidth, y: (rect.y - cap.origin.y) / cap.pxHeight, w: rect.w / cap.pxWidth, h: rect.h / cap.pxHeight }
}

/** Fractions of the captured screen → physical rect. */
function physRect(box, cap) {
  return { x: Math.round(cap.origin.x + box.x * cap.pxWidth), y: Math.round(cap.origin.y + box.y * cap.pxHeight), w: Math.round(box.w * cap.pxWidth), h: Math.round(box.h * cap.pxHeight) }
}

function tokens(s) {
  return String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(/\s+/).filter((t) => t.length > 1)
}

// Hebrew glues ה ו ב ל מ ש כ to the front of a word: "הכפתור" and "כפתור" are the same control. Only one letter, and
// only when what is left is still a word, so "שמור" never turns into "מור".
const PREFIX = /^[הובלמשכ]/
const sameWord = (a, b) => a === b || (PREFIX.test(a) && a.length > 3 && a.slice(1) === b) || (PREFIX.test(b) && b.length > 3 && b.slice(1) === a)

/** Share of the shorter token set found in the other. */
function tokenOverlap(a, b) {
  const ta = [...new Set(tokens(a))], tb = [...new Set(tokens(b))]
  if (!ta.length || !tb.length) return 0
  const [small, big] = ta.length <= tb.length ? [ta, tb] : [tb, ta]
  let hit = 0
  for (const t of small) if (big.some((u) => sameWord(t, u))) hit++
  return hit / small.length
}

function iou(a, b) {
  if (!a || !b) return 0
  const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y)
  const x2 = Math.min(a.x + a.w, b.x + b.w), y2 = Math.min(a.y + a.h, b.y + b.h)
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1)
  const union = a.w * a.h + b.w * b.h - inter
  return union > 0 ? inter / union : 0
}

const center = (r) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 })
const inside = (p, r) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h

/**
 * A validated model target → { rect, name, type, automationId, source, verified } or null.
 * elements: Windows' controls [{id, name, type, automationId, rect}] (physical px).
 * For a box: the smallest listed control under its centre, or one whose name matches the label, confirms it;
 * otherwise the model's own box is used and marked unverified (the bubble says "best guess").
 */
function reconcile(target, elements, cap) {
  if (!target) return null
  const els = (elements || []).filter((e) => e && e.rect)
  if (target.kind === 'element') {
    const el = els.find((e) => Number(e.id) === Number(target.id))
    return el ? { rect: el.rect, name: el.name || '', type: el.type || '', automationId: el.automationId || '', source: 'element', verified: true } : null
  }
  if (target.kind !== 'bbox' || !cap) return null
  const box = physRect(target, cap)
  const c = center(box)
  const label = target.label || ''
  const under = els.filter((e) => inside(c, e.rect)).sort((a, b) => a.rect.w * a.rect.h - b.rect.w * b.rect.h)[0]
  if (under && ((label && tokenOverlap(under.name, label) >= 0.5) || iou(under.rect, box) >= 0.3)) {
    return { rect: under.rect, name: under.name || label, type: under.type || '', automationId: under.automationId || '', source: 'under', verified: true }
  }
  if (label) {
    const named = els.filter((e) => tokenOverlap(e.name, label) >= 0.6 && iou(e.rect, box) >= 0.3)[0]
    if (named) return { rect: named.rect, name: named.name || label, type: named.type || '', automationId: named.automationId || '', source: 'named', verified: true }
  }
  return { rect: box, name: label, type: '', automationId: '', source: 'model', verified: false }
}

/** 16x16 grayscale mean hash of a BGRA bitmap (Electron's toBitmap()) → 32 bytes. */
function bitmapHash(buf, w = 16, h = 16) {
  const n = w * h
  const gray = new Float32Array(n)
  let sum = 0
  for (let i = 0; i < n; i++) {
    const o = i * 4
    const g = 0.114 * buf[o] + 0.587 * buf[o + 1] + 0.299 * buf[o + 2]
    gray[i] = g; sum += g
  }
  const mean = sum / n
  const out = new Uint8Array(Math.ceil(n / 8))
  for (let i = 0; i < n; i++) if (gray[i] > mean) out[i >> 3] |= 1 << (i & 7)
  return out
}

function hamming(a, b) {
  if (!a || !b || a.length !== b.length) return 256
  let d = 0
  for (let i = 0; i < a.length; i++) { let x = a[i] ^ b[i]; while (x) { d += x & 1; x >>= 1 } }
  return d
}

/** prev/next: { whole, crop } hashes. Unknown counts as changed. */
function screenChanged(prev, next, threshold = CHANGE_THRESHOLD) {
  if (!prev || !next) return true
  if (prev.crop && next.crop && hamming(prev.crop, next.crop) > threshold) return true
  return hamming(prev.whole, next.whole) > threshold
}

/** A click counts when it lands within the target's radius (physical px). */
function clickHits(point, rect) {
  if (!point || !rect) return false
  const c = center(rect)
  const r = Math.max(24, Math.hypot(rect.w, rect.h) / 2 + 12)
  return Math.hypot(point.x - c.x, point.y - c.y) <= r
}

module.exports = { normRect, physRect, tokens, tokenOverlap, iou, reconcile, bitmapHash, hamming, screenChanged, clickHits, CHANGE_THRESHOLD }
