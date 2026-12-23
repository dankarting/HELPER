import './secret-logs.js' // first, so every later log line is masked
import fs from 'node:fs'
import path from 'node:path'
import { randomInt } from 'node:crypto'
import { config, DATA_DIR } from './config.js'
import { lockHeldByOther } from './instance-lock.js'
import { state, save } from './store.js'
import { startWhatsApp } from './whatsapp.js'
import { runTurn, runTask, runBackground, runIsolated, runSideTurn, voiceFirst, resetHistory, compact, setSettingsUrl, backgroundDone, recoverConversation, recoveryNotice, noteMission } from './agent.js'
import { setMissionHooks } from './missions.js'
import { startJob, stopJobs, jobsText, listJobs, interruptedJobs } from './jobs.js'
import { resumeCut, resumedLine } from './job-resume.js'
import { newTaskId, recoverTasks, tasksText } from './task-journal.js'
import { modelsText } from './llm.js'
import { startScheduler, newsDigest, newsInBrief } from './scheduler.js'
import * as inbox from './inbox.js'
import * as inflight from './inflight.js'
import { prepare, preparePhotos, speak, speakMp3, transcribeAudio, canHear, transcriber } from './media.js'
import { notebookStatus } from './exam-prep.js'
import { sttLanguage, hearingPrompt, vocabulary } from './hearing.js'
import { prepareWhatsAppSpeech, deliverWhatsAppSpeech } from './whatsapp-speech.js'
import { setLocation, isLiveUpdate } from './location.js'
import { createOutbox } from './outbox.js'
import { noteSent } from './sent-notes.js'
import { chatModel, Aborted, modelsLine, brainModel, llm } from './llm.js'
import { DESIGN_PROMPT } from './discord-guild.js'
import { parseCommand } from './commands.js'
import { fastCommand, fastAction } from './fast-commands.js'
import { snoozeReply } from './snooze.js'
import { loadUserTools } from './tool-builder.js'
import { startMcp, mcpStatus } from './mcp.js'
import { registerTool, hasToolNamed } from './toolkit/registry.js'
import { status } from './status.js'
import { maskSettingsUrl, startUi } from './ui.js'
import { wakeEnabled, wakePc } from './wake.js'
import { startPcBridgeServer, bridgeLabel, bridgeConnected } from './pc-bridge.js'
import { googleHomeTransport } from './google-home.js'
import { tvConnected } from './tv-app.js'
import { closeCloudBrowsers, cloudGoogleHomeOn, cloudWebtopOn, ensureCloudBrowser, ensureCloudWebtop, errandCloudOn } from './webtop-browser.js'
import { startCloudDesktop } from './cloud-desktop.js'
import { startVoice } from './voice.js'
import { createMonitoring } from './monitoring/index.js'
import { inQuietHours } from './outbox.js'
import { calendarOn, listEvents } from './calendar.js'
import { getDay } from './day.js'
import { backupTick } from './backup.js'
import { humanError } from './style.js'
import { isNudge, progressLine } from './nudge.js'
import { spokenAgo } from './when-text.js'
import { line } from './voice-lines.js'
import { takeProactiveSlot } from './metrics.js'
import { parseBriefCommand, runBriefCommand } from './brief-command.js'
import { kindOf, noticeLevel, noticeSent, noticeEngaged, parseNoticeCommand, runNoticeCommand, demotionNote } from './notice-learning.js'
import { parsePhoneMessage, handlePhoneCommand, phoneEnabled, phoneStatus } from './phone.js'
import { doctorReport, parseDoctor } from './doctor.js'
import { announceRelease } from './release-notes.js'
import { parseLiveCall, liveCallReply, LIVE_NOTE, withHandoff, liveVoiceFrom } from './live-voice.js'
import { presentSpeech } from './face.js'
import * as groups from './groups.js'
import * as schoolwork from './schoolwork.js'
import { groupAdders } from './group-tools.js'
import { startDiscord } from './discord.js'
import { liveOn, liveProvider, elevenLiveToken } from './discord-live.js'
import { stsOn, stsInstructions } from './discord-sts.js'

let reconciled = false
import { scraplingEnabled, scraplingStatus } from './scrapling.js'
import { startObscura, stopObscura } from './obscura.js'
import { exec } from 'node:child_process'
import { recoverTeam, teamStatus } from './team/conductor.js'
import { allTools } from './tools.js'
import { record as recordAudit } from './audit.js'
import { createPanel, panelConfig, startPanelServer } from './panel.js'
import { createEventFeed, eventsConfig } from './panel-events.js'
import { createExecutor } from './panel-execute.js'
import { panelContext } from './panel-scopes.js'
import { connectInstinct, isInstinctMessage, onInstinctMessage, stopInstinctChat, recoverInstinct, flushInstinctRecovery, instinctRecoveryPending, reconcileInstinctRecovery } from './instinct.js'
import { workReaction } from './work-reaction.js'
import { createBurst, joinTexts, textsOf } from './burst.js'
import { withReplyContext, withoutNotes } from './reply-context.js'
import { createAskTracker } from './reaction-answer.js'
import { thanksReaction } from './thanks.js'
import { approvalScope, preApproved, remember, parseAnswer, answerHint, toolLabel, trustCommand, noteOutcome } from './approvals.js'

if (!config.llm.apiKey || !config.llm.model) {
  console.log('חסר LLM_API_KEY או LLM_MODEL. העתק את .env.example ל-.env ומלא אותם.')
  // 2 tells start.bat this is a setup problem, not a crash worth restarting for.
  process.exit(2)
}
// Open the bridge port before WhatsApp connects, so a platform health check is not waiting on the login.
startPcBridgeServer()
// The team (src/team/): a run cut off by the last stop is marked unclear, never run again on its own.
if (recoverTeam()) console.log('[team] a team run was cut off by the last stop; marked unclear, not repeated')
if (config.team.mode !== 'off') console.log(`[team] ${teamStatus()}`)
// fetch_page through Scrapling: say once at start whether it can run, so a missing venv shows in the log.
if (scraplingEnabled()) {
  scraplingStatus().then((s) => console.log(s.ok ? `[scrapling] זמין: Scrapling ${s.scrapling}, Python ${s.python}` : `[scrapling] לא זמין (${s.kind}): ${s.error}. fetch_page משתמש בקורא הרגיל רק כשהוא לא מותקן`))
}
startObscura().then((s) => {
  if (s.started) console.log(`[obscura] מאזין על 127.0.0.1:${s.port} (לא מפורסם). חיפוש, דפים וסקר מחירים עוברים אליו; חלונות Chromium לא משתנים`)
  else if (s.reason && s.reason !== 'off' && s.reason !== 'offline') console.log(`[obscura] לא עלה (${s.reason}). חיפוש, דפים וסקר מחירים נשארים בדרך הרגילה`)
})
function startCloudBrowsers() {
  if (cloudWebtopOn()) ensureCloudWebtop().catch((e) => console.log(`[webtop] ${e.message}`))
  if (cloudGoogleHomeOn()) ensureCloudBrowser('google-home').catch((e) => console.log(`[google-home] ${e.message}`))
  if (errandCloudOn()) ensureCloudBrowser('errand').catch((e) => console.log(`[errand] ${e.message}`))
  if (config.gemini.cloud) ensureCloudBrowser('gemini').catch((e) => console.log(`[gemini] ${e.message}`))
}
if (config.desktop.enabled) {
  startCloudDesktop().then(startCloudBrowsers).catch((e) => console.log(`[desktop] ${e.message}`))
} else {
  startCloudBrowsers()
}

// One assistant per data folder: two would share the WhatsApp session and answer every message twice.
// The lock lives on the persistent disk, so a reboot can leave a PID that now belongs to tini or a browser.
// Only a live node process running src/index.js, other than us, counts. Anything else is deleted.
const LOCK = path.join(DATA_DIR, 'helper.lock')
const HEALTHY = path.join(DATA_DIR, 'healthy')
if (fs.existsSync(LOCK)) {
  const lockedBy = Number(fs.readFileSync(LOCK, 'utf8'))
  if (lockHeldByOther(lockedBy)) {
    console.log(`העוזר כבר רץ (תהליך ${lockedBy}). סגור את החלון השני לפני שמפעילים שוב.`)
    process.exit(2)
  }
  fs.rmSync(LOCK, { force: true })
}
fs.writeFileSync(LOCK, String(process.pid))
fs.rmSync(HEALTHY, { force: true })
process.on('exit', () => fs.rmSync(LOCK, { force: true }))
// The cloud browsers are closed first, so their sign-ins are on disk when the container stops.
let stopping = false
for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK'])
  process.on(signal, () => {
    if (stopping) return
    stopping = true
    closeCloudBrowsers().finally(() => {
      stopObscura()
      process.exit(0)
    })
  })
