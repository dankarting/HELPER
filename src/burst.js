// WhatsApp messages written in a row ("תקשיב" / "צריך שתזמין לי" / "פיצה מהמקום של אתמול") are one thought.
// A person reads them all and answers once; a bot answers each. This keeps the waiting messages, and when a turn
// starts it waits a short quiet moment for the rest, then hands back every message to answer together.
// Pure apart from the clock: the caller passes sleep and now in tests.

export function createBurst({ quietMs = 1500, maxMs = 6000, maxPhotos = 5, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now } = {}) {
  let waiting = []
  // item.photo: a photo, which may join too (several pages of one worksheet), up to maxPhotos in one turn.
  const fits = (first, next, photos) => next.joinable && next.group === first.group && !(next.photo && photos >= maxPhotos)
  // The items from index i that would be answered together with waiting[i].
  const run = (i) => {
    const group = [waiting[i]]
    let photos = waiting[i].photo ? 1 : 0
    for (let j = i + 1; j < waiting.length && fits(waiting[i], waiting[j], photos); j++) {
      group.push(waiting[j])
      if (waiting[j].photo) photos++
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
export const joinTexts = (group) => group.map((g) => String(g.text || '').trim()).filter(Boolean).join('\n')
