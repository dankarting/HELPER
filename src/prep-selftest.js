// Self-test for src/prep.js: the reminder to leave for today's events, set before the morning message. No network:
// a fake fetch stands in for OpenStreetMap and the OSRM router.
import assert from 'node:assert/strict'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-prep-'))
fs.writeFileSync(path.join(dir, '.env'), '')
Object.assign(process.env, { HELPER_DATA_DIR: dir, HELPER_ENV_FILE: path.join(dir, '.env'), HELPER_OFFLINE: '1', QUIET_HOURS: '23:00-07:00' })
delete process.env.PREP

const { leavePlan, prepareDay, placeOf, preparedFor, eveningPrep, dayPrep, toTitle } = await import('./prep.js')
const { state } = await import('./store.js')
const { config } = await import('./config.js')
const { todayText } = await import('./monitoring/delivery.js')

let n = 0
const ok = (cond, name) => {
  assert.ok(cond, name)
  n++
}

const at = (h, m = 0) => new Date(2026, 11, 14, h, m)
const now = at(7, 30)

// The plan alone.
let plan = leavePlan({ start: at(16), minutes: 25, now })
ok(plan && plan.leave.getHours() === 15 && plan.leave.getMinutes() === 25 && plan.at.getMinutes() === 20, 'leave 25 min drive + 10 spare before, reminded 5 min earlier')
ok(leavePlan({ start: at(8), minutes: 40, now }) === null, 'already too late: no reminder')
ok(leavePlan({ start: at(7, 30), minutes: 20, now: at(5) }) === null, 'a reminder that would ring in quiet hours is skipped')
ok(leavePlan({ start: at(16), minutes: 25, now, reminders: [{ at: at(15, 30).toISOString() }] }) === null, 'he already has a reminder before it')
ok(leavePlan({ start: at(16), minutes: 25, now, reminders: [{ at: at(9).toISOString() }] }) !== null, 'a reminder hours earlier is about something else')
ok(leavePlan({ start: at(16), minutes: null, now }) === null, 'no route: nothing')

// Online places it should not look up.
ok((await placeOf('https://zoom.us/j/1', async () => assert.fail('no lookup'))) === null, 'a link is not a place')
ok((await placeOf('Google Meet online', async () => assert.fail('no lookup'))) === null, 'an online meeting is not a place')

