// node src/burst-selftest.js: messages he sends in a row are answered once, together. Offline, with a fake clock.
import { createBurst, joinTexts } from './burst.js'

let passed = 0
let failed = 0
const ok = (cond, name) => {
  if (cond) passed++
  else {
    failed++
    console.log(`FAIL  ${name}`)
  }
}

// A fake clock: sleep advances time and lets the test drop messages in "during" the wait.
function clock() {
  let t = 1000
  const during = []
  return {
    now: () => t,
    sleep: async (ms) => {
      const until = t + ms
      while (during.length && during[0].at <= until) {
        const d = during.shift()
        t = d.at
        d.fn()
      }
      t = until
    },
    at: (offset, fn) => during.push({ at: t + offset, fn }) && during.sort((a, b) => a.at - b.at),
    advance: (ms) => (t += ms),
  }
}
const msg = (text, extra = {}) => ({ text, joinable: true, group: 0, ...extra })

// One message alone: answered after the quiet moment, by itself.
{
  const c = clock()
  const b = createBurst({ quietMs: 1500, maxMs: 6000, ...c })
  const a = b.add(msg('מה נשמע'))
  const t0 = c.now()
  const g = await b.take(a)
  ok(g.length === 1 && g[0] === a, 'a single message is answered alone')
  ok(c.now() - t0 === 1500, 'after one quiet moment')
  ok(b.size() === 0, 'and leaves nothing waiting')
}

// Three in a row: one turn, all three, in order; the later ones then find themselves answered.
{
  const c = clock()
  const b = createBurst({ quietMs: 1500, maxMs: 6000, ...c })
  const a = b.add(msg('תקשיב'))
  let m2, m3
  c.at(700, () => (m2 = b.add(msg('צריך שתזמין לי'))))
  c.at(1400, () => (m3 = b.add(msg('פיצה מהמקום של אתמול'))))
  const g = await b.take(a)
  ok(g.length === 3 && g[1] === m2 && g[2] === m3, 'three messages in a row are one turn, in order')
  ok(joinTexts(g) === 'תקשיב\nצריך שתזמין לי\nפיצה מהמקום של אתמול', 'joined one per line')
  ok((await b.take(m2)) === null && (await b.take(m3)) === null, 'the later ones are not answered again')
}

// A message already waiting from long ago (while a turn ran) joins without any extra wait.
{
  const c = clock()
  const b = createBurst({ quietMs: 1500, maxMs: 6000, ...c })
  const a = b.add(msg('ראשון'))
  const n = b.add(msg('שני'))
  c.advance(30000)
  const t0 = c.now()
  const g = await b.take(a)
  ok(g.length === 2 && g[1] === n && c.now() === t0, 'messages that queued during a long turn join at once')
}

// The wait never passes maxMs, however he keeps typing.
{
  const c = clock()
  const b = createBurst({ quietMs: 1500, maxMs: 6000, ...c })
  const a = b.add(msg('1'))
  for (let k = 1; k <= 20; k++) c.at(k * 1000, () => b.add(msg(String(k + 1))))
  const t0 = c.now()
  const g = await b.take(a)
  ok(c.now() - t0 <= 6000, 'the wait is capped')
  ok(g.length >= 2 && g.length <= 7, 'and takes what arrived by then')
}

// Not joinable (media, a voice note, a location) stops the join and is answered alone, with no wait.
{
  const c = clock()
  const b = createBurst({ quietMs: 1500, maxMs: 6000, ...c })
  const a = b.add(msg('תסתכל על זה'))
  const pic = b.add(msg('', { joinable: false }))
  const after = b.add(msg('מה אתה אומר?'))
  const g = await b.take(a)
  ok(g.length === 1 && g[0] === a, 'a photo between messages is not swallowed into the text turn')
  const t0 = c.now()
  const gp = await b.take(pic)
  ok(gp.length === 1 && gp[0] === pic && c.now() === t0, 'the photo gets its own turn, with no wait')
  const ga = await b.take(after)
  ok(ga.length === 1 && ga[0] === after, 'and the message after it its own')
}

// A stop between messages: messages from before and after it are never joined.
{
  const c = clock()
  const b = createBurst({ quietMs: 1500, maxMs: 6000, ...c })
  const a = b.add(msg('תזמין לי מונית', { group: 1 }))
  const n = b.add(msg('לבית של סבתא', { group: 2 }))
  const g = await b.take(a)
  ok(g.length === 1 && g[0] === a, 'a message after a stop starts a new turn')
  b.drop(n)
  ok(b.size() === 0 && (await b.take(n)) === null, 'a dropped message is gone')
}

// quietMs 0 turns joining off.
{
  const c = clock()
  const b = createBurst({ quietMs: 0, ...c })
  const a = b.add(msg('א'))
  b.add(msg('ב'))
  const t0 = c.now()
  const g = await b.take(a)
  ok(g.length === 1 && c.now() === t0, 'quietMs 0: every message alone, no wait')
}

console.log(`${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