// start.bat reads this file as "the last run was fine", and stops retrying only after a string of quick crashes.
setTimeout(() => fs.writeFileSync(HEALTHY, ''), 5 * 60000).unref()

// One bad promise should not take the assistant down; start.bat restarts it if something worse does.
process.on('unhandledRejection', (e) => console.log(`[error] ${e?.message || e}`))

const CONFIRM_TIMEOUT = 5 * 60000
const LATE_NOTE = 120
const burst = createBurst({ quietMs: config.whatsappGatherMs })
const APPROVE = ['👍', '✅', '❤️', '👌']
const DENY = ['👎', '❌']
const EXAMPLES = `*דברים לנסות*
• "תזכיר לי מחר ב-8 להביא את הטופס"
• "תעקוב אחרי המחיר של [קישור] ותגיד לי כשהוא מתחת ל-300"
• "כל בוקר ב-7:30 תגיד לי מה יש לי היום"
• "מה יש להגיש השבוע?"
• "מה יש לי בטלפון?" או "תשלוט לי בטלפון"
• לשלוח לי תמונה של דף עבודה (גם כמה עמודים ברצף), PDF, קובץ Excel, סרטון או הודעה קולית, ואחריה מה לעשות איתם`
const HELP = `*פקודות*
/status - מה מחובר ואחרי מה אני עוקב
/mcp - שירותי MCP שמחוברים ומה לא עלה
/doctor (או "מה לא עובד") - מה תקוע עכשיו ומה מתקן את זה
/trust - על מה הפסקתי לשאול "כן?" (ואיך להחזיר)
/wake - מדליק את המחשב מרחוק
/watch status - מעקב שקט: מה נצפה, כמה סונן, מה מושתק או מוגבר (/watch לכל הפקודות)
עצור - מפסיק את מה שאני עושה עכשיו, כולל משימות ברקע, ומוותר על מה שחיכה בתור. בזמן שאני עובד על תשובה גם "עזוב" או "לא משנה" עוצרים, ו"נו?" או "מה קורה?" מקבלים מיד איפה זה עומד
מה רץ - המשימות שרצות ברקע עכשיו. עצור את <שם> עוצר רק אחת
שיחה חדשה (או /new) - מתחיל שיחה חדשה (זיכרון, תזכורות ומעקבים נשארים)
/voice on - עונה בהודעה קולית על כל הודעה, /voice off חוזר לטקסט
תתקשר אליי - קישור לשיחה חיה (כבוי עד LIVE_VOICE=on)
/compact - מסכם את השיחה כדי לחסוך
/model strong - עובר למודל החזק, /model default חוזר
/unpair - מנתק את הצ'אט הזה
/help - ההודעה הזאת
סיכום הבוקר ב-7:30 - משנה את שעת הודעת הבוקר. "תפסיק את סיכום הבוקר" מכבה, "תחזיר את סיכום הבוקר" מחזיר
מה אתה שולח לי - אילו הודעות יזומות נשלחות. "תפסיק לשלוח לי חדשות" משתיק, "תחזור לשלוח לי חדשות" מחזיר
צמד טלפון <פורט> <קוד> - צימוד חד-פעמי לניפוי אלחוטי
חבר טלפון <פורט> - חיבור לפורט של ניפוי אלחוטי. אחר כך העוזר עובר לפורט 5555 עד אתחול, גם בנתונים סלולריים

חוץ מזה פשוט כותבים לי: טקסט, הודעה קולית, תמונה או קובץ. "תשלוט לי בטלפון" ו"מה יש לי בטלפון" מפעילים את שליטת הטלפון. תשובה אחרונה שלא טובה? 👎 עליה ואני מתקן.`

let pairCode = null
let pendingConfirm = null
// The words of that question (with how to answer it), to ask again when he writes "?" while it waits.
let pendingQuestion = ''
// A yes-or-no question that timed out unanswered, so a late "כן" is read as the answer it is (lateYesNote).
let expiredQuestion = null
let settingsPage = ''
let queue = Promise.resolve()
// How many runs are in the queue or running from it, so a spoken request knows whether it would have to wait.
let queueLen = 0
const queued = (fn) => {
  queueLen++
  return queue.then(fn).finally(() => queueLen--)
}
// The turn that is running for a WhatsApp message ({ ac: AbortController, done: Promise }), so "עצור" can end it.
let activeTurn = null
// Bumped by "עצור" and "שיחה חדשה": messages that were already waiting in the queue are dropped, not answered late.
let stopEpoch = 0
// The desktop avatar's feed (src/panel-events.js): set only with PANEL_ENABLED=on and PANEL_EVENTS=on, null otherwise.
// avatarEvent takes a type name and nothing else, so no text, sender or title can reach the feed.
let avatarFeed = null
function avatarEvent(type) {
  try {
    avatarFeed?.publish(type)
  } catch {}
}

function announcePairing() {
  pairCode = String(randomInt(100000, 1000000))
  console.log(`\nקוד צימוד: ${pairCode}\nשלח את הקוד הזה בוואטסאפ בצ'אט שבו תרצה לדבר עם העוזר (למשל "הודעה לעצמך").\n`)
}

const isOwner = (m) =>
  state.owner && m.fromMe === state.owner.self && (m.jids.some((j) => state.owner.jids.includes(j)) || (state.owner.selfChat && m.selfChat))

// Messages that were still in flight when the last run ended (src/inflight.js): before WhatsApp connects, so nothing
// of this run is mixed in. Those with no inbox receipt move to recovery, and the owner hears once (tellRecovery,
// below, once notify and everything it touches exist). Nothing is answered again. Unanswered inbox entries from the
// last run are marked: an answer may have left before the stop, so the watchdog says "maybe", not "I did not answer".
state.wa ||= { seen: [], lastAt: 0 }
const strandedAtBoot = inflight.strand(state.wa, { inbox: state.inbox || [], all: true })
for (const e of state.inbox || []) if (!e.answered) e.restarted = true
save()
// The same for an Instinct conversation the stop cut off (src/instinct.js): metadata only, nothing sent again. Its
// notice is saved in the same write that ends the conversation, and handed to notify by tellRecovery.
recoverInstinct()
if (strandedAtBoot) console.log(`[inflight] ${strandedAtBoot} message(s) were mid-handling at the last stop; owner will be told, nothing replayed`)

