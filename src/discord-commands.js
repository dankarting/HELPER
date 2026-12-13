// Slash commands, buttons and forms for HELPER's Discord bot. The owner gets Helper itself (/ask, /menu and its
// shortcut buttons), voice calls (/call), and full server management (/server, /channel, /role, /mod, /ticket).
//
// Safety model:
// - Only the owner (the paired Discord user) can run any command. Everyone else gets one polite line.
//   The only things other people can press are the buttons the owner chose to post: self-serve roles and tickets.
// - In a server, every answer to the owner is ephemeral (only he sees it). Helper's answers, which can hold his
//   private life, never land in a server channel. What goes public is only what he typed or a fixed template.
// - Every step that deletes or removes something, or touches a person (kick, ban, timeout, role change, purge,
//   wiping a server), first shows what will happen and waits for the owner to press a red button.
import { EPHEMERAL, COLOR, STYLE, embed, button, rows, modal, modalValues, commandOptions, splitMessage } from './discord-ui.js'
import { BLUEPRINTS, PRESET, PRESET_NAMES, P, TYPE, isDangerous, has, channelName, normalizeBlueprint, blueprintSummary, buildServer, snapshot, restore, healthCheck, parseDesign, readGuild, botPerms, inviteUrl, RULES_EMBED } from './discord-guild.js'
import { humanError } from './style.js'

const S = 3 // string
const I = 4 // integer
const B = 5 // boolean
const U = 6 // user
const C = 7 // channel
const R = 8 // role
const sub = (name, description, options = []) => ({ type: 1, name, description, options })
const opt = (type, name, description, extra = {}) => ({ type, name, description, required: false, ...extra })
const req = (type, name, description, extra = {}) => opt(type, name, description, { ...extra, required: true })
const TEXT_TYPES = [0, 5]
const EVERYWHERE = { contexts: [0, 1, 2], integration_types: [0, 1] }
// Server commands: servers only, and Discord hides them from members who cannot manage the server.
const SERVER_ONLY = { contexts: [0], integration_types: [0], default_member_permissions: String(P.MANAGE_GUILD) }
const templateChoices = Object.entries(BLUEPRINTS).map(([value, b]) => ({ name: `${b.emoji} ${b.label}`, value }))

export const COMMANDS = [
  { name: 'ask', description: 'לשאול את הלפר כל דבר (אותו זיכרון וכלים כמו בוואטסאפ)', ...EVERYWHERE, options: [req(S, 'question', 'מה לשאול או לבקש', { max_length: 1800 })] },
  { name: 'menu', description: 'לוח בקרה: כל הקיצורים של הלפר בכפתורים', ...EVERYWHERE },
  { name: 'brief', description: 'סיכום היום: יומן, תזכורות, משימות ומה חשוב', ...EVERYWHERE },
  { name: 'remind', description: 'תזכורת (מגיעה בוואטסאפ ובדיסקורד)', ...EVERYWHERE, options: [req(S, 'what', 'על מה להזכיר'), req(S, 'when', 'מתי, למשל "מחר ב-8" או "בעוד שעה"')] },
  { name: 'note', description: 'לרשום משהו לזיכרון של הלפר', ...EVERYWHERE, options: [req(S, 'text', 'מה לזכור', { max_length: 1500 })] },
  { name: 'call', description: 'שיחה קולית עם הלפר: מצטרף לערוץ הקול שלך ומדבר איתך', ...EVERYWHERE, options: [opt(C, 'channel', 'ערוץ קול מסוים (אחרת: איפה שאתה נמצא)', { channel_types: [2, 13] })] },
  { name: 'hangup', description: 'לנתק את הלפר מהקול', ...EVERYWHERE },
  { name: 'say', description: 'הלפר אומר משהו בקול בערוץ הקול', ...EVERYWHERE, options: [req(S, 'text', 'מה להגיד', { max_length: 600 })] },
  { name: 'status', description: 'מצב הבוט: חיבור, קול, שרתים', ...EVERYWHERE },
  {
    name: 'server', description: 'ניהול שרת: הקמה מאפס, עיצוב, גיבוי, בדיקת בריאות', ...SERVER_ONLY,
    options: [
      sub('setup', 'להקים את השרת מתבנית מקצועית', [req(S, 'template', 'סוג השרת', { choices: templateChoices }), opt(B, 'wipe', 'למחוק קודם את כל הערוצים והתפקידים (אחרי גיבוי)'), opt(S, 'name', 'שם חדש לשרת', { max_length: 100 })]),
      sub('design', 'הלפר מתכנן שרת לפי תיאור חופשי', [req(S, 'description', 'איזה שרת אתה רוצה? למשל "שרת לקבוצת כדורגל עם 20 שחקנים"', { max_length: 1000 }), opt(B, 'wipe', 'למחוק קודם את הקיים (אחרי גיבוי)')]),
      sub('panel', 'לוח ניהול השרת בכפתורים'),
      sub('info', 'סטטיסטיקות ומבנה השרת'),
      sub('health', 'בדיקת אבטחה וסדר + תיקון בלחיצה'),
      sub('backup', 'לגבות את מבנה השרת (ערוצים, תפקידים, הרשאות)'),
      sub('restore', 'להחזיר מגיבוי את מה שחסר (לא מוחק כלום)'),
      sub('announce', 'הודעה רשמית מעוצבת בערוץ', [req(C, 'channel', 'באיזה ערוץ', { channel_types: TEXT_TYPES }), req(S, 'text', 'תוכן ההודעה', { max_length: 3500 }), opt(S, 'title', 'כותרת', { max_length: 200 })]),
      sub('rules', 'לפרסם חוקים מעוצבים', [req(C, 'channel', 'באיזה ערוץ', { channel_types: TEXT_TYPES })]),
    ],
  },
  {
    name: 'channel', description: 'ניהול ערוצים', ...SERVER_ONLY,
    options: [
      sub('create', 'ערוץ חדש', [req(S, 'name', 'שם'), opt(S, 'type', 'סוג', { choices: [{ name: 'טקסט', value: 'text' }, { name: 'קול', value: 'voice' }, { name: 'פורום', value: 'forum' }, { name: 'הכרזות', value: 'announcement' }, { name: 'במה', value: 'stage' }, { name: 'קטגוריה', value: 'category' }] }), opt(C, 'category', 'בתוך קטגוריה', { channel_types: [4] }), opt(R, 'private_to', 'רק התפקיד הזה יראה אותו')]),
      sub('delete', 'מחיקת ערוץ (עם אישור)', [req(C, 'channel', 'איזה ערוץ')]),
      sub('rename', 'שינוי שם', [req(C, 'channel', 'איזה ערוץ'), req(S, 'name', 'שם חדש')]),
      sub('lock', 'נעילה: רק צוות כותב', [opt(C, 'channel', 'איזה ערוץ (ברירת מחדל: כאן)', { channel_types: TEXT_TYPES })]),
      sub('unlock', 'פתיחת נעילה', [opt(C, 'channel', 'איזה ערוץ (ברירת מחדל: כאן)', { channel_types: TEXT_TYPES })]),
      sub('slowmode', 'מצב איטי', [req(I, 'seconds', 'שניות בין הודעות (0 = כבוי)', { min_value: 0, max_value: 21600 }), opt(C, 'channel', 'איזה ערוץ (ברירת מחדל: כאן)', { channel_types: TEXT_TYPES })]),
      sub('topic', 'נושא הערוץ', [req(S, 'text', 'הנושא', { max_length: 1024 }), opt(C, 'channel', 'איזה ערוץ (ברירת מחדל: כאן)', { channel_types: TEXT_TYPES })]),
    ],
  },
  {
    name: 'role', description: 'ניהול תפקידים', ...SERVER_ONLY,
    options: [
      sub('create', 'תפקיד חדש', [req(S, 'name', 'שם'), opt(S, 'preset', 'הרשאות', { choices: Object.entries(PRESET_NAMES).map(([value, name]) => ({ name, value })) }), opt(S, 'color', 'צבע, למשל #ff8800'), opt(B, 'hoist', 'להציג בנפרד ברשימת החברים')]),
      sub('delete', 'מחיקת תפקיד (עם אישור)', [req(R, 'role', 'איזה תפקיד')]),
      sub('give', 'לתת תפקיד לחבר (עם אישור)', [req(U, 'member', 'למי'), req(R, 'role', 'איזה תפקיד')]),
      sub('take', 'להוריד תפקיד מחבר (עם אישור)', [req(U, 'member', 'ממי'), req(R, 'role', 'איזה תפקיד')]),
      sub('panel', 'לוח בחירת תפקידים בכפתורים לחברים', [req(C, 'channel', 'באיזה ערוץ', { channel_types: TEXT_TYPES }), req(R, 'role1', 'תפקיד'), opt(R, 'role2', 'תפקיד'), opt(R, 'role3', 'תפקיד'), opt(R, 'role4', 'תפקיד'), opt(R, 'role5', 'תפקיד'), opt(S, 'title', 'כותרת')]),
    ],
  },
  {
    name: 'mod', description: 'מודרציה (כל פעולה עם אישור)', ...SERVER_ONLY,
    options: [
      sub('kick', 'הרחקה מהשרת', [req(U, 'member', 'מי'), opt(S, 'reason', 'סיבה')]),
      sub('ban', 'חסימה', [req(U, 'member', 'מי'), opt(S, 'reason', 'סיבה'), opt(B, 'delete_messages', 'למחוק גם את ההודעות שלו מהיום האחרון')]),
      sub('unban', 'ביטול חסימה', [req(S, 'user_id', 'מזהה המשתמש')]),
      sub('timeout', 'השתקה זמנית', [req(U, 'member', 'מי'), req(I, 'minutes', 'כמה דקות', { min_value: 1, max_value: 40320 }), opt(S, 'reason', 'סיבה')]),
      sub('untimeout', 'ביטול השתקה', [req(U, 'member', 'מי')]),
      sub('purge', 'מחיקת הודעות אחרונות בערוץ הזה', [req(I, 'count', 'כמה (עד 100)', { min_value: 1, max_value: 100 }), opt(U, 'member', 'רק של משתמש מסוים')]),
      sub('warn', 'אזהרה בפרטי לחבר', [req(U, 'member', 'למי'), req(S, 'reason', 'על מה')]),
    ],
  },
  { name: 'ticket', description: 'מערכת טיקטים: כפתור שפותח ערוץ פרטי מול הצוות', ...SERVER_ONLY, options: [sub('setup', 'לפרסם כפתור פתיחת טיקט', [req(C, 'channel', 'באיזה ערוץ', { channel_types: TEXT_TYPES }), opt(R, 'staff', 'תפקיד הצוות שרואה טיקטים')])] },
]

