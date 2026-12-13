// node src/burst-selftest.js: messages he sends in a row are answered once, together. Offline, with a fake clock.
import { createBurst, joinTexts, textsOf } from './burst.js'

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

// He deletes a message before it is answered: it is taken out, and the next one gets its own turn.
{
  const c = clock()
  const b = createBurst({ quietMs: 1500, maxMs: 6000, ...c })
  const a = b.add(msg('תזמין פיצה', { msgId: 'A' }))
  const d = b.add(msg('בעצם לא משנה', { msgId: 'D' }))
  ok(b.dropId('D') === d && d.revoked === true, 'a waiting message is found by its id and marked')
  ok(b.dropId('D') === null && b.dropId('Z') === null && b.dropId(undefined) === null, 'unknown or already gone: nothing')
  const g = await b.take(a)
  ok(g.length === 1 && g[0] === a, 'the deleted one is not answered with the one before it')
  ok((await b.take(d)) === null, 'and its own turn finds nothing to answer')
}
{
  const c = clock()
  const b = createBurst({ quietMs: 1500, maxMs: 6000, ...c })
  const a = b.add(msg('תזמין פיצה', { msgId: 'A' }))
  c.at(500, () => b.dropId('A'))
  c.at(800, () => b.add(msg('תזמין סושי', { msgId: 'B' })))
  ok((await b.take(a)) === null, 'deleted while its turn waited for the rest: not answered')
  ok(b.size() === 1, 'the message after it still waits for its own turn')
}

// Photos sent in a row (pages of one worksheet) join, with his words, up to maxPhotos per turn.
{
  const c = clock()
  const b = createBurst({ quietMs: 1500, maxMs: 6000, maxPhotos: 2, ...c })
  const p1 = b.add(msg('', { photo: true, media: true }))
  b.add(msg('', { photo: true, media: true }))
  const w = b.add(msg('תפתור לי'))
  const p3 = b.add(msg('', { photo: true, media: true }))
  const g = await b.take(p1)
  ok(g.length === 3 && g[2] === w && joinTexts(g) === 'תפתור לי', 'two photos and his words: one turn')
  const g2 = await b.take(p3)
  ok(g2.length === 1 && g2[0] === p3, 'the photo past the limit starts the next turn')
}

// A file (or voice note) and his words about it are one turn; a second file, or a photo, starts the next one.
{
  const c = clock()
  const b = createBurst({ quietMs: 1500, maxMs: 6000, ...c })
  const pdf = b.add(msg('', { media: true }))
  b.add(msg('תסכם לי'))
  const pdf2 = b.add(msg('', { media: true }))
  const ph = b.add(msg('', { media: true, photo: true }))
  const g = await b.take(pdf)
  ok(g.length === 2 && joinTexts(g) === 'תסכם לי', 'a file and what to do with it: one turn')
  ok((await b.take(pdf2)).length === 1, 'a second file: its own turn')
  ok((await b.take(ph))?.[0] === ph, 'a photo after a file: its own turn too')
}
{
  const c = clock()
  const b = createBurst({ quietMs: 1500, maxMs: 6000, ...c })
  const w = b.add(msg('תקשיב לזה'))
  const voice = b.add(msg('', { media: true }))
  const g = await b.take(w)
  ok(g.length === 2 && g[1] === voice, 'words, then the voice note they are about: one turn')
}

// Messages written while it was off join each other, and not the first one written after it came back.
{
  const c = clock()
  const b = createBurst({ quietMs: 1500, maxMs: 6000, ...c })
  const l1 = b.add(msg('תזכיר לי לקנות חלב', { group: '0:late' }))
  b.add(msg('וגם ביצים', { group: '0:late' }))
  const now = b.add(msg('אתה פה?', { group: 0 }))
  const g = await b.take(l1)
  ok(g.length === 2 && joinTexts(g) === 'תזכיר לי לקנות חלב\nוגם ביצים', 'the late messages: one turn')
  ok((await b.take(now))?.[0] === now, 'the message after it came back: its own turn')
}

// The same message twice in a row is one request; the same words later in the turn are kept.
{
  const g = [{ text: 'מה מזג האוויר מחר?' }, { text: 'מה מזג האוויר מחר? ' }, { text: 'ובחיפה' }, { text: '' }]
  ok(joinTexts(g) === 'מה מזג האוויר מחר?\nובחיפה' && textsOf(g).length === 2, 'a double send counts once')
  ok(textsOf([{ text: 'כן' }, { text: 'לא' }, { text: 'כן' }]).length === 3, 'not consecutive: kept')
}

// He corrects a message still waiting its turn: it is answered with the new words, its notes kept.
{
  const b = createBurst({ quietMs: 0 })
  const a = b.add({ text: '[ענה על: משהו]\nתזמין לשלושה', msgId: 'A', group: 1, joinable: true })
  ok(b.editId('A', (was) => was.slice(0, was.indexOf('\n') + 1) + 'תזמין לארבעה') === a && a.text === '[ענה על: משהו]\nתזמין לארבעה', 'edited in place')
  ok(b.editId('B', (w) => w) === null, 'not waiting: null')
  ok((await b.take(a))?.[0].text.endsWith('לארבעה') && b.editId('A', (w) => w) === null, 'once taken, an edit is a message of its own')
}

console.log(`${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
