// WhatsApp messages written in a row ("תקשיב" / "צריך שתזמין לי" / "פיצה מהמקום של אתמול") are one thought.
// A person reads them all and answers once; a bot answers each. This keeps the waiting messages, and when a turn
// starts it waits a short quiet moment for the rest, then hands back every message to answer together.
// Pure apart from the clock: the caller passes sleep and now in tests.

export function createBurst({ quietMs = 1500, maxMs = 6000, maxPhotos = 5, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now } = {}) {
  let waiting = []
  // item.media: it carries a file, voice note or video; item.photo: that it is a photo. A turn takes his words with
  // either photos (several pages of one worksheet, up to maxPhotos) or one other file ("[PDF]" + "תסכם לי").
  const fits = (first, next, photos, other) =>
    next.joinable && next.group === first.group && (!next.media || (next.photo ? !other && photos < maxPhotos : !other && !photos))
  // The items from index i that would be answered together with waiting[i].
  const run = (i) => {
    const group = []
    let photos = 0
    let other = false
    for (let j = i; j < waiting.length && (j === i || fits(waiting[i], waiting[j], photos, other)); j++) {
      group.push(waiting[j])
      if (waiting[j].photo) photos++
      else if (waiting[j].media) other = true
    }
    return group
  }
  return {
    // item: { joinable, group } and anything else the caller keeps on it. group: messages of different groups
    // (e.g. before and after a stop) are never joined.
    add(item) {
      item.at = now()
      waiting.push(item)
      return item
    },
    // Forget an item that will not be answered (it was stopped).
    drop(item) {
      waiting = waiting.filter((x) => x !== item)
    },
    // When this item's turn starts. null: an earlier turn already answered it together with its own message.
    // Otherwise the items to answer in this turn, this one first, in the order they came.
    async take(item) {
      if (!waiting.includes(item)) return null
      if (!item.joinable || quietMs <= 0) {
        this.drop(item)
        return [item]
      }
      const start = now()
      for (;;) {
        const i = waiting.indexOf(item)
        // Deleted by him while its turn waited for the rest: not answered; the messages after it get their own turn.
        if (i < 0) return null
        const last = run(i).at(-1).at
        const left = Math.min(quietMs - (now() - last), maxMs - (now() - start))
        if (left <= 0) break
        await sleep(left)
      }
      const i = waiting.indexOf(item)
      if (i < 0) return null
      const group = run(i)
      waiting = waiting.filter((x) => !group.includes(x))
      return group
    },
    // He corrected a message that is still waiting its turn: it is answered as corrected, once, with no note
    // about an edit. rewrite(oldText) -> new text. null when that message is not waiting (already answered).
    editId(msgId, rewrite) {
      const item = waiting.find((x) => msgId && x.msgId === msgId && !x.revoked)
      if (!item) return null
      item.text = rewrite(String(item.text || ''))
      return item
    },
    // A message he deleted before its turn: taken out by its id, and marked so its turn knows. The item, or null.
    dropId(msgId) {
      const item = waiting.find((x) => msgId && x.msgId === msgId)
      if (!item) return null
      item.revoked = true
      this.drop(item)
      return item
    },
    size: () => waiting.length,
  }
}

// The text of a joined turn: each message on its own line, as he wrote them.
// His words in a joined turn, in order. The same message sent twice in a row (a double tap, or a resend when the
// first looked stuck) counts once, so it is not answered as two requests.
export const textsOf = (group) =>
  group.map((g) => String(g.text || '').trim()).filter((t, i, all) => t && t !== all[i - 1])
export const joinTexts = (group) => textsOf(group).join('\n')
