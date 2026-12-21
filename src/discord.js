// Discord, built in. HELPER logs in as its own Discord bot and answers its owner in private messages, with the
// same memory, tools and queue as WhatsApp. On top of that: slash commands and buttons for everything
// (src/discord-commands.js), server management (src/discord-guild.js) and voice calls (src/discord-voice.js).
// It never reads server messages (no Message Content or Guild Messages intent), and in a server every answer to the
// owner is ephemeral, so nothing private is ever written where other people can read it.
//
// Turn on: DISCORD_TOKEN (the bot's token from discord.com/developers). The owner is DISCORD_OWNER_ID, or, when
// that is empty, whoever proves it by typing a code that HELPER sends to the owner's WhatsApp.
import WebSocket from 'ws'
import { randomInt, createHash } from 'node:crypto'
import { config } from './config.js'
import { state, save } from './store.js'
import { splitMessage } from './discord-ui.js'
import { createCommands } from './discord-commands.js'
import { createVoice } from './discord-voice.js'
import { humanError } from './style.js'
export { splitMessage }

const API = 'https://discord.com/api/v10'
// GUILDS (servers and their channels, for management), GUILD_VOICE_STATES (who is in which voice room, for calls)
// and DIRECT_MESSAGES. None is privileged: Discord delivers the text of a DM without Message Content, and slash
// commands and buttons need no intent at all. Server messages are never received.
export const INTENT = { GUILDS: 1 << 0, GUILD_VOICE_STATES: 1 << 7, DIRECT_MESSAGES: 1 << 12 }
export const INTENTS = INTENT.GUILDS | INTENT.GUILD_VOICE_STATES | INTENT.DIRECT_MESSAGES
// Close codes after which reconnecting cannot help: the setting itself is wrong.
export const FATAL = {
  4004: 'הטוקן של בוט הדיסקורד שגוי. צריך להעתיק אותו שוב מ-Developer Portal (Bot, Reset Token).',
  4010: 'Discord: shard שגוי',
  4011: 'Discord: הבוט צריך sharding',
  4012: 'Discord: גרסת API לא תקינה',
  4013: 'Discord: intents לא תקינים',
  4014: 'Discord: intents לא מאושרים לבוט',
}
const PAIR_TTL_MS = 10 * 60000
const PAIR_TRIES = 5

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// One connection to Discord with one token. ask(text) => reply comes from HELPER's queue; tellOwner(text) writes
// to the owner on WhatsApp (used for the pairing code). fetchImpl and WebSocketImpl are swapped in by the self-test.
// askVoice answers a spoken turn (short, no formatting); design(description) returns the model's server plan as
// JSON text; voice: { speakMp3, transcribe, canHear, load } for calls (load is swapped in by the self-test).
export function createDiscord({ token, ask, askVoice = ask, design = null, voice: voiceDeps = null, tellOwner = async () => {}, ownerId = () => config.discord.ownerId || state.discordOwnerId || '', fetchImpl = globalThis.fetch, WebSocketImpl = WebSocket, log = (m) => console.log(`[discord] ${m}`), retryBase = 1000 }) {
  let ws = null
  let seq = null
  let sessionId = null
  let resumeUrl = null
  let gatewayUrl = null
  let heartbeat = null
  let acked = true
  let stopped = false
  let retries = 0
  let reconnectTimer = null
  let me = null
  let ready = false
  let error = ''
  let dmChannel = null
  let pairing = null // { userId, code, until, tries }
  let appId = ''
  const seen = new Set()
  const guildNames = new Map()

  // reason goes to the server's audit log, so every change HELPER makes there says who asked for it.
  async function rest(method, route, body, reason) {
    // Interaction answers and their follow-ups are signed by the interaction's own token, not the bot's.
    const hook = /^\/(interactions|webhooks)\//.test(route)
    for (let i = 0; i < 6; i++) {
      const headers = { 'Content-Type': 'application/json', 'User-Agent': 'DiscordBot (https://github.com/barcohen8112003-cpu/HELPER, 1.0)' }
      if (!hook) headers.Authorization = `Bot ${token}`
      if (reason) headers['X-Audit-Log-Reason'] = encodeURIComponent(String(reason).slice(0, 400))
      const r = await fetchImpl(API + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
      if (r.status === 429) {
        const j = await r.json().catch(() => ({}))
        await sleep(Math.min(30, Number(j.retry_after) || 1) * 1000)
        continue
      }
      if (r.status === 401 && !hook) throw Object.assign(new Error(FATAL[4004]), { fatal: true })
      if (!r.ok) {
        const j = await r.json?.().catch(() => null)
        const why = j?.message ? ` ${String(j.message).slice(0, 120)}` : ''
        throw Object.assign(new Error(`Discord ${r.status}${why}`), { status: r.status, code: j?.code })
      }
      return r.status === 204 ? null : r.json().catch(() => null)
    }
    throw new Error('Discord: יותר מדי בקשות, נסה שוב עוד רגע')
  }

  // Voice needs to send its own packets on this connection (op 4, join/leave a voice room).
  const sendGateway = (payload) => {
    if (!ws || ws.readyState !== 1) return false
    ws.send(JSON.stringify(payload))
    return true
  }
  const voice = voiceDeps
    ? createVoice({ sendGateway, botId: () => me?.id || '', ownerId, ask: askVoice, speakMp3: voiceDeps.speakMp3, transcribe: voiceDeps.transcribe, canHear: voiceDeps.canHear, load: voiceDeps.load, debugWav: voiceDeps.debugWav || '', live: voiceDeps.live || null, sts: voiceDeps.sts || null, rest, state, save, log })
    : null
  const queueOwnerDm = (text) => {
    state.discordOutbox = [...(state.discordOutbox || []), { text: String(text).slice(0, 1900), speak: false, at: Date.now() }].slice(-20)
    save()
  }
  const commands = createCommands({ api: { rest }, botId: () => me?.id || '', ownerId, ask, design, voice, state, save, log, notifyOwner: queueOwnerDm })

  // Slash commands are registered once per change of their definitions (Discord limits how often). The full
  // overwrite also removes commands left on this application by an earlier bot (the old /setup).
  async function registerCommands() {
    if (!appId) return
    const hash = createHash('sha1').update(JSON.stringify(commands.definitions)).digest('hex').slice(0, 16)
    if (state.discordCommandsHash === `${appId}:${hash}`) return
    try {
      await rest('PUT', `/applications/${appId}/commands`, commands.definitions)
    } catch (e) {
      // An application without User Install refuses commands offered for personal install. Offer them for
      // servers and the bot's DMs only.
      if (e.status !== 400) throw e
      await rest('PUT', `/applications/${appId}/commands`, commands.definitions.map((c) => ({ ...c, integration_types: [0] })))
      log('User Install כבוי באפליקציה: הפקודות זמינות בשרתים ובהודעות פרטיות לבוט')
    }
    state.discordCommandsHash = `${appId}:${hash}`
    save()
    log(`נרשמו ${commands.definitions.length} פקודות סלאש`)
  }
  // Server-only commands an earlier bot left on this application in one server. Checked once per server.
  async function clearOldGuildCommands(guildId) {
    if (!appId || state.discordGuildCmdsChecked?.[guildId]) return
    const old = await rest('GET', `/applications/${appId}/guilds/${guildId}/commands`)
    if (old?.length) {
      await rest('PUT', `/applications/${appId}/guilds/${guildId}/commands`, [])
      log(`הוסרו ${old.length} פקודות ישנות משרת ${guildId}`)
    }
    state.discordGuildCmdsChecked = { ...(state.discordGuildCmdsChecked || {}), [guildId]: Date.now() }
    save()
  }

  async function sendTo(channelId, text) {
    for (const part of splitMessage(text)) await rest('POST', `/channels/${channelId}/messages`, { content: part, allowed_mentions: { parse: [] } })
  }

  async function ownerChannel() {
    const owner = ownerId()
    if (!owner) return null
    if (dmChannel?.owner !== owner) dmChannel = { owner, id: (await rest('POST', '/users/@me/channels', { recipient_id: owner })).id }
    return dmChannel.id
  }

  // Messages HELPER queued for Discord (the send_discord tool, the WhatsApp-is-down alert).
  async function flushOutbox() {
    if (!ready || !state.discordOutbox?.length) return 0
    const channel = await ownerChannel()
    if (!channel) return 0
    const items = state.discordOutbox
    state.discordOutbox = []
    save()
    let sent = 0
    try {
      for (const item of items) {
        await sendTo(channel, item.text)
        sent++
        // speak=true (send_discord): also said aloud when HELPER is in a call.
        if (item.speak && voice?.connected()) voice.speak(item.text).catch((e) => log(`voice: ${e.message}`))
      }
    } catch (e) {
      state.discordOutbox = [...items.slice(sent), ...state.discordOutbox].slice(-20)
      save()
      log(`outbox: ${e.message}`)
    }
    return sent
  }

  function send(payload) {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(payload))
  }

  function beat() {
    if (!acked) {
      // No answer to the last heartbeat: the connection is dead even if the socket looks open.
      log('אין תשובה מ-Discord, מתחבר מחדש')
      if (ws?.terminate) ws.terminate()
      else ws?.close(4000)
      return
    }
    acked = false
    send({ op: 1, d: seq })
  }

  async function pair(user, text) {
    const now = Date.now()
    const typed = text.replace(/\s/g, '')
    if (pairing && pairing.userId === user.id && pairing.until > now && /^\d{6}$/.test(typed)) {
      if (typed === pairing.code) {
        state.discordOwnerId = user.id
        save()
        pairing = null
        dmChannel = null
        log(`מחובר לבעלים ${user.username} (${user.id})`)
        return 'מחובר ✅ מעכשיו אני עונה לך כאן, עם אותו זיכרון ואותם כלים כמו בוואטסאפ. אישורים (👍) עדיין מגיעים לוואטסאפ.'
      }
      if (++pairing.tries >= PAIR_TRIES) pairing = null
      return 'הקוד לא נכון.'
    }
    // One live code at a time, so a stranger cannot flood the owner's WhatsApp with codes.
    if (pairing && pairing.until > now) return pairing.userId === user.id ? 'כבר שלחתי קוד לוואטסאפ. תכתוב אותו כאן.' : null
    pairing = { userId: user.id, code: String(randomInt(0, 1_000_000)).padStart(6, '0'), until: now + PAIR_TTL_MS, tries: 0 }
    try {
      await tellOwner(`מישהו בדיסקורד (${user.username}) מבקש לדבר איתי שם בתור אתה.\nאם זה אתה, תכתוב לבוט בדיסקורד את הקוד: ${pairing.code}\nאם זה לא אתה, אל תעשה כלום. הקוד פג בעוד 10 דקות.`)
    } catch (e) {
      pairing = null
      log(`לא הצלחתי לשלוח קוד חיבור לוואטסאפ: ${e.message}`)
      return 'אני עוזר פרטי. כדי לחבר אותי לחשבון שלך צריך DISCORD_OWNER_ID באתר ההגדרות.'
    }
    return 'אני עוזר פרטי. כדי לוודא שזה אתה, שלחתי קוד לוואטסאפ שלך. תכתוב אותו כאן.'
  }

  // An attachment of his, downloaded from Discord's own file host only. null for anything else or too big.
  const DISCORD_CDN = /^https:\/\/(?:cdn\.discordapp\.com|media\.discordapp\.net)\//
  const MAX_ATTACHMENT = 15 * 1024 * 1024
  async function attachmentOf(a) {
    if (!a?.url || !DISCORD_CDN.test(a.url) || Number(a.size || 0) > MAX_ATTACHMENT) return null
    const res = await fetchImpl(a.url)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const buffer = Buffer.from(await res.arrayBuffer())
    if (buffer.length > MAX_ATTACHMENT) return null
    const mime = String(a.content_type || '').split(';')[0]
    const kind = /^image\//.test(mime) ? 'image' : /^audio\//.test(mime) ? 'audio' : /^video\//.test(mime) ? 'video' : 'file'
    return { kind, buffer, mime, name: String(a.filename || 'file') }
  }

  async function onMessage(m) {
    if (!m?.author || m.author.bot || m.guild_id) return
    if (me && m.author.id === me.id) return
    if (seen.has(m.id)) return
    seen.add(m.id)
    if (seen.size > 500) seen.delete(seen.values().next().value)
    const text = String(m.content || '').trim()
    const owner = ownerId()
    if (!owner) {
      if (!text) return
      const answer = await pair(m.author, text)
      if (answer) await sendTo(m.channel_id, answer)
      return
    }
    if (m.author.id !== owner) return // a private assistant: other people get no answer at all
    // A photo, voice message, video or file is read the same way as in WhatsApp (media.js prepare), the first one.
    const files = m.attachments || []
    const media = files.length ? await attachmentOf(files[0]).catch((e) => (log(`attachment: ${e.message}`), null)) : null
    if (files.length && !media) {
      await sendTo(m.channel_id, text ? 'את הקובץ ששלחת לא הצלחתי לפתוח, אז עניתי רק על מה שכתבת.' : 'לא הצלחתי לפתוח את הקובץ ששלחת. אפשר לנסות שוב, או לשלוח אותו בוואטסאפ.')
      if (!text) return
    }
    if (!text && !media) return
    const said = files.length > 1 && media ? `[שלח ${files.length} קבצים, וזה הראשון מהם. את השאר לא קראת]\n${text}` : text
    // "typing..." while HELPER thinks. It lasts 10 seconds, so it is renewed.
    const typing = () => rest('POST', `/channels/${m.channel_id}/typing`).catch(() => {})
    typing()
    const timer = setInterval(typing, 8000)
    let reply
    try {
      reply = media ? await ask(said, media) : await ask(text)
    } catch (e) {
      reply = humanError(e)
    } finally {
      clearInterval(timer)
    }
    await sendTo(m.channel_id, reply || '...')
  }

  function onPacket(p) {
    if (p.s != null) seq = p.s
    if (p.op === 10) {
      clearInterval(heartbeat)
      acked = true
      const every = p.d.heartbeat_interval
      setTimeout(() => {
        if (stopped) return
        beat()
        heartbeat = setInterval(beat, every)
      }, Math.floor(every * Math.random()))
      if (sessionId && resumeUrl) send({ op: 6, d: { token, session_id: sessionId, seq } })
      else send({ op: 2, d: { token, intents: INTENTS, properties: { os: process.platform, browser: 'helper', device: 'helper' } } })
      return
    }
    if (p.op === 11) return void (acked = true)
    if (p.op === 1) return beat()
    if (p.op === 7) return void ws?.close(4000)
    if (p.op === 9) {
      // Invalid session: d=true means the session can still be resumed.
      if (!p.d) {
        sessionId = null
        seq = null
      }
      return void setTimeout(() => ws?.close(4000), 1000 + Math.random() * 4000)
    }
    if (p.op !== 0) return
    if (p.t === 'READY') {
      sessionId = p.d.session_id
      resumeUrl = p.d.resume_gateway_url
      me = p.d.user
      appId = p.d.application?.id || me?.id || ''
      ready = true
      retries = 0
      error = ''
      state.bridgeSeenAt = Date.now()
      save()
      log(`מחובר כ-${me?.username}. ${ownerId() ? 'עונה לבעלים בהודעות פרטיות.' : 'אין עדיין בעלים: ההודעה הפרטית הראשונה תקבל קוד בוואטסאפ.'}`)
      flushOutbox().catch(() => {})
      registerCommands().catch((e) => log(`פקודות: ${e.message}`))
    } else if (p.t === 'RESUMED') {
      ready = true
      retries = 0
    } else if (p.t === 'MESSAGE_CREATE') {
      onMessage(p.d).catch((e) => log(`הודעה: ${e.message}`))
    } else if (p.t === 'INTERACTION_CREATE') {
      commands.handle(p.d)
    } else if (p.t === 'GUILD_CREATE') {
      guildNames.set(p.d.id, p.d.name)
      voice?.onGuildCreate(p.d)
      clearOldGuildCommands(p.d.id).catch((e) => log(`פקודות ישנות: ${e.message}`))
    } else if (p.t === 'GUILD_DELETE') {
      if (!p.d.unavailable) guildNames.delete(p.d.id)
      voice?.onGuildDelete(p.d)
    } else if (p.t === 'CHANNEL_CREATE' || p.t === 'CHANNEL_UPDATE') {
      voice?.onChannel(p.d)
    } else if (p.t === 'CHANNEL_DELETE') {
      voice?.onChannel(p.d, true)
    } else if (p.t === 'VOICE_STATE_UPDATE') {
      voice?.onVoiceStateUpdate(p.d)
    } else if (p.t === 'VOICE_SERVER_UPDATE') {
      voice?.onVoiceServerUpdate(p.d)
    }
  }

  function fail(message) {
    error = message
    ready = false
    stopped = true
    log(message)
  }

  function scheduleReconnect() {
    if (stopped) return
    retries++
    const wait = Math.min(60_000, retryBase * 2 ** Math.min(retries, 6))
    reconnectTimer = setTimeout(() => connect().catch(onConnectError), wait)
  }

  function onConnectError(e) {
    if (e.fatal) return fail(e.message)
    error = e.message
    log(`חיבור נכשל: ${e.message}`)
    scheduleReconnect()
  }

  async function connect() {
    if (stopped) return
    const base = sessionId && resumeUrl ? resumeUrl : (gatewayUrl ||= (await rest('GET', '/gateway/bot')).url)
    const socket = new WebSocketImpl(`${base}/?v=10&encoding=json`)
    ws = socket
    socket.on('message', (raw) => {
      if (ws !== socket) return
      try {
        onPacket(JSON.parse(String(raw)))
      } catch (e) {
        log(`חבילה לא תקינה: ${e.message}`)
      }
    })
    socket.on('error', (e) => log(`חיבור: ${e.message}`))
    socket.on('close', (code) => {
      if (ws !== socket) return
      clearInterval(heartbeat)
      ready = false
      if (stopped) return
      if (FATAL[code]) return fail(FATAL[code])
      // These two end the session for good: start a new one instead of resuming.
      if (code === 4007 || code === 4009) {
        sessionId = null
        seq = null
      }
      scheduleReconnect()
    })
  }

  const outboxTimer = setInterval(() => flushOutbox().catch((e) => log(`outbox: ${e.message}`)), 5000)
  outboxTimer.unref?.()
  // While connected the bot counts as linked, so the send_discord tool stays available.
  const seenTimer = setInterval(() => {
    if (ready) state.bridgeSeenAt = Date.now()
  }, 3600_000)
  seenTimer.unref?.()

  connect().catch(onConnectError)

  return {
    status: () => ({ connected: ready, user: me?.username || '', owner: ownerId(), error, guilds: guildNames.size, voice: voice?.status() || null, invite: appId ? `https://discord.com/oauth2/authorize?client_id=${appId}&scope=bot%20applications.commands&permissions=8&integration_type=0` : '' }),
    flushOutbox,
    handleInteraction: (i) => commands.handle(i),
    // For the discord_server tool (src/discord-tools.js): the same REST client and the servers the bot is in.
    rest,
    botId: () => me?.id || '',
    guilds: () => [...guildNames].map(([id, name]) => ({ id, name })),
    voice,
    stop() {
      stopped = true
      voice?.hangup()
      ready = false
      clearInterval(heartbeat)
      clearInterval(outboxTimer)
      clearInterval(seenTimer)
      clearTimeout(reconnectTimer)
      try {
        ws?.close(1000)
      } catch {}
    },
  }
}

// Started once from src/index.js. It follows DISCORD_TOKEN: saving the token in the settings site connects
// within a few seconds, clearing it disconnects, with no restart.
let running = null
let runningToken = ''
export function startDiscord({ ask, askVoice, design, voice, tellOwner }) {
  const sync = () => {
    const token = config.discord.token
    if (token === runningToken) return
    running?.stop()
    running = null
    runningToken = token
    if (token) running = createDiscord({ token, ask, askVoice, design, voice, tellOwner })
  }
  sync()
  setInterval(sync, 10_000).unref()
}

export const discordStatus = () => (running ? running.status() : null)
export const discordBot = () => running
