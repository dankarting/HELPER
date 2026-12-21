import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { liveVoiceFrom } from './live-voice.js'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// HELPER_DATA_DIR lets tests run against a throwaway folder instead of the real state.
export const DATA_DIR = process.env.HELPER_DATA_DIR || path.join(ROOT, 'data')
fs.mkdirSync(DATA_DIR, { recursive: true })

// HELPER_ENV_FILE, like HELPER_DATA_DIR, points tests at a throwaway copy.
// Resolved before the file is applied, so a test can point at its own file.
export const ENV_FILE = process.env.HELPER_ENV_FILE || path.join(ROOT, '.env')

// File values win over process env. Docker injects env_file once, when the container is created, and a later
// `docker restart` keeps those stale values. The settings page writes the mounted .env, so the file is the copy
// that must be read on every start. Keys absent from the file are left as the process set them.
export function applyEnvFile(file = ENV_FILE) {
  if (!file || !fs.existsSync(file)) return
  for (const raw of fs.readFileSync(file, 'utf8').split('\n')) {
    const trimmed = raw.replace(/\r$/, '').trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const body = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed
    const eq = body.indexOf('=')
    if (eq <= 0) continue
    const key = body.slice(0, eq).trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue
    let value = body.slice(eq + 1).trim()
    const quoted = (value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))
    if (quoted && value.length >= 2) value = value.slice(1, -1)
    process.env[key] = value
  }
}
applyEnvFile()

// An empty line in .env ("KEY=") counts as unset, so the default applies.
const env = (k, d = '') => (process.env[k] || d).trim()

// Every time the assistant reads or prints is in this zone, whatever the computer's own clock is set to.
process.env.TZ = env('TIMEZONE', 'Asia/Jerusalem')

// Up to five mailboxes: MAIL_*, MAIL2_*, ... MAIL5_*
const mailAccounts = () =>
  ['MAIL', 'MAIL2', 'MAIL3', 'MAIL4', 'MAIL5']
    .map((p) => ({ host: env(`${p}_HOST`), user: env(`${p}_USER`), pass: env(`${p}_PASS`) }))
    .filter((a) => a.host && a.user && a.pass)

// "23:00-07:00" -> minutes since midnight, or null when unset or malformed.
function parseQuiet(value) {
  const m = value.match(/^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/)
  return m ? { from: m[1] * 60 + Number(m[2]), to: m[3] * 60 + Number(m[4]) } : null
}

// Obscura's egress. Its own value wins. "direct" means none. An empty value reuses the errand proxy,
// and an empty errand proxy reuses the Webtop proxy, so Israeli shops see the same exit the owner already set.
export function obscuraProxyFrom(own, errand, webtop) {
  const pick = (value) => String(value ?? '').trim()
  const mine = pick(own)
  if (/^direct$/i.test(mine)) return ''
  if (mine) return mine
  const shop = pick(errand)
  if (/^direct$/i.test(shop)) return ''
  if (shop) return shop
  const web = pick(webtop)
  if (web && !/^direct$/i.test(web)) return web
  return ''
}

const DEFAULT_FEEDS = [
  'https://www.ynet.co.il/Integration/StoryRss1854.xml',
  'https://www.maariv.co.il/Rss/RssFeedsMivzakiChadashot',
  'https://www.israelhayom.co.il/rss.xml',
].join(',')