// His last reply's question, for a 👍/👎 that answers it (src/reaction-answer.js).
const asks = createAskTracker()
const wa = await startWhatsApp(async (m) => {
  if (!state.owner) {
    if (!pairCode || !m.text.includes(pairCode)) return
    state.owner = { jid: m.jids[0], jids: m.jids, self: m.fromMe, selfChat: m.selfChat }
    pairCode = null
    save()
    console.log(`צומד לצ'אט ${m.jids[0]}`)
    await wa.send(state.owner.jid, `היי, אני ${config.botName} 👋 מעכשיו אפשר לכתוב לי כאן.\n\n${HELP}`)
    tellRelease()
    return
  }
  // Instinct's answers in the owner's chat with Instinct (src/instinct.js). Data only: never a command or an approval.
  if (isInstinctMessage(m)) {
    const done = await onInstinctMessage(m).catch((e) => `error: ${e.message}`)
    return console.log(`[instinct] ${done}`)
  }
  if (!isOwner(m)) return
  // A message of his that this device could not decrypt (src/whatsapp.js). Told once an hour at most, and the second
  // time in an hour with what fixes it for good.
  if (m.unreadable) return tellUnreadable(m.unreadable)
  // He deleted a message for everyone. Still waiting: it is not answered. Being answered on its own: the turn stops
  // quietly, as if he had said stop. Already answered, or answered together with other messages: nothing changes.
  if (m.revoked) {
    const waitingItem = burst.dropId(m.revoked)
    if (waitingItem) console.log('[whatsapp] a deleted message was taken out before its turn')
    else if (activeTurn?.ids?.length === 1 && activeTurn.ids[0] === m.revoked) {
      console.log('[whatsapp] the message being answered was deleted; stopping that turn')
      activeTurn.ac.abort()
    }
    return
  }
  let text = m.text.trim()
  // He corrected a message that is still waiting in line: the waiting one takes the new words (its notes stay),
  // so it is answered once, as he meant it, not answered and then answered again as an edit.
  if (m.edited && m.editOf && text && burst.editId(m.editOf, (was) => was.slice(0, was.length - withoutNotes(was).length) + text)) {
    console.log('[whatsapp] a waiting message was edited; it will be answered as corrected')
    const entry = (state.inbox || []).find((e) => e.id === m.editOf)
    if (entry) entry.text = inbox.clip(text)
    return
  }

  // A reaction answers a pending approval: thumbs-up approves, thumbs-down cancels. Otherwise a 👍/👎 on the question
  // his last reply asked is his yes/no to it (src/reaction-answer.js), and anything else is ignored.
  if (m.reaction) {
    const answer = APPROVE.includes(m.reaction) ? true : DENY.includes(m.reaction) ? false : null
    if (pendingConfirm && answer !== null) {
      const resolve = pendingConfirm
      pendingConfirm = null
      resolve(answer)
      return
    }
    const said = pendingConfirm ? null : asks.answerFor(m.reaction, m.reactedTo)
    // A 👎 on an answer that asked nothing: it missed, and he gets a fix or one short question (src/reaction-answer.js).
    const missed = said || pendingConfirm ? null : asks.dislikedFor(m.reaction, m.reactedTo)
    if (missed) {
      m = { ...m, reaction: undefined, text: missed.text, quoted: missed.reply.slice(0, 300), quotedMine: true, quotable: null }
      text = missed.text
    } else if (!said) return
    else {
      m = { ...m, reaction: undefined, text: said.text, quoted: said.question.slice(0, 300), quotedMine: true, quotable: null }
      text = said.text
    }
  }
  // A message of his counts toward notices he was sent. This does not touch follow-up pacing (src/proactive.js).
  noticeEngaged(Date.now(), { text, quoted: m.quoted })
  // "תפסיק לשלוח לי חדשות" / "תחזור לשלוח..." / "מה אתה שולח לי": one reply, no model.
  const noticeCmd = parseNoticeCommand(text)
  if (noticeCmd) return wa.send(state.owner.jid, runNoticeCommand(noticeCmd))
  // "תעביר את סיכום הבוקר ל-7:30" / "תפסיק את סיכום הבוקר" / "מתי סיכום הבוקר": one reply, no model.
  const briefCmd = parseBriefCommand(text)
  if (briefCmd) return wa.send(state.owner.jid, runBriefCommand(briefCmd))
  // A shared location is saved, no model involved. A bare 📍 gets a 📍 back; updates of a live location get nothing.
  // With a comment ("תזמין לכאן פיצה") the message goes on to the model, which now sees the new location.
  if (m.location) {
    const update = isLiveUpdate(m.location)
    await setLocation(m.location).catch((e) => console.log(`[location] ${e.message}`))
    if (!text) return update ? undefined : wa.react(state.owner.jid, m.key, '📍').catch(() => {})
  }
  // "עצור" ends what the assistant is doing and forgets what was waiting; "שיחה חדשה" does that and clears the chat.
  // Both answer at once: no model, no queue.
  const phoneCmd = parsePhoneMessage(text)
  if (phoneCmd) {
    if (pendingConfirm) {
      const resolve = pendingConfirm
      pendingConfirm = null
      resolve(false)
    }
    return wa.send(state.owner.jid, await handlePhoneCommand(phoneCmd))
  }
  // "עצור את <שם משימה>" stops that background task only. Anything else starting with it ("תעצור את השיר") is a
  // request for the model.
  const stopOne = text.match(/^ת?עצור את (.+?)[.!]?$/)
  if (stopOne && listJobs().some((j) => j.title.includes(stopOne[1].trim()))) {
    const stopped = stopJobs(stopOne[1])
    return wa.send(state.owner.jid, `עצרתי את ${stopped.map((t) => `"${t}"`).join(', ')}.`)
  }
  const command = parseCommand(text, { busy: Boolean(activeTurn) })
  if (command === 'jobs') return wa.send(state.owner.jid, jobsText())
  if (command === 'tasks') return wa.send(state.owner.jid, tasksText())
  if (command === 'models') return wa.send(state.owner.jid, modelsText())
  if (command) {
    // A question waiting for approval is answered "no" first, so the turn is not left hanging on it.
    if (pendingConfirm) {
      const resolve = pendingConfirm
      pendingConfirm = null
      resolve(false)
    }
    const running = activeTurn
    // Messages still gathering or waiting in line are dropped too, so "אין מה לעצור" would be wrong then.
    const waiting = burst.size()
    stopEpoch++
    running?.ac.abort()
    const stoppedJobs = stopJobs()
    // The conversation with Instinct (src/instinct.js) ends too.
    if (stopInstinctChat()) stoppedJobs.push('השיחה עם Instinct')
    if (command === 'stop') return wa.send(state.owner.jid, running || waiting || stoppedJobs.length ? `עצרתי${stoppedJobs.length ? `, כולל ${stoppedJobs.map((t) => `"${t}"`).join(', ')} שרץ ברקע` : ''}.` : 'אין מה לעצור.')
    // The stopped turn rolls its own messages back; the history is cleared only after that, never under it.
    if (running) await Promise.race([running.done, new Promise((r) => setTimeout(r, 10000))])
    resetHistory()
    return wa.send(state.owner.jid, line('newChat'))
  }
  // "נו?" / "?" while a yes-or-no question of ours waits: it is waiting for him, so the question comes back, and
  // stays open, instead of a "?" cancelling it.
  if (pendingConfirm && pendingQuestion && !m.hasMedia && !m.quoted && !parseAnswer(text) && isNudge(text))
    return wa.send(state.owner.jid, `מחכה לתשובה שלך על זה:\n${pendingQuestion}`)
  // A voice note while the question waits is heard first, so a "כן" said aloud answers it instead of cancelling it.
  // Only a short one: a longer voice note is a new message, as before.
  let spoken = ''
  const awaitingYes = pendingConfirm || (expiredQuestion && Date.now() - expiredQuestion.at < 30 * 60000)
  if (awaitingYes && !text && m.hasMedia && !m.photo && !m.quotedMedia && !m.forwarded && canHear()) {
    const media = await m.getMedia().catch(() => null)
    if (media) m.getMedia = async () => media
    if (media?.kind === 'audio') spoken = (await transcribeAudio(media.buffer, media.mime || 'audio/ogg', { language: sttLanguage() }).catch(() => '')).trim()
    if (spoken.length > 30) spoken = ''
  }
  if (pendingConfirm) {
    const resolve = pendingConfirm
    pendingConfirm = null
    const answer = parseAnswer(text || spoken)
    resolve(answer === 'always' ? 'always' : answer === 'yes')
    // "לא" just cancels. Anything else cancels too, and is then answered as the new message it is, since with
    // tasks in the background he may be talking about something else.
    if (answer) return
  }
  const trustReply = trustCommand(state, text)
  if (trustReply) {
    save()
    return wa.send(state.owner.jid, trustReply)
  }
  if (text === '/help') return wa.send(state.owner.jid, HELP)
  // A shortcut: no model, no queue, no cost. It answers while a long turn is still running.
  if (text === '/wake') return wa.send(state.owner.jid, wakeEnabled() ? `🖥️ ${await wakePc().catch((e) => `לא הצלחתי: ${e.message}`)}` : 'ההדלקה מרחוק לא מוגדרת. חסר WAKE_MAC בהגדרות.')
  if (parseLiveCall(text)) return wa.send(state.owner.jid, liveCallReply(settingsPage))
  // Only a command typed by the owner here reaches the watch registry. Nothing read from mail or the web can.
  if (text === '/watch' || text.startsWith('/watch ')) return wa.send(state.owner.jid, await monitoring.command(text))
  if (text === '/status') return wa.send(state.owner.jid, status(wa.connectedSince()))
  if (text === '/mcp') return wa.send(state.owner.jid, mcpStatus())
  // "/doctor" / "מה לא עובד": what is broken and what fixes it, no model (src/doctor.js).
  if (parseDoctor(text)) return wa.send(state.owner.jid, await doctorNow())
  if (text === '/compact') {
    const done = await compact(true).catch((e) => (console.log(`[compact] ${e.message}`), false))
    return wa.send(state.owner.jid, done ? line('compacted') : line('nothingToCompact'))
  }
  if (text === '/model' || text.startsWith('/model ')) {
    const want = text.slice(6).trim()
    if (want === 'default') state.modelOverride = ''
    else if (want === 'strong') {
      if (!config.llm.strongModel) return wa.send(state.owner.jid, 'לא הוגדר מודל חזק. צריך למלא LLM_STRONG_MODEL בקובץ .env')
      state.modelOverride = config.llm.strongModel
    } else if (want) state.modelOverride = want
    save()
    return wa.send(state.owner.jid, `מודל נוכחי: ${chatModel()}${state.modelOverride ? ' (נעול עד /model default או /new)' : ' (ברירת המחדל)'}`)
  }
  if (text === '/voice' || text.startsWith('/voice ')) {
    const want = text.slice(6).trim()
    if (want === 'on') state.voiceMode = 'always'
    if (want === 'off') state.voiceMode = 'match'
    save()
    return wa.send(state.owner.jid, state.voiceMode === 'always' ? 'מצב קול פעיל: אני עונה בהודעה קולית על כל הודעה. /voice off מכבה.' : 'מצב קול כבוי: אני עונה בקול רק על הודעה קולית. /voice on מפעיל.')
  }
  if (text === '/unpair') {
    await wa.send(state.owner.jid, 'נותקתי מהצ\'אט הזה. קוד צימוד חדש מופיע בחלון של התוכנה.')
    state.owner = null
    state.manualPair = true
    save()
    return announcePairing()
  }

  // A plain "תודה" gets a ❤️ on the message, as a person would answer it; never right after our own question
  // (src/thanks.js). WHATSAPP_THANKS_REACT=off sends it to the model as before.
  const heart = config.whatsappThanksReact && (!m.hasMedia || m.quotedMedia) && !m.location && !m.forwarded ? thanksReaction(text, state.history) : null
  if (heart) return wa.react(state.owner.jid, m.key, heart).catch(() => {})
  // "עוד 10 דקות" right after a reminder rang: set again at once, no model (src/snooze.js).
  const snoozed = m.forwarded || m.hasMedia || m.location ? null : snoozeReply(text, { quoted: m.quoted })
  if (snoozed) return wa.send(state.owner.jid, snoozed)
  // "תדליק את האורות": no model and no queue, the light comes on while the turn before it may still be thinking.
  const quick = m.forwarded ? null : await fastCommand(text)
  if (quick) return wa.send(state.owner.jid, quick.reply)
  // "נו?" / "מה קורה?" while his answer is being worked on: where it stands, at once, instead of a second answer
  // after the first (src/nudge.js). A swipe-reply, a file or a forward is a message of its own and goes on.
  // The same words as the message being answered, sent again because it seemed stuck, are such a nudge too.
  if (activeTurn && !m.hasMedia && !m.quoted && !m.forwarded && !m.location && (isNudge(text) || activeTurn.said?.includes(text))) {
    // He has heard where it stands, so the "still working" watchdog line for it would only repeat that.
    for (const e of state.inbox || []) if (activeTurn.ids?.includes(e.id)) e.alerted = true
    return wa.send(state.owner.jid, progressLine(activeTurn, Date.now(), { queued: burst.size() }))
  }
  const epoch = stopEpoch
  // From here the message waits for the model. It is logged, and a watchdog speaks up if no answer leaves.
  const msgId = m.key?.id
  state.inbox = inbox.received(state.inbox || [], msgId, text || (m.location ? '📍' : '[קובץ]'))
  // The durable receipt: saved before the message is handed to the queue, and only then out of the in-flight list.
  save()
  m.receipt?.()
  // Messages he writes in a row are answered once, together (src/burst.js), with the photos (up to 5) or the one
  // file, voice note or video among them. The other messages of a joined turn are settled when it starts.
  let joined = []
  const settle = (how) => {
    for (const id of [msgId, ...joined]) state.inbox = inbox.answered(state.inbox || [], id, how)
    save()
  }
  // What a swipe-reply answers, or that it was forwarded, goes in front as a note (src/reply-context.js).
  const photo = Boolean(m.photo && m.hasMedia)
  // Messages written while the assistant was off join each other (he gets one late answer, not one per message),
  // never the ones written after it came back.
  const late = m.lateSeconds > LATE_NOTE
  const lateYes = lateYesNote(text || spoken, Date.now())
  const item = burst.add({ text: lateYes + withReplyContext(text, m), msgId, group: late ? `${epoch}:late` : epoch, photo, media: Boolean(m.hasMedia), quotedMedia: Boolean(m.quotedMedia), getMedia: m.getMedia, joinable: (Boolean(text) || Boolean(m.hasMedia)) && !m.location })
  queue = queued(async () => {
    if (epoch !== stopEpoch) return burst.drop(item), settle('stopped') // stopped, or a new conversation began, while this was waiting its turn
    const group = await burst.take(item)
    if (!group) return item.revoked ? settle('skipped') : undefined // deleted by him, or answered together with an earlier message
    if (epoch !== stopEpoch) return settle('stopped')
    joined = group.slice(1).map((g) => g.msgId).filter(Boolean)
    const turnText = joinTexts(group)
    const ac = new AbortController()
    let finish
    activeTurn = { ac, done: new Promise((r) => (finish = r)), msgId, ids: [msgId, ...joined], started: Date.now(), step: null, said: textsOf(group).map((t) => withoutNotes(t).trim()) }
    wa.typing(state.owner.jid)
    // A long turn (search, several pages) outlasts one typing indicator. Once the answer is known to be spoken,
    // it shows "recording" instead.
    let recording = false
    const typing = setInterval(() => wa.typing(state.owner.jid, { voice: recording }), 8000)
    // The message gets a thinking face the moment work starts, swapped for a check mark once the answer has landed.
    let reacted = false
    let answered = false
    // A quick answer gets no reaction; a slow one a thinking face that comes off (src/work-reaction.js).
    const work = workReaction({ mode: config.whatsappWorkReaction, react: (emoji) => wa.react(state.owner.jid, m.key, emoji) })
    const react = (emoji) => (work.yield(), (reacted = true), wa.react(state.owner.jid, m.key, emoji))
    try {
      // Several photos: every one, in the order he sent them. Otherwise the turn's one file, voice note, video or
      // photo, whichever of its messages carried it, with all his words.
      const photos = group.filter((g) => g.photo)
      const carrier = group.find((g) => g.media)
      const media = photos.length > 1 || !carrier ? null : await carrier.getMedia().catch((e) => ({ failed: e }))
      const input = photos.length > 1
        ? preparePhotos(turnText, await Promise.all(photos.map((g) => g.getMedia().catch(() => null))))
        : media?.failed ? { failed: media.failed } : await prepare({ text: turnText, media })
      // The file never arrived (too big, or WhatsApp would not give it): he hears why, in the answer to what he wrote.
      if (input.failed) {
        console.log(`[media] ${input.failed.message}`)
        input.text = `${turnText ? `${turnText}\n` : ''}[${carrier.quotedMedia ? 'הוא עונה על' : 'הוא שלח'} ${carrier.photo ? 'תמונה' : 'קובץ'}, אבל לא הצלחתי להוריד ${carrier.photo ? 'אותה' : 'אותו'} מוואטסאפ${/[\u0590-\u05FF]/.test(input.failed.message) ? ` (${input.failed.message})` : ''}. אמור לו את זה בקצרה, ענה על מה שכתב אם אפשר בלי הקובץ, ובקש שישלח שוב.]`
      }
      // Several messages answered together: one answer to all of them, the way a person who read them all replies.
      const said = textsOf(group).length
      if (said > 1) input.text = `[${said} הודעות ששלח ברצף, כל אחת בשורה. ענה על כולן בתשובה אחת]\n${input.text}`
      // Written while the assistant was off: the model should know it is answering late, since "now" may have moved on.
      if (late)
        input.text = group.length > 1
          ? `[ההודעות האלה נכתבו לפני ${spokenAgo(m.lateSeconds)} ומאז, כשהיית כבוי. אתה עונה עליהן באיחור, בתשובה אחת - אמור זאת בקצרה, ובדוק אם הן עדיין רלוונטיות.]\n${input.text}`
          : `[ההודעה הזאת נכתבה לפני ${spokenAgo(m.lateSeconds)}, כשהיית כבוי. אתה עונה עליה באיחור - אמור זאת בקצרה, ובדוק אם היא עדיין רלוונטית.]\n${input.text}`
      const wantsVoice = input.voice || state.voiceMode === 'always'
      const spokenReply = Boolean(config.whatsappSpokenReplies && wantsVoice)
      if (wantsVoice) {
        recording = true
        wa.typing(state.owner.jid, { voice: true })
      }
      // Sending in the owner's name is offered only here, in his own WhatsApp chat, never to scheduled runs or the bridge.
      // messageId is the agent-team dedup key. msgId is the existing team conductor key. Both stay.
      let reply = await runTurn(input.text, { source: 'whatsapp', spokenReply, confirm, sendMedia, say, react, sendAs: wa.sendAs, findContact: wa.findContact, signal: ac.signal, onStep: (name) => activeTurn?.ac === ac && (activeTurn.step = { name, at: Date.now() }), background, msgId, messageId: m.key?.id || m.id }, input.image)
      // Every message gets an answer. Nothing came back and no emoji was chosen as the answer: one short question.
      if ((!reply?.trim() || /^SKIP\b/.test(reply.trim())) && !reacted) {
        console.log('[agent] the model returned no answer; asking him instead of staying silent')
        reply = inbox.NO_ANSWER
      }
      // A spoken message gets a spoken answer, and in "always" voice mode so does a typed one.
      // The opt-in path keeps a full companion when speech cannot carry the whole answer.
      const textBefore = wa.lastSentId()
      // He wrote more while this was worked on, or it is a late answer: the answer is a swipe-reply to his message,
      // so it is clear which one it answers.
      const quote = late || burst.size() > 0 ? m.quotable : null
      const delivery = spokenReply ? prepareWhatsAppSpeech(reply) : null
      const spoken = reply && wantsVoice ? await speak(delivery ? delivery.speech : reply, { prepared: Boolean(delivery) }).catch((e) => (console.log(`[voice] ${e.message}`), null)) : null
      if (delivery) {
        const sent = await deliverWhatsAppSpeech({
          reply, delivery, audio: spoken,
          sendText: (text) => wa.send(state.owner.jid, text, { quote }),
          sendVoice: (audio) => wa.sendVoice(state.owner.jid, audio),
          onVoiceError: (e) => console.log(`[voice] ${e.message}`),
        })
        if (sent.voiceSent) presentSpeech({ text: delivery.speech, audio: spoken, mime: 'audio/ogg', source: 'whatsapp', synthesize: false }).catch((e) => console.log(`[face] ${e.message}`))
      } else {
        // Flag-off legacy delivery is deliberately unchanged.
        if (spoken) {
          await wa.sendVoice(state.owner.jid, spoken)
          presentSpeech({ text: reply, audio: spoken, mime: 'audio/ogg', source: 'whatsapp', synthesize: false }).catch((e) => console.log(`[face] ${e.message}`))
        }
        if (reply && (!spoken || /https?:\/\//.test(reply))) await wa.send(state.owner.jid, reply, { quote })
      }
      answered = true
      // The text bubble this reply went out in, if one did, so a 👍 on its question is his yes.
      const textId = wa.lastSentId()
      asks.asked(textId !== textBefore ? textId : null, reply)
      settle(reacted && !reply ? 'reaction' : 'reply')
    } catch (e) {
      // Stopping is the user's own doing: no warning, the "עצרתי" has already been sent.
      if (e instanceof Aborted || ac.signal.aborted) {
        console.log('[agent] הופסק על ידי המשתמש')
        settle('stopped')
      } else if (config.whatsappSpokenReplies && e.deliveryUncertain === true) {
        // The work may already be complete. Only answer delivery is unconfirmed.
        // Do not invite repeating the task or automatically resend its original answer.
        console.log('[voice] answer text delivery unconfirmed')
        const noticeId = await wa.send(state.owner.jid, line('deliveryUnsure')).catch(() => null)
        if (typeof noticeId === 'string' && noticeId.trim()) settle('error')
      } else {
        console.log(`[agent] ${e.message}`)
        const told = await wa.send(state.owner.jid, humanError(e)).then(() => true, () => false)
        if (told) settle('error')
      }
    } finally {
      clearInterval(typing)
      if (!answered) wa.typing(state.owner.jid, { stop: true })
      // An emoji the model chose as its answer stays. After an error the thinking face just comes off.
      if (!reacted) work.finish(answered)
    }
    await compact().catch((e) => console.log(`[compact] ${e.message}`))
    if (activeTurn?.ac === ac) activeTurn = null
    finish()
  })
}, pairWithSelf, { on: groups.groupsOn, knows: groups.knowsGroup, setGroupName: groups.setGroupName, capture: (m) => groups.capture(m), bindSync: groups.bindGroupSync, isSchoolwork: groups.isSchoolworkGroup }, (m) => Boolean(state.owner) && (isInstinctMessage(m) || isOwner(m)))
if (wa.fetchGroupHistory) schoolwork.setLookbackFetch((jid, opts) => wa.fetchGroupHistory(jid, opts))
connectInstinct({ send: (jid, text) => wa.sendAs(jid, text), notify: (text) => (state.owner ? wa.send(state.owner.jid, text) : null) })

// Default pairing: the moment the QR is scanned, the assistant lives in the account's "message yourself" chat.
// Skipped after /unpair, where the user picks a chat with the pairing code instead.
async function pairWithSelf(me) {
  // Already paired with the self-chat: keep its list of addresses current, since the lid can become known later.
  if (state.owner?.selfChat && state.owner.self) {
    state.owner.jids = [...new Set([...state.owner.jids, me.jid, me.lid].filter(Boolean))]
    save()
  }
  // Once per run, as soon as there is a connection: settle any message that was mid-send when the last run ended.
  if (state.owner && !reconciled) {
    reconciled = true
    monitoring.reconcile().catch((e) => console.log(`[watch] ${e.message}`))
  }
  if (!state.owner && !state.manualPair) {
    state.owner = { jid: me.jid, jids: [me.jid, me.lid].filter(Boolean), self: true, selfChat: true }
    save()
    console.log('מחובר לצ\'אט שלך עם עצמך. כתוב שם כדי לדבר עם העוזר.')
    await wa.send(state.owner.jid, `היי, אני ${config.botName} 👋 מעכשיו כותבים לי כאן, בצ'אט שלך עם עצמך.\n\n${EXAMPLES}\n\n${HELP}`)
  }
  if (state.owner) tellRelease()
}

async function doctorNow() {
  const phone = phoneEnabled() ? await phoneStatus().then((p) => p.connected || Boolean(p.app?.connected)).catch(() => false) : null
  const voice = liveVoiceFrom()
  return doctorReport({
    whatsapp: Boolean(wa.connectedSince()),
    phone,
    tv: tvConnected() ? true : null,
    pc: config.pcBridge.secret && process.platform !== 'win32' ? bridgeConnected() : null,
    voice: voice.enabled ? voice.ready : null,
  }, { hearing: transcriber(), notebook: notebookStatus() })
}

let unreadableToldAt = 0
function tellUnreadable({ count }) {
  state.waUnreadable = { count: Date.now() - (state.waUnreadable?.at || 0) < 86400000 ? (state.waUnreadable.count || 0) + 1 : 1, at: Date.now() }
  save()
  if (Date.now() - unreadableToldAt < 3600000 && count !== 3) return
  unreadableToldAt = Date.now()
  const more = count >= 3 ? '\nזה קורה שוב ושוב, אז כנראה ההצפנה בין הטלפון לשרת התבלבלה. מה שמתקן: וואטסאפ בטלפון ← מכשירים מקושרים ← לנתק את HELPER ולסרוק מחדש מאתר ההגדרות.' : ''
  wa.send(state.owner.jid, line('unreadable', more)).catch(() => {})
}

// A deploy at night waits for the morning, and one soon after the last note waits out UPDATE_NOTES_GAP: one note
// then for everything that changed (src/release-notes.js).
let releaseLater = null
function tellRelease() {
  announceRelease({ send: (text) => wa.send(state.owner.jid, text), quiet: () => inQuietHours() })
    .then((r) => {
      if ((r?.reason !== 'quiet' && r?.reason !== 'soon') || releaseLater) return
      releaseLater = setTimeout(() => {
        releaseLater = null
        if (state.owner) tellRelease()
      }, 15 * 60000)
      releaseLater.unref?.()
    })
    .catch((e) => console.log(`[release] ${e.message}`))
}

const sendMedia = (media) => wa.sendMedia(state.owner.jid, media)
const say = (text) => wa.send(state.owner.jid, text)

// `media` ({ buffer, mime }): the question goes out as that image's caption, so a checkout screen and what it asks
// for arrive as one bubble.
// One approval is open at a time: with background tasks two could ask at once, and one "כן" must answer one question.
let confirmChain = Promise.resolve()
// Set when a live call hangs up in the middle of an approval, so that approval is a "no"
// and the next WhatsApp approval is not swallowed.
let declineNext = false
function confirm(question, media) {
  if (declineNext) {
    declineNext = false
    return Promise.resolve(false)
  }
  // Already approved for this turn, or for good with "תמיד" (src/approvals.js). Never for sends, money or admin.
  const scope = approvalScope.getStore()
  if (preApproved(state, scope)) {
    console.log(`[approve] ${scope.key} approved earlier, not asking again`)
    noteOutcome(scope, 'trusted')
    return Promise.resolve(true)
  }
  const asked = confirmChain
    .then(() => (preApproved(state, scope) ? (noteOutcome(scope, 'trusted'), true) : askOnce(question, media, scope)))
    .then((yes) => {
      if (scope?.outcomes?.at(-1) !== 'trusted') noteOutcome(scope, yes ? 'approved' : 'declined')
      return yes
    })
  confirmChain = asked.catch(() => {})
  return asked
}
function declinePendingConfirm() {
  if (pendingConfirm) {
    const resolve = pendingConfirm
    pendingConfirm = null
    resolve(false)
    return
  }
  declineNext = true
}

// Starts a background task (start_background_task). Its result, or why it failed, arrives as its own message.
// `run(signal, setStep)` replaces the agent for work done by something else (Claude Code).
function background(title, instruction, run) {
  // Its record in the task journal, kept with the job so a restart can read what it already did (src/job-resume.js).
  const taskId = run ? '' : newTaskId('job')
  const done = backgroundDone({ external: Boolean(run), send: (text) => wa.send(state.owner.jid, text) })
  const job = startJob(
    title,
    run || ((signal, setStep) => runBackground(title, instruction, { source: 'job', taskId, confirm: (q, media) => confirm(`(${title}) ${q}`, media), sendMedia, say, signal, patient: true, setStep })),
    // runBackground adds its own result to the conversation; a task run by something else, or one that failed,
    // leaves its status there (never the result or the error text), so "סיימת?" has something to refer to.
    (...args) => {
      avatarEvent('task-end')
      return done(...args)
    },
    // A task of Helper's own agent can be started again after a restart (src/job-resume.js).
    run ? {} : { resume: instruction, taskId }
  )
  avatarEvent('task-start')
  return job
}

// "כן" that comes after the question timed out (CONFIRM_TIMEOUT): the action did not run, and the model would
// otherwise not know what the yes is for. It runs again only through a new question, never on this late yes.
function lateYesNote(text, now) {
  const LATE_YES_WINDOW = 30 * 60000
  const q = expiredQuestion
  if (!q || pendingConfirm) return ''
  expiredQuestion = null
  const answer = String(text || '').trim().length <= 40 ? parseAnswer(text) : null
  if (now - q.at > LATE_YES_WINDOW || (answer !== 'yes' && answer !== 'always')) return ''
  return `[הוא ענה "${String(text).trim()}" על השאלה ששאלת: "${q.question.slice(0, 200)}". הזמן לאישור עבר לפני שענה, אז זה לא בוצע. אם זה עדיין רלוונטי, הפעל את זה שוב, והאישור יתבקש ממנו שוב.]\n`
}

function askOnce(question, media, scope) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (pendingConfirm === done) {
        pendingConfirm = null
        expiredQuestion = { question, at: Date.now() }
      }
      resolve(false)
    }, CONFIRM_TIMEOUT)
    // `ok` is true/false, or the answer word from approvals.parseAnswer ('yes' / 'always'). A yes is remembered for
    // the rest of this turn, "תמיד" for good, and only for tools that allow it.
    const done = (ok) => {
      clearTimeout(timer)
      const answer = ok === 'always' ? 'always' : ok ? 'yes' : 'no'
      if (remember(state, scope, answer)) {
        save()
        wa.send(state.owner.jid, `סגור, לא אשאל יותר לפני ${toolLabel(scope.key)}. לבטל: /trust`).catch(() => {})
      }
      resolve(answer !== 'no')
    }
    pendingConfirm = done
    expiredQuestion = null
    const text = `🔐 ${question}\n${answerHint(scope?.key)}`
    pendingQuestion = text
    const sent = media ? wa.sendMedia(state.owner.jid, { ...media, caption: text }).catch(() => wa.send(state.owner.jid, text)) : wa.send(state.owner.jid, text)
    sent.catch(() => done(false))
  })
}

