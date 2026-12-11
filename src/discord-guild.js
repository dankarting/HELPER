// Server management for HELPER's Discord bot: ready-made server blueprints, building a server from one, a
// backup of a server's structure and a restore that only adds what is missing, a health check with fixes, and the
// permission sets behind all of it. Everything here talks to Discord through `api.rest(method, route, body, reason)`
// and keeps no connection of its own, so the self-test drives it with a stand-in Discord.
//
// Nothing here decides who may do what: src/discord-commands.js lets only the owner start these, and asks him to
// confirm every step that deletes or removes something.

// Discord permission bits (BigInt, as Discord sends them as strings).
export const P = {
  CREATE_INVITE: 1n << 0n,
  KICK: 1n << 1n,
  BAN: 1n << 2n,
  ADMIN: 1n << 3n,
  MANAGE_CHANNELS: 1n << 4n,
  MANAGE_GUILD: 1n << 5n,
  ADD_REACTIONS: 1n << 6n,
  VIEW_AUDIT_LOG: 1n << 7n,
  PRIORITY_SPEAKER: 1n << 8n,
  STREAM: 1n << 9n,
  VIEW: 1n << 10n,
  SEND: 1n << 11n,
  MANAGE_MESSAGES: 1n << 13n,
  EMBED: 1n << 14n,
  ATTACH: 1n << 15n,
  HISTORY: 1n << 16n,
  MENTION_EVERYONE: 1n << 17n,
  CONNECT: 1n << 20n,
  SPEAK: 1n << 21n,
  MUTE: 1n << 22n,
  DEAFEN: 1n << 23n,
  MOVE: 1n << 24n,
  VAD: 1n << 25n,
  CHANGE_NICK: 1n << 26n,
  MANAGE_NICKS: 1n << 27n,
  MANAGE_ROLES: 1n << 28n,
  MANAGE_WEBHOOKS: 1n << 29n,
  SLASH: 1n << 31n,
  MANAGE_EVENTS: 1n << 33n,
  MANAGE_THREADS: 1n << 34n,
  PUBLIC_THREADS: 1n << 35n,
  SEND_IN_THREADS: 1n << 38n,
  MODERATE: 1n << 40n,
}
const any = (...bits) => bits.reduce((a, b) => a | b, 0n)

export const PRESET = {
  member: any(P.VIEW, P.SEND, P.HISTORY, P.ADD_REACTIONS, P.ATTACH, P.EMBED, P.SLASH, P.PUBLIC_THREADS, P.SEND_IN_THREADS, P.CONNECT, P.SPEAK, P.STREAM, P.VAD, P.CHANGE_NICK, P.CREATE_INVITE),
  get mod() {
    return this.member | any(P.KICK, P.MANAGE_MESSAGES, P.MODERATE, P.MUTE, P.DEAFEN, P.MOVE, P.MANAGE_NICKS, P.MANAGE_THREADS, P.VIEW_AUDIT_LOG, P.PRIORITY_SPEAKER, P.MANAGE_EVENTS)
  },
  get admin() {
    return P.ADMIN
  },
  get bot() {
    return this.member
  },
}
export const PRESET_NAMES = { member: 'חבר', mod: 'מנהל תוכן (מודרטור)', admin: 'מנהל מלא (Administrator)', bot: 'בוטים' }
// Bits that let a role hurt the server. Nobody gets one of these from a self-serve button, and handing out a role
// that has one always asks the owner first.
export const DANGEROUS = any(P.ADMIN, P.MANAGE_GUILD, P.MANAGE_ROLES, P.MANAGE_CHANNELS, P.KICK, P.BAN, P.MANAGE_WEBHOOKS, P.MENTION_EVERYONE, P.MODERATE, P.MANAGE_MESSAGES)
export const isDangerous = (perms) => (BigInt(perms || 0) & DANGEROUS) !== 0n
export const has = (perms, bit) => {
  const p = BigInt(perms || 0)
  return (p & P.ADMIN) !== 0n || (p & bit) === bit
}

// What the bot needs to run a server, for the invite link.
export const BOT_PERMS = P.ADMIN
export const inviteUrl = (appId, perms = BOT_PERMS) => `https://discord.com/oauth2/authorize?client_id=${appId}&scope=bot%20applications.commands&permissions=${perms}&integration_type=0`

export const TYPE = { text: 0, voice: 2, category: 4, announcement: 5, stage: 13, forum: 15 }
const TYPE_NAME = { 0: 'text', 2: 'voice', 4: 'category', 5: 'announcement', 13: 'stage', 15: 'forum' }
// Discord lets some types exist only in Community servers. When it refuses one, this is what is made instead.
const FALLBACK = { 5: 0, 15: 0, 13: 2 }

