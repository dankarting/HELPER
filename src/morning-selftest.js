// node src/morning-selftest.js          offline checks of the "only today" morning message
// node src/morning-selftest.js --live   also builds today's real message from a COPY of the live data (read only;
//                                       the copy is deleted afterwards, the live data folder is never written)
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const live = process.argv.includes('--live')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-morning-'))
process.env.HELPER_DATA_DIR = tmp
if (live) {
  const real = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data')
  for (const f of ['state.json', 'google.json']) if (fs.existsSync(path.join(real, f))) fs.copyFileSync(path.join(real, f), path.join(tmp, f))
}

const { config } = await import('./config.js')
const { todayText, nightText } = await import('./monitoring/delivery.js')
const { lessonsOnly } = await import('./day.js')

let passed = 0
let failed = 0
const ok = (cond, name) => {
  if (cond) passed++
  else {
    failed++
    console.log(`FAIL  ${name}`)
  }
}

const date = new Date(2026, 9, 18) // Sunday 18 October 2026
config.briefAlways = false

// ── the message holds exactly the three things asked for ─────────────────────
const full = todayText(
  {
    events: [{ when: '09:00', title: 'פגישה עם מדריך' }],
    tasks: [{ title: 'להגיש טופס', overdue: false }, { title: 'לשלם חשבון', overdue: true }],
    reminders: [{ time: '18:00', text: 'להתקשר לסבתא' }],
    lessons: '08:10 שיעורים 1-2: מתמטיקה, חדר 12\n10:00 שיעור 3: אנגלית, חדר 4',
    homework: [{ title: 'עבודה בהיסטוריה', course: 'היסטוריה', due: 'מחר' }],
  },
  date
)
ok(full.startsWith('בוקר טוב, נאור. היום'), 'starts with a greeting and the day')
ok(full.includes('\nביומן: 09:00 פגישה עם מדריך.\n'), 'one event is a sentence, not a one-line list')
ok(full.includes('משימות להיום:') && full.includes('- להגיש טופס') && full.includes('- לשלם חשבון (באיחור)'), 'has tasks, overdue marked')
ok(full.includes('- 18:00 להתקשר לסבתא'), 'reminders count as tasks')
ok(full.includes('שיעורים:') && full.includes('מתמטיקה'), 'has the lessons')
ok(!full.includes('עבודה בהיסטוריה') && !full.includes('מטלות'), 'homework is not in it')
ok(!full.includes('בלילה') && !full.includes('פישינג') && !full.includes('דיוג') && !full.includes('זרקתי'), 'none of the old extras')

const two = todayText({ events: [{ when: '09:00', title: 'פגישה' }, { when: '17:30', title: 'אימון' }] }, date)
ok(two.includes('ביומן:\n- 09:00 פגישה\n- 17:30 אימון'), 'two events are a list')
ok(todayText({ tasks: [{ title: 'לשלם חשבון', overdue: true }] }, date).includes('משימות להיום: לשלם חשבון (באיחור).'), 'one task is a sentence, overdue marked')
ok(todayText({ events: [{ when: '09:00', title: 'מה קורה?' }] }, date).includes('ביומן: 09:00 מה קורה?') && !todayText({ events: [{ when: '09:00', title: 'מה קורה?' }] }, date).includes('?.'), 'no full stop after a question mark')
ok(todayText({ events: [], tasks: [], reminders: [], lessons: '' }, date) === '', 'nothing today -> no message')
config.briefAlways = true
ok(todayText({ events: [], tasks: [], reminders: [], lessons: '' }, date).includes('אין היום'), 'unless it is set to always send')
config.briefAlways = false
const onlyLessons = todayText({ lessons: '08:10 שיעור 1: מתמטיקה' }, date)
ok(onlyLessons.includes('שיעורים:') && !onlyLessons.includes('ביומן') && !onlyLessons.includes('משימות'), 'a section with nothing is left out entirely')
ok(!todayText({ events: [{ when: '10:00', title: 'x' }] }, date).includes('undefined'), 'missing fields never print "undefined"')