// Shortcut buttons: each one is a ready request to Helper.
export const SHORTCUTS = {
  brief: { label: 'סיכום יום', emoji: '☀️', prompt: 'תן לי סיכום קצר של היום: מה ביומן, תזכורות פתוחות, משימות ומה הכי חשוב עכשיו.' },
  reminders: { label: 'תזכורות', emoji: '⏰', prompt: 'אילו תזכורות פתוחות יש לי?' },
  calendar: { label: 'יומן', emoji: '📅', prompt: 'מה יש לי ביומן היום ומחר?' },
  mail: { label: 'מיילים', emoji: '📬', prompt: 'יש מיילים חשובים שלא קראתי?' },
  whatsapp: { label: 'מה פספסתי', emoji: '💬', prompt: 'מה פספסתי בקבוצות בוואטסאפ?' },
  news: { label: 'חדשות', emoji: '📰', prompt: 'מה החדשות החשובות היום? בקצרה.' },
  homework: { label: 'שיעורי בית', emoji: '📚', prompt: 'מה שיעורי הבית שלי?' },
  weather: { label: 'מזג אוויר', emoji: '🌤️', prompt: 'מה מזג האוויר היום?' },
}

const CONFIRM_TTL = 5 * 60000
const PUBLIC_OK = /^(rp|tk):/
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export function createCommands({ api, botId, ownerId, ask, design, voice = null, state, save, log = () => {}, notifyOwner = () => {} }) {
  const pending = new Map() // id -> { run, by, until, kind }
  let seq = 0
  const newId = () => `${Date.now().toString(36)}${(seq++).toString(36)}`
  const keep = (data) => {
    const id = newId()
    pending.set(id, { ...data, until: Date.now() + CONFIRM_TTL })
    for (const [k, v] of pending) if (v.until < Date.now()) pending.delete(k)
    return id
  }

  // ---------- answering ----------
  const cb = (i, body) => api.rest('POST', `/interactions/${i.id}/${i.token}/callback`, body)
  const flags = (i, ephemeral) => (ephemeral ?? Boolean(i.guild_id) ? EPHEMERAL : 0)
  const reply = (i, data, ephemeral) => cb(i, { type: 4, data: { allowed_mentions: { parse: [] }, ...data, flags: flags(i, ephemeral) } })
  const defer = (i, ephemeral) => cb(i, { type: 5, data: { flags: flags(i, ephemeral) } })
  const update = (i, data) => cb(i, { type: 7, data: { allowed_mentions: { parse: [] }, ...data } })
  const edit = (i, data) => api.rest('PATCH', `/webhooks/${i.application_id}/${i.token}/messages/@original`, { allowed_mentions: { parse: [] }, ...data })
  const followup = (i, data, ephemeral) => api.rest('POST', `/webhooks/${i.application_id}/${i.token}`, { allowed_mentions: { parse: [] }, ...data, flags: flags(i, ephemeral) })
  const showModal = (i, m) => cb(i, { type: 9, data: m })
  const say = (text, color = COLOR.info) => ({ content: '', embeds: [embed({ description: text, color })], components: [] })
  const userOf = (i) => i.member?.user || i.user || {}
  const reason = (i, extra) => `Helper (owner ${userOf(i).username || ''})${extra ? `: ${extra}` : ''}`.slice(0, 500)

  // Helper's answer in pieces of up to 2000 characters, with follow-up buttons on the last piece.
  async function answer(i, prompt) {
    let text
    try {
      text = (await ask(prompt)) || '...'
    } catch (e) {
      text = humanError(e)
    }
    const parts = splitMessage(text)
    const tools = rows([button('ask:more', 'המשך', STYLE.primary, '💬'), button('menu:open', 'תפריט', STYLE.secondary, '🏠'), ...(voice?.connected?.() ? [button('voice:say', 'תקריא', STYLE.secondary, '🔊')] : [])])
    if (voice?.connected?.()) lastAnswer = text
    await edit(i, { content: parts[0] || '...', components: parts.length === 1 ? tools : [] })
    for (let n = 1; n < parts.length; n++) await followup(i, { content: parts[n], components: n === parts.length - 1 ? tools : [] })
  }
  let lastAnswer = ''

  async function ownerAsk(i, prompt) {
    await defer(i)
    await answer(i, prompt)
  }

  // ---------- confirmation ----------
  async function confirm(i, { title, text, danger = true, run, okLabel = 'כן, לבצע' }) {
    const id = keep({ run, by: userOf(i).id, kind: 'confirm' })
    return reply(i, { embeds: [embed({ title: `⚠️ ${title}`, description: `${text}\n\nלבצע?`, color: danger ? COLOR.danger : COLOR.warn, footer: 'האישור פג בעוד 5 דקות' })], components: rows([button(`ok:${id}`, okLabel, danger ? STYLE.danger : STYLE.success, '✔️'), button(`no:${id}`, 'ביטול', STYLE.secondary, '✖️')]) })
  }

  // ---------- menus ----------
  const menuMessage = (i) => ({
    embeds: [embed({ title: '🧠 הלפר: לוח בקרה', description: 'כל מה שהלפר יודע לעשות, בלחיצה. או פשוט `/ask` ולכתוב מה שרוצים.', color: COLOR.brand, footer: i.guild_id ? 'רק אתה רואה את זה' : '' })],
    components: rows([
      button('menu:ask', 'לשאול', STYLE.primary, '💬'),
      ...Object.entries(SHORTCUTS).map(([k, s]) => button(`sc:${k}`, s.label, STYLE.secondary, s.emoji)),
      button('menu:call', 'שיחה קולית', STYLE.success, '📞'),
      button('menu:hangup', 'ניתוק', STYLE.danger, '📴'),
      ...(i.guild_id ? [button('srv:panel', 'ניהול שרת', STYLE.primary, '🛠️')] : []),
      button('menu:status', 'מצב', STYLE.secondary, 'ℹ️'),
    ]),
  })
  const serverPanel = () => ({
    embeds: [embed({ title: '🛠️ ניהול שרת', description: 'הקמה מאפס, בדיקת בריאות, גיבוי ושחזור. כל מחיקה תבקש אישור.', color: COLOR.brand })],
    components: rows([
      ...Object.entries(BLUEPRINTS).map(([k, b]) => button(`tpl:${k}`, b.label, STYLE.secondary, b.emoji)),
      button('srv:design', 'לתכנן לפי תיאור', STYLE.primary, '✨'),
      button('srv:health', 'בדיקת בריאות', STYLE.success, '🩺'),
      button('srv:info', 'מידע', STYLE.secondary, '📊'),
      button('srv:backup', 'גיבוי', STYLE.secondary, '💾'),
      button('srv:restore', 'שחזור', STYLE.secondary, '♻️'),
    ]),
  })

  function statusText() {
    const v = voice?.status?.() || null
    const guilds = voice?.guilds?.() || []
    return [`**חיבור:** מחובר ✅`, `**בעלים:** ${ownerId() ? `<@${ownerId()}>` : 'עוד לא מחובר'}`, `**שרתים:** ${guilds.length ? guilds.map((g) => g.name).join(', ') : 'אין'}`, `**קול:** ${v ? (v.channelId ? `בשיחה ב-<#${v.channelId}>${v.listening ? ' (מקשיב)' : ''}` : v.available ? 'מוכן' : v.reason || 'לא זמין') : 'לא זמין'}`].join('\n')
  }

  // ---------- server management ----------
  async function previewPlan(i, bp, { wipe, title }) {
    const sum = blueprintSummary(bp)
    let warning = ''
    // What is in the server now. Without wipe the plan only adds, so a second, red button offers to clear it first.
    const { channels, roles } = await readGuild(api, i.guild_id)
    const oldRoles = roles.filter((r) => r.id !== i.guild_id && !r.managed).length
    if (wipe) warning = `\n\n🧨 **קודם ימחקו ${channels.length} ערוצים ו-${oldRoles} תפקידים.** גיבוי נשמר לפני המחיקה (\`/server restore\`).`
    const id = keep({ kind: 'plan', bp, wipe, by: userOf(i).id })
    const wipeId = !wipe && channels.length + oldRoles > 0 ? keep({ kind: 'plan', bp, wipe: true, by: userOf(i).id }) : ''
    const body = {
      content: '',
      embeds: [embed({ title, description: `${bp.about ? bp.about + '\n\n' : ''}${sum.text}`.slice(0, 3800), color: wipe ? COLOR.danger : COLOR.brand, fields: [{ name: 'תפקידים', value: bp.roles.map((r) => r.name).join(' · ') || 'אין', inline: false }, { name: 'סה״כ', value: `${sum.channels} ערוצים, ${sum.roles} תפקידים`, inline: true }], footer: wipe ? '' : wipeId ? `"לבנות" רק מוסיף מה שחסר. "למחוק הכל ולבנות" מוחק קודם ${channels.length} ערוצים ו-${oldRoles} תפקידים (עם גיבוי).` : 'לא מוחק כלום: רק מוסיף מה שחסר' }), ...(warning ? [embed({ description: warning, color: COLOR.danger })] : [])],
      components: rows([button(`ok:${id}`, wipe ? 'למחוק ולבנות' : 'לבנות', wipe ? STYLE.danger : STYLE.success, '🏗️'), ...(wipeId ? [button(`ok:${wipeId}`, 'למחוק הכל ולבנות', STYLE.danger, '🧨')] : []), button(`no:${id}`, 'ביטול', STYLE.secondary, '✖️')]),
    }
    return body
  }

  function saveBackup(guildId, snap) {
    state.discordBackups ||= {}
    state.discordBackups[guildId] = [...(state.discordBackups[guildId] || []), snap].slice(-5)
    save()
  }

  async function runPlan(i, { bp, wipe }) {
    const guildId = i.guild_id
    if (wipe) saveBackup(guildId, await snapshot(api, guildId))
    let last = 0
    const progress = async (text) => {
      if (Date.now() - last < 1200) return
      last = Date.now()
      await edit(i, say(text, COLOR.info)).catch(() => {})
    }
    const report = await buildServer(api, { guildId, botId: botId(), blueprint: bp, wipe, progress, reason: reason(i, 'server setup') })
    if (report.panels?.roles?.channelId && report.panels.roles.roleIds.length) await postRolePanel(guildId, report.panels.roles.channelId, report.panels.roles.roleIds, '🎭 בחרו תפקידים').catch((e) => report.failed.push(`לוח תפקידים: ${e.message}`))
    if (report.panels?.tickets?.channelId) await postTicketPanel(guildId, report.panels.tickets.channelId, report.panels.tickets.staffRoleId).catch((e) => report.failed.push(`טיקטים: ${e.message}`))
    const lines = [`✅ נוצרו ${report.created} פריטים${wipe ? `, נמחקו ${report.deleted}` : ''}.`]
    if (report.failed.length) lines.push(`\n⚠️ ${report.failed.length} לא הצליחו:\n${report.failed.slice(0, 8).map((f) => `• ${f}`).join('\n')}`)
    if (report.failed.some((f) => /403/.test(f))) lines.push('\nלבוט חסרות הרשאות. `/server health` יראה מה חסר.')
    // After a wipe the channel the owner pressed in may be gone, and the answer with it: the report also goes to his DM.
    if (wipe) notifyOwner(`🏗️ השרת נבנה מחדש.\n${lines.join('\n')}`)
    await edit(i, { content: '', embeds: [embed({ title: '🏗️ השרת מוכן', description: lines.join('\n'), color: report.failed.length ? COLOR.warn : COLOR.ok })], components: rows([button('srv:health', 'בדיקת בריאות', STYLE.secondary, '🩺'), button('srv:info', 'מידע', STYLE.secondary, '📊')]) }).catch(() => {})
  }

  async function postRolePanel(guildId, channelId, roleIds, title = '🎭 בחירת תפקידים') {
    const { roles } = await readGuild(api, guildId)
    const { top } = await botPerms(api, guildId, botId(), roles)
    const ok = []
    const refused = []
    for (const id of roleIds) {
      const r = roles.find((x) => x.id === id)
      if (!r || r.managed || r.id === guildId) refused.push(id)
      else if (isDangerous(r.permissions)) refused.push(`${r.name} (הרשאות ניהול)`)
      else if ((r.position || 0) >= top) refused.push(`${r.name} (מעל התפקיד של הבוט)`)
      else ok.push(r)
    }
    if (!ok.length) throw new Error(`אין תפקידים שאפשר לחלק בכפתור${refused.length ? `: ${refused.join(', ')}` : ''}`)
    state.discordSelfRoles ||= {}
    state.discordSelfRoles[guildId] = [...new Set([...(state.discordSelfRoles[guildId] || []), ...ok.map((r) => r.id)])]
    save()
    await api.rest('POST', `/channels/${channelId}/messages`, { allowed_mentions: { parse: [] }, embeds: [embed({ title, description: `לוחצים כדי לקבל תפקיד, ושוב כדי להוריד אותו.\n\n${ok.map((r) => `• <@&${r.id}>`).join('\n')}`, color: COLOR.brand })], components: rows(ok.map((r) => button(`rp:${r.id}`, r.name, STYLE.secondary))) })
    return { ok, refused }
  }

  async function postTicketPanel(guildId, channelId, staffRoleId) {
    state.discordTickets ||= {}
    state.discordTickets[guildId] = { ...(state.discordTickets[guildId] || {}), staffRoleId: staffRoleId || '', open: state.discordTickets[guildId]?.open || {} }
    save()
    await api.rest('POST', `/channels/${channelId}/messages`, { allowed_mentions: { parse: [] }, embeds: [embed({ title: '🎫 צריכים עזרה?', description: 'לוחצים על הכפתור ונפתח ערוץ פרטי רק לכם ולצוות.', color: COLOR.brand })], components: rows([button('tk:open', 'לפתוח טיקט', STYLE.primary, '🎫')]) })
  }

  async function modLog(guildId, text) {
    try {
      const channels = await api.rest('GET', `/guilds/${guildId}/channels`)
      const log = (channels || []).find((c) => c.type === 0 && /לוגים|logs?$|mod-log/i.test(c.name))
      if (log) await api.rest('POST', `/channels/${log.id}/messages`, { allowed_mentions: { parse: [] }, embeds: [embed({ description: text, color: COLOR.dark, footer: new Date().toISOString().slice(0, 16).replace('T', ' ') })] })
    } catch {}
  }

  async function infoMessage(guildId) {
    const { guild, channels, roles } = await readGuild(api, guildId)
    const by = (t) => channels.filter((c) => c.type === t).length
    return {
      embeds: [embed({
        title: `📊 ${guild?.name || 'השרת'}`,
        color: COLOR.info,
        fields: [
          { name: 'חברים', value: `${guild?.approximate_member_count ?? '?'} (${guild?.approximate_presence_count ?? '?'} מחוברים)`, inline: true },
          { name: 'ערוצים', value: `${by(0)} טקסט · ${by(2)} קול · ${by(4)} קטגוריות${by(15) ? ` · ${by(15)} פורומים` : ''}`, inline: true },
          { name: 'תפקידים', value: String(roles.length - 1), inline: true },
          { name: 'אימות', value: ['ללא', 'נמוך', 'בינוני', 'גבוה', 'גבוה מאוד'][guild?.verification_level ?? 0], inline: true },
          { name: 'בוסטים', value: `${guild?.premium_subscription_count ?? 0} (רמה ${guild?.premium_tier ?? 0})`, inline: true },
          { name: 'גיבויים', value: String(state.discordBackups?.[guildId]?.length || 0), inline: true },
        ],
      })],
      components: [],
    }
  }

  async function healthMessage(i) {
    const h = await healthCheck(api, { guildId: i.guild_id, botId: botId(), appId: i.application_id, reason: reason(i, 'health fix') })
    const icon = { danger: '🔴', warn: '🟡', info: '🔵' }
    const fixable = h.findings.filter((f) => f.fix)
    const id = keep({ kind: 'fixes', fixes: Object.fromEntries(fixable.map((f) => [f.id, f.fix])), by: userOf(i).id })
    return {
      content: '',
      embeds: [embed({ title: `🩺 בריאות השרת: ${h.score}/100`, description: h.findings.length ? h.findings.map((f) => `${icon[f.level]} ${f.text}`).join('\n\n') : '✅ הכל נראה מצוין.', color: h.score >= 85 ? COLOR.ok : h.score >= 60 ? COLOR.warn : COLOR.danger, footer: `${h.counts.channels} ערוצים · ${h.counts.roles} תפקידים · ${h.counts.members} חברים` })],
      components: fixable.length ? rows([...(fixable.length > 1 ? [button(`fixall:${id}`, 'לתקן הכל', STYLE.success, '🛠️')] : []), ...fixable.slice(0, 9).map((f) => button(`fix:${id}:${f.id}`, `לתקן: ${f.id}`, STYLE.secondary))]) : [],
    }
  }

  async function backupNow(i) {
    const snap = await snapshot(api, i.guild_id)
    saveBackup(i.guild_id, snap)
    return say(`💾 נשמר גיבוי: ${snap.channels.length} ערוצים, ${snap.roles.length} תפקידים. יש ${state.discordBackups[i.guild_id].length} גיבויים (שומר 5 אחרונים).`, COLOR.ok)
  }

  function restoreMenu(i) {
    const list = state.discordBackups?.[i.guild_id] || []
    if (!list.length) return say('אין גיבויים לשרת הזה. `/server backup` שומר אחד.', COLOR.warn)
    return {
      embeds: [embed({ title: '♻️ שחזור מגיבוי', description: 'מחזיר ערוצים ותפקידים שחסרים לפי השם. לא מוחק ולא משנה שום דבר קיים.\n\n' + list.map((b, n) => `**${n + 1}.** ${new Date(b.at).toISOString().slice(0, 16).replace('T', ' ')} · ${b.channels.length} ערוצים · ${b.roles.length} תפקידים`).join('\n'), color: COLOR.info })],
      components: rows(list.map((b, n) => button(`rs:${n}`, `גיבוי ${n + 1}`, STYLE.secondary, '♻️'))),
    }
  }

  // ---------- voice ----------
  async function startCall(i, channelId) {
    if (!voice) return reply(i, say('שיחות קול לא זמינות בשרת הזה של הלפר (חסרה ספריית הקול).', COLOR.warn))
    await defer(i)
    try {
      const where = await voice.call({ guildId: i.guild_id || '', channelId })
      const link = `https://discord.com/channels/${where.guildId}/${where.channelId}`
      await edit(i, { content: '', embeds: [embed({ title: '📞 בשיחה', description: `${where.created ? 'פתחתי חדר שיחה פרטי רק לך ולי.' : `נכנסתי ל-<#${where.channelId}>.`} ${where.listening ? 'מדבר, אני מקשיב ועונה בקול.' : where.reason || ''}`, color: COLOR.ok })], components: rows([button(link, 'להצטרף', STYLE.link, '🔊'), button('menu:hangup', 'ניתוק', STYLE.danger, '📴')]) })
    } catch (e) {
      await edit(i, say(`לא הצלחתי להצטרף: ${e.message}`, COLOR.danger))
    }
  }

  // ---------- slash commands ----------
  async function onCommand(i) {
    const name = i.data.name
    const { sub, values: v } = commandOptions(i.data)
    const g = i.guild_id
    const R_ = (route) => route.replace(':g', g)
    switch (name) {
      case 'ask':
        return ownerAsk(i, v.question)
      case 'menu':
        return reply(i, menuMessage(i))
      case 'brief':
        return ownerAsk(i, SHORTCUTS.brief.prompt)
      case 'remind':
        return ownerAsk(i, `תזכיר לי ${v.when}: ${v.what}`)
      case 'note':
        return ownerAsk(i, `תרשום לזיכרון: ${v.text}`)
      case 'call':
        return startCall(i, v.channel)
      case 'hangup':
        return reply(i, say(voice?.hangup?.() ? '📴 ניתקתי.' : 'לא הייתי בשיחה.'))
      case 'say':
        if (!voice?.connected?.()) return reply(i, say('אני לא בשיחה. `/call` קודם.', COLOR.warn))
        voice.speak(v.text).catch((e) => log(`say: ${e.message}`))
        return reply(i, say('🔊 אומר את זה עכשיו.'))
      case 'status':
        return reply(i, { embeds: [embed({ title: 'ℹ️ מצב הלפר בדיסקורד', description: statusText(), color: COLOR.info })] })
    }
    if (!g) return reply(i, say('הפקודה הזו עובדת רק בתוך שרת.', COLOR.warn))

    if (name === 'server') {
      if (sub === 'setup') {
        const b = BLUEPRINTS[v.template]
        if (!b) return reply(i, say('אין תבנית כזו.', COLOR.warn))
        await defer(i)
        const bp = normalizeBlueprint({ ...b, name: v.name || '' })
        return edit(i, await previewPlan(i, bp, { wipe: Boolean(v.wipe), title: `${b.emoji} תבנית: ${b.label}` }))
      }
      if (sub === 'design') return designFlow(i, v.description, Boolean(v.wipe))
      if (sub === 'panel') return reply(i, serverPanel())
      if (sub === 'info') return defer(i).then(async () => edit(i, await infoMessage(g)))
      if (sub === 'health') return defer(i).then(async () => edit(i, await healthMessage(i)))
      if (sub === 'backup') return defer(i).then(async () => edit(i, await backupNow(i)))
      if (sub === 'restore') return reply(i, restoreMenu(i))
      if (sub === 'announce') {
        await api.rest('POST', `/channels/${v.channel}/messages`, { allowed_mentions: { parse: [] }, embeds: [embed({ title: v.title || '📢 הודעה', description: v.text, color: COLOR.brand })] })
        return reply(i, say(`📢 פורסם ב-<#${v.channel}>.`, COLOR.ok))
      }
      if (sub === 'rules') {
        await api.rest('POST', `/channels/${v.channel}/messages`, { allowed_mentions: { parse: [] }, embeds: [RULES_EMBED(BLUEPRINTS.community.rulesText)] })
        return reply(i, say(`📜 החוקים פורסמו ב-<#${v.channel}>.`, COLOR.ok))
      }
    }

    if (name === 'channel') {
      const here = v.channel || i.channel_id || i.channel?.id
      if (sub === 'create') {
        const type = TYPE[v.type || 'text']
        const overwrites = v.private_to ? [{ id: g, type: 0, allow: '0', deny: String(P.VIEW) }, { id: v.private_to, type: 0, allow: String(P.VIEW | P.SEND | P.CONNECT | P.SPEAK | P.HISTORY), deny: '0' }, { id: botId(), type: 1, allow: String(P.VIEW | P.SEND | P.MANAGE_CHANNELS), deny: '0' }] : undefined
        const made = await api.rest('POST', R_('/guilds/:g/channels'), { name: channelName(v.name, type), type, parent_id: type === TYPE.category ? undefined : v.category, permission_overwrites: overwrites }, reason(i))
        return reply(i, say(`✅ נוצר <#${made.id}>${v.private_to ? ` (רק <@&${v.private_to}> רואים)` : ''}.`, COLOR.ok))
      }
      if (sub === 'delete') {
        const ch = i.data.resolved?.channels?.[v.channel]
        return confirm(i, { title: 'מחיקת ערוץ', text: `למחוק את **${ch?.name || v.channel}**${ch?.type === 4 ? ' (קטגוריה. הערוצים שבתוכה נשארים)' : ''}? ההודעות שבו נמחקות לתמיד.`, okLabel: 'למחוק', run: async () => (await api.rest('DELETE', `/channels/${v.channel}`, undefined, reason(i, 'delete channel')), await modLog(g, `🗑️ ערוץ **${ch?.name || v.channel}** נמחק`), `🗑️ ${ch?.name || 'הערוץ'} נמחק.`) })
      }
      if (sub === 'rename') {
        const ch = i.data.resolved?.channels?.[v.channel]
        await api.rest('PATCH', `/channels/${v.channel}`, { name: channelName(v.name, ch?.type ?? 0) }, reason(i))
        return reply(i, say(`✏️ השם שונה: <#${v.channel}>`, COLOR.ok))
      }
      if (sub === 'lock' || sub === 'unlock') {
        const ch = await api.rest('GET', `/channels/${here}`)
        const cur = (ch?.permission_overwrites || []).find((o) => o.id === g) || { allow: '0', deny: '0' }
        const deny = sub === 'lock' ? BigInt(cur.deny) | P.SEND | P.PUBLIC_THREADS | P.ADD_REACTIONS : BigInt(cur.deny) & ~(P.SEND | P.PUBLIC_THREADS | P.ADD_REACTIONS)
        await api.rest('PUT', `/channels/${here}/permissions/${g}`, { type: 0, allow: cur.allow, deny: String(deny) }, reason(i))
        await modLog(g, `${sub === 'lock' ? '🔒' : '🔓'} <#${here}> ${sub === 'lock' ? 'ננעל' : 'נפתח'}`)
        return reply(i, say(sub === 'lock' ? `🔒 <#${here}> נעול. רק צוות כותב.` : `🔓 <#${here}> פתוח.`, COLOR.ok))
      }
      if (sub === 'slowmode') {
        await api.rest('PATCH', `/channels/${here}`, { rate_limit_per_user: v.seconds }, reason(i))
        return reply(i, say(v.seconds ? `🐢 מצב איטי ב-<#${here}>: הודעה כל ${v.seconds} שניות.` : `מצב איטי כבוי ב-<#${here}>.`, COLOR.ok))
      }
      if (sub === 'topic') {
        await api.rest('PATCH', `/channels/${here}`, { topic: v.text }, reason(i))
        return reply(i, say(`📝 הנושא של <#${here}> עודכן.`, COLOR.ok))
      }
    }

    if (name === 'role') {
      const role = v.role ? i.data.resolved?.roles?.[v.role] : null
      const member = v.member ? i.data.resolved?.users?.[v.member] : null
      if (sub === 'create') {
        const preset = v.preset || 'member'
        const color = /^#?[0-9a-f]{6}$/i.test(v.color || '') ? parseInt(v.color.replace('#', ''), 16) : 0
        const make = async () => {
          const r = await api.rest('POST', R_('/guilds/:g/roles'), { name: v.name, color, hoist: Boolean(v.hoist), permissions: String(PRESET[preset]) }, reason(i))
          return `✅ נוצר <@&${r.id}> (${PRESET_NAMES[preset]}).`
        }
        if (preset === 'admin' || preset === 'mod') return confirm(i, { title: 'תפקיד עם הרשאות ניהול', text: `ליצור את **${v.name}** עם הרשאות ${PRESET_NAMES[preset]}? מי שיקבל אותו יוכל ${preset === 'admin' ? 'לעשות הכל בשרת' : 'להרחיק, להשתיק ולמחוק הודעות'}.`, danger: preset === 'admin', run: make })
        return reply(i, say(await make(), COLOR.ok))
      }
      if (sub === 'delete') return confirm(i, { title: 'מחיקת תפקיד', text: `למחוק את התפקיד **${role?.name || v.role}**? כל מי שיש לו אותו יאבד אותו.`, okLabel: 'למחוק', run: async () => (await api.rest('DELETE', R_(`/guilds/:g/roles/${v.role}`), undefined, reason(i, 'delete role')), await modLog(g, `🗑️ התפקיד **${role?.name}** נמחק`), `🗑️ התפקיד ${role?.name || ''} נמחק.`) })
      if (sub === 'give' || sub === 'take') {
        const give = sub === 'give'
        const danger = isDangerous(role?.permissions)
        return confirm(i, { title: give ? 'מתן תפקיד' : 'הורדת תפקיד', text: `${give ? 'לתת ל' : 'להוריד מ'}<@${v.member}> את <@&${v.role}>?${danger && give ? '\n\n🔴 לתפקיד הזה יש הרשאות ניהול.' : ''}`, danger: danger || !give, run: async () => (await api.rest(give ? 'PUT' : 'DELETE', R_(`/guilds/:g/members/${v.member}/roles/${v.role}`), undefined, reason(i, `${sub} role`)), await modLog(g, `🎭 <@${v.member}> ${give ? 'קיבל' : 'איבד'} את <@&${v.role}>`), `✅ ${give ? 'ניתן' : 'הורד'}: <@&${v.role}> ${give ? 'ל' : 'מ'}${member?.username || 'החבר'}.`) })
      }
      if (sub === 'panel') {
        await defer(i)
        const ids = ['role1', 'role2', 'role3', 'role4', 'role5'].map((k) => v[k]).filter(Boolean)
        try {
          const { ok, refused } = await postRolePanel(g, v.channel, ids, v.title || '🎭 בחירת תפקידים')
          return edit(i, say(`✅ לוח תפקידים פורסם ב-<#${v.channel}> עם ${ok.length} תפקידים.${refused.length ? `\nלא נכנסו: ${refused.join(', ')}` : ''}`, COLOR.ok))
        } catch (e) {
          return edit(i, say(e.message, COLOR.danger))
        }
      }
    }

    if (name === 'mod') {
      const who = v.member ? `<@${v.member}>` : ''
      const why = v.reason ? `\nסיבה: ${v.reason}` : ''
      const name_ = v.member ? i.data.resolved?.users?.[v.member]?.username || v.member : ''
      if (v.member && v.member === ownerId()) return reply(i, say('זה אתה 🙂', COLOR.warn))
      if (v.member && v.member === botId()) return reply(i, say('זה אני 🙂', COLOR.warn))
      if (sub === 'kick') return confirm(i, { title: 'הרחקה', text: `להרחיק את ${who} מהשרת? הוא יוכל לחזור עם הזמנה.${why}`, okLabel: 'להרחיק', run: async () => (await api.rest('DELETE', R_(`/guilds/:g/members/${v.member}`), undefined, reason(i, v.reason || 'kick')), await modLog(g, `👢 ${name_} הורחק${why}`), `👢 ${name_} הורחק.`) })
      if (sub === 'ban') return confirm(i, { title: 'חסימה', text: `לחסום את ${who}? הוא לא יוכל לחזור עד ביטול.${v.delete_messages ? '\nגם ההודעות שלו מהיום האחרון יימחקו.' : ''}${why}`, okLabel: 'לחסום', run: async () => (await api.rest('PUT', R_(`/guilds/:g/bans/${v.member}`), { delete_message_seconds: v.delete_messages ? 86400 : 0 }, reason(i, v.reason || 'ban')), await modLog(g, `🔨 ${name_} נחסם${why}`), `🔨 ${name_} נחסם.`) })
      if (sub === 'unban') {
        if (!/^\d{5,25}$/.test(String(v.user_id))) return reply(i, say('צריך מזהה משתמש (מספר).', COLOR.warn))
        await api.rest('DELETE', R_(`/guilds/:g/bans/${v.user_id}`), undefined, reason(i, 'unban'))
        await modLog(g, `✅ החסימה של ${v.user_id} בוטלה`)
        return reply(i, say('✅ החסימה בוטלה.', COLOR.ok))
      }
      if (sub === 'timeout') {
        const until = new Date(Date.now() + v.minutes * 60000).toISOString()
        return confirm(i, { title: 'השתקה זמנית', text: `להשתיק את ${who} ל-${v.minutes} דקות? הוא לא יוכל לכתוב, לדבר או להגיב.${why}`, danger: false, okLabel: 'להשתיק', run: async () => (await api.rest('PATCH', R_(`/guilds/:g/members/${v.member}`), { communication_disabled_until: until }, reason(i, v.reason || 'timeout')), await modLog(g, `🔇 ${name_} הושתק ל-${v.minutes} דקות${why}`), `🔇 ${name_} מושתק ל-${v.minutes} דקות.`) })
      }
      if (sub === 'untimeout') {
        await api.rest('PATCH', R_(`/guilds/:g/members/${v.member}`), { communication_disabled_until: null }, reason(i, 'untimeout'))
        return reply(i, say(`🔊 ההשתקה של ${who} בוטלה.`, COLOR.ok))
      }
      if (sub === 'purge') {
        const channel = i.channel_id || i.channel?.id
        return confirm(i, { title: 'מחיקת הודעות', text: `למחוק ${v.member ? `את ההודעות של ${who} מתוך ` : ''}${v.count} ההודעות האחרונות ב-<#${channel}>? אי אפשר לשחזר.`, okLabel: 'למחוק', run: async () => {
          const n = await purge(channel, v.count, v.member, reason(i, 'purge'))
          await modLog(g, `🧹 נמחקו ${n} הודעות ב-<#${channel}>`)
          return `🧹 נמחקו ${n} הודעות.${n < v.count ? ' (הודעות מעל 14 יום Discord לא נותן למחוק בבת אחת)' : ''}`
        } })
      }
      if (sub === 'warn') {
        const dm = await api.rest('POST', '/users/@me/channels', { recipient_id: v.member })
        const { guild } = await readGuild(api, g).catch(() => ({}))
        await api.rest('POST', `/channels/${dm.id}/messages`, { allowed_mentions: { parse: [] }, embeds: [embed({ title: `⚠️ אזהרה${guild?.name ? ` מ-${guild.name}` : ''}`, description: v.reason, color: COLOR.warn })] }).catch(() => {})
        await modLog(g, `⚠️ ${name_} קיבל אזהרה: ${v.reason}`)
        return reply(i, say(`⚠️ נשלחה אזהרה ל-${who}.`, COLOR.ok))
      }
    }

    if (name === 'ticket' && sub === 'setup') {
      await postTicketPanel(g, v.channel, v.staff || '')
      return reply(i, say(`🎫 כפתור טיקטים פורסם ב-<#${v.channel}>.`, COLOR.ok))
    }
    return reply(i, say('לא מכיר את הפקודה הזו.', COLOR.warn))
  }

  async function purge(channel, count, member, why) {
    const msgs = (await api.rest('GET', `/channels/${channel}/messages?limit=${Math.min(100, count)}`)) || []
    const fresh = Date.now() - 13.9 * 86400000
    const ids = msgs.filter((m) => (!member || m.author?.id === member) && Date.parse(m.timestamp || 0) > fresh).map((m) => m.id)
    if (!ids.length) return 0
    if (ids.length === 1) await api.rest('DELETE', `/channels/${channel}/messages/${ids[0]}`, undefined, why)
    else await api.rest('POST', `/channels/${channel}/messages/bulk-delete`, { messages: ids }, why)
    return ids.length
  }

  async function designFlow(i, description, wipe) {
    if (!design) return reply(i, say('אין מודל זמין לתכנון.', COLOR.warn))
    await defer(i)
    await edit(i, say('✨ מתכנן את השרת…'))
    try {
      const bp = parseDesign(await design(description))
      return edit(i, await previewPlan(i, bp, { wipe, title: `✨ ${bp.name || 'שרת לפי התיאור שלך'}` }))
    } catch (e) {
      return edit(i, say(`לא הצלחתי לתכנן: ${e.message}. אפשר לנסות שוב, או לבחור תבנית ב-\`/server setup\`.`, COLOR.danger))
    }
  }

  // ---------- buttons and forms ----------
  async function onComponent(i) {
    const id = i.data.custom_id || ''
    const [kind, a, b] = id.split(':')
    const g = i.guild_id
    if (kind === 'menu') {
      if (a === 'open') return reply(i, menuMessage(i))
      if (a === 'ask') return showModal(i, modal('m:ask', 'לשאול את הלפר', [{ id: 'q', label: 'מה לשאול או לבקש?', long: true, max: 1800 }]))
      if (a === 'call') return startCall(i)
      if (a === 'hangup') return reply(i, say(voice?.hangup?.() ? '📴 ניתקתי.' : 'לא הייתי בשיחה.'))
      if (a === 'status') return reply(i, { embeds: [embed({ title: 'ℹ️ מצב', description: statusText(), color: COLOR.info })] })
    }
    if (kind === 'sc' && SHORTCUTS[a]) return ownerAsk(i, SHORTCUTS[a].prompt)
    if (kind === 'ask' && a === 'more') return showModal(i, modal('m:ask', 'להמשיך עם הלפר', [{ id: 'q', label: 'מה עוד?', long: true, max: 1800 }]))
    if (kind === 'voice' && a === 'say') {
      if (voice?.connected?.() && lastAnswer) voice.speak(lastAnswer).catch(() => {})
      return reply(i, say(voice?.connected?.() ? '🔊 מקריא.' : 'אני לא בשיחה.'))
    }
    if (kind === 'ok' || kind === 'no') {
      const p = pending.get(a)
      if (!p || p.until < Date.now()) return update(i, say('האישור הזה פג. צריך להתחיל שוב.', COLOR.warn))
      pending.delete(a)
      if (kind === 'no') return update(i, say('✖️ בוטל. לא נעשה כלום.', COLOR.dark))
      await update(i, say('⏳ מבצע…', COLOR.info))
      try {
        if (p.kind === 'plan') return await runPlan(i, p)
        const text = await p.run()
        return await edit(i, say(text, COLOR.ok))
      } catch (e) {
        return edit(i, say(`❌ נכשל: ${e.message}`, COLOR.danger))
      }
    }
    if (kind === 'fix' || kind === 'fixall') {
      const p = pending.get(a)
      if (!p || p.kind !== 'fixes') return update(i, say('הבדיקה הזו ישנה. `/server health` שוב.', COLOR.warn))
      const run = kind === 'fixall' ? Object.entries(p.fixes) : [[b, p.fixes[b]]].filter(([, f]) => f)
      await update(i, say('🛠️ מתקן…'))
      const done = []
      for (const [k, f] of run) {
        try {
          done.push(`✅ ${await f()}`)
          delete p.fixes[k]
        } catch (e) {
          done.push(`❌ ${k}: ${e.message}`)
        }
      }
      return edit(i, { content: '', embeds: [embed({ title: '🛠️ תיקונים', description: done.join('\n'), color: COLOR.ok })], components: rows([button('srv:health', 'לבדוק שוב', STYLE.secondary, '🩺')]) })
    }
    if (kind === 'tpl' && BLUEPRINTS[a]) {
      if (!g) return reply(i, say('רק בתוך שרת.', COLOR.warn))
      await defer(i)
      return edit(i, await previewPlan(i, normalizeBlueprint(BLUEPRINTS[a]), { wipe: false, title: `${BLUEPRINTS[a].emoji} תבנית: ${BLUEPRINTS[a].label}` }))
    }
    if (kind === 'srv') {
      if (!g) return reply(i, say('רק בתוך שרת.', COLOR.warn))
      if (a === 'panel') return reply(i, serverPanel())
      if (a === 'design') return showModal(i, modal('m:design', 'לתכנן שרת', [{ id: 'd', label: 'איזה שרת אתה רוצה?', long: true, max: 1000, placeholder: 'למשל: שרת לקבוצת כדורגל, 20 שחקנים, מאמן, משחקים בשבת' }]))
      await defer(i)
      if (a === 'health') return edit(i, await healthMessage(i))
      if (a === 'info') return edit(i, await infoMessage(g))
      if (a === 'backup') return edit(i, await backupNow(i))
      if (a === 'restore') return edit(i, restoreMenu(i))
    }
    if (kind === 'rs') {
      const snap = state.discordBackups?.[g]?.[Number(a)]
      if (!snap) return update(i, say('הגיבוי לא נמצא.', COLOR.warn))
      await update(i, say('♻️ משחזר…'))
      const r = await restore(api, g, snap, { reason: reason(i, 'restore') })
      return edit(i, say(`♻️ הוחזרו ${r.created} פריטים.${r.failed.length ? `\n⚠️ ${r.failed.slice(0, 8).join('\n')}` : ''}`, r.failed.length ? COLOR.warn : COLOR.ok))
    }
    return reply(i, say('הכפתור הזה כבר לא פעיל.', COLOR.warn))
  }

  async function onModal(i) {
    const id = i.data.custom_id
    const v = modalValues(i.data)
    if (id === 'm:ask') return ownerAsk(i, v.q || '')
    if (id === 'm:design') return designFlow(i, v.d || '', false)
    return reply(i, say('הטופס הזה כבר לא פעיל.', COLOR.warn))
  }

  // ---------- what other members may press ----------
  async function onPublic(i) {
    const id = i.data.custom_id
    const g = i.guild_id
    const user = userOf(i)
    if (!g) return reply(i, say('רק בתוך שרת.', COLOR.warn), true)
    if (id.startsWith('rp:')) {
      const roleId = id.slice(3)
      if (!(state.discordSelfRoles?.[g] || []).includes(roleId)) return reply(i, say('התפקיד הזה כבר לא זמין לבחירה.', COLOR.warn), true)
      // Checked again at every press: a role that got management rights since the panel was posted is not handed out.
      const { roles } = await readGuild(api, g)
      const role = roles.find((r) => r.id === roleId)
      if (!role || isDangerous(role.permissions)) return reply(i, say('התפקיד הזה לא זמין לבחירה.', COLOR.warn), true)
      const hasIt = (i.member?.roles || []).includes(roleId)
      await api.rest(hasIt ? 'DELETE' : 'PUT', `/guilds/${g}/members/${user.id}/roles/${roleId}`, undefined, 'Helper: self-serve role')
      return reply(i, say(hasIt ? `הורדתי לך את <@&${roleId}>.` : `קיבלת את <@&${roleId}> ✅`, COLOR.ok), true)
    }
    if (id === 'tk:open') {
      const conf = state.discordTickets?.[g]
      if (!conf) return reply(i, say('מערכת הטיקטים לא פעילה.', COLOR.warn), true)
      conf.open ||= {}
      if (conf.open[user.id]) return reply(i, say(`כבר יש לך טיקט פתוח: <#${conf.open[user.id]}>`, COLOR.info), true)
      await defer(i, true)
      const channels = (await api.rest('GET', `/guilds/${g}/channels`)) || []
      let cat = channels.find((c) => c.type === 4 && /טיקטים|tickets/i.test(c.name))
      if (!cat) cat = await api.rest('POST', `/guilds/${g}/channels`, { name: '🎫 טיקטים', type: 4, permission_overwrites: [{ id: g, type: 0, allow: '0', deny: String(P.VIEW) }, { id: botId(), type: 1, allow: String(P.VIEW | P.SEND | P.MANAGE_CHANNELS), deny: '0' }] }, 'Helper: tickets')
      const see = String(P.VIEW | P.SEND | P.HISTORY | P.ATTACH | P.EMBED)
      const overwrites = [{ id: g, type: 0, allow: '0', deny: String(P.VIEW) }, { id: user.id, type: 1, allow: see, deny: '0' }, { id: botId(), type: 1, allow: String(P.VIEW | P.SEND | P.HISTORY | P.MANAGE_CHANNELS | P.EMBED), deny: '0' }]
      if (conf.staffRoleId) overwrites.push({ id: conf.staffRoleId, type: 0, allow: see, deny: '0' })
      const ch = await api.rest('POST', `/guilds/${g}/channels`, { name: channelName(`🎫・${user.username || 'טיקט'}`), type: 0, parent_id: cat.id, permission_overwrites: overwrites }, 'Helper: ticket')
      conf.open[user.id] = ch.id
      save()
      await api.rest('POST', `/channels/${ch.id}/messages`, { content: `<@${user.id}>${conf.staffRoleId ? ` <@&${conf.staffRoleId}>` : ''}`, allowed_mentions: { users: [user.id], roles: conf.staffRoleId ? [conf.staffRoleId] : [] }, embeds: [embed({ title: '🎫 טיקט חדש', description: 'כתבו כאן במה צריך עזרה, והצוות יענה. כשמסיימים, סוגרים בכפתור.', color: COLOR.brand })], components: rows([button('tk:close', 'לסגור טיקט', STYLE.danger, '🔒')]) })
      notifyOwner(`🎫 טיקט חדש בשרת מ-${user.username || user.id}`)
      return edit(i, say(`נפתח לך טיקט: <#${ch.id}>`, COLOR.ok))
    }
    if (id === 'tk:close' || id === 'tk:closeok') {
      const conf = state.discordTickets?.[g]
      const channel = i.channel_id || i.channel?.id
      const opener = Object.entries(conf?.open || {}).find(([, c]) => c === channel)?.[0]
      const allowed = user.id === opener || user.id === ownerId() || (conf?.staffRoleId && (i.member?.roles || []).includes(conf.staffRoleId)) || has(i.member?.permissions, P.MANAGE_CHANNELS)
      if (!opener || !allowed) return reply(i, say('רק מי שפתח את הטיקט או הצוות יכולים לסגור אותו.', COLOR.warn), true)
      if (id === 'tk:close') return reply(i, { embeds: [embed({ description: 'לסגור את הטיקט? הערוץ והשיחה בו יימחקו.', color: COLOR.danger })], components: rows([button('tk:closeok', 'לסגור ולמחוק', STYLE.danger, '🔒')]) }, true)
      await update(i, say('🔒 סוגר…', COLOR.dark))
      delete conf.open[opener]
      save()
      await sleep(1500)
      await api.rest('DELETE', `/channels/${channel}`, undefined, `Helper: ticket closed by ${user.username || user.id}`)
      return
    }
  }

  // ---------- entry ----------
  async function handle(i) {
    const user = userOf(i)
    const owner = ownerId()
    // Autocomplete is not used; answer with nothing rather than leave Discord waiting.
    if (i.type === 4) return cb(i, { type: 8, data: { choices: [] } })
    if (i.type === 3 && PUBLIC_OK.test(i.data?.custom_id || '')) return onPublic(i)
    if (!owner) return reply(i, say('עוד לא חיברו אותי לבעלים. שלח לי הודעה פרטית ותקבל קוד בוואטסאפ.', COLOR.warn), true)
    if (user.id !== owner) return reply(i, say('אני העוזר האישי של מישהו אחר, אז אני לא מבצע פקודות של אחרים. 🙂', COLOR.dark), true)
    if (i.type === 2) return onCommand(i)
    if (i.type === 3) {
      const p = pending.get((i.data.custom_id || '').split(':')[1])
      if (p && p.by && p.by !== user.id) return reply(i, say('זה לא שלך.', COLOR.warn), true)
      return onComponent(i)
    }
    if (i.type === 5) return onModal(i)
  }

  return {
    definitions: COMMANDS,
    async handle(i) {
      try {
        await handle(i)
      } catch (e) {
        log(`interaction ${i.data?.name || i.data?.custom_id || i.type}: ${e.message}`)
        // Discord wants an answer within 3 seconds; if the first one already went out, edit it instead.
        try {
          await reply(i, say(`❌ ${e.message}`, COLOR.danger), true)
        } catch {
          await edit(i, say(`❌ ${e.message}`, COLOR.danger)).catch(() => {})
        }
      }
    },
    pendingCount: () => pending.size,
  }
}