// Text channel names: lowercase, no spaces. Hebrew and emoji are fine.
export function channelName(name, type = 0) {
  let n = String(name || '').trim().replace(/@(everyone|here)/gi, '$1')
  if (type === TYPE.voice || type === TYPE.stage || type === TYPE.category) return n.slice(0, 100) || 'ערוץ'
  n = n.toLowerCase().replace(/\s+/g, '-').replace(/[#`]/g, '').replace(/-+/g, '-')
  return n.slice(0, 100) || 'ערוץ'
}

// ---------- blueprints ----------
// A blueprint: { name?, roles: [{ key, name, color, hoist, preset }], categories: [{ name, private?: [roleKey], readonly?,
// channels: [{ name, type, topic?, readonly?, slowmode?, private?: [roleKey], limit? }] }], welcome?, rules?, rulesText?, settings? }
// `private` lists the roles that may see it (plus admins); `readonly` lets only mods and admins write.
const STAFF = [
  { key: 'admin', name: '👑 מנהלים', color: 0xe74c3c, hoist: true, preset: 'admin' },
  { key: 'mod', name: '🛡️ צוות', color: 0x3498db, hoist: true, preset: 'mod' },
]
const RULES = [
  'כבוד הדדי. בלי קללות, השפלות, גזענות או הטרדה.',
  'בלי ספאם, פרסומות או קישורים חשודים.',
  'כל נושא בערוץ שלו.',
  'בלי מידע אישי של אחרים (טלפונים, כתובות, תמונות) בלי רשות.',
  'תוכן מתאים לכל הגילאים.',
  'הצוות מחליט. אם משהו לא בסדר, פונים לצוות בפרטי או פותחים טיקט.',
]
const INFO = (extra = []) => ({
  name: '📌 מידע',
  readonly: true,
  channels: [
    { name: '👋・ברוכים-הבאים', type: 'text', readonly: true, topic: 'ברוכים הבאים לשרת!' },
    { name: '📜・חוקים', type: 'text', readonly: true, topic: 'החוקים של השרת. קוראים לפני שכותבים.' },
    { name: '📢・הודעות', type: 'announcement', readonly: true, topic: 'עדכונים חשובים מהצוות' },
    ...extra,
  ],
})
const STAFF_ZONE = {
  name: '🔒 צוות',
  private: ['mod'],
  channels: [
    { name: '🛡️・צוות-כללי', type: 'text', topic: 'רק לצוות' },
    { name: '📋・לוגים', type: 'text', topic: 'יומן פעולות של הצוות ושל הלפר' },
    { name: '🔊 חדר צוות', type: 'voice' },
  ],
}

export const BLUEPRINTS = {
  community: {
    label: 'קהילה',
    emoji: '🌐',
    about: 'שרת קהילה מסודר: מידע, צ׳אט, תוכן, קול, צוות',
    roles: [...STAFF, { key: 'vip', name: '💎 VIP', color: 0x9b59b6, hoist: true, preset: 'member' }, { key: 'member', name: '🙂 חברים', color: 0x2ecc71, preset: 'member' }],
    categories: [
      INFO([{ name: '🎭・בחירת-תפקידים', type: 'text', readonly: true, topic: 'לוחצים על כפתור ומקבלים תפקיד' }]),
      { name: '💬 קהילה', channels: [{ name: '💬・כללי', type: 'text', topic: 'שיחה חופשית' }, { name: '😂・מימים', type: 'text', slowmode: 10 }, { name: '📸・תמונות', type: 'text' }, { name: '💡・הצעות', type: 'forum', topic: 'רעיונות לשרת' }] },
      { name: '🔊 קול', channels: [{ name: '🔊 לאונג׳', type: 'voice' }, { name: '🎮 משחקים', type: 'voice' }, { name: '🎵 מוזיקה', type: 'voice' }, { name: '🎤 במה', type: 'stage' }] },
      { name: '🎫 תמיכה', channels: [{ name: '🎫・פתיחת-טיקט', type: 'text', readonly: true, topic: 'צריכים עזרה? לוחצים על הכפתור' }] },
      STAFF_ZONE,
    ],
    welcome: '👋・ברוכים-הבאים',
    rules: '📜・חוקים',
    rolesPanel: { channel: '🎭・בחירת-תפקידים', roles: [] },
    tickets: { channel: '🎫・פתיחת-טיקט' },
  },
  gaming: {
    label: 'גיימינג',
    emoji: '🎮',
    about: 'שרת גיימרים: לובי, חיפוש שחקנים, משחקים, חדרי קול לקבוצות',
    roles: [...STAFF, { key: 'pro', name: '🏆 Pro', color: 0xf1c40f, hoist: true, preset: 'member' }, { key: 'gamer', name: '🎮 גיימרים', color: 0x1abc9c, preset: 'member' }, { key: 'fortnite', name: 'Fortnite', color: 0x8e44ad, preset: 'member' }, { key: 'minecraft', name: 'Minecraft', color: 0x27ae60, preset: 'member' }, { key: 'valorant', name: 'Valorant', color: 0xe74c3c, preset: 'member' }],
    categories: [
      INFO([{ name: '🎭・בחירת-משחקים', type: 'text', readonly: true, topic: 'בוחרים את המשחקים שלכם' }]),
      { name: '💬 לובי', channels: [{ name: '💬・צ׳אט', type: 'text' }, { name: '🔍・מחפש-שחקנים', type: 'text', slowmode: 30, topic: 'מחפשים קבוצה? כותבים כאן משחק, שעה ורמה' }, { name: '🎬・קליפים', type: 'text', topic: 'רגעים מטורפים מהמשחקים' }, { name: '🏆・טורנירים', type: 'announcement', readonly: true }] },
      { name: '🎮 משחקים', channels: [{ name: '🟣・fortnite', type: 'text', private: ['fortnite'] }, { name: '🟢・minecraft', type: 'text', private: ['minecraft'] }, { name: '🔴・valorant', type: 'text', private: ['valorant'] }] },
      { name: '🔊 חדרי קול', channels: [{ name: '🎮 סקוואד 1', type: 'voice', limit: 4 }, { name: '🎮 סקוואד 2', type: 'voice', limit: 4 }, { name: '🎮 דואו', type: 'voice', limit: 2 }, { name: '🔊 לאונג׳', type: 'voice' }, { name: '💤 AFK', type: 'voice' }] },
      STAFF_ZONE,
    ],
    welcome: '👋・ברוכים-הבאים',
    rules: '📜・חוקים',
    rolesPanel: { channel: '🎭・בחירת-משחקים', roles: ['fortnite', 'minecraft', 'valorant'] },
    afk: '💤 AFK',
  },
  study: {
    label: 'לימודים / כיתה',
    emoji: '📚',
    about: 'שרת לכיתה או קבוצת לימוד: מקצועות, שיעורי בית, מבחנים, חדרי לימוד',
    roles: [...STAFF, { key: 'student', name: '🎓 תלמידים', color: 0x3498db, preset: 'member' }],
    categories: [
      INFO([{ name: '📅・לוח-מבחנים', type: 'text', readonly: true, topic: 'תאריכי מבחנים והגשות' }]),
      { name: '📚 מקצועות', channels: [{ name: '➗・מתמטיקה', type: 'text' }, { name: '🔤・אנגלית', type: 'text' }, { name: '📖・לשון-וספרות', type: 'text' }, { name: '🔬・מדעים', type: 'text' }, { name: '🏛️・היסטוריה', type: 'text' }] },
      { name: '📝 עבודה', channels: [{ name: '📝・שיעורי-בית', type: 'forum', topic: 'פוסט לכל משימה' }, { name: '❓・שאלות', type: 'forum', topic: 'שאלה = פוסט. מי שיודע עונה' }, { name: '📎・סיכומים', type: 'text', topic: 'סיכומים וחומרים' }] },
      { name: '🔊 לימוד בקול', channels: [{ name: '📚 חדר לימוד 1', type: 'voice' }, { name: '📚 חדר לימוד 2', type: 'voice' }, { name: '🤫 לימוד שקט', type: 'voice' }] },
      { name: '☕ הפסקה', channels: [{ name: '💬・כללי', type: 'text' }, { name: '😂・צחוקים', type: 'text', slowmode: 5 }] },
      STAFF_ZONE,
    ],
    welcome: '👋・ברוכים-הבאים',
    rules: '📜・חוקים',
  },
  friends: {
    label: 'חברים',
    emoji: '🍕',
    about: 'שרת קטן לחבר׳ה: צ׳אט, תמונות, תכנונים וקול',
    roles: [{ key: 'admin', name: '👑 מנהלים', color: 0xe74c3c, hoist: true, preset: 'admin' }, { key: 'friend', name: '🍕 החבר׳ה', color: 0xe67e22, hoist: true, preset: 'member' }],
    categories: [
      { name: '💬 צ׳אט', channels: [{ name: '💬・כללי', type: 'text' }, { name: '📸・תמונות', type: 'text' }, { name: '📅・תכנונים', type: 'text', topic: 'מתי נפגשים?' }, { name: '🎵・שירים', type: 'text' }] },
      { name: '🔊 קול', channels: [{ name: '🔊 הסלון', type: 'voice' }, { name: '🎮 משחקים', type: 'voice' }, { name: '🎬 סרט', type: 'voice' }] },
    ],
    welcome: '💬・כללי',
  },
  business: {
    label: 'צוות / עסק',
    emoji: '💼',
    about: 'שרת עבודה: הכרזות, צוותים, פרויקטים, ישיבות, לקוחות',
    roles: [...STAFF, { key: 'team', name: '💼 צוות', color: 0x2c3e50, hoist: true, preset: 'member' }, { key: 'client', name: '🤝 לקוחות', color: 0x16a085, preset: 'member' }],
    categories: [
      INFO(),
      { name: '💼 עבודה', private: ['team'], channels: [{ name: '💬・כללי', type: 'text' }, { name: '✅・משימות', type: 'forum', topic: 'פוסט לכל משימה' }, { name: '📁・פרויקטים', type: 'forum' }, { name: '🐞・באגים', type: 'text' }] },
      { name: '🤝 לקוחות', private: ['team', 'client'], channels: [{ name: '🤝・לקוחות', type: 'text' }, { name: '❓・תמיכה', type: 'forum' }] },
      { name: '🔊 ישיבות', private: ['team'], channels: [{ name: '📞 ישיבה', type: 'voice' }, { name: '🎧 פוקוס', type: 'voice' }] },
      STAFF_ZONE,
    ],
    welcome: '👋・ברוכים-הבאים',
    rules: '📜・חוקים',
    tickets: null,
  },
  creator: {
    label: 'יוצר תוכן / סטרימר',
    emoji: '🎥',
    about: 'שרת למעריצים: התראות לייב, סרטונים, צ׳אט, חדרי קול, מנויים',
    roles: [...STAFF, { key: 'sub', name: '⭐ מנויים', color: 0xf1c40f, hoist: true, preset: 'member' }, { key: 'live', name: '🔔 התראות לייב', color: 0xe91e63, mentionable: true, preset: 'member' }, { key: 'fan', name: '❤️ מעריצים', color: 0xe74c3c, preset: 'member' }],
    categories: [
      INFO([{ name: '🔴・לייב-עכשיו', type: 'announcement', readonly: true }, { name: '🎬・סרטונים-חדשים', type: 'announcement', readonly: true }, { name: '🎭・בחירת-תפקידים', type: 'text', readonly: true }]),
      { name: '💬 קהילה', channels: [{ name: '💬・צ׳אט', type: 'text', slowmode: 3 }, { name: '🎨・פאן-ארט', type: 'text' }, { name: '💡・רעיונות-לסרטונים', type: 'forum' }] },
      { name: '⭐ מנויים', private: ['sub'], channels: [{ name: '⭐・צ׳אט-מנויים', type: 'text' }, { name: '⭐ קול מנויים', type: 'voice' }] },
      { name: '🔊 קול', channels: [{ name: '🔊 לאונג׳', type: 'voice' }, { name: '🎤 במה', type: 'stage' }] },
      STAFF_ZONE,
    ],
    welcome: '👋・ברוכים-הבאים',
    rules: '📜・חוקים',
    rolesPanel: { channel: '🎭・בחירת-תפקידים', roles: ['live'] },
  },
}
for (const b of Object.values(BLUEPRINTS)) b.rulesText ||= RULES

// Checks and tidies a blueprint (also one the model wrote): known types, short names, roles that exist,
// at most 40 channels. Throws when nothing usable is left.
export function normalizeBlueprint(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('תוכנית שרת לא תקינה')
  const roles = []
  const keys = new Set()
  for (const r of Array.isArray(raw.roles) ? raw.roles.slice(0, 15) : []) {
    const key = String(r?.key || r?.name || '').trim().toLowerCase().slice(0, 30)
    if (!key || keys.has(key)) continue
    keys.add(key)
    roles.push({ key, name: channelName(r.name || key, TYPE.voice).slice(0, 100), color: Number.isInteger(r.color) ? r.color & 0xffffff : 0, hoist: Boolean(r.hoist), mentionable: Boolean(r.mentionable), preset: PRESET_NAMES[r.preset] ? r.preset : 'member' })
  }
  const known = (list) => (Array.isArray(list) ? list.map((k) => String(k).toLowerCase()).filter((k) => keys.has(k)) : [])
  let count = 0
  const categories = []
  for (const c of Array.isArray(raw.categories) ? raw.categories.slice(0, 12) : []) {
    const channels = []
    for (const ch of Array.isArray(c?.channels) ? c.channels : []) {
      if (count >= 40) break
      const type = TYPE[ch?.type] ?? TYPE.text
      if (type === TYPE.category) continue
      channels.push({ name: channelName(ch.name, type), type: TYPE_NAME[type], topic: ch.topic ? String(ch.topic).slice(0, 1024) : '', readonly: Boolean(ch.readonly), slowmode: Math.max(0, Math.min(21600, Number(ch.slowmode) || 0)), private: known(ch.private), limit: Math.max(0, Math.min(99, Number(ch.limit) || 0)) })
      count++
    }
    if (!channels.length) continue
    categories.push({ name: channelName(c.name, TYPE.category), private: known(c.private), readonly: Boolean(c.readonly), channels })
  }
  if (!categories.length) throw new Error('בתוכנית אין אף ערוץ')
  const rulesText = Array.isArray(raw.rulesText) ? raw.rulesText.map((r) => String(r).slice(0, 300)).slice(0, 15) : RULES
  const named = (n) => (n ? String(n) : '')
  const panel = raw.rolesPanel && raw.rolesPanel.channel ? { channel: named(raw.rolesPanel.channel), roles: known(raw.rolesPanel.roles) } : null
  return { name: raw.name ? String(raw.name).slice(0, 100) : '', about: String(raw.about || '').slice(0, 200), roles, categories, welcome: named(raw.welcome), rules: named(raw.rules), rulesText, rolesPanel: panel, tickets: raw.tickets?.channel ? { channel: named(raw.tickets.channel) } : null, afk: named(raw.afk) }
}

export function blueprintSummary(bp) {
  const channels = bp.categories.reduce((n, c) => n + c.channels.length, 0)
  const icon = { text: '#', voice: '🔊', announcement: '📢', forum: '🗂️', stage: '🎤' }
  const lines = bp.categories.map((c) => `**${c.name}**${c.private.length ? ' 🔒' : ''}\n` + c.channels.map((ch) => `  ${icon[ch.type] || '#'} ${ch.name}${ch.private.length ? ' 🔒' : ''}${ch.readonly ? ' 👁️' : ''}`).join('\n'))
  return { channels, roles: bp.roles.length, text: lines.join('\n') }
}

// The model designs a server from the owner's description. It gets only the description: no memory, no tools,
// nothing about the owner, so nothing private can end up in the server.
export const DESIGN_PROMPT = `You design Discord servers. Reply with ONE JSON object only, no prose, in this shape:
{"name":"","about":"one line in Hebrew","roles":[{"key":"mod","name":"🛡️ צוות","color":3447003,"hoist":true,"preset":"mod"}],
"categories":[{"name":"📌 מידע","readonly":true,"private":[],"channels":[{"name":"📜・חוקים","type":"text","topic":"","readonly":true,"slowmode":0,"private":[],"limit":0}]}],
"welcome":"<channel name>","rules":"<channel name>","rulesText":["rule", "..."],"rolesPanel":{"channel":"<channel name>","roles":["<role key>"]}}
type is one of text, voice, announcement, forum, stage. preset is one of member, mod, admin. "private" lists role keys that may see it.
Hebrew names, an emoji and "・" before text channel names (like "💬・כללי"), emoji before voice names. 15-35 channels, 3-8 roles, always a staff area private to mod, a rules channel and a welcome channel. Never put a real person's name, phone, email or address anywhere.`

export function parseDesign(text) {
  const s = String(text || '')
  const start = s.indexOf('{')
  const end = s.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('המודל לא החזיר תוכנית')
  return normalizeBlueprint(JSON.parse(s.slice(start, end + 1)))
}

// ---------- reading a server ----------
export async function readGuild(api, guildId) {
  const [guild, channels] = await Promise.all([api.rest('GET', `/guilds/${guildId}?with_counts=true`), api.rest('GET', `/guilds/${guildId}/channels`)])
  return { guild, channels: channels || [], roles: guild?.roles || [] }
}

// The bot's own permissions in a server, from its roles.
export async function botPerms(api, guildId, botId, roles) {
  const member = await api.rest('GET', `/guilds/${guildId}/members/${botId}`)
  const mine = new Set([guildId, ...(member?.roles || [])])
  let perms = 0n
  let top = 0
  for (const r of roles) {
    if (!mine.has(r.id)) continue
    perms |= BigInt(r.permissions || 0)
    if (r.id !== guildId) top = Math.max(top, r.position || 0)
  }
  return { perms, top }
}

// ---------- building ----------
function overwritesFor(guildId, place, roleIds, botId) {
  const out = []
  const allow = (id, bits) => out.push({ id, type: 0, allow: String(bits), deny: '0' })
  const staff = ['admin', 'mod'].map((k) => roleIds[k]).filter(Boolean)
  if (place.private?.length) {
    out.push({ id: guildId, type: 0, allow: '0', deny: String(P.VIEW | P.CONNECT) })
    for (const k of new Set([...place.private, ...['admin', 'mod'].filter((k) => roleIds[k])])) if (roleIds[k]) allow(roleIds[k], P.VIEW | P.SEND | P.HISTORY | P.CONNECT | P.SPEAK)
  }
  if (place.readonly) {
    const deny = P.SEND | P.PUBLIC_THREADS | P.ADD_REACTIONS
    const everyone = out.find((o) => o.id === guildId)
    if (everyone) everyone.deny = String(BigInt(everyone.deny) | deny)
    else out.push({ id: guildId, type: 0, allow: '0', deny: String(deny) })
    for (const id of staff) {
      const o = out.find((x) => x.id === id)
      if (o) o.allow = String(BigInt(o.allow) | P.SEND | P.VIEW)
      else allow(id, P.SEND | P.VIEW)
    }
  }
  // The bot keeps its way in to every place it makes, so it can still manage it.
  if (out.length && botId) out.push({ id: botId, type: 1, allow: String(P.VIEW | P.SEND | P.HISTORY | P.CONNECT | P.SPEAK | P.MANAGE_CHANNELS | P.MANAGE_ROLES | P.EMBED), deny: '0' })
  return out
}

async function createChannel(api, guildId, body, reason) {
  try {
    return await api.rest('POST', `/guilds/${guildId}/channels`, body, reason)
  } catch (e) {
    // Announcement, forum and stage need a Community server: make the closest plain channel instead.
    const fallback = FALLBACK[body.type]
    if (fallback === undefined || !/40\d|50\d/.test(e.message)) throw e
    return api.rest('POST', `/guilds/${guildId}/channels`, { ...body, type: fallback, default_auto_archive_duration: undefined }, reason)
  }
}

export const RULES_EMBED = (lines, guildName = '') => ({
  title: `📜 החוקים${guildName ? ` של ${guildName}` : ''}`,
  description: lines.map((l, i) => `**${i + 1}.** ${l}`).join('\n\n'),
  color: 0x5865f2,
  footer: { text: 'מי שנמצא בשרת מסכים לחוקים' },
})

// Builds a blueprint into a server. wipe=true first deletes the channels and roles the bot may delete (after a
// backup). progress(text) is called along the way. Returns { created, failed, deleted, ids }.
export async function buildServer(api, { guildId, botId, blueprint, wipe = false, progress = async () => {}, reason = 'Helper: server setup by owner' }) {
  const bp = normalizeBlueprint(blueprint)
  const report = { created: 0, failed: [], deleted: 0, ids: { roles: {}, channels: {} } }
  const { guild, channels, roles } = await readGuild(api, guildId)
  const { top } = await botPerms(api, guildId, botId, roles)

  if (wipe) {
    await progress('🧹 מגבה ומנקה את השרת הקיים…')
    for (const ch of [...channels].sort((a, b) => (b.type === 4) - (a.type === 4))) {
      try {
        await api.rest('DELETE', `/channels/${ch.id}`, undefined, reason)
        report.deleted++
      } catch (e) {
        report.failed.push(`מחיקת ${ch.name}: ${e.message}`)
      }
    }
    for (const r of roles) {
      if (r.id === guildId || r.managed || (r.position || 0) >= top) continue
      try {
        await api.rest('DELETE', `/guilds/${guildId}/roles/${r.id}`, undefined, reason)
        report.deleted++
      } catch (e) {
        report.failed.push(`מחיקת התפקיד ${r.name}: ${e.message}`)
      }
    }
  }

  // Roles, strongest first: Discord puts each new role at the bottom, so the last one made ends lowest.
  await progress(`🎭 יוצר ${bp.roles.length} תפקידים…`)
  const existingRoles = new Map(roles.filter((r) => !wipe || r.managed || r.id === guildId).map((r) => [r.name, r.id]))
  for (const r of bp.roles) {
    if (existingRoles.has(r.name)) {
      report.ids.roles[r.key] = existingRoles.get(r.name)
      continue
    }
    try {
      const made = await api.rest('POST', `/guilds/${guildId}/roles`, { name: r.name, color: r.color, hoist: r.hoist, mentionable: r.mentionable, permissions: String(PRESET[r.preset] ?? PRESET.member) }, reason)
      report.ids.roles[r.key] = made.id
      report.created++
    } catch (e) {
      report.failed.push(`תפקיד ${r.name}: ${e.message}`)
    }
  }

  const existing = new Map(wipe ? [] : channels.map((c) => [`${c.type}:${c.parent_id || ''}:${c.name}`, c.id]))
  let done = 0
  const total = bp.categories.reduce((n, c) => n + c.channels.length + 1, 0)
  for (const cat of bp.categories) {
    await progress(`🏗️ בונה ${cat.name} (${done}/${total})…`)
    let catId = existing.get(`4::${cat.name}`)
    if (!catId) {
      try {
        catId = (await createChannel(api, guildId, { name: cat.name, type: TYPE.category, permission_overwrites: overwritesFor(guildId, cat, report.ids.roles, botId) }, reason)).id
        report.created++
      } catch (e) {
        report.failed.push(`קטגוריה ${cat.name}: ${e.message}`)
      }
    }
    done++
    for (const ch of cat.channels) {
      const type = TYPE[ch.type]
      const key = `${type}:${catId || ''}:${ch.name}`
      if (existing.has(key)) {
        report.ids.channels[ch.name] = existing.get(key)
        done++
        continue
      }
      // A channel with no rules of its own follows its category; one with its own rules gets the category's too.
      const own = ch.private.length || ch.readonly ? overwritesFor(guildId, { private: ch.private.length ? ch.private : cat.private, readonly: ch.readonly || cat.readonly }, report.ids.roles, botId) : undefined
      const body = { name: ch.name, type, parent_id: catId || undefined, topic: ch.topic || undefined, rate_limit_per_user: ch.slowmode || undefined, user_limit: type === TYPE.voice && ch.limit ? ch.limit : undefined, permission_overwrites: own }
      try {
        const made = await createChannel(api, guildId, body, reason)
        report.ids.channels[ch.name] = made.id
        report.created++
      } catch (e) {
        report.failed.push(`ערוץ ${ch.name}: ${e.message}`)
      }
      done++
    }
  }

  // Server settings: joins announced in the welcome channel, @mentions-only notifications, media scanning on.
  await progress('⚙️ מסדר הגדרות שרת…')
  const settings = { default_message_notifications: 1, explicit_content_filter: 2 }
  if ((guild?.verification_level ?? 0) < 1) settings.verification_level = 1
  if (bp.name) settings.name = bp.name
  const welcomeId = report.ids.channels[bp.welcome]
  if (welcomeId) settings.system_channel_id = welcomeId
  const afkId = report.ids.channels[bp.afk]
  if (afkId) Object.assign(settings, { afk_channel_id: afkId, afk_timeout: 900 })
  try {
    await api.rest('PATCH', `/guilds/${guildId}`, settings, reason)
  } catch (e) {
    report.failed.push(`הגדרות שרת: ${e.message}`)
  }

  const post = async (name, body) => {
    const id = report.ids.channels[name]
    if (!id) return null
    try {
      return await api.rest('POST', `/channels/${id}/messages`, { allowed_mentions: { parse: [] }, ...body })
    } catch (e) {
      report.failed.push(`הודעה ב-${name}: ${e.message}`)
      return null
    }
  }
  if (bp.rules) await post(bp.rules, { embeds: [RULES_EMBED(bp.rulesText, bp.name || guild?.name)] })
  if (bp.welcome) await post(bp.welcome, { embeds: [{ title: `👋 ברוכים הבאים${bp.name || guild?.name ? ` ל-${bp.name || guild.name}` : ''}!`, description: [bp.about, bp.rules && report.ids.channels[bp.rules] ? `לפני הכל, החוקים: <#${report.ids.channels[bp.rules]}>` : ''].filter(Boolean).join('\n\n'), color: 0x57f287 }] })
  report.panels = { roles: null, tickets: null }
  if (bp.rolesPanel?.roles?.length) report.panels.roles = { channelId: report.ids.channels[bp.rolesPanel.channel], roleIds: bp.rolesPanel.roles.map((k) => report.ids.roles[k]).filter(Boolean) }
  if (bp.tickets) report.panels.tickets = { channelId: report.ids.channels[bp.tickets.channel], staffRoleId: report.ids.roles.mod || report.ids.roles.admin || '' }
  return report
}

// ---------- backup / restore ----------
// The structure of a server, with role ids replaced by role names so it can be rebuilt elsewhere.
export async function snapshot(api, guildId) {
  const { guild, channels, roles } = await readGuild(api, guildId)
  const roleName = new Map(roles.map((r) => [r.id, r.id === guildId ? '@everyone' : r.name]))
  const chanName = new Map(channels.map((c) => [c.id, c.name]))
  const ow = (list) => (list || []).filter((o) => o.type === 0 && roleName.has(o.id)).map((o) => ({ role: roleName.get(o.id), allow: o.allow, deny: o.deny }))
  return {
    at: Date.now(),
    guild: { id: guildId, name: guild?.name || '', verification_level: guild?.verification_level, default_message_notifications: guild?.default_message_notifications, explicit_content_filter: guild?.explicit_content_filter },
    roles: roles.filter((r) => r.id !== guildId && !r.managed).sort((a, b) => b.position - a.position).map((r) => ({ name: r.name, color: r.color, hoist: r.hoist, mentionable: r.mentionable, permissions: r.permissions })),
    everyone: roles.find((r) => r.id === guildId)?.permissions || '0',
    channels: [...channels].sort((a, b) => (a.position || 0) - (b.position || 0)).map((c) => ({ name: c.name, type: c.type, parent: c.parent_id ? chanName.get(c.parent_id) : '', topic: c.topic || '', slowmode: c.rate_limit_per_user || 0, limit: c.user_limit || 0, nsfw: Boolean(c.nsfw), overwrites: ow(c.permission_overwrites) })),
  }
}

// Adds back whatever the snapshot has and the server lacks (by name). Deletes and changes nothing.
export async function restore(api, guildId, snap, { reason = 'Helper: restore from backup by owner', progress = async () => {} } = {}) {
  const report = { created: 0, failed: [] }
  const { channels, roles } = await readGuild(api, guildId)
  const roleIds = new Map(roles.map((r) => [r.id === guildId ? '@everyone' : r.name, r.id]))
  await progress('🎭 מחזיר תפקידים חסרים…')
  for (const r of snap.roles || []) {
    if (roleIds.has(r.name)) continue
    try {
      const made = await api.rest('POST', `/guilds/${guildId}/roles`, { name: r.name, color: r.color, hoist: r.hoist, mentionable: r.mentionable, permissions: r.permissions }, reason)
      roleIds.set(r.name, made.id)
      report.created++
    } catch (e) {
      report.failed.push(`תפקיד ${r.name}: ${e.message}`)
    }
  }
  const ows = (list) => (list || []).filter((o) => roleIds.has(o.role)).map((o) => ({ id: roleIds.get(o.role), type: 0, allow: o.allow, deny: o.deny }))
  const cats = new Map(channels.filter((c) => c.type === 4).map((c) => [c.name, c.id]))
  const have = new Set(channels.map((c) => `${c.type}:${c.parent_id || ''}:${c.name}`))
  await progress('🏗️ מחזיר ערוצים חסרים…')
  for (const c of (snap.channels || []).filter((c) => c.type === 4)) {
    if (cats.has(c.name)) continue
    try {
      cats.set(c.name, (await api.rest('POST', `/guilds/${guildId}/channels`, { name: c.name, type: 4, permission_overwrites: ows(c.overwrites) }, reason)).id)
      report.created++
    } catch (e) {
      report.failed.push(`קטגוריה ${c.name}: ${e.message}`)
    }
  }
  for (const c of (snap.channels || []).filter((c) => c.type !== 4)) {
    const parent = c.parent ? cats.get(c.parent) || '' : ''
    if (have.has(`${c.type}:${parent}:${c.name}`)) continue
    try {
      await createChannel(api, guildId, { name: c.name, type: c.type, parent_id: parent || undefined, topic: c.topic || undefined, rate_limit_per_user: c.slowmode || undefined, user_limit: c.type === 2 && c.limit ? c.limit : undefined, nsfw: c.nsfw || undefined, permission_overwrites: ows(c.overwrites) }, reason)
      report.created++
    } catch (e) {
      report.failed.push(`ערוץ ${c.name}: ${e.message}`)
    }
  }
  return report
}

// ---------- health check ----------
// Each finding: { id, level: 'danger'|'warn'|'info', text, fix?: async () => string }.
export async function healthCheck(api, { guildId, botId, appId, reason = 'Helper: health fix by owner' }) {
  const { guild, channels, roles } = await readGuild(api, guildId)
  const { perms } = await botPerms(api, guildId, botId, roles)
  const out = []
  const everyone = roles.find((r) => r.id === guildId)
  const ep = BigInt(everyone?.permissions || 0)
  const risky = ep & any(P.ADMIN, P.MANAGE_GUILD, P.MANAGE_ROLES, P.MANAGE_CHANNELS, P.MENTION_EVERYONE, P.KICK, P.BAN, P.MANAGE_WEBHOOKS, P.MANAGE_MESSAGES)
  if (risky) out.push({ id: 'everyone', level: 'danger', text: 'ל-@everyone יש הרשאות מסוכנות (ניהול/תיוג כולם/הרחקה). כל מי שנכנס יכול להרוס את השרת.', fix: async () => (await api.rest('PATCH', `/guilds/${guildId}/roles/${guildId}`, { permissions: String(ep & ~risky) }, reason), 'הורדתי מ-@everyone את ההרשאות המסוכנות') })
  const admins = roles.filter((r) => r.id !== guildId && !r.managed && (BigInt(r.permissions || 0) & P.ADMIN))
  if (admins.length > 2) out.push({ id: 'admins', level: 'warn', text: `ל-${admins.length} תפקידים יש Administrator (${admins.map((r) => r.name).join(', ')}). עדיף אחד, ולצוות הרשאות מודרטור.` })
  if ((guild?.verification_level ?? 0) < 1) out.push({ id: 'verify', level: 'warn', text: 'רמת האימות "ללא": חשבונות בלי מייל מאומת יכולים לכתוב מיד.', fix: async () => (await api.rest('PATCH', `/guilds/${guildId}`, { verification_level: 1 }, reason), 'רמת אימות: נמוכה (מייל מאומת)') })
  if ((guild?.explicit_content_filter ?? 0) < 2) out.push({ id: 'filter', level: 'warn', text: 'סינון תוכן בוטה כבוי לחלק מהחברים.', fix: async () => (await api.rest('PATCH', `/guilds/${guildId}`, { explicit_content_filter: 2 }, reason), 'סינון תוכן לכל החברים') })
  if ((guild?.default_message_notifications ?? 0) === 0) out.push({ id: 'notify', level: 'info', text: 'ההתראות ברירת מחדל הן על כל הודעה. בשרת גדול זה מציף אנשים.', fix: async () => (await api.rest('PATCH', `/guilds/${guildId}`, { default_message_notifications: 1 }, reason), 'התראות: רק תיוגים') })
  if (!channels.some((c) => /rules|חוקים|תקנון/i.test(c.name))) out.push({ id: 'rules', level: 'warn', text: 'אין ערוץ חוקים.', fix: async () => {
    const ch = await api.rest('POST', `/guilds/${guildId}/channels`, { name: '📜・חוקים', type: 0, permission_overwrites: [{ id: guildId, type: 0, allow: '0', deny: String(P.SEND | P.ADD_REACTIONS) }] }, reason)
    await api.rest('POST', `/channels/${ch.id}/messages`, { embeds: [RULES_EMBED(RULES, guild?.name)], allowed_mentions: { parse: [] } })
    return `פתחתי <#${ch.id}> עם חוקים בסיסיים`
  } })
  if (!guild?.system_channel_id) out.push({ id: 'welcome', level: 'info', text: 'אין ערוץ שמודיע על מצטרפים חדשים.' })
  const loose = channels.filter((c) => c.type !== 4 && !c.parent_id)
  if (loose.length > 3) out.push({ id: 'loose', level: 'info', text: `${loose.length} ערוצים לא נמצאים באף קטגוריה. שרת מסודר מחלק לקטגוריות.` })
  if (!channels.some((c) => c.type === 2)) out.push({ id: 'voice', level: 'info', text: 'אין אף ערוץ קול.' })
  const need = [['MANAGE_CHANNELS', 'ניהול ערוצים'], ['MANAGE_ROLES', 'ניהול תפקידים'], ['KICK', 'הרחקה'], ['BAN', 'חסימה'], ['MODERATE', 'השתקה זמנית'], ['MANAGE_GUILD', 'ניהול שרת'], ['MANAGE_MESSAGES', 'מחיקת הודעות'], ['CONNECT', 'כניסה לקול'], ['SPEAK', 'דיבור']]
  const missing = need.filter(([k]) => !has(perms, P[k])).map(([, he]) => he)
  if (missing.length) out.push({ id: 'botperms', level: 'danger', text: `לבוט חסרות הרשאות: ${missing.join(', ')}. ${appId ? `להזמין מחדש עם הרשאות: ${inviteUrl(appId)}` : ''}` })
  const score = Math.max(0, 100 - out.reduce((n, f) => n + (f.level === 'danger' ? 25 : f.level === 'warn' ? 10 : 3), 0))
  return { score, findings: out, guild, counts: { channels: channels.length, roles: roles.length, members: guild?.approximate_member_count || 0, online: guild?.approximate_presence_count || 0 } }
}