// ── today's weather ──────────────────────────────────────────────────────────
const { weatherSentence, weatherToday } = await import('./services.js')
const w = { place: 'חיפה', min: 14, max: 21, text: 'מעונן חלקית', rain: 60 }
ok(weatherSentence(w) === 'בחיפה היום בין 14° ל-21°, מעונן חלקית, 60% סיכוי לגשם.', 'weather in one plain sentence')
ok(weatherSentence({ ...w, rain: 10 }) === 'בחיפה היום בין 14° ל-21°, מעונן חלקית.', 'a low chance of rain is left out')
ok(weatherSentence(null) === '', 'no weather, no sentence')
ok(weatherSentence({ ...w, rain: 80 }) === 'בחיפה היום בין 14° ל-21°, מעונן חלקית, 80% סיכוי לגשם. כדאי לקחת מטרייה.', 'likely rain adds the umbrella')
const withWeather = todayText({ events: [{ when: '09:00', title: 'פגישה' }], weather: w }, date)
ok(withWeather.startsWith('בוקר טוב, נאור. היום') && withWeather.split('\n')[1] === weatherSentence(w), 'the weather is the line right after the greeting')
ok(todayText({ weather: w }, date) === '', 'weather alone is not a reason to write when nothing is on')
config.briefAlways = true
ok(todayText({ weather: w }, date) === `בוקר טוב, נאור. ${weatherSentence(w)} אין היום יומן, משימות או שיעורים.`, 'an empty day on always: greeting, weather, and that the day is free')
config.ownerName = ''
ok(todayText({ weather: w }, date).startsWith(`בוקר טוב. ${weatherSentence(w)}`), 'OWNER_NAME=off: a greeting with no name')
config.ownerName = 'נאור'
config.briefAlways = false
const fakeFetch = async (url) => ({
  ok: true,
  json: async () => (url.includes('geocoding') ? { results: [{ name: 'חיפה', latitude: 32.8, longitude: 35 }] } : { daily: { time: ['2026-10-18'], weather_code: [2], temperature_2m_max: [21.4], temperature_2m_min: [13.6], precipitation_probability_max: [60] } }),
})
const got = await weatherToday('חיפה', { fetchFn: fakeFetch })
ok(got && got.min === 14 && got.max === 21 && got.text === 'מעונן חלקית' && got.rain === 60, 'weatherToday reads the forecast')
ok((await weatherToday('חיפה', { fetchFn: async () => { throw new Error('offline') } })) === null, 'a failed fetch gives no weather, never an error')
ok((await weatherToday('', { fetchFn: fakeFetch })) === null, 'no place, no weather')

// ── the weather tool without a city asks nothing: it uses where he is ────────
{
  const { tools: allTools } = await import('./tools.js')
  const { state } = await import('./store.js')
  const weatherTool = allTools.find((t) => t.name === 'get_weather')
  const asked = []
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url) => (asked.push(decodeURIComponent(String(url))), { ok: true, json: async () => ({ results: [] }) })
  try {
    await weatherTool.run({})
    ok(asked.some((u) => u.includes(`name=${config.briefCity}`)), 'no city and no location: his home city')
    state.location = { city: 'עכו', at: Date.now() }
    await weatherTool.run({ city: '' })
    ok(asked.some((u) => u.includes('name=עכו')), 'no city: his last shared location')
    await weatherTool.run({ city: 'אילת' })
    ok(asked.some((u) => u.includes('name=אילת')), 'a city he names wins')
    ok(!weatherTool.parameters.required?.includes('city'), 'the city is optional')
    const shabbat = allTools.find((t) => t.name === 'get_jewish_calendar')
    asked.length = 0
    delete state.location
    await shabbat.run({})
    ok(asked.some((u) => u.includes('geonameid=') && !u.includes('geonameid=281184')), 'Shabbat times without a city are for where he is, not Jerusalem')
  } finally {
    globalThis.fetch = realFetch
    delete state.location
  }
}

// ── lessons text ─────────────────────────────────────────────────────────────
ok(lessonsOnly('יום ראשון:\n08:10 שיעור 1: מתמטיקה') === '08:10 שיעור 1: מתמטיקה', 'timetable header is stripped')
ok(lessonsOnly('ביום שישי אין שיעורים במערכת') === '', 'a free day gives nothing')
ok(lessonsOnly('Webtop לא מחובר, אין לי מערכת שעות') === '', 'a disconnected Webtop gives nothing')
ok(lessonsOnly('לא הצלחתי לקרוא את מערכת השעות מ-Webtop') === '', 'a read failure gives nothing')