const outbox = createOutbox((text) => wa.send(state.owner.jid, text).then((id) => (asks.offered(id, text), id)))
// Once an hour: a daily encrypted backup to Drive, when a passphrase is set (src/backup.js).
setInterval(() => backupTick((text) => notify(text)).catch((e) => console.log(`[backup] ${e.message}`)), 3600 * 1000).unref()
setTimeout(() => backupTick((text) => notify(text)).catch(() => {}), 5 * 60000).unref()

const cutShort = interruptedJobs()
// Tasks cut in the last hours go on as long missions; the rest are reported as cut, as before (src/job-resume.js).
const { resumed: resumedJobs, lost: lostJobs } = resumeCut(cutShort)
// What a restart cut in the conversation itself (src/agent.js): a turn of his, results that waited for it, and the
// tasks above. The history gets their status; he gets one more line only for a result that may not have reached him.
const cutTalk = recoverConversation(cutShort)
// Tasks of the server's own that a restart cut are marked "unknown" in the journal, never left "running".
recoverTasks()
if (cutTalk.cutTurn || cutTalk.unsure.length) console.log(`[agent] אחרי הפעלה מחדש: ${cutTalk.cutTurn ? 'תור אחד נקטע, ' : ''}${cutTalk.unsure.length} תוצאות שלא ידוע אם הגיעו`)
if (cutTalk.unsure.length) outbox.notify(recoveryNotice(cutTalk), true).catch(() => {})
if (lostJobs.length) outbox.notify(line('tasksCut', lostJobs.map((j) => `"${j.title}"`).join(', '), lostJobs.length > 1), true).catch(() => {})
if (resumedJobs.length) outbox.notify(resumedLine(resumedJobs)).catch(() => {})

