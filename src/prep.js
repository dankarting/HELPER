// "כבר הכנתי": what Helper does on its own before the day starts, so the morning message can say it is done.
// Today it is one thing: for each of today's calendar events that has a place, it works out the drive there from
// where he is and sets him a reminder to leave in time. Only his own reminders, nothing sent to anyone, no AI model:
// two free lookups per event (OpenStreetMap for the address, the public OSRM router for the drive).
// A reminder whose time falls in quiet hours, or one he already has around that event, is skipped. He cancels one
// like any other reminder. PREP=off turns it off.
import { state, save, newId } from './store.js'
import { config } from './config.js'
import { calendarOn, listEventsFull } from './calendar.js'
import { inQuietHours } from './outbox.js'
import { weatherToday } from './services.js'
import { styleGuardOn } from './style.js'
import { briefMinutes } from './monitoring/delivery.js'

const MAX_EVENTS = 3
const BUFFER_MIN = 10 // spare minutes on top of the drive
const UA = { 'User-Agent': 'Helper personal assistant (local)' }
const hhmm = (d) => new Date(d).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })

export const prepOn = () => config.prep

// "ל" + the event's title: glued to a Hebrew word ("לאימון"), with a hyphen before Latin letters or digits
// ("ל-Zoom", "ל-10K"), as people write it. STYLE_GUARD=off glues it as before.
export const toTitle = (title) => {
  const t = String(title || '').trim()
  return !styleGuardOn() || /^[\u05d0-\u05ea]/.test(t) ? `ל${t}` : `ל-${t}`
}

async function json(url, fetchFn) {
  const res = await fetchFn(url, { headers: UA, signal: AbortSignal.timeout(10000) })
  if (!res.ok) throw new Error(`${res.status}`)
  return res.json()
}

// OpenStreetMap's public geocoder asks for at most one request a second.
let lastLookup = 0
const pause = (ms) => new Promise((r) => setTimeout(r, ms))