const build = () => ({
  uiPort: Number(env('UI_PORT', '3210')) || 3210,
  quiet: parseQuiet(env('QUIET_HOURS')),
  llm: {
    baseUrl: env('LLM_BASE_URL', 'https://api.openai.com/v1').replace(/\/+$/, ''),
    apiKey: env('LLM_API_KEY'),
    model: env('LLM_MODEL'),
    // The brain for conversation turns and the agent's planning (src/llm.js brainModel). Empty = Sonnet 5.5.
    // sonnet / opus / haiku, or a full model id. "legacy" = the old choice (LLM_STRONG_MODEL in smart mode, else LLM_MODEL).
    helperModel: env('HELPER_MODEL'),
    cheapModel: env('LLM_CHEAP_MODEL'),
    // Free models, for Helper's own learning (src/self-learn.js): it trains on these, never on the paid brain (Naor,
    // 13 Dec 2026: "שיתאמן אבל עם מודלים חינמיים"). OpenRouter's free router by default; FREE_MODEL=off = no free calls.
    // When the free model is busy or refuses, the learning step is skipped, unless FREE_FALLBACK=cheap lets
    // LLM_CHEAP_MODEL do it (that one costs money).
    free: ((v) => (v.toLowerCase() === 'off' ? '' : v))(env('FREE_MODEL', 'openrouter/free')),
    freeFallback: env('FREE_FALLBACK') === 'cheap',
    strongModel: env('LLM_STRONG_MODEL'),
    // One model or several, comma-separated, tried in this order when the main one is out of budget or failing.
    fallbackModels: env('LLM_FALLBACK_MODEL').split(',').map((s) => s.trim()).filter(Boolean),
    // A second provider, used only when every model of the first is out of quota or failing.
    backup: { baseUrl: env('LLM_BACKUP_BASE_URL').replace(/\/+$/, ''), apiKey: env('LLM_BACKUP_API_KEY'), model: env('LLM_BACKUP_MODEL') },
    // A preferred provider for conversation turns only (e.g. Coarena Opus). Any failure there falls back to LLM_MODEL and the rest.
    // LLM_PRIMARY_LIVE=false keeps live phone calls on LLM_MODEL for speed.
    primary: { baseUrl: env('LLM_PRIMARY_BASE_URL').replace(/\/+$/, ''), apiKey: env('LLM_PRIMARY_API_KEY'), model: env('LLM_PRIMARY_MODEL'), live: env('LLM_PRIMARY_LIVE') !== 'false' },
    // Light mode: for providers with a small tokens-per-minute budget (free tiers). Short persona, short history, short tool results.
    light: env('LLM_LIGHT') === 'true',
    // Smart mode: conversation turns think with LLM_STRONG_MODEL (e.g. Sonnet) and fall back to LLM_MODEL when it is
    // busy or failing. LLM_MODEL stays the fast model for live phone calls (unless LLM_SMART_LIVE=true) and
    // LLM_CHEAP_MODEL (or LLM_MODEL) does background work. LLM_SMART=off = the old behaviour, LLM_MODEL for everything.
    smart: env('LLM_SMART', 'on') !== 'off',
    smartLive: env('LLM_SMART_LIVE') === 'true',
    // Anthropic models (direct or via OpenRouter) keep the fixed part of the instructions and the tools in the
    // provider's prompt cache, so each step of a turn starts faster and costs less. LLM_PROMPT_CACHE=off disables it.
    promptCache: env('LLM_PROMPT_CACHE', 'on') !== 'off',
  },
  botName: env('BOT_NAME', 'Helper'),
  // The name the morning message greets him by ("בוקר טוב, נאור."). OWNER_NAME=off greets with no name.
  // ANTICIPATE=off takes the "already done" rule out of the persona: Helper goes back to offering the next step
  // instead of doing it (persona.md 2.8, persona.short.md ALREADY DONE).
  // PREP=off: no reminders to leave for today's events with a place, set on their own before the morning message
  // (src/prep.js).
  prep: env('PREP', 'on').toLowerCase() !== 'off',
  // When the evening run sets tomorrow's leave reminders (src/prep.js). off: only the morning run.
  prepEvening: env('PREP_EVENING', '21:00').toLowerCase() === 'off' ? '' : env('PREP_EVENING', '21:00'),
  // PREP_DAY=off: no daytime look. On, every 3 hours from 08:00 to 20:00 it sets leave reminders for events added to
  // today's calendar after the morning run, or on days the morning message is off (src/prep.js dayPrep).
  prepDay: env('PREP_DAY', 'on').toLowerCase() !== 'off',
  // PREP_SKIP_LATE=off: a leave reminder that could not ring before its event began (server down) still arrives late.
  // On, it is dropped quietly, since "leave by 15:25" at 16:30 only confuses.
  prepSkipLate: env('PREP_SKIP_LATE', 'on').toLowerCase() !== 'off',
  // How old a shared location may be and still count as where he leaves from (hours, default 12). Older, his city is
  // used instead (BRIEF_CITY), so yesterday's location in Tel Aviv does not set today's drive. off = always the last one.
  // PREP_FOLLOW_MOVES=off: a leave reminder stays at its old time when the meeting is moved. On, the next run (morning,
  // every 3 hours, evening) sees the new time for the same event and sets the reminder again for it.
  prepFollowMoves: env('PREP_FOLLOW_MOVES', 'on').toLowerCase() !== 'off',
  // PREP_DROP_GONE=off: a leave reminder stays even when its meeting was taken off the calendar. On, the next look
  // (morning, every 3 hours, evening) drops it, but only when every calendar answered and the event is gone that day.
  prepDropGone: env('PREP_DROP_GONE', 'on').toLowerCase() !== 'off',
  // PREP_JOIN=off: no reminder before an online meeting. On, a Zoom, Meet or Teams meeting on the calendar gets a
  // reminder PREP_JOIN_MIN minutes before (default 5) with its join link, set by the same looks as the leave reminders.
  prepJoin: env('PREP_JOIN', 'on').toLowerCase() !== 'off',
  // Minutes added to the drive when rain is likely (today's leave reminders): leave that much earlier. off or 0: none.
  // PREP_EARLY_NOTE=off: no evening heads-up. On, the evening run tells him once when a reminder it holds for tomorrow
  // rings before the morning message (src/prep.js earlyNote).
  // PREP_EVENING_RETRY=off: one evening look only. On, when a calendar did not answer, the evening run looks again an
  // hour later, up to three looks an evening (src/prep.js eveningPrep).
  // PREP_ROUGH_DRIVE=off: when the free route service does not answer, no leave reminder. On, a rough drive time from
  // the distance is used and the reminder says it is an estimate (src/prep.js roughMinutes).
  // PREP_PLACE_FALLBACK=off: a place the map does not know as written gets no leave reminder. On, it is tried without
  // its first part, then by its city when that is out of town (src/prep.js placeFallback).
  // AUDIT_OUTREACH=off: "who did you talk to?" goes through the plain activity search. On, it lists only the messages
  // that went to other people (WhatsApp, mail, Instinct), with whom and whether they were sent (src/audit.js).
  // PREP_SKIP_THERE=off: a leave reminder always rings. On, it is dropped when a location he shared in the last 30
  // minutes is within 400 m of the place (src/prep.js alreadyThere).
  // SNOOZE_FAST=off: "עוד 10 דקות" after a reminder goes to the model. On, it sets the reminder again at once
  // (src/snooze.js).
  snoozeFast: env('SNOOZE_FAST', 'on').toLowerCase() !== 'off',
  prepSkipThere: env('PREP_SKIP_THERE', 'on').toLowerCase() !== 'off',
  auditOutreach: env('AUDIT_OUTREACH', 'on').toLowerCase() !== 'off',
  prepPlaceFallback: env('PREP_PLACE_FALLBACK', 'on').toLowerCase() !== 'off',
  prepRoughDrive: env('PREP_ROUGH_DRIVE', 'on').toLowerCase() !== 'off',
  prepEveningRetry: env('PREP_EVENING_RETRY', 'on').toLowerCase() !== 'off',
  prepEarlyNote: env('PREP_EARLY_NOTE', 'on').toLowerCase() !== 'off',
  prepRainExtra: ((v) => (v === 'off' ? 0 : Number(v) >= 0 && Number(v) <= 30 ? Number(v) : 5))(env('PREP_RAIN_EXTRA', '5').toLowerCase()),
  prepJoinMin: ((v) => (Number(v) >= 1 && Number(v) <= 30 ? Number(v) : 5))(env('PREP_JOIN_MIN', '5')),
  prepFreshHours: ((v) => (v === 'off' ? 0 : Number(v) > 0 ? Number(v) : 12))(env('PREP_FRESH_HOURS', '12').toLowerCase()),
  anticipate: env('ANTICIPATE', 'on').toLowerCase() !== 'off',
  // The finishing rules (persona 3.1 and 3.2): define done, right source, check the source proves the exact claim,
  // say what is still unknown; and break an unfamiliar task into small checkable steps. FINISH_RULES=off takes them out.
  finishRules: env('FINISH_RULES', 'on').toLowerCase() !== 'off',
  ownerName: env('OWNER_NAME', 'נאור').toLowerCase() === 'off' ? '' : env('OWNER_NAME', 'נאור'),
  // Naor asked (12 Dec 2026) for a summary every morning at 8: that is the default now. DAILY_BRIEF_TIME=off turns it off.
  briefTime: env('DAILY_BRIEF_TIME', '08:00').toLowerCase() === 'off' ? '' : env('DAILY_BRIEF_TIME', '08:00'),
  briefAlways: env('DAILY_BRIEF_ALWAYS', 'true') !== 'false',
  // The morning message opens with today's weather where he is (free Open-Meteo, no key). off = no weather.
  briefWeather: env('BRIEF_WEATHER', 'on').toLowerCase() !== 'off',
  // The place for that weather when he has not shared a location.
  briefCity: env('BRIEF_CITY', 'חיפה'),
  // The morning message holds only today: calendar events, tasks and lessons. Night alerts go out separately.
  briefOnlyToday: env('DAILY_BRIEF_ONLY_TODAY', 'true') !== 'false',
  // Quiet monitoring (src/monitoring). Every default works with nothing set.
  watch: {
    statePath: env('WATCH_STATE_PATH') ? path.resolve(ROOT, env('WATCH_STATE_PATH')) : path.join(DATA_DIR, 'watch-state.json'),
    maxToolRounds: Number(env('WATCH_MAX_TOOL_ROUNDS', '4')) || 4,
    maxTokens: Number(env('WATCH_MAX_TOKENS', '2000')) || 2000,
    timeoutMs: Number(env('WATCH_CHECK_TIMEOUT_MS', '30000')) || 30000,
    seenCap: Number(env('WATCH_SEEN_IDS_CAP', '500')) || 500,
    // A placeholder left as "<...>" counts as unset.
    filterModel: env('WATCH_MODEL_FILTER').startsWith('<') ? '' : env('WATCH_MODEL_FILTER'),
    urgencyModel: env('WATCH_MODEL_URGENCY').startsWith('<') ? '' : env('WATCH_MODEL_URGENCY'),
    urgentDeadlineHours: Number(env('URGENT_DEADLINE_HOURS', '12')) || 12,
    overrideSource: env('WATCH_OVERRIDE_SOURCE'),
    overrideTopic: env('WATCH_OVERRIDE_TOPIC'),
  },
  // Listen to Google mailboxes live (IMAP IDLE) so new mail is reported the second it lands. false = poll every two minutes.
  liveMail: env('LIVE_MAIL', 'true') !== 'false',
  newsTime: env('NEWS_BRIEF_TIME'),
  // Self-initiated messages: how many a day at most (0 = never), and the least time between two.
  // Helper writing first (src/proactive.js): check-ins a few times a day, and coming back to what he left open.
  // Both skip quiet hours, wait while he is mid-conversation, and stop after MAX_UNANSWERED unanswered messages.
  proactive: {
    maxPerDay: Math.max(0, Number(env('CHECK_IN_PER_DAY', '2')) || 0),
    everyMinutes: Math.max(30, Number(env('CHECK_IN_EVERY_MINUTES', '180')) || 180),
    followUpsPerDay: Math.max(0, Number(env('FOLLOW_UPS_PER_DAY', '3')) || 0),
  },
  newsFeeds: env('NEWS_FEEDS', DEFAULT_FEEDS).split(',').map((s) => s.trim()).filter(Boolean),
  tavilyKey: env('TAVILY_API_KEY'),
  // Real flight data (src/flights.js). Travelpayouts: cheapest dates across a month or two, free token from
  // travelpayouts.com. Duffel: live offers with times, stops and layovers for exact dates, token from duffel.com.
  flights: {
    travelpayoutsToken: env('TRAVELPAYOUTS_TOKEN'),
    // A duffel_test_ token answers with made-up flights ("Duffel Airways"), so it is ignored unless DUFFEL_ALLOW_TEST=true.
    duffelToken: liveDuffelToken(env('DUFFEL_TOKEN'), env('DUFFEL_ALLOW_TEST') === 'true'),
    duffelTestIgnored: env('DUFFEL_TOKEN').startsWith('duffel_test_') && env('DUFFEL_ALLOW_TEST') !== 'true',
    currency: env('FLIGHTS_CURRENCY', 'usd').toLowerCase(),
    home: env('FLIGHTS_HOME', 'TLV').toUpperCase(),
  },
  // Places to stay (src/stays.js): SerpApi's Google Hotels API, hotels and vacation rentals. 250 free searches a
  // month at serpapi.com.
  stays: {
    serpapiKey: env('SERPAPI_KEY'),
    currency: env('STAYS_CURRENCY', 'ILS').toUpperCase(),
  },
  // YouTube search through the official Data API (src/youtube.js). Empty = read the results page as before.
  youtubeKey: env('YOUTUBE_API_KEY'),
  // Each message gets only the tools and instructions of the areas it is about (src/domains.js). off = every tool, always.
  routing: env('TOOL_ROUTING', 'on') !== 'off',
  // Off until the existing voice has passed a listening check. WhatsApp only.
  whatsappSpokenReplies: env('WHATSAPP_SPOKEN_REPLIES') === 'on',
  // The reaction on his message while Helper works: slow = a thinking face only when it takes a while, then off;
  // always = the old 🤔 then ✅ on every message; off = none (src/work-reaction.js).
  whatsappWorkReaction: env('WHATSAPP_WORK_REACTION', 'always').toLowerCase(),
  // Messages he sends in a row within this many ms are answered once, together (src/burst.js). 0 = each alone.
  // A plain thanks from him gets a ❤️ on the message instead of a written answer (src/thanks.js). off = the model answers.
  whatsappThanksReact: env('WHATSAPP_THANKS_REACT', 'on').toLowerCase() !== 'off',
  whatsappGatherMs: Math.min(5000, Math.max(0, Number(env('WHATSAPP_GATHER_MS', '1500')) || 0)),
  // Speech can live on a different provider than the chat model; it defaults to the same one.
  voice: {
    baseUrl: (env('VOICE_BASE_URL') || env('LLM_BASE_URL', 'https://api.openai.com/v1')).replace(/\/+$/, ''),
    apiKey: env('VOICE_API_KEY') || env('LLM_API_KEY'),
    sttModel: env('STT_MODEL'),
    ttsModel: env('TTS_MODEL'),
    ttsVoice: env('TTS_VOICE', 'alloy'),
  },
  // Speech defaults to Edge-TTS (src/tts.js) even when this key is set. TTS_PROVIDER=elevenlabs
  // selects it for speaking, and a failed Edge request falls back here only when the key and voice id are set.
  // The key still turns on ElevenLabs transcription when STT_MODEL is empty, and image, video, and the old phone agent.
  elevenlabs: {
    apiKey: env('ELEVENLABS_API_KEY'),
    voiceId: env('ELEVENLABS_VOICE_ID'),
    ttsModel: env('ELEVENLABS_TTS_MODEL', 'eleven_v3'),
    // Scribe v3 (Naor chose it on Dec 21, about $0.20 per audio hour); a v3 the account cannot use falls back to
    // scribe_v2, then scribe_v1 (src/media.js). ELEVENLABS_STT_MODEL=scribe_v1 goes back to the old model.
    sttModel: env('ELEVENLABS_STT_MODEL', 'scribe_v3'),
    imageModel: env('ELEVENLABS_IMAGE_MODEL', 'gemini-2.5-flash-image'),
    videoModel: env('ELEVENLABS_VIDEO_MODEL', 'bytedance-seedance-v2-mini'),
  },
  google: {
    clientId: env('GOOGLE_CLIENT_ID'),
    clientSecret: env('GOOGLE_CLIENT_SECRET'),
    // Accounts the assistant may read but never send from or write to (school).
    readOnly: env('GOOGLE_READONLY_ACCOUNTS').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean),
  },
  githubToken: env('GITHUB_TOKEN'),
  // Phone calls: the ElevenLabs voice agent, the secret its tool calls carry, and the local port its server listens on.
  phone: {
    agentId: env('ELEVENLABS_AGENT_ID'),
    secret: env('VOICE_SECRET'),
    port: Number(env('VOICE_PORT', '3211')) || 3211,
  },
  // A reminder before each lesson, from the Webtop timetable. LESSON_TIMES: when each lesson starts. At this school
  // lessons come in pairs that are one unit (1-2: 8:10-9:30 ...), so both lessons of a pair share its start time.
  lessons: {
    enabled: env('LESSON_REMINDERS', 'true') !== 'false',
    beforeMinutes: Number(env('LESSON_REMIND_MINUTES', '10')) || 10,
    times: env('LESSON_TIMES', '1=08:10,2=08:10,3=09:45,4=09:45,5=11:20,6=11:20,7=13:10,8=13:10,9=14:40,10=14:40,11=16:10,12=16:10'),
    // When each lesson ends. The reminder for a lesson goes out when the one before it ends; the first lesson of the
    // day, which has nothing before it, is reminded beforeMinutes ahead.
    ends: env('LESSON_END_TIMES', '1=09:30,2=09:30,3=11:05,4=11:05,5=12:40,6=12:40,7=14:30,8=14:30,9=16:00,10=16:00,11=17:30,12=17:30'),
  },
  // Twilio, used only to place the call out to the owner. TWILIO_FROM is the number the call comes from.
  twilio: { sid: env('TWILIO_ACCOUNT_SID'), token: env('TWILIO_AUTH_TOKEN'), from: env('TWILIO_FROM', '+17372508034') },
  // A signed-in browser window kept open on this computer (webtop-browser.bat), for sites that need a login.
  webtop: {
    url: env('WEBTOP_URL'),
    port: Number(env('WEBTOP_DEBUG_PORT', '9223')) || 9223,
    keepAliveMinutes: Math.max(1, Number(env('WEBTOP_KEEPALIVE_MINUTES', '10')) || 10),
    // 1: Chromium inside this process (the container), profile on the data volume. Unset: the home window, via the bridge when this is the cloud.
    cloud: ['1', 'true', 'yes'].includes(env('WEBTOP_CLOUD').toLowerCase()),
    // Optional proxy for that Chromium only (http:// or socks5://). A server outside Israel is blocked by Webtop's CloudFront.
    proxy: env('WEBTOP_PROXY'),
    // WhatsApp notices for new grades, timetable changes, exams and school events (src/webtop-watch.js).
    alerts: env('WEBTOP_ALERTS', 'true') !== 'false',
    alertsMinutes: Math.max(15, Number(env('WEBTOP_ALERTS_MINUTES', '60')) || 60),
    // The page whose own requests include the homework board (dashboard/GetHomeWork). Read only with SCHOOLWORK=on.
    homeworkPath: env('WEBTOP_HOMEWORK_PATH', '/dashboard'),
  },
  // fetch_page through Scrapling (Python, py/scrapling_worker.py): public HTTPS pages only, with DNS and redirect
  // checks. Off unless SCRAPLING_ENABLED=true. SCRAPLING_PYTHON is the interpreter inside its own venv.
  scrapling: {
    enabled: env('SCRAPLING_ENABLED') === 'true',
    python: env('SCRAPLING_PYTHON', path.join(ROOT, '.venv-scrapling', process.platform === 'win32' ? 'Scripts\\python.exe' : 'bin/python')),
    timeoutMs: Math.min(60000, Math.max(5000, Number(env('SCRAPLING_TIMEOUT_MS', '30000')) || 30000)),
    maxBytes: Math.min(10 * 1024 * 1024, Math.max(64 * 1024, Number(env('SCRAPLING_MAX_BYTES', String(2 * 1024 * 1024))) || 2 * 1024 * 1024)),
    maxChars: Math.min(100000, Math.max(1000, Number(env('SCRAPLING_MAX_CHARS', '30000')) || 30000)),
    concurrency: Math.min(4, Math.max(1, Number(env('SCRAPLING_CONCURRENCY', '2')) || 2)),
    // A controlled egress proxy (http://host:port). Only then may a name that has no local DNS answer be read,
    // because the proxy resolves it. Leave empty on a normal server.
    proxy: env('SCRAPLING_EGRESS_PROXY'),
  },
  // A second Chromium in the container, signed in to the personal Google account, for Google Home tiles.
  // Separate from Webtop so a school login and a home login do not share a profile.
  googleHome: {
    cloud: ['1', 'true', 'yes'].includes(env('GOOGLE_HOME_CLOUD').toLowerCase()),
    port: Number(env('GOOGLE_HOME_DEBUG_PORT', '9226')) || 9226,
    keepAliveMinutes: Math.max(1, Number(env('GOOGLE_HOME_KEEPALIVE_MINUTES', '10')) || 10),
  },
  // One shared X display for the cloud browsers, reached as a remote desktop.
  // noVNC listens inside the container only. The settings site proxies it, and Tailscale Serve can too.
  desktop: {
    enabled: ['1', 'true', 'yes'].includes(env('CLOUD_DESKTOP').toLowerCase()),
    display: env('CLOUD_DESKTOP_DISPLAY', ':99') || ':99',
    geometry: env('CLOUD_DESKTOP_GEOMETRY', '1280x800') || '1280x800',
    vncPort: Number(env('CLOUD_DESKTOP_VNC_PORT', '5900')) || 5900,
    webPort: Number(env('CLOUD_DESKTOP_WEB_PORT', '6080')) || 6080,
    upstream: env('CLOUD_DESKTOP_UPSTREAM', 'http://127.0.0.1:6080') || 'http://127.0.0.1:6080',
    vncPassword: env('CLOUD_DESKTOP_VNC_PASSWORD'),
  },
  // Self-teaching (lessons, tools it writes for itself, the night study). Off unless SELF_LEARNING=on: while it is off
  // none of its tools exist for the model, nothing is added to the prompt, and nothing runs at night.
  learning: ['on', '1', 'true', 'yes'].includes(env('SELF_LEARNING').toLowerCase()),
  // The learning loop on free models (src/self-learn.js): his corrections become standing rules, a sample of the
  // answers is checked by a free model, and a nightly review turns what the checks found into a few rules of its own.
  // LEARN_LOOP=off stops all of it; the rules already learned stay out of the prompt too.
  learnLoop: env('LEARN_LOOP', 'on').toLowerCase() !== 'off',
  // The share of answers a free model checks (0 = none, 1 = every one).
  selfReviewRate: Math.min(1, Math.max(0, Number(env('SELF_REVIEW_RATE', '0.3')) || 0)),
  // When the nightly review runs (HH:MM, his time). off = no nightly review.
  // Long missions Helper works on by itself, round after round, until done (src/missions.js). MISSIONS=off hides it.
  missions: env('MISSIONS', 'on').toLowerCase() !== 'off',
  missionMaxRounds: Math.min(40, Math.max(2, Number(env('MISSION_MAX_ROUNDS', '10')) || 10)),
  missionMaxHours: Math.min(24, Math.max(1, Number(env('MISSION_MAX_HOURS', '8')) || 8)),
  selfReviewAt: ((v) => (v.toLowerCase() === 'off' ? '' : v))(env('SELF_REVIEW_AT', '04:30')),
  // One Hebrew WhatsApp note after a deploy. UPDATE_NOTES=off skips it; anything else (including unset) sends.
  updateNotes: !['off', '0', 'false', 'no'].includes(env('UPDATE_NOTES', 'on').toLowerCase()),
  // Minutes between two update notes: deploys inside the gap wait and go out together (src/release-notes.js).
  updateNotesGap: Math.max(0, Number(env('UPDATE_NOTES_GAP', '180')) || 0),
  // Agent mode (src/planner.js): a goal of several stages gets a plan, steps and a check against "done" before the
  // answer. The plan stays to itself by default: a card before the answer splits one reply into two messages.
  // AGENT_SHOW_PLAN=on sends it once in the chat.
  // AGENT_MAX_STEPS: how many model steps a turn with a plan may take (one without a plan keeps the short limit).
  // The loop guard (src/loop-guard.js): stops a turn repeating calls that cannot bring anything new. On by default.
  loopGuard: {
    on: env('LOOP_GUARD', 'on') !== 'off',
    toolMax: Math.max(3, Math.min(30, Number(env('LOOP_TOOL_MAX')) || 8)),
    stopAfter: Math.max(1, Math.min(10, Number(env('LOOP_STOP_AFTER')) || 2)),
  },
  // Long tool results (src/tool-compress.js). 'auto': a cheap model (LLM_CHEAP_MODEL) shortens them, keeping numbers,
  // dates, names and links; with no cheap model, only the free line-picking clip. 'off': the old hard cut.
  toolCompress: {
    mode: ['off', 'auto', 'on'].includes(env('TOOL_COMPRESS', 'auto').toLowerCase()) ? env('TOOL_COMPRESS', 'auto').toLowerCase() : 'auto',
    waitMs: Math.max(0, Math.min(20000, Number(env('TOOL_COMPRESS_WAIT_MS')) || 6000)),
  },
  // People, places and things he talks about (src/entities.js). ENTITIES=off removes the tools and the prompt block.
  entities: env('ENTITIES', 'on') !== 'off',
  // Lasting facts he mentions in passing are saved by themselves (src/memory-learn.js), except health, which still waits
  // for his yes. MEMORY_AUTO_SAVE=off brings back an approval for every learned fact.
  memoryAutoSave: env('MEMORY_AUTO_SAVE', 'on').toLowerCase() !== 'off',
  agent: {
    showPlan: ['on', '1', 'true', 'yes'].includes(env('AGENT_SHOW_PLAN').toLowerCase()),
    maxSteps: Number(env('AGENT_MAX_STEPS')) > 0 ? Math.max(6, Math.min(60, Number(env('AGENT_MAX_STEPS')))) : 0,
    // AGENT_QUICK_STEPS: steps for a turn with no plan (empty = 20, light 8). 4 to 40.
    quickSteps: Number(env('AGENT_QUICK_STEPS')) > 0 ? Math.max(4, Math.min(40, Number(env('AGENT_QUICK_STEPS')))) : 0,
  },
  // The team (src/team/conductor.js): a researcher and a checker for a request that benefits from them. Off by
  // default; TEAM_MODE=off (or unset) is the old path exactly. TEAM_MODE=mock runs the roles on a scripted model,
  // for tests only. TEAM_MODE=live runs them on TEAM_MODEL, and only when every cost setting below is filled in:
  // a model's price and a cap per request and per day that the owner approved. One missing = the team stays off.
  team: {
    mode: ['live', 'mock'].includes(env('TEAM_MODE').toLowerCase()) ? env('TEAM_MODE').toLowerCase() : 'off',
    model: env('TEAM_MODEL'),
    maxModelCalls: Math.max(1, Math.min(4, Number(env('TEAM_MAX_MODEL_CALLS', '4')) || 4)),
    maxInTokens: Math.max(1000, Math.min(12000, Number(env('TEAM_MAX_IN_TOKENS', '12000')) || 12000)),
    maxOutTokens: Math.max(256, Math.min(4000, Number(env('TEAM_MAX_OUT_TOKENS', '4000')) || 4000)),
    deadlineMs: Math.max(5000, Math.min(90000, Number(env('TEAM_DEADLINE_SECONDS', '90')) * 1000 || 90000)),
    priceInPerMTok: Number(env('TEAM_PRICE_IN_PER_MTOK')) || 0,
    priceOutPerMTok: Number(env('TEAM_PRICE_OUT_PER_MTOK')) || 0,
    maxUsdPerRequest: Number(env('TEAM_MAX_USD_PER_REQUEST')) || 0,
    maxUsdPerDay: Number(env('TEAM_MAX_USD_PER_DAY')) || 0,
    // The war room (src/team/warroom.js) for a big task. Same TEAM_MODE switch and the same USD caps as the
    // flight profile. These ceilings are separate so a flight search stays at 4 calls / 90s, and env can only
    // lower them. TEAM_WAR_DEADLINE_SECONDS unset follows TEAM_DEADLINE_SECONDS.
    maxAgents: Math.min(4, Math.max(2, Number(env('TEAM_MAX_AGENTS', '4')) || 4)),
    maxRounds: Math.min(2, Math.max(1, Number(env('TEAM_MAX_ROUNDS', '2')) || 2)),
    warMaxCalls: Math.min(8, Math.max(2, Number(env('TEAM_WAR_MAX_CALLS', '8')) || 8)),
    warMaxInTokens: Math.min(20000, Math.max(2000, Number(env('TEAM_WAR_MAX_IN_TOKENS', '16000')) || 16000)),
    warMaxOutTokens: Math.min(6000, Math.max(256, Number(env('TEAM_WAR_MAX_OUT_TOKENS', '4000')) || 4000)),
    warDeadlineMs: env('TEAM_WAR_DEADLINE_SECONDS')
      ? Math.min(120000, Math.max(10000, Number(env('TEAM_WAR_DEADLINE_SECONDS')) * 1000 || 90000))
      : Math.max(5000, Math.min(90000, Number(env('TEAM_DEADLINE_SECONDS', '90')) * 1000 || 90000)),
    warUpdates: (() => {
      const n = Number(env('TEAM_WAR_UPDATES', '2'))
      return Number.isFinite(n) ? Math.min(3, Math.max(0, Math.floor(n))) : 2
    })(),
  },
  // New Classroom assignments prepared by Gemini in its own signed-in browser window (gemini-browser.bat).
  // autowork: auto = start as soon as one arrives, ask = ask in WhatsApp first, off = only when asked.
  // GEMINI_CLOUD: Gemini as one more Chromium on the cloud desktop (signed in there once). On by default when the
  // cloud desktop is on; GEMINI_CLOUD=off turns it off.
  gemini: {
    url: env('GEMINI_URL') || 'https://gemini.google.com/app',
    cloud: env('GEMINI_CLOUD').toLowerCase() !== 'off' && (['1', 'true', 'yes', 'on'].includes(env('GEMINI_CLOUD').toLowerCase()) || ['1', 'true', 'yes', 'on'].includes(env('CLOUD_DESKTOP').toLowerCase())),
    port: Number(env('GEMINI_DEBUG_PORT', '9224')) || 9224,
    timeoutMinutes: Math.max(2, Number(env('GEMINI_TIMEOUT_MINUTES', '15')) || 15),
  },
  // The assistant's own browser for errands (run_errand). In the cloud it is a third Chromium on the
  // shared desktop, profile data/errand-profile, debugging port on 127.0.0.1 only. ERRAND_PROXY
  // defaults to WEBTOP_PROXY; "direct" sends the errand browser out with no proxy.
  errand: {
    port: Number(env('ERRAND_DEBUG_PORT', '9227')) || 9227,
    proxy: env('ERRAND_PROXY'),
  },
  // Anonymous public pages (search, fetch, price survey) via Obscura, beside the Chromium windows.
  // Default on: a missing binary, a dead process, a timeout or a blocked page uses the previous reader.
  // The port is always bound to 127.0.0.1 inside the container and is not published. 9223/9224/9226/9227
  // belong to Webtop, Gemini, Google Home and the errand window; a request for one of those is ignored.
  obscura: {
    enabled: !['off', '0', 'false', 'no'].includes(env('OBSCURA_ENABLED', 'on').toLowerCase()),
    port: Number(env('OBSCURA_PORT', '9228')) || 9228,
    bin: env('OBSCURA_BIN', '/usr/local/bin/obscura'),
    timeoutMs: Math.min(45000, Math.max(5000, Number(env('OBSCURA_TIMEOUT_MS', '20000')) || 20000)),
    heapMb: Math.min(512, Math.max(64, Number(env('OBSCURA_V8_HEAP_MB', '192')) || 192)),
    maxRssMb: Math.min(800, Math.max(160, Number(env('OBSCURA_MAX_RSS_MB', '400')) || 400)),
    proxy: obscuraProxyFrom(env('OBSCURA_PROXY'), env('ERRAND_PROXY'), env('WEBTOP_PROXY')),
  },
  // "תשאל את ג'מיני": Google's Gemini through its official API (key from aistudio.google.com/apikey).
  // Daily encrypted backup to the owner's Google Drive (src/backup.js).
  backup: { passphrase: process.env.BACKUP_PASSPHRASE || '', account: env('BACKUP_GOOGLE_ACCOUNT').toLowerCase() },
  geminiApi: { key: env('GEMINI_API_KEY'), model: env('GEMINI_MODEL', 'gemini-2.5-flash') },
  // Bird (bird.com): an extra WhatsApp Business send path (src/bird.js). Off unless BIRD_ENABLED=true.
  // The personal WhatsApp link stays on Baileys. A key without the flag does not turn this on.
  // BIRD_WHATSAPP_FROM is the connected business number; it may stay empty for a Bird-managed template.
  bird: { enabled: env('BIRD_ENABLED') === 'true', key: env('BIRD_API_KEY'), from: env('BIRD_WHATSAPP_FROM'), webhookSecret: env('BIRD_WEBHOOK_SECRET'), owner: env('BIRD_OWNER_NUMBER') },
  classroomWork: {
    mode: ['auto', 'ask', 'off'].includes(env('CLASSROOM_AUTOWORK', 'auto')) ? env('CLASSROOM_AUTOWORK', 'auto') : 'auto',
    maxMb: Math.max(1, Number(env('CLASSROOM_MAX_MB', '50')) || 50),
  },
  // The assistant's own Linux machine in VirtualBox (see src/vm.js).
  vm: { name: env('VM_NAME', 'helper-box'), port: Number(env('VM_SSH_PORT', '2222')) || 2222, user: env('VM_USER', 'helper') },
  // Tools that always wait for the user's "yes" in the chat before they run, however they were called.
  // Typing, key presses and unlocking amount to running commands; the clipboard may hold a password.
  confirmAlways: env('CONFIRM_ALWAYS', 'pc_type,pc_press_key,pc_unlock,pc_clipboard_get,pc_clipboard_set').split(',').map((s) => s.trim()).filter(Boolean),
  // Turning the PC on (src/wake.js). mac is the PC's network card; relayTopic and secret pair this program with
  // home-relay/wake-relay.mjs when it runs somewhere that cannot reach the home network directly.
  wake: {
    mac: env('WAKE_MAC'),
    broadcast: env('WAKE_BROADCAST'),
    relayTopic: env('WAKE_RELAY_TOPIC'),
    secret: env('WAKE_SECRET'),
    relayBase: env('WAKE_RELAY_BASE', 'https://ntfy.sh').replace(/\/+$/, ''),
  },
  imageModel: env('IMAGE_MODEL'),
  mail: {
    accounts: mailAccounts(),
    pollMinutes: Math.max(2, Number(env('MAIL_POLL_MINUTES', '10')) || 10),
  },
  calendarUrl: env('CALENDAR_ICS_URL'),
  computerMode: ['off', 'ask', 'auto'].includes(env('COMPUTER_MODE', 'ask')) ? env('COMPUTER_MODE', 'ask') : 'ask',
  // Android phone over ADB. The tailnet is reached through PHONE_PROXY (SOCKS5). ask: reads run, writes need כן.
  // ask-writes is the same. ask-all also asks before a screenshot. auto runs writes; dangerous shell still asks. off hides the tools.
  phone: {
    host: env('PHONE_ADB_HOST'),
    proxy: env('PHONE_PROXY'),
    mode: ['off', 'ask', 'ask-writes', 'ask-all', 'auto'].includes(env('PHONE_MODE', 'ask')) ? env('PHONE_MODE', 'ask') : 'ask',
    // Screenshot + accessibility-tree agent. Off unless PHONE_VISION_AGENT=on (also true / 1).
    vision: ['on', 'true', '1'].includes(env('PHONE_VISION_AGENT', 'off').toLowerCase()) ? 'on' : 'off',
    visionModel: env('PHONE_VISION_MODEL'),
    visionWidth: Math.min(720, Math.max(240, Number(env('PHONE_VISION_WIDTH', '480')) || 480)),
    agentMaxSteps: env('PHONE_AGENT_MAX_STEPS'),
    // Empty: 180s for the vision loop, 8 minutes for the older tree loop. A set value applies to both.
    agentTimeoutSec: env('PHONE_AGENT_TIMEOUT_SEC'),
  },
  // DISCORD_WAKE=off: in a Discord call Helper answers every sentence of his, also with other people in the room. On,
  // with someone else there it answers only a sentence that calls it ("הלפר", "היי הלפר", "בוט", "היי בוט"), and for
  // DISCORD_WAKE_WINDOW seconds (default 20) after its answer a follow-up needs no name (src/voice-wake.js).
  discordWake: env('DISCORD_WAKE', 'on').toLowerCase() !== 'off',
  discordWakeWindow: ((v) => (Number(v) >= 0 && Number(v) <= 300 ? Number(v) : 20))(env('DISCORD_WAKE_WINDOW', '20')),
  // Discord, built in (src/discord.js): the bot's token, and optionally the owner's Discord user id.
  discord: { token: env('DISCORD_TOKEN'), ownerId: env('DISCORD_OWNER_ID') },
  // Home PC bridge (src/pc-bridge.js). The cloud listens; the Windows PC dials out. Empty secret = computer tools stay local-only.
  pcBridge: {
    secret: env('PC_BRIDGE_SECRET'),
    port: Number(env('PC_BRIDGE_PORT', '0')) || 0,
    url: env('PC_BRIDGE_URL'),
  },
  // Subagent runtime orchestration team (src/agent-team). Disabled by default.
  agentTeam: {
    enabled: ['on', '1', 'true', 'yes'].includes(env('AGENT_TEAM_ENABLED', 'false').toLowerCase()),
    maxWorkers: Math.min(2, Math.max(1, Number(env('AGENT_TEAM_MAX_WORKERS', '2')) || 2)),
    maxSubtasks: Math.min(2, Math.max(1, Number(env('AGENT_TEAM_MAX_SUBTASKS', '2')) || 2)),
    maxCalls: Math.min(4, Math.max(1, Number(env('AGENT_TEAM_MAX_CALLS', '4')) || 4)),
    provider: env('AGENT_TEAM_PROVIDER', 'openrouter'),
    model: env('AGENT_TEAM_MODEL', 'google/gemini-2.5-flash'),
    maxOutputTokensPerCall: Number(env('AGENT_TEAM_MAX_OUTPUT_PER_CALL', '1000')) || 1000,
    maxAttemptsPerCall: Number(env('AGENT_TEAM_MAX_ATTEMPTS', '1')) || 1,
    maxCostPerRequestUsd: Number(env('AGENT_TEAM_MAX_COST_PER_REQ', '0.03')) || 0.03,
    timeoutMs: Number(env('AGENT_TEAM_TIMEOUT_MS', '90000')) || 90000,
    maxInputTokens: Number(env('AGENT_TEAM_MAX_INPUT_TOKENS', '12000')) || 12000,
    maxOutputTokens: Number(env('AGENT_TEAM_MAX_OUTPUT_TOKENS', '4000')) || 4000,
  },
  // Live voice (src/live-voice.js). Off unless LIVE_VOICE=on and the LiveKit key pair is set.
  liveVoice: liveVoiceFrom(process.env),
  // Talking face (src/face.js). Off unless FACE_ENABLED=on, so a deploy changes nothing until the owner turns it on.
  // The GPU render runs on the home PC. This process only forwards audio over the existing bridge and frames back.
  face: {
    enabled: ['on', '1', 'true', 'yes'].includes(env('FACE_ENABLED', 'off').toLowerCase()),
    engine: ['pc', 'browser', 'auto'].includes(env('FACE_ENGINE', 'auto').toLowerCase()) ? env('FACE_ENGINE', 'auto').toLowerCase() : 'auto',
    tv: ['on', 'auto', 'off'].includes(env('FACE_TV', 'auto').toLowerCase()) ? env('FACE_TV', 'auto').toLowerCase() : 'auto',
    webrtc: ['on', '1', 'true', 'yes'].includes(env('FACE_WEBRTC', 'off').toLowerCase()),
    localUrl: env('FACE_LOCAL_URL', 'http://127.0.0.1:8771'),
    lipDelayMs: Math.min(2000, Math.max(0, Number(env('FACE_LIP_DELAY_MS', '350')) || 0)),
  },
})

export const liveDuffelToken = (token, allowTest = false) => (String(token || '').startsWith('duffel_test_') && !allowTest ? '' : String(token || ''))

export const config = build()

// Writes settings to .env (replacing a key's line, or appending it) and applies them to the running assistant.
// Every module reads `config.x` at the moment of use, so most changes take effect at once; the few values that
// are read only at startup (time zone, light mode, IMAP listeners, the settings port) need a restart.
export function saveSettings(updates) {
  const lines = fs.existsSync(ENV_FILE) ? fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/) : []
  for (const [key, raw] of Object.entries(updates)) {
    const value = String(raw).replace(/[\r\n]/g, ' ').trim()
    const i = lines.findIndex((l) => l.startsWith(key + '='))
    if (i >= 0) lines[i] = `${key}=${value}`
    else lines.push(`${key}=${value}`)
    process.env[key] = value
  }
  fs.writeFileSync(ENV_FILE, lines.join('\n'))
  Object.assign(config, build())
}

export const mailEnabled = () => config.mail.accounts.length > 0
export const calendarEnabled = () => Boolean(config.calendarUrl)