// WhatsApp cannot report its own outage, so after WHATSAPP_DOWN_ALERT_MIN minutes without it the alert goes out
// through Discord, and WhatsApp itself says how long it was gone once it is back.
const WHATSAPP_DOWN_ALERT_MIN = 10
let whatsappDownSince = 0
let whatsappDownAlerted = false
setInterval(() => {
  if (!state.owner) return
  if (wa.connectedSince()) {
    if (whatsappDownAlerted) {
      const minutes = Math.round((Date.now() - whatsappDownSince) / 60000)
      outbox.notify(line('whatsappBack', minutes), true).catch(() => {})
    }
    whatsappDownSince = 0
    whatsappDownAlerted = false
    return
  }
  whatsappDownSince ||= Date.now()
  if (whatsappDownAlerted || Date.now() - whatsappDownSince < WHATSAPP_DOWN_ALERT_MIN * 60000) return
  whatsappDownAlerted = true
  console.log(`[whatsapp] מנותק כבר ${WHATSAPP_DOWN_ALERT_MIN} דקות`)
  state.discordOutbox = [...state.discordOutbox, { text: `⚠️ וואטסאפ של ${config.botName} מנותק כבר ${WHATSAPP_DOWN_ALERT_MIN} דקות. אם זה לא חוזר לבד, ייתכן שצריך לקשר מחדש (מכשירים מקושרים). המצב באתר ההגדרות.`, speak: false, at: Date.now() }].slice(-20)
  save()
}, 60000).unref()