// The whole run with a fake network.
const calls = []
const fetchFn = async (url) => {
  calls.push(url)
  if (url.includes('nominatim')) return { ok: true, json: async () => (url.includes('nowhere') ? [] : [{ lat: '32.8', lon: '35.0' }]) }
  if (url.includes('router.project-osrm.org')) return { ok: true, json: async () => ({ routes: [{ duration: 1500 }] }) }
  return { ok: false, json: async () => ({}) }
}
state.location = { lat: 32.79, lng: 34.99 }
state.reminders = []
const events = [
  { uid: 'a', start: at(16), title: 'אימון קארטינג', location: 'מסלול קארטינג, חיפה' },
  { uid: 'b', start: at(18), title: 'זום', location: '' },
  { uid: 'c', start: at(19), title: 'מסיבה', location: 'nowhere' },
  { uid: 'd', start: at(6), title: 'כבר היה', location: 'חיפה' },
]
let lines = await prepareDay(now, { fetchFn, events })
ok(lines.length === 1 && lines[0].includes('15:20') && lines[0].includes('אימון קארטינג') && lines[0].includes("25 דק'"), `one line for the event with a place: ${lines[0]}`)
ok(state.reminders.length === 1 && state.reminders[0].prep === 'a' && state.reminders[0].text.includes('15:25'), 'one reminder, marked as prep, says when to leave')
ok(Date.parse(state.reminders[0].until) === at(16).getTime(), 'it knows when the event starts')
ok(calls.every((u) => /^https:\/\/(nominatim\.openstreetmap\.org|router\.project-osrm\.org|geocoding-api\.open-meteo\.com|api\.open-meteo\.com)\//.test(u)), 'only the free public map and weather services')
ok(!calls.some((u) => u.includes('nowhere') && u.includes('osrm')), 'an unknown place gets no route')
const before = calls.length
lines = await prepareDay(now, { fetchFn, events })
ok(lines.length === 0 && state.reminders.length === 1, 'a second run sets nothing twice')
ok(!calls.slice(before).some((u) => u.includes('osrm') || u.includes(encodeURIComponent('קארטינג'))), 'and looks nothing up again for the event it already set')
ok(!state.reminders[0].text.includes('מטרייה'), 'no rain known: no umbrella')

// Rain likely: the reminder to leave also says umbrella; tomorrow's evening run does not guess.
{
  const wet = async (url) => {
    if (url.includes('geocoding-api.open-meteo.com')) return { ok: true, json: async () => ({ results: [{ name: 'חיפה', latitude: 32.8, longitude: 35 }] }) }
    if (url.includes('api.open-meteo.com/v1/forecast')) return { ok: true, json: async () => ({ daily: { time: ['2026-12-14'], weather_code: [61], temperature_2m_max: [16], temperature_2m_min: [11], precipitation_probability_max: [85] } }) }
    return fetchFn(url)
  }
  const keep = state.reminders
  state.reminders = []
  config.briefWeather = true
  await prepareDay(now, { fetchFn: wet, events })
  ok(state.reminders[0]?.text.includes('כדאי מטרייה'), `rainy day: ${state.reminders[0]?.text}`)
  ok(state.reminders[0]?.text.includes('כדאי לצאת עד 15:20') && state.reminders[0]?.text.includes("הקדמתי את היציאה ב-5 דק'") && new Date(state.reminders[0].at).getMinutes() === 15, 'rain: leave 5 minutes earlier, and say why')
  ok(state.reminders[0]?.prepLine.includes("ועוד 5 דק' בגלל הגשם"), `the morning line says it too: ${state.reminders[0]?.prepLine}`)
  state.reminders = []
  config.prepRainExtra = 0
  await prepareDay(now, { fetchFn: wet, events })
  ok(state.reminders[0]?.text.includes('כדאי לצאת עד 15:25') && state.reminders[0]?.text.includes('כדאי מטרייה') && !state.reminders[0]?.text.includes('הקדמתי'), 'PREP_RAIN_EXTRA=off: same time, umbrella only')
  config.prepRainExtra = 5
  state.reminders = keep
}

// In the morning message.
const text = todayText({ events: [], reminders: [], tasks: [], prepared: ['שמתי לך תזכורת ב-15:20 לצאת לאימון.'] }, now)
ok(text.includes('כבר הכנתי: שמתי לך תזכורת ב-15:20'), `one thing done reads as a sentence: ${text}`)
const two = todayText({ events: [], prepared: ['א.', 'ב.'] }, now)
ok(two.includes('כבר הכנתי:\n- א.\n- ב.'), 'two or more are a list')

// PREP=off.
config.prep = false
state.reminders = []
ok((await prepareDay(now, { fetchFn: async () => assert.fail('no call when off'), events })).length === 0 && state.reminders.length === 0, 'off: no lookups, no reminders')
config.prep = true

// The evening run, for tomorrow: an 07:45 event is caught the night before.
state.reminders = []
const tomorrow = [{ uid: 't', start: new Date(2026, 11, 15, 8, 0), title: 'מבחן', location: 'בית ספר, חיפה' }, { uid: 'x', start: at(16), title: 'היום', location: 'חיפה' }]
ok((await eveningPrep(at(20), { fetchFn, events: tomorrow })).length === 0 && state.prepEvening === undefined, 'before 21:00: nothing yet')
lines = await eveningPrep(at(21, 5), { fetchFn, events: tomorrow })
ok(lines.length === 1 && lines[0].includes('מבחן') && state.reminders.length === 1 && state.reminders[0].prep === 't', `only tomorrow's event: ${lines[0]}`)
ok(new Date(state.reminders[0].at).getHours() === 7 && new Date(state.reminders[0].at).getMinutes() === 20, 'leave 07:25, reminded 07:20, after quiet hours')
ok((await eveningPrep(at(22), { fetchFn: async () => assert.fail('once a day'), events: tomorrow })).length === 0, 'once an evening')
ok(preparedFor(new Date(2026, 11, 15, 7, 0)).length === 1 && preparedFor(now).length === 0, 'the next morning lists it under כבר הכנתי; today does not')
config.prepEvening = ''
state.prepEvening = ''
ok((await eveningPrep(at(21, 30), { fetchFn: async () => assert.fail('off'), events: tomorrow })).length === 0, 'PREP_EVENING=off: no evening run')
config.prepEvening = '21:00'

// Tomorrow starts before the morning message: told once in the evening, so he can set an alarm (PREP_EARLY_NOTE).
{
  const { earlyNote } = await import('./prep.js')
  const sent = []
  state.reminders = []
  state.prepEvening = ''
  await eveningPrep(at(21, 5), { fetchFn, events: tomorrow, briefAt: 8 * 60 }, async (t) => sent.push(t))
  ok(sent.length === 1 && sent[0].includes('מחר מתחיל מוקדם') && sent[0].includes('07:20') && sent[0].includes('למבחן') && sent[0].includes('שעון מעורר'), `early start told tonight: ${sent[0]}`)
  await eveningPrep(at(22), { fetchFn, events: tomorrow, briefAt: 8 * 60 }, async (t) => sent.push(t))
  ok(sent.length === 1, 'told once an evening')
  ok(earlyNote(at(21, 5), 7 * 60) === '', 'reminder after the morning message: nothing to tell')
  state.reminders.push({ at: new Date(2026, 11, 15, 7, 0).toISOString(), prep: 'z', prepLine: 'x', prepTitle: 'לפגישה בזום', join: true })
  const two = earlyNote(at(21, 5), 8 * 60)
  ok(two.indexOf('07:00') < two.indexOf('07:20') && two.includes('להצטרף לפגישה בזום') && two.includes(' ותזכורת ב-07:20'), `two early ones, in order: ${two}`)
  state.reminders.push({ at: new Date(2026, 11, 15, 6, 50).toISOString(), text: 'his own reminder' })
  ok(!earlyNote(at(21, 5), 8 * 60).includes('06:50'), 'his own reminders are not counted')
  const q = config.quiet
  config.quiet = { from: 21 * 60, to: 7 * 60 }
  ok(earlyNote(at(21, 5), 8 * 60) === '', 'nothing in quiet hours')
  config.quiet = q
  config.prepEarlyNote = false
  ok(earlyNote(at(21, 5), 8 * 60) === '', 'PREP_EARLY_NOTE=off: nothing')
  config.prepEarlyNote = true
  state.reminders = []
}

// The route service does not answer: a rough drive time from the distance, said to be an estimate (PREP_ROUGH_DRIVE).
{
  const { roughMinutes } = await import('./prep.js')
  const haifa = { lat: 32.79, lng: 34.99 }
  const near = roughMinutes(haifa, { lat: 32.81, lng: 35.0 })
  ok(near >= 5 && near <= 10, `a few km in town: ${near} min`)
  const ta = roughMinutes(haifa, { lat: 32.08, lng: 34.78 })
  ok(ta >= 90 && ta <= 120, `Haifa to Tel Aviv: ${ta} min`)
  ok(roughMinutes(haifa, { lat: 40.7, lng: -74 }) === null, 'a place abroad is a wrong place, not a drive')
  state.reminders = []
  const down = async (url) => url.includes('osrm') ? { ok: false, json: async () => ({}) } : fetchFn(url)
  const one = [{ uid: 'r1', start: at(16), title: 'אימון קארטינג', location: 'מסלול קארטינג, חיפה' }]
  const got = await prepareDay(now, { fetchFn: down, events: one })
  ok(got.length === 1 && got[0].includes('הערכה לפי המרחק') && state.reminders[0]?.text.includes('לפי הערכה'), `estimate used and said: ${got[0]}`)
  state.reminders = []
  config.prepRoughDrive = false
  ok((await prepareDay(now, { fetchFn: down, events: one })).length === 0 && state.reminders.length === 0, 'PREP_ROUGH_DRIVE=off: no route, no reminder')
  config.prepRoughDrive = true
  state.reminders = []
  const fine = await prepareDay(now, { fetchFn, events: one })
  ok(fine.length === 1 && !fine[0].includes('הערכה'), 'a real route is not called an estimate')
  state.reminders = []
}

// A place the map does not know as written: tried by street and city, then by city when out of town (PREP_PLACE_FALLBACK).
{
  const { placeFallback } = await import('./prep.js')
  const haifa = { lat: 32.79, lng: 34.99 }
  const asked = []
  const map = async (url) => {
    const q = decodeURIComponent(url.split('q=')[1] || '')
    if (url.includes('nominatim')) {
      asked.push(q)
      if (q === 'הרצל 12, תל אביב' || q === 'תל אביב') return { ok: true, json: async () => [{ lat: '32.08', lon: '34.78' }] }
      if (q === 'חיפה') return { ok: true, json: async () => [{ lat: '32.80', lon: '34.99' }] }
      return { ok: true, json: async () => [] }
    }
    return fetchFn(url)
  }
  const a = await placeFallback('קפה נחת, הרצל 12, תל אביב', haifa, map)
  ok(a && !a.cityOnly && asked[0] === 'הרצל 12, תל אביב', 'without the business name, the street is found')
  asked.length = 0
  const b = await placeFallback('אצל דני, תל אביב', haifa, map)
  ok(b && b.cityOnly && asked.length === 1, 'out of town: the city alone, marked as such')
  ok((await placeFallback('אצל דני, חיפה', haifa, map)) === null, 'his own city alone says nothing about the drive')
  ok((await placeFallback('nowhere', haifa, map)) === null, 'one part only: nothing to try')
  state.reminders = []
  const ev = [{ uid: 'f1', start: at(18), title: 'ארוחה', location: 'אצל דני, תל אביב' }]
  const got = await prepareDay(now, { fetchFn: map, events: ev })
  ok(got.length === 1 && got[0].includes('לפי העיר בלבד'), `city-only reminder says so: ${got[0]}`)
  state.reminders = []
  config.prepPlaceFallback = false
  ok((await prepareDay(now, { fetchFn: map, events: ev })).length === 0, 'PREP_PLACE_FALLBACK=off: no reminder')
  config.prepPlaceFallback = true
  state.reminders = []
}

// Already there: a fresh shared location next to the place drops the leave reminder (PREP_SKIP_THERE).
{
  const { alreadyThere } = await import('./prep.js')
  const T = at(15, 20).getTime()
  const r = { prep: 'a', at: at(15, 20).toISOString(), to: { lat: 32.8, lng: 35.0 } }
  const keep = state.location
  state.location = { lat: 32.8015, lng: 35.001, at: T - 10 * 60000 }
  ok(alreadyThere(r, T), 'shared 10 minutes ago, 200 m from the place: not sent')
  state.location = { lat: 32.79, lng: 34.99, at: T - 10 * 60000 }
  ok(!alreadyThere(r, T), 'over a km away: it rings')
  state.location = { lat: 32.8015, lng: 35.001, at: T - 2 * 3600000 }
  ok(!alreadyThere(r, T), 'a location from two hours ago says nothing about now')
  state.location = { lat: 32.8015, lng: 35.001, at: T - 60000 }
  ok(!alreadyThere({ ...r, to: undefined }, T) && !alreadyThere({ ...r, join: true }, T) && !alreadyThere({ at: r.at, to: r.to }, T), 'only Helper\'s own leave reminders with a real place')
  config.prepSkipThere = false
  ok(!alreadyThere(r, T), 'PREP_SKIP_THERE=off: always rings')
  config.prepSkipThere = true
  state.location = keep
  state.reminders = []
  await prepareDay(now, { fetchFn, events: [{ uid: 'p1', start: at(16), title: 'אימון', location: 'מסלול קארטינג, חיפה' }] })
  ok(state.reminders[0]?.to?.lat === 32.8, 'a new leave reminder keeps where the place is')
  state.reminders = []
}

// A calendar that did not answer in the evening: looked at again an hour later, up to three looks (PREP_EVENING_RETRY).
{
  state.reminders = []
  state.prepEvening = ''
  state.prepEveningRetry = null
  state.prepEarlyTold = ''
  let looks = 0
  const failing = async (u) => { looks++; return fetchFn(u) }
  await eveningPrep(at(21, 0), { fetchFn: failing, events: [], complete: false })
  ok(state.prepEveningRetry?.tries === 1, 'a calendar that did not answer: another look is planned')
  ok((await eveningPrep(at(21, 30), { fetchFn: async () => assert.fail('too soon'), events: tomorrow })).length === 0, 'not before an hour has passed')
  const got = await eveningPrep(at(22, 1), { fetchFn, events: tomorrow, complete: true, briefAt: 8 * 60 }, async () => {})
  ok(got.length === 1 && state.reminders.length === 1 && state.prepEveningRetry === null, 'the second look finds tomorrow\'s event, and no more looks')
  ok((await eveningPrep(at(23, 30), { fetchFn: async () => assert.fail('done'), events: tomorrow })).length === 0, 'after a whole answer: done for the evening')
  state.prepEvening = ''
  state.prepEveningRetry = null
  await eveningPrep(at(21, 0), { fetchFn, events: [], complete: false })
  await eveningPrep(at(22, 1), { fetchFn, events: [], complete: false })
  ok(state.prepEveningRetry?.tries === 2, 'third look planned')
  await eveningPrep(at(23, 2), { fetchFn, events: [], complete: false })
  ok(state.prepEveningRetry === null && (await eveningPrep(at(23, 59), { fetchFn: async () => assert.fail('three'), events: tomorrow })).length === 0, 'at most three looks an evening')
  state.prepEvening = ''
  config.prepEveningRetry = false
  await eveningPrep(at(21, 0), { fetchFn, events: [], complete: false })
  ok(state.prepEveningRetry === null, 'PREP_EVENING_RETRY=off: one look only')
  config.prepEveningRetry = true
  state.reminders = []
}

// A shared location from long ago gives way to his city (PREP_FRESH_HOURS).
{
  const keep = { loc: state.location, rem: state.reminders, city: config.briefCity }
  const seen = []
  const spy = async (url) => { seen.push(url); return fetchFn(url) }
  state.reminders = []
  config.briefCity = 'חיפה'
  state.location = { lat: 32.08, lng: 34.78, city: 'תל אביב', at: now.getTime() - 30 * 3600_000 }
  await prepareDay(now, { fetchFn: spy, events: [events[0]] })
  ok(seen.some((u) => u.includes('/driving/35,32.8;')) && !seen.some((u) => u.includes('34.78,32.08')), `a day-old location: the drive starts from his city: ${seen.filter((u) => u.includes('osrm'))}`)
  seen.length = 0
  state.reminders = []
  state.location = { lat: 32.08, lng: 34.78, city: 'תל אביב', at: now.getTime() - 2 * 3600_000 }
  await prepareDay(now, { fetchFn: spy, events: [events[0]] })
  ok(seen.some((u) => u.includes('34.78,32.08')), 'a fresh location: the drive starts from there')
  seen.length = 0
  state.reminders = []
  config.briefCity = ''
  state.location = { lat: 32.08, lng: 34.78, at: now.getTime() - 30 * 3600_000 }
  await prepareDay(now, { fetchFn: spy, events: [events[0]] })
  ok(seen.some((u) => u.includes('34.78,32.08')), 'old location and no city: the old location is still better than nothing')
  state.location = keep.loc
  state.reminders = keep.rem
  config.briefCity = keep.city
}

// "ל" before the title reads as Hebrew: glued to a Hebrew word, hyphenated before Latin letters or digits.
ok(toTitle('אימון קארטינג') === 'לאימון קארטינג' && toTitle('Zoom with Dan') === 'ל-Zoom with Dan' && toTitle('10K ריצה') === 'ל-10K ריצה', 'ל before Hebrew, ל- before Latin or digits')
process.env.STYLE_GUARD = 'off'
ok(toTitle('Zoom') === 'לZoom', 'STYLE_GUARD=off: as before')
delete process.env.STYLE_GUARD

// A meeting moved to a new time: the reminder follows it (PREP_FOLLOW_MOVES).
{
  const keep = state.reminders
  state.reminders = []
  await prepareDay(now, { fetchFn, events: [{ uid: 'm', start: at(16), title: 'פגישה', location: 'חיפה' }] })
  ok(state.reminders.length === 1 && new Date(state.reminders[0].at).getHours() === 15, 'set for the 16:00 meeting')
  const lines2 = await prepareDay(now, { fetchFn, events: [{ uid: 'm', start: at(18), title: 'פגישה', location: 'חיפה' }] })
  ok(state.reminders.length === 1 && new Date(state.reminders[0].at).getHours() === 17 && Date.parse(state.reminders[0].until) === at(18).getTime() && lines2.length === 1, 'moved to 18:00: one reminder, at the new time')
  await prepareDay(now, { fetchFn, events: [{ uid: 'other', start: at(19), title: 'משהו אחר', location: 'nowhere' }] })
  ok(state.reminders.length === 1 && state.reminders[0].prep === 'm', 'the meeting missing from the list (cancelled or a calendar error): left as it is')
  state.reminders.push({ id: 'R2', text: 'כדאי לצאת לחוג', at: new Date(2026, 11, 15, 16, 20).toISOString(), repeat: 'none', prep: 'weekly', until: new Date(2026, 11, 15, 17).toISOString() })
  await prepareDay(now, { fetchFn, events: [{ uid: 'weekly', start: at(17), title: 'חוג', location: 'חיפה' }] })
  ok(state.reminders.some((r) => r.id === 'R2'), "a recurring event today does not move tomorrow's occurrence")
  state.reminders = state.reminders.filter((r) => r.prep === 'm')
  config.prepFollowMoves = false
  await prepareDay(now, { fetchFn, events: [{ uid: 'm', start: at(20), title: 'פגישה', location: 'חיפה' }] })
  ok(state.reminders.length === 1 && Date.parse(state.reminders[0].until) === at(18).getTime(), 'PREP_FOLLOW_MOVES=off: stays at the old time')
  config.prepFollowMoves = true
  state.reminders = keep
}

// A meeting taken off the calendar: its leave reminder is dropped, but only when every calendar answered (PREP_DROP_GONE).
{
  const keep = state.reminders
  state.reminders = []
  const m = { uid: 'm', start: at(16), title: 'פגישה', location: 'חיפה' }
  await prepareDay(now, { fetchFn, events: [m], complete: true })
  ok(state.reminders.length === 1 && state.reminders[0].prepTitle === 'לפגישה', 'set for the 16:00 meeting, with its name')
  await prepareDay(now, { fetchFn, events: [] })
  ok(state.reminders.length === 1, 'a list that may be partial (a calendar failed): left as it is')
  await prepareDay(now, { fetchFn, events: [{ ...m, location: '' }], complete: true })
  ok(state.reminders.length === 1, 'still on the calendar (only the place was cleared): left as it is')
  await prepareDay(now, { fetchFn: async () => assert.fail('nothing to look up'), events: [{ uid: 'x', start: at(12), title: 'אחר', location: '' }], complete: true })
  ok(state.reminders.length === 0, 'gone from a whole list: dropped')
  const told = preparedFor(now)
  ok(told.length === 1 && told[0].includes('לפגישה') && told[0].includes('15:20') && told[0].includes('כבר לא ביומן'), `the morning message says so once: ${told[0]}`)
  ok(preparedFor(at(17)).length === 0, 'after the event time it is no longer mentioned')
  state.prepDropped = []
  // A reminder he set himself, one that already rang, and tomorrow's from the evening run are not touched by today's look.
  state.reminders = [
    { id: 'own', text: 'לקנות חלב', at: at(15).toISOString(), repeat: 'none' },
    { id: 'rang', text: 'x', at: at(7).toISOString(), repeat: 'none', prep: 'p1', prepLine: 'שמתי לך תזכורת ב-07:00 לצאת לבוקר, בערך', until: at(8).toISOString() },
    { id: 'tmrw', text: 'x', at: new Date(2026, 11, 15, 9).toISOString(), repeat: 'none', prep: 'p2', prepLine: 'שמתי לך תזכורת ב-09:00 לצאת למחר, בערך', until: new Date(2026, 11, 15, 10).toISOString() },
  ]
  await prepareDay(now, { fetchFn, events: [], complete: true })
  ok(state.reminders.length === 3, "his own reminder, one that already rang and tomorrow's: untouched")
  // The same uid on another day (a recurring meeting) does not keep today's reminder.
  state.reminders = []
  await prepareDay(now, { fetchFn, events: [{ uid: 'w', start: at(16), title: 'חוג', location: 'חיפה' }], complete: true })
  await prepareDay(now, { fetchFn, events: [{ uid: 'w', start: new Date(2026, 11, 21, 16), title: 'חוג', location: 'חיפה' }], complete: true })
  ok(state.reminders.length === 0, "today's occurrence cancelled, next week's still there: today's reminder dropped")
  state.prepDropped = []
  // Off: kept.
  config.prepDropGone = false
  await prepareDay(now, { fetchFn, events: [m], complete: true })
  await prepareDay(now, { fetchFn, events: [], complete: true })
  ok(state.reminders.length === 1, 'PREP_DROP_GONE=off: kept')
  config.prepDropGone = true
  state.reminders = keep
  const { listEventsFull } = await import('./calendar.js')
  const none = await listEventsFull(1, [])
  ok(none.complete === false && none.events.length === 0, 'no calendar at all is never a whole list')
}

// An online meeting: a reminder 5 minutes before, with its join link (PREP_JOIN).
{
  const keep = state.reminders
  state.reminders = []
  const z = { uid: 'z', start: at(17), title: 'שיעור באנגלית', location: '', link: 'https://us02web.zoom.us/j/123' }
  const lines = await prepareDay(now, { fetchFn: async () => assert.fail('no map lookup for an online meeting'), events: [z] })
  ok(lines.length === 1 && lines[0].includes('16:55') && lines[0].includes('להצטרף לשיעור באנגלית'), `a line for it: ${lines[0]}`)
  ok(state.reminders.length === 1 && state.reminders[0].text.includes('https://us02web.zoom.us/j/123') && state.reminders[0].text.startsWith("בעוד 5 דק'"), `the reminder carries the link: ${state.reminders[0].text}`)
  ok((await prepareDay(now, { fetchFn, events: [z] })).length === 0 && state.reminders.length === 1, 'set once')
  await prepareDay(now, { fetchFn, events: [{ ...z, start: at(18) }] })
  ok(state.reminders.length === 1 && new Date(state.reminders[0].at).getHours() === 17 && new Date(state.reminders[0].at).getMinutes() === 55, 'moved to 18:00: the reminder moves too')
  await prepareDay(now, { fetchFn, events: [{ uid: 'q', start: at(12), title: 'אחר', location: '' }], complete: true })
  ok(state.reminders.length === 0 && preparedFor(now).some((l) => l.includes('להצטרף')), 'taken off the calendar: dropped, and the morning message says so')
  state.prepDropped = []
  ok((await prepareDay(now, { fetchFn, events: [{ ...z, uid: 'late', start: at(7, 33) }] })).length === 0, 'too close to start: nothing')
  ok((await prepareDay(now, { fetchFn, events: [{ ...z, uid: 'night', start: at(23, 30) }] })).length === 0, 'in quiet hours: nothing')
  state.reminders = [{ id: 'own', text: 'זום', at: at(16, 50).toISOString(), repeat: 'none' }]
  ok((await prepareDay(now, { fetchFn, events: [z] })).length === 0, 'he already has a reminder just before it')
  state.reminders = []
  ok((await prepareDay(now, { fetchFn: async () => assert.fail('no lookup'), events: [{ uid: 'np', start: at(17), title: 'זום', location: '' }] })).length === 0, 'no link: nothing')
  config.prepJoin = false
  ok((await prepareDay(now, { fetchFn, events: [z] })).length === 0 && state.reminders.length === 0, 'PREP_JOIN=off: none')
  config.prepJoin = true
  const { meetingLink } = await import('./google.js')
  ok(meetingLink('פרטים: https://meet.google.com/abc-defg-hij תודה') === 'https://meet.google.com/abc-defg-hij' && meetingLink('https://example.com/zoom') === '', 'the link is found in notes, and only a real meeting link counts')
  state.reminders = keep
}

// A leave reminder that could only ring after its event began is dropped, not sent late (PREP_SKIP_LATE).
{
  const { _test } = await import('./scheduler.js')
  const sent = []
  const notify = async (t) => { sent.push(t) }
  const past = new Date(Date.now() - 3600_000).toISOString()
  const later = new Date(Date.now() + 3600_000).toISOString()
  state.reminders = [
    { id: 'L1', text: 'כדאי לצאת עד 15:25 לאימון', at: past, repeat: 'none', prep: 'e1', until: new Date(Date.now() - 600_000).toISOString() },
    { id: 'L2', text: 'כדאי לצאת עד 17:00 לפגישה', at: past, repeat: 'none', prep: 'e2', until: later },
    { id: 'U1', text: 'לקנות חלב', at: past, repeat: 'none' },
  ]
  await _test.reminders(notify)
  ok(sent.length === 2 && !sent.some((t) => t.includes('15:25')) && sent.some((t) => t.includes('17:00')) && sent.some((t) => t.includes('חלב')), `the event already began: dropped; the others still arrive: ${sent.length}`)
  ok(state.reminders.length === 0, 'all three are gone from the list')
  config.prepSkipLate = false
  sent.length = 0
  state.reminders = [{ id: 'L3', text: 'כדאי לצאת עד 15:25 לאימון', at: past, repeat: 'none', prep: 'e3', until: new Date(Date.now() - 600_000).toISOString() }]
  await _test.reminders(notify)
  ok(sent.length === 1 && sent[0].includes('באיחור'), 'PREP_SKIP_LATE=off: it still arrives, marked late')
  config.prepSkipLate = true
  state.reminders = []
}

// The daytime look (dayPrep): an event added after the morning run still gets its reminder.
state.reminders = []
state.prepDayAt = undefined
const added = [{ uid: 'd', start: at(17), title: 'פגישה עם יואב', location: 'חיפה' }]
ok((await dayPrep(at(7, 0), { fetchFn: async () => assert.fail('before 08:00'), events: added })).length === 0 && state.prepDayAt === undefined, 'before 08:00: no daytime look')
lines = await dayPrep(at(12, 0), { fetchFn, events: added })
ok(lines.length === 1 && state.reminders.length === 1 && state.reminders[0].prep === 'd', `an event added at noon gets a reminder: ${lines[0]}`)
ok((await dayPrep(at(13, 0), { fetchFn: async () => assert.fail('every 3 hours'), events: added })).length === 0, 'one look every 3 hours')
lines = await dayPrep(at(15, 5), { fetchFn, events: added })
ok(lines.length === 0 && state.reminders.length === 1, 'three hours later: looks again, sets nothing twice')
ok((await dayPrep(at(20, 30), { fetchFn: async () => assert.fail('after 20:00'), events: added })).length === 0, 'after 20:00: no daytime look')
config.prepDay = false
state.prepDayAt = undefined
ok((await dayPrep(at(12, 0), { fetchFn: async () => assert.fail('off'), events: added })).length === 0 && state.prepDayAt === undefined, 'PREP_DAY=off: no daytime look')
config.prepDay = true
state.reminders = []

// Birthdays in the morning message (src/entities.js occasionLines).
{
  const ent = await import('./entities.js')
  ent.rememberAbout({ name: 'דנה', type: 'person', role: 'אחותו', facts: ['יום הולדת 15 בדצמבר'] })
  ent.rememberAbout({ name: 'יואב', type: 'person', facts: ['נולד ב-20.12'] })
  const occ = ent.occasionLines(now.getTime())
  ok(occ.length === 1 && occ[0] === 'מחר יום הולדת של דנה (אחותו).', `tomorrow only, not next week: ${occ}`)
  ok(ent.occasionLines(new Date(2026, 11, 20, 8).getTime())[0] === 'היום יום הולדת של יואב. אם תרצה, אנסח לך ברכה.', '"נולד ב-" reads as a birthday, today, with an offer to write the greeting')
  process.env.OCCASION_OFFER = 'off'
  ok(ent.occasionLines(new Date(2026, 11, 20, 8).getTime())[0] === 'היום יום הולדת של יואב.', 'OCCASION_OFFER=off: the bare line')
  delete process.env.OCCASION_OFFER
  const t = todayText({ events: [], occasions: occ }, now)
  ok(t.includes('\nמחר יום הולדת של דנה (אחותו).'), 'the line is in the morning message')
  process.env.BRIEF_OCCASIONS = 'off'
  ok(ent.occasionLines(now.getTime()).length === 0, 'BRIEF_OCCASIONS=off: none')
  delete process.env.BRIEF_OCCASIONS
}

// The check-in may do the safe step first and say so; ANTICIPATE=off takes that out.
const { checkInPrompt } = await import('./scheduler.js')
ok(checkInPrompt().includes('כבר שמתי לך תזכורת') && checkInPrompt().includes('SKIP'), 'a check-in may do a safe step and still SKIP when there is nothing')
const { proactiveRules, checkInContext } = await import('./proactive.js')
state.reminders = [{ id: 1, text: 'x', at: at(15, 20).toISOString(), prep: 'a', prepLine: 'שמתי לך תזכורת ב-15:20 לצאת לאימון.' }]
ok(checkInContext(now.getTime()).includes('כבר עשית לבד') && checkInContext(now.getTime()).includes('15:20'), 'a check-in knows what was already set, so it does not set it twice')
ok(!checkInContext(at(16).getTime()).includes('כבר עשית לבד'), 'once it has rung it is no longer listed')
state.reminders = []
ok(proactiveRules(false).includes('לעבוד לפניו') && proactiveRules(true).includes('Work ahead of him'), 'the standing initiative rules say: do the safe step first')
config.anticipate = false
ok(!proactiveRules(false).includes('לעבוד לפניו') && proactiveRules(false).includes('עשה ותגיד, במקום לשאול'), 'ANTICIPATE=off: the old rule (4)')
ok(!checkInPrompt().includes('כבר שמתי') && checkInPrompt().includes('SKIP'), 'ANTICIPATE=off: the check-in as before')
config.anticipate = true

console.log(`OK: ${n} prep checks passed`)