const { parseTimetableDay } = await import('./lessons.js')
const { tools, toolDefs } = await import('./tools.js')
const wed = new Date(2026, 9, 21)
const dayOf = (input) => parseTimetableDay(input, wed)
ok(dayOf('today').day === 3 && dayOf('היום').day === 3, 'today and היום are the current weekday')
ok(dayOf('tomorrow').day === 4 && dayOf('מחר').day === 4, 'tomorrow and מחר are the next weekday')
ok(dayOf('מחרתיים').day === 5, 'מחרתיים is two days ahead')
ok(dayOf('Wednesday').day === 3 && dayOf('wednesday').day === 3 && dayOf('SUNDAY').day === 0, 'English day names are accepted in any case')
ok(dayOf('יום רביעי').day === 3 && dayOf('רביעי').day === 3 && dayOf('שבת').day === 6, 'Hebrew day names, with or without יום, are accepted')
ok(dayOf('2026-10-21').day === 3 && dayOf('2026-10-27').day === 2, 'an ISO date maps to that weekday, including six days ahead')
ok(String(dayOf('2026-10-28').error).includes('השבוע הזה'), 'a date more than six days ahead is outside this week')
ok(String(dayOf('2026-02-31').error).includes('יום לא מוכר') && String(dayOf('nope').error).includes('יום לא מוכר'), 'a bad date or an unknown word is rejected')
const timetable = tools.find((t) => t.name === 'get_timetable')
ok(String(await timetable.run({ day: 'Wednesday' })).includes('Webtop לא מחובר') && !String(await timetable.run({ day: 'מחרתיים' })).includes('יום לא מוכר'), 'the tool accepts the new day forms')
ok(String(await timetable.run({ day: 'nope' })).includes('יום לא מוכר'), 'the tool still rejects an unknown day')
const lightWas = config.llm.light
config.llm.light = true
const lightDay = toolDefs([timetable])[0].function.parameters.properties.day.description
const lightFact = toolDefs([tools.find((t) => t.name === 'remember')])[0].function.parameters.properties.fact.description
config.llm.light = lightWas
ok(lightDay === 'today, tomorrow, Hebrew/English weekday or YYYY-MM-DD', 'light mode keeps a short hint on the timetable day')
ok(lightFact === undefined, 'light mode still drops ordinary parameter descriptions')

// ── the night's alerts go out separately, and only when there are any ────────
const empty = { watches: [], delivered: [], notes: [], suspicious: [] }
ok(nightText(empty) === '', 'no alerts -> no second message')
const night = nightText({
  watches: [{ pending_batch: [{ event_id: 'a', source: 'mail/x@y.com', title: 'חשבונית חדשה' }, { event_id: 'b', source: 'mail/x@y.com', title: 'כבר נמסר' }] }],
  delivered: ['b'],
  notes: [{ text: 'מטלה חדשה בקלאסרום' }],
  suspicious: [{ title: 'זכית בפרס', source: 'mail/x@y.com' }],
})
ok(night.startsWith('מה שהגיע בלילה:') && night.includes('חשבונית חדשה') && night.includes('מטלה חדשה') && night.includes('פישינג'), 'alerts are kept')
ok(!night.includes('כבר נמסר'), 'an alert already delivered is not repeated')

// ── the real thing, from a copy of today's data ──────────────────────────────
if (live) {
  const { getDay } = await import('./day.js')
  const day = await getDay()
  console.log(`live: events=${day.events.length} tasks=${day.tasks.length} reminders=${day.reminders.length} lessons=${day.lessons ? day.lessons.split('\n').length + ' lines' : 'none'}`)
  console.log('--- what the morning message would be right now ---')
  console.log(todayText(day, new Date()) || '(nothing today: no message would be sent)')
  console.log('---')
  ok(Array.isArray(day.events) && Array.isArray(day.tasks) && typeof day.lessons === 'string', 'getDay returns the expected shape')
}

fs.rmSync(tmp, { recursive: true, force: true })
console.log(`${passed} בדיקות עברו, ${failed} נכשלו`)
if (failed) process.exit(1)
console.log('הכול תקין')