// scripts/auto-update.sh leaves a note here when it had to roll back a broken update. It is sent once, as soon as
// WhatsApp is up again, so a failed deploy is never silent.
const DEPLOY_NOTICE = path.join(DATA_DIR, 'deploy-notice.txt')
if (fs.existsSync(DEPLOY_NOTICE)) {
  const text = fs.readFileSync(DEPLOY_NOTICE, 'utf8').trim()
  fs.rmSync(DEPLOY_NOTICE, { force: true })
  if (text) outbox.notify(text, true).catch(() => {})
}
// Scheduled tasks wait their turn in the same queue as chat messages, so two model runs never interleave.
const scheduledTask = (instruction, { noAsk = false } = {}) => {
  const run = queued(() => runTask(instruction, { source: 'task', confirm: noAsk ? async () => false : confirm, sendMedia, say, patient: true }))
  queue = run.catch(() => {})
  return run
}
// Quiet monitoring owns mail, calendar and the morning brief. Its only way out is a message to the owner.
// The tools HELPER wrote for itself and Naor approved come back with it, each checked again before it loads.
if (config.learning) loadUserTools().then((n) => n && console.log(`[tools] נטענו ${n} כלים שהעוזר כתב לעצמו`)).catch((e) => console.log(`[tools] ${e.message}`))
// MCP servers he listed in data/mcp.json (src/mcp.js): their tools wait behind tool_search, and ask before they act.
startMcp({ dataDir: DATA_DIR, register: registerTool, taken: hasToolNamed }).then((r) => r.tools && console.log(`[mcp] ${r.tools} כלים מ-${r.servers} שירותים`)).catch((e) => console.log(`[mcp] ${e.message}`))