// An event's place → { lat, lng }, or null when OpenStreetMap does not know it.
export async function placeOf(text, fetchFn = fetch) {
  const q = String(text || '').trim()
  if (!q || /^https?:\/\//i.test(q) || /zoom|meet\.google|teams|אונליין|online/i.test(q)) return null
  const wait = lastLookup + 1100 - Date.now()
  if (wait > 0) await pause(wait)
  lastLookup = Date.now()
  const found = await json(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=il&accept-language=he&q=${encodeURIComponent(q)}`, fetchFn)
  const r = found?.[0]
  return r ? { lat: Number(r.lat), lng: Number(r.lon) } : null
}

// Minutes by car from one point to another, or null.
export async function driveMinutes(from, to, fetchFn = fetch) {
  const d = await json(`https://router.project-osrm.org/route/v1/driving/${from.lng},${from.lat};${to.lng},${to.lat}?overview=false`, fetchFn)
  const s = d?.routes?.[0]?.duration
  return typeof s === 'number' ? Math.max(1, Math.round(s / 60)) : null
}

// When the free route service does not answer: a rough drive time from the straight-line distance (roads are about
// a third longer; about 30 km/h in town, 60 km/h beyond 10 km), rounded up to 5 minutes. Over 200 km is taken as a
// wrong place, not a drive: null. PREP_ROUGH_DRIVE=off: no route, no reminder, as before.
// Straight-line km between two points.
export function kmBetween(from, to) {
  const rad = (x) => (x * Math.PI) / 180
  const a = Math.sin(rad(to.lat - from.lat) / 2) ** 2 + Math.cos(rad(from.lat)) * Math.cos(rad(to.lat)) * Math.sin(rad(to.lng - from.lng) / 2) ** 2
  return 2 * 6371 * Math.asin(Math.sqrt(a))
}

// A place the map does not know as written ("קפה נחת, הרצל 12, תל אביב"): try without the first part (the street and
// city), then the city alone. The city alone is used only when it is more than 5 km from where he leaves, since inside
// his own city it says nothing about the drive. Returns { to, cityOnly } or null. PREP_PLACE_FALLBACK=off: none.
export async function placeFallback(text, home, fetchFn = fetch) {
  const parts = String(text || '').split(/[,،\n]/).map((x) => x.trim()).filter(Boolean)
  if (parts.length < 2) return null
  if (parts.length > 2) {
    const to = await placeOf(parts.slice(1).join(', '), fetchFn).catch(() => null)
    if (to) return { to, cityOnly: false }
  }
  const to = await placeOf(parts.at(-1), fetchFn).catch(() => null)
  if (!to || kmBetween(home, to) <= 5) return null
  return { to, cityOnly: true }
}

export function roughMinutes(from, to) {
  const km = kmBetween(from, to) * 1.35
  if (!(km >= 0) || km > 200) return null
  const min = km <= 10 ? (km / 30) * 60 : 20 + ((km - 10) / 60) * 60
  return Math.max(5, Math.ceil(min / 5) * 5)
}

// The plan for one event, pure: when to leave, or why not. now and start are Dates.
export function leavePlan({ start, minutes, now, reminders = [], uid }) {
  if (!minutes) return null
  const leave = new Date(start.getTime() - (minutes + BUFFER_MIN) * 60000)
  // Remind a few minutes before leaving, so there is time to get ready.
  const at = new Date(leave.getTime() - 5 * 60000)
  if (at <= now) return null
  if (inQuietHours(at)) return null
  // He (or an earlier run) already has a reminder for this event, or one in the hour before it.
  const around = reminders.some((r) => (uid && r.prep === uid) || (Date.parse(r.at) >= start.getTime() - 3600000 - minutes * 60000 && Date.parse(r.at) <= start.getTime()))
  if (around) return null
  return { at, leave }
}

// Runs before the morning message (today) and once in the evening (tomorrow, so an early event is not missed).
// Returns a line for each reminder it set. deps for tests. day: 0 today, 1 tomorrow.
// How the last look went: was there a calendar, and did every calendar answer (for the evening retry).
let lastRun = { calendar: false, complete: true }

export async function prepareDay(now = new Date(), deps = {}, day = 0) {
  if (!prepOn() || (process.env.HELPER_OFFLINE === '1' && !deps.fetchFn)) return []
  const fetchFn = deps.fetchFn || fetch
  // complete: every calendar answered. Tests pass events, and complete: true when the list stands for the whole day.
  const { events, complete } = deps.events
    ? { events: deps.events, complete: deps.complete === true }
    : calendarOn()
      ? await listEventsFull(day + 1).catch(() => ({ events: [], complete: false }))
      : { events: [], complete: false }
  lastRun = { calendar: !!deps.events || calendarOn(), complete }
  const from = day ? new Date(now.getFullYear(), now.getMonth(), now.getDate() + day).getTime() : now.getTime()
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + day, 23, 59, 59, 999).getTime()
  dropGone(events, complete, Math.max(from, now.getTime()), end, now)
  const lines = joinReminders(events, Math.max(from, now.getTime()), end, now)
  const today = events.filter((e) => e.location && new Date(e.start).getTime() > Math.max(from, now.getTime()) && new Date(e.start).getTime() <= end).slice(0, MAX_EVENTS)
  if (!today.length) return lines
  // The same event at a new time: its old leave reminder goes, so the loop below sets one for the new time. Only on
  // a positive sighting of the moved event; a missing event (cancelled, or a calendar that failed) changes nothing.
  if (config.prepFollowMoves) {
    const moved = new Set()
    for (const e of today) {
      if (!e.uid) continue
      // A recurring event shares its uid with every occurrence, so only a reminder for the same day counts as moved.
      const r = state.reminders.find((x) => x.prep === e.uid && x.until && new Date(x.until).toDateString() === new Date(e.start).toDateString())
      if (r && Date.parse(r.until) !== new Date(e.start).getTime()) moved.add(r)
    }
    if (moved.size) {
      state.reminders = state.reminders.filter((r) => !moved.has(r))
      save()
    }
  }
  // From where he is: his last shared location, else his city.
  // A location older than PREP_FRESH_HOURS gives way to his city; with no city, the last location is still used.
  const loc = state.location?.lat != null ? state.location : null
  const stale = !!(loc && config.prepFreshHours && loc.at && now.getTime() - loc.at > config.prepFreshHours * 3600_000)
  let home = loc && !(stale && config.briefCity) ? { lat: loc.lat, lng: loc.lng } : null
  if (!home && config.briefCity) home = await placeOf(config.briefCity, fetchFn).catch(() => null)
  if (!home && loc) home = { lat: loc.lat, lng: loc.lng }
  if (!home) return lines
  // Today's run only: when rain is likely, the reminder to leave also says to take an umbrella (looked up once).
  let rainy
  const umbrella = async () => {
    if (day || !config.briefWeather) return ''
    rainy ??= ((await weatherToday((!stale && state.location?.city) || config.briefCity || state.location?.city, { fetchFn }).catch(() => null))?.rain || 0) >= 70
    return rainy ? ' יש סיכוי גבוה לגשם, כדאי מטרייה.' : ''
  }
  for (const e of today) {
    try {
      // Already set for this event at this time (an earlier run): no lookups. The result is the same, and the free
      // map services are asked less, which keeps them willing to answer.
      const startMs = new Date(e.start).getTime()
      const key = e.uid || `${e.title}|${new Date(e.start).toISOString()}`
      if (state.reminders.some((r) => r.prep === key && r.until && Date.parse(r.until) === startMs)) continue
      let to = await placeOf(e.location, fetchFn)
      let cityOnly = false
      if (!to && config.prepPlaceFallback) {
        const f = await placeFallback(e.location, home, fetchFn)
        if (f) ({ to, cityOnly } = f)
      }
      if (!to) continue
      let rough = false
      let minutes = await driveMinutes(home, to, fetchFn).catch(() => null)
      if (!minutes && config.prepRoughDrive) {
        minutes = roughMinutes(home, to)
        rough = !!minutes
      }
      const start = new Date(e.start)
      const uid = e.uid || `${e.title}|${start.toISOString()}`
      // Rain likely (today's run): leave PREP_RAIN_EXTRA minutes earlier, since roads are slower. 0 or off: no change.
      const wet = minutes ? await umbrella() : ''
      const extra = wet && config.prepRainExtra ? config.prepRainExtra : 0
      const plan = leavePlan({ start, minutes: minutes && minutes + extra, now, reminders: state.reminders, uid })
      if (!plan) continue
      const why = [cityOnly && 'לפי העיר בלבד, כי הכתובת לא נמצאה במפה', rough && 'הערכה לפי המרחק, כי שירות המסלולים לא ענה'].filter(Boolean).join('; ')
      const drive = `בערך ${minutes} דק' נסיעה ברכב${why ? ` (${why})` : ''}`
      const line = `שמתי לך תזכורת ב-${hhmm(plan.at)} לצאת ${toTitle(e.title)}, ${drive}${extra ? ` ועוד ${extra} דק' בגלל הגשם` : ''}.`
      const rainNote = extra ? ` יש סיכוי גבוה לגשם, אז הקדמתי את היציאה ב-${extra} דק'. כדאי מטרייה.` : wet
      state.reminders.push({ id: newId(), text: `כדאי לצאת עד ${hhmm(plan.leave)} ${toTitle(e.title)} (${hhmm(start)}). בערך ${minutes} דק' נסיעה ברכב${rough || cityOnly ? ', לפי הערכה' : ''}.${rainNote}`, at: plan.at.toISOString(), repeat: 'none', prep: uid, prepLine: line, prepTitle: toTitle(e.title), until: start.toISOString(), ...(cityOnly ? {} : { to: { lat: to.lat, lng: to.lng } }) })
      save()
      lines.push(line)
    } catch {}
  }
  return lines
}

// A meeting taken off the calendar: its leave reminder still waiting is dropped, so he is not told to leave for
// nothing. Only when every calendar answered (a whole list), only reminders Helper set itself (prep), and only for an
// event that is nowhere on that day any more: not under its uid, not at another hour. Dropped quietly; the morning
// message says so once (preparedFor). PREP_DROP_GONE=off keeps them.
const eventKey = (e) => e.uid || `${e.title}|${new Date(e.start).toISOString()}`
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString()
export function dropGone(events, complete, from, end, now = new Date()) {
  if (!config.prepDropGone || !complete) return []
  const gone = state.reminders.filter((r) => {
    if (!r.prep || !r.until || !r.prepLine) return false
    const until = Date.parse(r.until)
    if (!(until > from && until <= end) || Date.parse(r.at) <= now.getTime()) return false
    return !events.some((e) => eventKey(e) === r.prep && sameDay(e.start, until))
  })
  if (!gone.length) return []
  const lines = gone.map((r) => {
    const to = r.prepTitle || r.prepLine.match(/לצאת (.+?), בערך/)?.[1] || ''
    return `ביטלתי את התזכורת ${r.join ? 'להצטרף' : 'לצאת'}${to ? ` ${to}` : ''} ב-${hhmm(new Date(r.at))}, כי זה כבר לא ביומן.`
  })
  state.reminders = state.reminders.filter((r) => !gone.includes(r))
  const keepFrom = now.getTime() - 2 * 86400_000
  state.prepDropped = [...(state.prepDropped || []).filter((d) => d.until > keepFrom), ...gone.map((r, i) => ({ line: lines[i], until: Date.parse(r.until) }))].slice(-20)
  save()
  return lines
}

// An online meeting (Zoom, Meet, Teams): a reminder PREP_JOIN_MIN minutes before, with the join link, so he does not
// have to dig it out of the invite. Not for a meeting with a real place (that gets the reminder to leave), not in quiet
// hours, not when he already has a reminder just before it. A meeting moved to another hour the same day gets its
// reminder moved. Sends nothing now; the reminder rings by itself. PREP_JOIN=off: none.
const linkOf = (e) => (e.link && /^https:\/\//i.test(e.link) ? e.link : '')
const isOnline = (e) => !!linkOf(e) && (!String(e.location || '').trim() || /^https?:\/\//i.test(String(e.location).trim()) || /zoom|meet\.google|teams|אונליין|online/i.test(e.location))
export function joinReminders(events, from, end, now = new Date()) {
  if (!config.prepJoin) return []
  const lines = []
  for (const e of events.filter(isOnline).slice(0, MAX_EVENTS)) {
    const start = new Date(e.start)
    const startMs = start.getTime()
    if (!(startMs > from && startMs <= end)) continue
    const key = eventKey(e)
    const mine = state.reminders.filter((r) => r.prep === key && r.until && sameDay(r.until, startMs))
    if (mine.some((r) => Date.parse(r.until) === startMs)) continue
    // The same meeting at another hour today: the old reminder goes, a new one is set below.
    if (mine.length && config.prepFollowMoves) state.reminders = state.reminders.filter((r) => !mine.includes(r))
    else if (mine.length) continue
    const at = new Date(startMs - config.prepJoinMin * 60000)
    if (at <= now || inQuietHours(at)) continue
    if (state.reminders.some((r) => !r.prep && Date.parse(r.at) >= startMs - 15 * 60000 && Date.parse(r.at) <= startMs)) continue
    const to = toTitle(e.title || 'פגישה')
    const line = `שמתי לך תזכורת ב-${hhmm(at)} להצטרף ${to}, עם הקישור.`
    state.reminders.push({ id: newId(), text: `בעוד ${config.prepJoinMin} דק' ${e.title || 'הפגישה'} (${hhmm(start)}). להצטרפות: ${linkOf(e)}`, at: at.toISOString(), repeat: 'none', prep: key, prepLine: line, prepTitle: to, join: true, until: start.toISOString() })
    lines.push(line)
  }
  if (lines.length) save()
  return lines
}

// What was prepared for a day, for the morning message: every leave reminder still waiting today, whether this
// morning's run or last evening's set it.
export function preparedFor(now = new Date()) {
  const end = new Date(now).setHours(23, 59, 59, 999)
  const set = state.reminders.filter((r) => r.prepLine && Date.parse(r.at) > now.getTime() && Date.parse(r.at) <= end).map((r) => r.prepLine)
  // And a reminder dropped because its event left the calendar, for an event that would have been today.
  const dropped = (state.prepDropped || []).filter((d) => d.until > now.getTime() && d.until <= end).map((d) => d.line)
  return [...set, ...dropped]
}

// The evening run: once a day from PREP_EVENING (default 21:00), for tomorrow. The reminder rings on its own and the
// morning message lists it. One case is told tonight: a reminder for tomorrow that rings before the morning message,
// so he can go to sleep knowing tomorrow starts early (and set an alarm). Not in quiet hours. PREP_EARLY_NOTE=off.
export async function eveningPrep(now = new Date(), deps = {}, notify) {
  const at = String(config.prepEvening || '').match(/^(\d{1,2}):(\d{2})$/)
  if (!prepOn() || !at) return []
  if (now.getHours() * 60 + now.getMinutes() < at[1] * 60 + Number(at[2])) return []
  const today = now.toDateString()
  // A calendar that did not answer tonight gets up to two more looks, an hour apart, so an early event tomorrow is
  // not missed because of one failed lookup. PREP_EVENING_RETRY=off: one look an evening, as before.
  const retry = state.prepEveningRetry
  const again = !!(retry && retry.day === today && now.getTime() >= retry.next)
  if (state.prepEvening === today && !again) return []
  state.prepEvening = today
  save()
  const lines = await prepareDay(now, deps, 1)
  const tries = again ? retry.tries + 1 : 1
  state.prepEveningRetry = config.prepEveningRetry && lastRun.calendar && !lastRun.complete && tries < 3 ? { day: today, next: now.getTime() + 3600_000, tries } : null
  save()
  const note = state.prepEarlyTold === today ? '' : earlyNote(now, deps.briefAt)
  if (note && notify) {
    state.prepEarlyTold = today
    save()
    await notify(note).catch(() => {})
  }
  return lines
}

// Tomorrow's reminders (leave or join) that ring before the morning message, as one short message, or ''.
export function earlyNote(now = new Date(), briefAt) {
  if (!config.prepEarlyNote || inQuietHours(now)) return ''
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
  const brief = briefAt ?? briefMinutes() ?? 8 * 60
  const cut = day.getTime() + brief * 60000
  const early = state.reminders
    .filter((r) => (r.prepLine || r.join) && Date.parse(r.at) >= day.getTime() && Date.parse(r.at) < cut)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
  if (!early.length) return ''
  const one = (r) => r.join ? `תזכורת ב-${hhmm(new Date(r.at))} להצטרף ${r.prepTitle || 'לפגישה'}` : `תזכורת ב-${hhmm(new Date(r.at))} לצאת ${r.prepTitle || 'לאירוע'}`
  const list = early.slice(0, 3).map(one)
  const joined = list.length === 1 ? list[0] : `${list.slice(0, -1).join(', ')} ו${list.at(-1)}`
  return `מחר מתחיל מוקדם, לפני הודעת הבוקר. שמתי לך ${joined}. אם צריך, כדאי לכוון שעון מעורר.`
}

// The daytime look: every 3 hours between 08:00 and 20:00, today's events again, so a meeting added after the morning
// run, or a day with the morning message off, still gets its reminder to leave. Same rules as the morning run: one
// reminder per event, none in quiet hours, nothing sent now. PREP_DAY=off turns it off.
const DAY_EVERY = 3 * 3600_000
export async function dayPrep(now = new Date(), deps = {}) {
  if (!prepOn() || !config.prepDay) return []
  const h = now.getHours()
  if (h < 8 || h >= 20) return []
  if (state.prepDayAt && now.getTime() - state.prepDayAt < DAY_EVERY && now.getTime() >= state.prepDayAt) return []
  state.prepDayAt = now.getTime()
  save()
  return prepareDay(now, deps, 0)
}

// He is already there: a leave reminder whose place is within 400 m of a location he shared in the last 30 minutes
// (live location keeps it fresh) is dropped quietly, since "time to leave" makes no sense once he arrived.
// Only reminders Helper set with a real address (not by city only). PREP_SKIP_THERE=off: always rings.
export function alreadyThere(r, now = Date.now()) {
  const loc = state.location
  if (!config.prepSkipThere || !r?.prep || r.join || !r.to || loc?.lat == null || !loc.at) return false
  if (now - loc.at > 30 * 60000 || now < loc.at) return false
  return kmBetween({ lat: loc.lat, lng: loc.lng }, r.to) <= 0.4
}

// A leave reminder that is due only after its event began is no use any more (server was down): dropped, not sent.
export const staleLeave = (r, now = Date.now()) => !!(config.prepSkipLate && r.prep && r.until && Date.parse(r.until) <= now)