const monitoring = createMonitoring({
  // Kept for the model as well (src/sent-notes.js): the brief and alerts never enter the chat history.
  send: (text) => wa.send(state.owner.jid, text).then((r) => (noteSent(text), r)),
  onSent: (type) => avatarEvent(type === 'alert' ? 'alert' : 'message'),
  getDay: () => getDay(new Date(), { credit: true, prep: true }),
  news: () => (newsInBrief() ? newsDigest() : ''),
  // Spoken morning brief on the face page. presentSpeech does nothing while FACE_ENABLED is off.
  onBrief: (text) => presentSpeech({ text, source: 'brief' }),
})

// Proactive notices from the rest of the assistant. During quiet hours a non-urgent one is not held to be sent
// on its own at 08:00: it joins the night's batch and arrives inside the one morning brief.
// Outside quiet hours, non-urgent notices are also capped per day (MESSAGE_BUDGET, default 6): past the cap they
// join the next brief instead of buzzing his phone again.
function notify(text, urgent = false, key, kindName) {
  const kind = kindOf(key, kindName)
  const level = noticeLevel(kind, urgent)
  // Explicit mute, or (only with NOTICE_LEARNING=true) a kind he keeps ignoring: do not buzz him.
  if (level === 'drop') {
    if (key && !state.sentKeys.includes(key)) {
      state.sentKeys = [...state.sentKeys, key].slice(-500)
      save()
    }
    return Promise.resolve()
  }
  // The first time a kind goes quieter, the next brief says so and how to undo it.
  const told = level !== 'interrupt' ? demotionNote(kind) : ''
  if (told) monitoring.addNote(told)
  // Learned "quieter": same path as quiet hours, it waits for the next brief.
  if (level === 'batch') {
    if (key) {
      if (state.sentKeys.includes(key)) return Promise.resolve()
      state.sentKeys = [...state.sentKeys, key].slice(-500)
      save()
    }
    monitoring.addNote(text)
    return Promise.resolve()
  }
  // 'interrupt' is the previous rule: urgent always, otherwise quiet hours and the daily budget.
  const already = Boolean(key && state.sentKeys.includes(key))
  if (urgent || (!inQuietHours() && (already || takeProactiveSlot()))) {
    if (!urgent && !already) noticeSent(kind, Date.now(), text)
    avatarEvent(urgent ? 'alert' : 'message')
    return outbox.notify(text, urgent, key)
  }
  if (key) {
    if (state.sentKeys.includes(key)) return Promise.resolve()
    state.sentKeys = [...state.sentKeys, key].slice(-500)
    save()
  }
  monitoring.addNote(text)
  return Promise.resolve()
}
// Long missions ask for approval the usual way and join the conversation when done (src/missions.js).
setMissionHooks({ confirm: (q, media) => confirm(q, media), noteDone: noteMission })
startScheduler(notify, scheduledTask, monitoring)

// One notice per incident of messages that were mid-handling (src/inflight.js), and one for an Instinct conversation
// the last stop cut off (src/instinct.js). Through notify, so quiet hours, the daily budget and the brief apply.
// Called only from here on: notify reaches monitoring and the outbox, which do not exist earlier in this file.
// A notice stays open until notify accepted it (src/recovery-notice.js); the watchdog below tries again each minute.
function tellRecovery() {
  if (inflight.reconcile(state.wa) | reconcileInstinctRecovery()) save()
  inflight.flushRecovery(state.wa, notify, save)
  flushInstinctRecovery(notify)
}
tellRecovery()
// WhatsApp groups (src/groups.js): once a minute it checks whether a round of reading is due (every
// GROUPS_EVERY_MINUTES). Only a test, cancellation or change for today or tomorrow is sent now, through notify, so
// quiet hours and the daily budget apply; the rest waits for the morning brief and "מה פספסתי?".
setInterval(() => groups.tick({ notify, adders: groupAdders(), onFresh: schoolwork.groupsHook(notify) }).catch((e) => console.log(`[groups] ${e.message}`)), 60000).unref()
startVoice()
setInterval(outbox.flush, 30000)
// A message that waited UNANSWERED_ALERT_MIN minutes (default 5, 0 = off) with no answer gets one short note, never
// silence: still in the queue behind a long task, or lost. The log has every message and how it was answered.
const UNANSWERED_ALERT_MIN = process.env.UNANSWERED_ALERT_MIN === undefined || process.env.UNANSWERED_ALERT_MIN === '' ? 5 : Number(process.env.UNANSWERED_ALERT_MIN) || 0
setInterval(() => {
  // A message stuck in flight in this run (onMessage threw before its receipt) is not left unknown forever.
  // Also drains incidents from an overflow, or a notice that was attempted but not accepted, with nothing new stranded.
  if (inflight.strand(state.wa, { inbox: state.inbox || [] })) save()
  // A handed notice counts only once the outbox recorded it as sent; one it pushed out unsent is opened again.
  tellRecovery()
  if (!state.owner || !state.inbox?.length || !wa.connectedSince()) return
  // Waiting on his 👍 is waiting on him, not a stuck message.
  if (pendingConfirm) return
  const late = inbox.overdue(state.inbox, { minutes: UNANSWERED_ALERT_MIN, busy: Boolean(activeTurn), active: activeTurn?.msgId })
  if (!late.length) return
  save()
  for (const l of late) wa.send(state.owner.jid, l.text).catch((e) => console.log(`[inbox] ${e.message}`))
}, 60000).unref()

if (!state.owner) {
  if (state.manualPair) announcePairing()
  else console.log('אחרי סריקת הקוד העוזר יתחבר לבד לצ\'אט שלך עם עצמך ("הודעה לעצמך").')
}
if (brainModel().warning) console.log(`[model] ${brainModel().warning}`)
console.log(`${config.botName} רץ. מודל: ${modelsLine()} | שליטה במחשב: ${config.computerMode}${bridgeLabel()}`)

// Exit code 3 asks start.bat for an immediate restart, with no crash delay.
// A message that came in through the bridge (Discord) takes its turn in the same queue as WhatsApp, with the same
// memory and tools. Anything the assistant needs approved, or sends as a file, still goes to the WhatsApp chat.
const BRIDGE_NOTE = {
  voice: (source) => `[שיחה קולית דרך ${source}. התשובה שלך תוקרא בקול: משפט או שניים, בלי עיצוב, בלי אימוג'י, בלי קישורים ובלי רשימות.]`,
  text: (source) => `[הודעה דרך ${source}. עיצוב רגיל של צ'אט, לא של וואטסאפ.]`,
}
// Spoken requests come first (runSideTurn in src/agent.js): PD on the PC, Discord voice. With anything in the queue
// they run at once on the side instead of waiting behind it.
const SPOKEN = new Set(['pc', 'discord-voice'])
const bridgeAsk = (text, { voice, source, media, task }) => {
  if (voice && SPOKEN.has(source) && voiceFirst() && queueLen > 0 && !media) {
    console.log(`[priority] ${source} voice runs now, ahead of ${queueLen} in the queue`)
    return runSideTurn(`${BRIDGE_NOTE.voice(source)}\n${text}`, { source: String(source).slice(0, 30), confirm, sendMedia, say, taskId: task })
  }
  const run = queued(async () => {
    // The same "עצור" that ends a WhatsApp turn ends a voice turn from the app, including a phone-agent run.
    const ac = new AbortController()
    let finish
    const done = new Promise((r) => (finish = r))
    activeTurn = { ac, done }
    try {
      // A file from the bridge (a Discord attachment) is read the same way as one sent in WhatsApp.
      const input = media ? await prepare({ text, media }) : { text }
      return await runTurn(`${BRIDGE_NOTE[voice ? 'voice' : 'text'](source)}\n${input.text}`, { source: String(source || 'bridge').slice(0, 30), confirm, sendMedia, say, signal: ac.signal, taskId: task }, input.image)
    } catch (e) {
      if (e instanceof Aborted || ac.signal.aborted) return 'עצרתי.'
      throw e
    } finally {
      if (activeTurn?.ac === ac) activeTurn = null
      finish()
    }
  })
  queue = run.catch(() => {}).then(() => compact().catch(() => {}))
  return run
}

// One spoken turn. A plain home command (lights, the projector, the PC) runs at once and skips the model
// and the queue, the same as in WhatsApp. Anything else uses the same queue, tools and WhatsApp approval
// as a chat message. Hanging up declines an open approval.
// handoffAfter (seconds): a call is not a place for a minute of silence. When the turn is still running after that
// long, the caller hears one line ("I'm on it, I'll send it on WhatsApp"), the turn keeps going without the call, and
// its answer arrives in WhatsApp. Hanging up after the handoff no longer stops it.
async function liveTurn(text, { signal, handoffAfter = 0 } = {}) {
  const ac = new AbortController()
  let handedOff = false
  const onAbort = () => {
    if (handedOff) return
    declinePendingConfirm()
    ac.abort()
  }
  if (signal?.aborted) onAbort()
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const quick = await fastCommand(text)
    if (quick) return quick.reply
    const run = queued(() => runTurn(`${LIVE_NOTE}\n${text}`, { source: 'live', confirm, sendMedia, say, signal: ac.signal }))
    queue = run.catch(() => {}).then(() => compact().catch(() => {}))
    return await withHandoff(run, handoffAfter, {
      onLate: () => {
        handedOff = true
        console.log(`[live] turn still running after ${handoffAfter}s; the answer goes to WhatsApp`)
      },
      deliver: (text) => say(text).catch(() => {}),
    })
  } finally {
    signal?.removeEventListener('abort', onAbort)
    declineNext = false
  }
}

// The remote panel (src/panel.js). Off unless PANEL_ENABLED=on. Its turns wait in the same queue as everything else,
// over the credential's own conversation, with no memory, no WhatsApp history and only the tools its scopes open.
// Anything that needs approval is asked in the WhatsApp chat, like every other approval; nothing typed in the
// panel can answer it.
let panelBusy = 0
function panelTurn(text, { actor, scopes, history, onWaiting }) {
  const run = queued(async () => {
    panelBusy++
    try {
      const ctx = panelContext({ actor, scopes, all: allTools(), confirm, onWaiting, timeZone: process.env.TIMEZONE || 'Asia/Jerusalem' })
      const messages = [...history, { role: 'user', content: text }]
      const reply = await runIsolated(messages, ctx)
      return { reply, denied: ctx.denied, history: messages }
    } finally {
      panelBusy--
    }
  })
  queue = run.catch(() => {})
  return run
}
const panelCfg = panelConfig()
// The avatar feed rides on the panel: no panel, no feed. PANEL_EVENTS=on turns it on; it is off by default.
if (panelCfg.enabled && eventsConfig().enabled) avatarFeed = createEventFeed()
const panel = panelCfg.enabled
  ? createPanel({
      file: path.join(DATA_DIR, 'panel.json'),
      run: panelTurn,
      status: () => ({ queueBusy: Boolean(activeTurn) || panelBusy > 0, computerMode: config.computerMode, pcBridgeConnected: bridgeConnected(), pendingApprovals: pendingConfirm ? 1 : 0 }),
      // Connection only. The lights are known only when they go through the home bridge; the cloud browser's
      // Google Home session is not checked without trying, so it is 'unknown'.
      devices: () => ({
        lights: googleHomeTransport().primary === 'home' ? (bridgeConnected() ? 'connected' : 'disconnected') : 'unknown',
        tv: tvConnected() ? 'connected' : 'disconnected',
      }),
      notify: (text) => notify(text, true),
      fast: { action: fastAction },
      execute: createExecutor(),
      events: avatarFeed,
      audit: recordAudit,
      origin: panelCfg.origin,
      port: panelCfg.port,
      trustProxy: panelCfg.trustProxy,
    })
  : null
if (panel) startPanelServer(panel, panelCfg)

// The built-in Discord bot (src/discord.js). Off while DISCORD_TOKEN is empty. Its pairing code goes to WhatsApp.
// Slash commands, server management and voice calls ride on the same bot (src/discord-commands.js).
// A server design gets only the owner's description, never his memory or tools. DISCORD_VOICE=off turns calls off.
startDiscord({
  ask: (text, media) => bridgeAsk(text, { voice: false, source: 'discord', media }),
  askVoice: (text) => bridgeAsk(text, { voice: true, source: 'discord-voice' }),
  design: async (description) => (await llm([{ role: 'system', content: DESIGN_PROMPT }, { role: 'user', content: description }], null, chatModel(), undefined, { max_completion_tokens: 6000 })).content || '',
  voice: process.env.DISCORD_VOICE === 'off' ? null : { speakMp3, transcribe: (wav) => transcribeAudio(wav, 'audio/wav', { language: process.env.DISCORD_STT_LANGUAGE ?? 'he', prompt: hearingPrompt() || 'שיחה בעברית עם העוזר האישי הלפר.' }), canHear,
    debugWav: '/tmp/helper-last-call.wav',
    // DISCORD_LIVE=on: hear him as he talks, like a ChatGPT voice chat (src/discord-live.js). Needs ElevenLabs.
    // DISCORD_LIVE_PROVIDER=gemini: Gemini's live transcription instead (GEMINI_API_KEY).
    live: !liveOn()
      ? null
      : liveProvider() === 'gemini'
        ? config.geminiApi.key ? { getToken: async () => config.geminiApi.key, keyterms: () => ['הלפר', ...vocabulary()] } : null
        : config.elevenlabs.apiKey ? { getToken: () => elevenLiveToken({ apiKey: config.elevenlabs.apiKey }), keyterms: () => ['הלפר', ...vocabulary()] } : null,
    // DISCORD_STS=gemini: talk straight with Gemini Live (it hears and speaks; Helper answers through ask_helper).
    sts: stsOn() && config.geminiApi.key ? { apiKey: config.geminiApi.key, instructions: stsInstructions(config.ownerName) } : null,
  },
  tellOwner: (text) => {
    if (!state.owner) throw new Error('וואטסאפ עוד לא מקושר')
    return wa.send(state.owner.jid, text)
  },
})

const settingsUrl = startUi({ connectedSince: () => wa.connectedSince(), restart: () => process.exit(3), agent: bridgeAsk, liveTurn, panel })
settingsPage = settingsUrl
setSettingsUrl(settingsUrl)
console.log(`\nאתר ההגדרות (חיבור חשבונות, העדפות, מה פעיל):\n${maskSettingsUrl(settingsUrl)}\n`)
// On a fresh install the page opens by itself, since connecting accounts is the next thing to do.
if (!state.owner && process.platform === 'win32' && !process.env.HELPER_DATA_DIR) exec(`start "" "${settingsUrl}"`)
