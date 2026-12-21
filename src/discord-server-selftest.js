// Offline checks for the Discord bot's slash commands, buttons, server management and voice calls, against a
// stand-in Discord server. No network, no real Discord, no audio hardware.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
process.env.HELPER_ENV_FILE = '/nonexistent/.env'
process.env.HELPER_DATA_DIR ||= fs.mkdtempSync(path.join(os.tmpdir(), 'helper-discord-srv-'))
delete process.env.DISCORD_TOKEN
delete process.env.DISCORD_OWNER_ID
const { createCommands, COMMANDS, SHORTCUTS } = await import('./discord-commands.js')
const { BLUEPRINTS, normalizeBlueprint, parseDesign, blueprintSummary, P, isDangerous, channelName } = await import('./discord-guild.js')
const { createVoice, toWav16kMono, speechWav, endSilenceMs, isRealSpeech, BARGE_IN_FRAMES } = await import('./discord-voice.js')
const { createDiscord } = await import('./discord.js')
const { state } = await import('./store.js')
let passed = 0
const ok = (cond, msg) => {
  assert.ok(cond, msg)
  passed++
}
const eq = (a, b, msg) => {
  assert.deepEqual(a, b, msg)
  passed++
}
const wait = (ms = 10) => new Promise((r) => setTimeout(r, ms))
const OWNER = '42'
const G = 'g1'

// ---------- a stand-in Discord server ----------
function fakeServer({ everyonePerms = '0', failForum = true, verification = 0 } = {}) {
  let n = 1000
  const id = () => String(n++)
  const guild = { id: G, name: 'שרת בדיקה', verification_level: verification, explicit_content_filter: 0, default_message_notifications: 0, system_channel_id: null, approximate_member_count: 12, approximate_presence_count: 4 }
  const roles = [
    { id: G, name: '@everyone', permissions: everyonePerms, position: 0 },
    { id: 'botrole', name: 'Helper', permissions: '8', position: 10, managed: true },
    { id: 'r-old', name: 'ישן', permissions: '0', position: 2 },
    { id: 'r-gamer', name: 'גיימר', permissions: String(P.VIEW | P.SEND), position: 3 },
    { id: 'r-boss', name: 'בוס', permissions: String(P.ADMIN), position: 4 },
    { id: 'r-top', name: 'מעל הבוט', permissions: '0', position: 11 },
  ]
  const channels = [
    { id: 'c-gen', name: 'general', type: 0, position: 0, permission_overwrites: [] },
    { id: 'c-logs', name: '📋・לוגים', type: 0, position: 1, permission_overwrites: [] },
  ]
  const members = { bot: { roles: ['botrole'] } }
  const messages = [] // { channel, body }
  const history = { 'c-gen': [] }
  const calls = []
  const callbacks = []
  const edits = []
  const followups = []
  async function rest(method, route, body, reason) {
    calls.push({ method, route, body, reason })
    let m
    if (method === 'POST' && (m = route.match(/^\/interactions\/([^/]+)\/([^/]+)\/callback$/))) return void callbacks.push({ id: m[1], ...body })
    if (method === 'PATCH' && /^\/webhooks\/.+\/messages\/@original$/.test(route)) return void edits.push(body)
    if (method === 'POST' && /^\/webhooks\//.test(route)) return void followups.push(body)
    if (method === 'GET' && route.startsWith(`/guilds/${G}?`)) return { ...guild, roles }
    if (method === 'GET' && route === `/guilds/${G}/channels`) return channels
    if (method === 'GET' && (m = route.match(/^\/guilds\/g1\/members\/(\w+)$/))) return members[m[1]] || { roles: [] }
    if (method === 'POST' && route === `/guilds/${G}/roles`) {
      const r = { id: id(), position: 1, ...body }
      roles.push(r)
      return r
    }
    if ((m = route.match(/^\/guilds\/g1\/roles\/([\w-]+)$/))) {
      const r = roles.find((x) => x.id === m[1])
      if (method === 'DELETE') roles.splice(roles.indexOf(r), 1)
      if (method === 'PATCH') Object.assign(r, body)
      return r
    }
    if (method === 'POST' && route === `/guilds/${G}/channels`) {
      if (failForum && (body.type === 15 || body.type === 5 || body.type === 13)) throw Object.assign(new Error('Discord 400 Invalid Form Body'), { status: 400 })
      const c = { id: id(), position: channels.length, permission_overwrites: [], ...body, parent_id: body.parent_id || null }
      channels.push(c)
      return c
    }
    if ((m = route.match(/^\/channels\/([\w-]+)$/))) {
      const c = channels.find((x) => x.id === m[1])
      if (method === 'DELETE') channels.splice(channels.indexOf(c), 1)
      if (method === 'PATCH') Object.assign(c, body)
      return c
    }
    if (method === 'PATCH' && route === `/guilds/${G}`) return Object.assign(guild, body)
    if (method === 'POST' && (m = route.match(/^\/channels\/([\w-]+)\/messages$/))) return void messages.push({ channel: m[1], body })
    if (method === 'GET' && (m = route.match(/^\/channels\/([\w-]+)\/messages\?limit=(\d+)$/))) return (history[m[1]] || []).slice(0, Number(m[2]))
    if (method === 'PUT' && (m = route.match(/^\/channels\/([\w-]+)\/permissions\/([\w-]+)$/))) {
      const c = channels.find((x) => x.id === m[1])
      c.permission_overwrites = [...c.permission_overwrites.filter((o) => o.id !== m[2]), { id: m[2], ...body }]
      return null
    }
    if (method === 'POST' && route === '/users/@me/channels') return { id: `dm-${body.recipient_id}` }
    return {}
  }
  return { guild, roles, channels, members, messages, history, calls, callbacks, edits, followups, api: { rest }, find: (pred) => calls.filter(pred) }
}

let k = 0
const user = (uid) => ({ id: uid, username: `u${uid}` })
const toOpts = (values = {}) => Object.entries(values).map(([name, value]) => ({ name, value, type: 3 }))
function slash(name, sub, values = {}, { uid = OWNER, guild = G, resolved, roles = [] } = {}) {
  k++
  return { id: `i${k}`, token: `t${k}`, application_id: 'app', type: 2, guild_id: guild || undefined, channel_id: 'c-gen', member: guild ? { user: user(uid), roles, permissions: '0' } : undefined, user: guild ? undefined : user(uid), data: { name, options: sub ? [{ type: 1, name: sub, options: toOpts(values) }] : toOpts(values), resolved } }
}
function press(custom_id, { uid = OWNER, guild = G, roles = [], channel = 'c-gen', permissions = '0' } = {}) {
  k++
  return { id: `i${k}`, token: `t${k}`, application_id: 'app', type: 3, guild_id: guild || undefined, channel_id: channel, member: guild ? { user: user(uid), roles, permissions } : undefined, user: guild ? undefined : user(uid), data: { custom_id } }
}
const submit = (custom_id, values, opts = {}) => ({ ...press(custom_id, opts), type: 5, data: { custom_id, components: Object.entries(values).map(([cid, value]) => ({ type: 1, components: [{ type: 4, custom_id: cid, value }] })) } })
const lastCb = (s) => s.callbacks[s.callbacks.length - 1]
const buttonsOf = (msg) => (msg?.components || []).flatMap((r) => r.components)
const textOf = (msg) => [msg?.content || '', ...(msg?.embeds || []).flatMap((e) => [e.title || '', e.description || '', ...(e.fields || []).map((f) => `${f.name} ${f.value}`)])].join('\n')
function setup(opts = {}) {
  const s = fakeServer(opts)
  const asked = []
  const st = { discordBackups: {}, discordSelfRoles: {}, discordTickets: {} }
  const notes = []
  const voice = opts.voice || null
  const cmds = createCommands({ api: s.api, botId: () => 'bot', ownerId: () => OWNER, ask: async (q) => (asked.push(q), opts.answer || 'תשובה פרטית: הרופא ב-16:00'), design: opts.design, voice, state: st, save: () => {}, log: () => {}, notifyOwner: (t) => notes.push(t) })
  return { s, asked, st, cmds, notes }
}
// The confirm id inside the last card's red button.
const confirmId = (msg) => buttonsOf(msg).find((b) => b.custom_id?.startsWith('ok:'))?.custom_id

// ---------- 1. command definitions Discord will accept ----------
{
  const NAME = /^[-_\p{Ll}\p{N}]{1,32}$/u
  ok(COMMANDS.length <= 100, 'at most 100 commands')
  const names = new Set()
  const check = (o, where) => {
    assert.match(o.name, NAME, `${where}: name ${o.name}`)
    assert.ok(o.description && o.description.length <= 100, `${where}/${o.name}: description ${o.description.length} chars`)
    const opts = o.options || []
    assert.ok(opts.length <= 25, `${where}/${o.name}: too many options`)
    let optional = false
    for (const x of opts) {
      if (x.type === 1 || x.type === 2) check(x, `${where}/${o.name}`)
      else {
        assert.match(x.name, NAME, `${where}/${o.name}: option ${x.name}`)
        assert.ok(x.description.length <= 100, `${where}/${o.name}/${x.name}: description`)
        if (x.required) assert.ok(!optional, `${where}/${o.name}: required option ${x.name} after an optional one`)
        else optional = true
        for (const c of x.choices || []) assert.ok(c.name.length <= 100 && String(c.value).length <= 100)
        assert.ok((x.choices || []).length <= 25)
      }
    }
  }
  for (const c of COMMANDS) {
    ok(!names.has(c.name), `unique ${c.name}`)
    names.add(c.name)
    check(c, '')
    ok(JSON.stringify(c).length < 8000, `${c.name} under Discord's 8000-character limit`)
  }
  for (const n of ['server', 'channel', 'role', 'mod', 'ticket']) {
    const c = COMMANDS.find((x) => x.name === n)
    eq(c.contexts, [0], `${n} only in servers`)
    ok(BigInt(c.default_member_permissions) === P.MANAGE_GUILD, `${n} hidden from members who cannot manage the server`)
  }
  for (const n of ['ask', 'menu', 'call', 'brief', 'remind', 'note', 'status']) ok(COMMANDS.find((x) => x.name === n)?.contexts.includes(1), `${n} also in DMs`)
  ok(Object.keys(SHORTCUTS).length >= 6, 'shortcuts')
}

// ---------- 2. only the owner ----------
{
  const { s, asked, cmds } = setup()
  await cmds.handle(slash('ask', '', { question: 'מה בזיכרון שלו?' }, { uid: '99' }))
  eq(asked, [], 'a stranger never reaches Helper')
  ok(lastCb(s).data.flags === 64 && /של מישהו אחר/.test(textOf(lastCb(s).data)), 'a stranger gets one private line')
  await cmds.handle(slash('server', 'setup', { template: 'gaming', wipe: true }, { uid: '99' }))
  ok(!s.calls.some((c) => c.method !== 'POST' || !c.route.startsWith('/interactions')), 'a stranger changes nothing')
  // No owner yet: nobody runs anything.
  const s2 = fakeServer()
  const c2 = createCommands({ api: s2.api, botId: () => 'bot', ownerId: () => '', ask: async () => 'x', state: {}, save() {} })
  await c2.handle(slash('ask', '', { question: 'hi' }))
  ok(/לבעלים/.test(textOf(lastCb(s2).data)), 'unpaired bot asks for pairing')
}

// ---------- 3. /ask, /menu, shortcuts, the ask form ----------
{
  const { s, asked, cmds } = setup()
  await cmds.handle(slash('ask', '', { question: 'מה יש לי היום?' }))
  eq(lastCb(s).type, 5, 'deferred while Helper thinks')
  eq(lastCb(s).data.flags, 64, 'in a server, only the owner sees Helper (ephemeral)')
  eq(asked, ['מה יש לי היום?'])
  ok(/הרופא/.test(s.edits.at(-1).content), 'the answer replaces the thinking note')
  ok(buttonsOf(s.edits.at(-1)).some((b) => b.custom_id === 'ask:more'), 'follow-up button')
  ok(!s.messages.length, 'Helper\'s private answer is never posted to a server channel')
  // In a DM there is nobody else, so nothing needs hiding.
  await cmds.handle(slash('ask', '', { question: 'בפרטי' }, { guild: '' }))
  eq(lastCb(s).data.flags, 0)
  // A long answer arrives in pieces under 2000 characters.
  const long = setup({ answer: 'שורה ארוכה מאוד\n'.repeat(400) })
  await long.cmds.handle(slash('ask', '', { question: 'ארוך' }))
  ok(long.s.edits[0].content.length <= 2000 && long.s.followups.length >= 2 && long.s.followups.every((f) => f.content.length <= 2000 && f.flags === 64), 'long answer split, every piece private')
  // The control panel and its shortcuts.
  await cmds.handle(slash('menu'))
  const menu = lastCb(s).data
  const ids = buttonsOf(menu).map((b) => b.custom_id)
  ok(ids.includes('sc:brief') && ids.includes('menu:call') && ids.includes('srv:panel') && ids.includes('menu:ask'), 'menu has shortcuts, call and server tools')
  ok((menu.components || []).length <= 5 && menu.components.every((r) => r.components.length <= 5), 'Discord layout limits')
  await cmds.handle(press('sc:brief'))
  eq(asked.at(-1), SHORTCUTS.brief.prompt, 'a shortcut button asks Helper')
  await cmds.handle(press('menu:ask'))
  eq(lastCb(s).type, 9, 'the ask button opens a form')
  await cmds.handle(submit('m:ask', { q: 'תזמין לי תור' }))
  eq(asked.at(-1), 'תזמין לי תור', 'the form goes to Helper')
  await cmds.handle(slash('remind', '', { what: 'לקנות חלב', when: 'מחר ב-8' }))
  ok(/מחר ב-8/.test(asked.at(-1)) && /לקנות חלב/.test(asked.at(-1)), '/remind becomes a reminder request')
  await cmds.handle(slash('status'))
  ok(/מחובר/.test(textOf(lastCb(s).data)), '/status')
}

// ---------- 4. building a server from a blueprint ----------
for (const [key, raw] of Object.entries(BLUEPRINTS)) {
  const bp = normalizeBlueprint(raw)
  const sum = blueprintSummary(bp)
  ok(sum.channels >= 7 && sum.channels <= 40, `${key}: ${sum.channels} channels`)
  const keys = new Set(bp.roles.map((r) => r.key))
  for (const c of bp.categories) for (const k of [...c.private, ...c.channels.flatMap((x) => x.private)]) assert.ok(keys.has(k))
  if (raw.rules) ok(bp.categories.some((c) => c.channels.some((x) => x.name === bp.rules)), `${key}: rules channel exists`)
}
{
  const { s, st, cmds } = setup()
  await cmds.handle(slash('server', 'setup', { template: 'community' }))
  const preview = s.edits.at(-1)
  ok(/לבנות/.test(buttonsOf(preview).map((b) => b.label).join()), 'preview first, with a build button')
  eq(s.find((c) => c.method !== 'GET' && !/^\/(interactions|webhooks)/.test(c.route)).length, 0, 'nothing is built before the owner presses build')
  // Someone else cannot press it.
  await cmds.handle(press(confirmId(preview), { uid: '99' }))
  eq(s.find((c) => c.method === 'POST' && c.route === `/guilds/${G}/channels`).length, 0, 'a stranger cannot press build')
  await cmds.handle(press(confirmId(preview)))
  const bp = normalizeBlueprint(BLUEPRINTS.community)
  const made = s.find((c) => c.method === 'POST' && c.route === `/guilds/${G}/channels`)
  ok(made.length >= blueprintSummary(bp).channels + bp.categories.length, 'every category and channel was made')
  ok(s.channels.some((c) => c.name === '💡・הצעות' && c.type === 0), 'forum falls back to text without Community')
  ok(s.roles.some((r) => r.name === '🛡️ צוות') && s.roles.some((r) => r.name === '👑 מנהלים'), 'roles made')
  const mod = s.roles.find((r) => r.name === '🛡️ צוות')
  ok(!(BigInt(mod.permissions) & P.ADMIN) && BigInt(mod.permissions) & P.KICK, 'mods get moderation, not admin')
  const staffCat = s.channels.find((c) => c.name === '🔒 צוות')
  const everyoneOw = staffCat.permission_overwrites.find((o) => o.id === G)
  ok(everyoneOw && BigInt(everyoneOw.deny) & P.VIEW, 'staff area hidden from @everyone')
  ok(staffCat.permission_overwrites.some((o) => o.id === mod.id && BigInt(o.allow) & P.VIEW), 'staff area open to staff')
  const rules = s.channels.find((c) => c.name === '📜・חוקים')
  ok(BigInt(rules.permission_overwrites.find((o) => o.id === G).deny) & P.SEND, 'rules channel is read-only')
  ok(s.messages.some((m) => m.channel === rules.id && /החוקים/.test(m.body.embeds?.[0]?.title)), 'rules posted')
  ok(s.guild.system_channel_id && s.guild.verification_level === 1 && s.guild.default_message_notifications === 1 && s.guild.explicit_content_filter === 2, 'server settings tightened')
  const ticketCh = s.channels.find((c) => c.name === '🎫・פתיחת-טיקט')
  ok(s.messages.some((m) => m.channel === ticketCh.id && buttonsOf(m.body).some((b) => b.custom_id === 'tk:open')), 'ticket button posted')
  ok(s.messages.every((m) => m.body.allowed_mentions?.parse?.length === 0), 'nothing posted pings anyone')
  ok(s.find((c) => c.method === 'POST' && c.route === `/guilds/${G}/channels`).every((c) => /Helper/.test(c.reason)), 'every change is in the audit log with a reason')
  ok(/השרת מוכן/.test(textOf(s.edits.at(-1))), 'final report')
  ok(!s.find((c) => c.method === 'DELETE').length, 'no wipe: nothing deleted')
  ok(!st.discordBackups[G], 'no wipe: no backup needed')
  // Running it again adds nothing twice.
  const before = s.channels.length
  await cmds.handle(slash('server', 'setup', { template: 'community' }))
  await cmds.handle(press(confirmId(s.edits.at(-1))))
  ok(s.channels.length - before <= 4, 'a second run does not duplicate channels')
}
// Wipe: shows exactly what goes, backs up first, keeps the bot's own role and roles above it.
{
  const { s, st, cmds } = setup()
  await cmds.handle(slash('server', 'setup', { template: 'friends', wipe: true }))
  const preview = s.edits.at(-1)
  ok(/ימחקו 2 ערוצים/.test(textOf(preview)), 'the preview says how much will be deleted')
  eq(buttonsOf(preview)[0].style, 4, 'a wipe is a red button')
  await cmds.handle(press(confirmId(preview).replace('ok:', 'no:')))
  ok(/בוטל/.test(textOf(lastCb(s).data)) && !s.find((c) => c.method === 'DELETE').length, 'cancel does nothing')
  await cmds.handle(slash('server', 'setup', { template: 'friends', wipe: true }))
  await cmds.handle(press(confirmId(s.edits.at(-1))))
  ok(st.discordBackups[G]?.length === 1 && st.discordBackups[G][0].channels.some((c) => c.name === 'general'), 'backup taken before the wipe')
  ok(!s.channels.some((c) => c.name === 'general'), 'old channels gone')
  ok(s.roles.some((r) => r.id === 'botrole') && s.roles.some((r) => r.id === 'r-top') && !s.roles.some((r) => r.id === 'r-old'), 'managed and higher roles kept, lower ones removed')
  // An expired or reused confirmation does nothing.
  await cmds.handle(press(confirmId(s.edits.at(-2) || {}) || 'ok:nope'))
  ok(/פג/.test(textOf(lastCb(s).data)), 'a used confirmation cannot run twice')
}

// ---------- 5. Helper designs a server from a description ----------
{
  const plan = JSON.stringify({ name: 'קבוצת כדורגל', roles: [{ key: 'mod', name: 'מאמנים', preset: 'mod' }, { key: 'player', name: 'שחקנים', preset: 'admin' }], categories: [{ name: 'כללי', channels: [{ name: 'Chat Room @everyone', type: 'text' }, { name: 'אימון', type: 'voice', limit: 500 }, { name: 'x', type: 'weird' }] }, { name: 'ריק', channels: [] }], welcome: 'chat-room-everyone' })
  const { s, cmds } = setup({ design: async (d) => `הנה התוכנית:\n${plan}\nבהצלחה` })
  await cmds.handle(slash('server', 'design', { description: 'שרת לקבוצת כדורגל' }))
  const preview = s.edits.at(-1)
  ok(/קבוצת כדורגל/.test(textOf(preview)) && confirmId(preview), 'design shows a plan to approve')
  const bp = parseDesign(plan)
  eq(bp.categories.length, 1, 'empty categories dropped')
  ok(!/@everyone/.test(bp.categories[0].channels[0].name), 'no @everyone in names')
  eq(bp.categories[0].channels[1].limit, 99, 'limits clamped')
  eq(bp.categories[0].channels[2].type, 'text', 'unknown type becomes text')
  assert.throws(() => parseDesign('אין לי מושג')); passed++
  const bad = setup({ design: async () => 'לא JSON' })
  await bad.cmds.handle(slash('server', 'design', { description: 'x' }))
  ok(/לא הצלחתי לתכנן/.test(textOf(bad.s.edits.at(-1))), 'a bad plan is reported, nothing built')
  eq(channelName('Hello World #1'), 'hello-world-1')
}

// ---------- 6. destructive steps wait for the owner ----------
{
  const { s, cmds } = setup()
  const resolved = { channels: { 'c-gen': { id: 'c-gen', name: 'general', type: 0 } } }
  await cmds.handle(slash('channel', 'delete', { channel: 'c-gen' }, { resolved }))
  ok(/למחוק את \*\*general/.test(textOf(lastCb(s).data)) && s.channels.some((c) => c.id === 'c-gen'), 'delete asks first')
  await cmds.handle(press(confirmId(lastCb(s).data)))
  ok(!s.channels.some((c) => c.id === 'c-gen'), 'deleted after the red button')
  ok(s.messages.some((m) => m.channel === 'c-logs' && /נמחק/.test(m.body.embeds[0].description)), 'logged in the logs channel')

  for (const [sub, values, route, method] of [
    ['kick', { member: '77', reason: 'ספאם' }, `/guilds/${G}/members/77`, 'DELETE'],
    ['ban', { member: '77', delete_messages: true }, `/guilds/${G}/bans/77`, 'PUT'],
    ['timeout', { member: '77', minutes: 10 }, `/guilds/${G}/members/77`, 'PATCH'],
  ]) {
    const n = s.calls.length
    await cmds.handle(slash('mod', sub, values, { resolved: { users: { 77: { id: '77', username: 'troll' } } } }))
    ok(!s.calls.slice(n).some((c) => c.route === route), `${sub} waits for confirmation`)
    await cmds.handle(press(confirmId(lastCb(s).data)))
    const done = s.calls.slice(n).find((c) => c.route === route && c.method === method)
    ok(done, `${sub} done after confirmation`)
    if (sub === 'ban') eq(done.body.delete_message_seconds, 86400)
    if (sub === 'timeout') ok(Date.parse(done.body.communication_disabled_until) > Date.now() + 9 * 60000)
  }
  await cmds.handle(slash('mod', 'kick', { member: OWNER }))
  ok(/זה אתה/.test(textOf(lastCb(s).data)), 'never kicks the owner')
  await cmds.handle(slash('role', 'give', { member: '77', role: 'r-boss' }, { resolved: { roles: { 'r-boss': { id: 'r-boss', name: 'בוס', permissions: String(P.ADMIN) } } } }))
  ok(/הרשאות ניהול/.test(textOf(lastCb(s).data)), 'handing out an admin role is flagged')
  await cmds.handle(press(confirmId(lastCb(s).data)))
  ok(s.calls.some((c) => c.method === 'PUT' && c.route === `/guilds/${G}/members/77/roles/r-boss`), 'role given after confirmation')
  await cmds.handle(slash('role', 'create', { name: 'סופר', preset: 'admin' }))
  ok(/לעשות הכל/.test(textOf(lastCb(s).data)) && !s.roles.some((r) => r.name === 'סופר'), 'an admin role asks first')
  await cmds.handle(slash('role', 'create', { name: 'כחולים', color: '#3366ff' }))
  ok(s.roles.some((r) => r.name === 'כחולים' && r.color === 0x3366ff && BigInt(r.permissions) === BigInt(s.roles.find((x) => x.name === 'כחולים').permissions)), 'a plain role is made at once')
  // Purge: only recent messages, only the chosen member.
  s.history['c-gen'] = [
    { id: 'm1', author: { id: '77' }, timestamp: new Date().toISOString() },
    { id: 'm2', author: { id: '88' }, timestamp: new Date().toISOString() },
    { id: 'm3', author: { id: '77' }, timestamp: new Date().toISOString() },
    { id: 'm4', author: { id: '77' }, timestamp: new Date(Date.now() - 20 * 86400000).toISOString() },
  ]
  s.channels.push({ id: 'c-gen', name: 'general', type: 0, permission_overwrites: [] })
  await cmds.handle(slash('mod', 'purge', { count: 10, member: '77' }))
  await cmds.handle(press(confirmId(lastCb(s).data)))
  eq(s.calls.find((c) => c.route === '/channels/c-gen/messages/bulk-delete')?.body.messages, ['m1', 'm3'], 'purge: that member, under 14 days')
  // Lock / unlock keeps the rest of the channel's rules.
  await cmds.handle(slash('channel', 'lock', {}))
  const locked = s.channels.find((c) => c.id === 'c-gen').permission_overwrites.find((o) => o.id === G)
  ok(BigInt(locked.deny) & P.SEND, 'locked')
  await cmds.handle(slash('channel', 'unlock', {}))
  ok(!(BigInt(s.channels.find((c) => c.id === 'c-gen').permission_overwrites.find((o) => o.id === G).deny) & P.SEND), 'unlocked')
}

// ---------- 7. self-serve roles and tickets: what members may press ----------
{
  const { s, st, cmds, notes } = setup()
  await cmds.handle(slash('role', 'panel', { channel: 'c-gen', role1: 'r-gamer', role2: 'r-boss', role3: 'r-top' }))
  ok(/לא נכנסו/.test(textOf(s.edits.at(-1))) && /בוס/.test(textOf(s.edits.at(-1))) && /מעל התפקיד/.test(textOf(s.edits.at(-1))), 'admin roles and roles above the bot are refused')
  eq(st.discordSelfRoles[G], ['r-gamer'])
  const panel = s.messages.at(-1)
  eq(buttonsOf(panel.body).map((b) => b.custom_id), ['rp:r-gamer'])
  await cmds.handle(press('rp:r-gamer', { uid: '55' }))
  ok(s.calls.some((c) => c.method === 'PUT' && c.route === `/guilds/${G}/members/55/roles/r-gamer`) && lastCb(s).data.flags === 64, 'a member takes the role')
  await cmds.handle(press('rp:r-gamer', { uid: '55', roles: ['r-gamer'] }))
  ok(s.calls.some((c) => c.method === 'DELETE' && c.route === `/guilds/${G}/members/55/roles/r-gamer`), 'and drops it')
  await cmds.handle(press('rp:r-boss', { uid: '55' }))
  ok(!s.calls.some((c) => c.route.endsWith('/roles/r-boss')), 'a forged button for another role does nothing')
  s.roles.find((r) => r.id === 'r-gamer').permissions = String(P.ADMIN)
  const n = s.calls.length
  await cmds.handle(press('rp:r-gamer', { uid: '56' }))
  ok(!s.calls.slice(n).some((c) => c.method === 'PUT'), 'a role that became dangerous is no longer handed out')
  ok(isDangerous(String(P.BAN)) && !isDangerous(String(P.VIEW | P.SEND)))

  await cmds.handle(slash('ticket', 'setup', { channel: 'c-gen', staff: 'r-old' }))
  await cmds.handle(press('tk:open', { uid: '55' }))
  const ticket = s.channels.find((c) => c.name.includes('u55'))
  ok(ticket, 'ticket channel opened')
  ok(BigInt(ticket.permission_overwrites.find((o) => o.id === G).deny) & P.VIEW, 'hidden from everyone')
  ok(ticket.permission_overwrites.some((o) => o.id === '55') && ticket.permission_overwrites.some((o) => o.id === 'r-old'), 'open to the member and staff')
  ok(notes.some((t) => /טיקט/.test(t)), 'the owner hears about it in DM')
  await cmds.handle(press('tk:open', { uid: '55' }))
  ok(/כבר יש לך טיקט/.test(textOf(lastCb(s).data)), 'one open ticket per member')
  await cmds.handle(press('tk:closeok', { uid: '99', channel: ticket.id }))
  ok(s.channels.includes(ticket), 'a stranger cannot close it')
  await cmds.handle(press('tk:close', { uid: '55', channel: ticket.id }))
  ok(buttonsOf(lastCb(s).data).some((b) => b.custom_id === 'tk:closeok'), 'closing asks first')
  await cmds.handle(press('tk:closeok', { uid: '55', channel: ticket.id }))
  ok(!s.channels.includes(ticket) && !st.discordTickets[G].open['55'], 'closed and deleted')
}

// ---------- 8. health check, backup and restore ----------
{
  const { s, st, cmds } = setup({ everyonePerms: String(P.VIEW | P.SEND | P.ADMIN | P.MENTION_EVERYONE) })
  await cmds.handle(slash('server', 'health'))
  const report = s.edits.at(-1)
  ok(/@everyone/.test(textOf(report)) && /חוקים/.test(textOf(report)), 'dangerous @everyone and missing rules found')
  const fixAll = buttonsOf(report).find((b) => b.custom_id.startsWith('fixall:'))
  await cmds.handle(press(fixAll.custom_id))
  const everyone = BigInt(s.roles.find((r) => r.id === G).permissions)
  ok(!(everyone & P.ADMIN) && !(everyone & P.MENTION_EVERYONE) && everyone & P.SEND, 'fixed: dangerous bits removed, normal ones kept')
  ok(s.channels.some((c) => c.name === '📜・חוקים') && s.guild.verification_level === 1, 'rules channel and verification fixed')

  await cmds.handle(slash('server', 'backup'))
  eq(st.discordBackups[G].length, 1)
  const gone = s.channels.find((c) => c.name === 'general')
  s.channels.splice(s.channels.indexOf(gone), 1)
  const deletes = s.find((c) => c.method === 'DELETE').length
  await cmds.handle(slash('server', 'restore'))
  await cmds.handle(press(buttonsOf(lastCb(s).data)[0].custom_id))
  ok(s.channels.some((c) => c.name === 'general'), 'restore brings back what is missing')
  eq(s.find((c) => c.method === 'DELETE').length, deletes, 'restore deletes nothing')
  await cmds.handle(slash('server', 'info'))
  ok(/12/.test(textOf(s.edits.at(-1))), 'info shows member count')
  await cmds.handle(slash('server', 'announce', { channel: 'c-logs', text: 'מחר טורניר', title: 'טורניר' }))
  ok(s.messages.some((m) => m.channel === 'c-logs' && m.body.embeds[0].description === 'מחר טורניר' && m.body.allowed_mentions.parse.length === 0), 'announcement posted without pings')
}

// ---------- 9. voice calls ----------
{
  const wav = toWav16kMono(Buffer.alloc(48000 * 4)) // one second
  eq(wav.toString('ascii', 0, 4), 'RIFF')
  eq(wav.readUInt32LE(24), 16000, '16 kHz')
  eq(wav.readUInt16LE(22), 1, 'mono')
  eq(wav.length, 44 + 16000 * 2)

  // What speech-to-text gets from a Discord call: 16 kHz mono, filtered, silence cut, a quiet mic brought up.
  const tone = (hz, seconds, amp, lead = 0, tail = 0) => {
    const n = Math.round(48000 * (lead + seconds + tail))
    const b = Buffer.alloc(n * 4)
    for (let i = 0; i < n; i++) {
      const t = i / 48000
      const on = t >= lead && t < lead + seconds
      const x = on ? Math.round(amp * 32767 * Math.sin(2 * Math.PI * hz * t)) : 0
      b.writeInt16LE(x, i * 4)
      b.writeInt16LE(x, i * 4 + 2)
    }
    return b
  }
  const level = (w) => {
    let e = 0
    const n = (w.length - 44) / 2
    for (let i = 0; i < n; i++) e += (w.readInt16LE(44 + i * 2) / 32768) ** 2
    return Math.sqrt(e / Math.max(1, n))
  }
  const clean = speechWav(tone(300, 1, 0.5))
  eq([clean.toString('ascii', 0, 4), clean.readUInt32LE(24), clean.readUInt16LE(22), clean.readUInt32LE(40)], ['RIFF', 16000, 1, clean.length - 44], 'clean audio is a 16 kHz mono WAV')
  // A 12 kHz hiss cannot exist at 16 kHz: averaging let it fold back into the speech band, the filter removes it.
  const mix = (a, b) => {
    const out = Buffer.alloc(a.length)
    for (let i = 0; i < a.length; i += 2) out.writeInt16LE(a.readInt16LE(i) + b.readInt16LE(i), i)
    return out
  }
  const hissOld = level(toWav16kMono(tone(12000, 1, 0.4)))
  const voice = level(speechWav(tone(300, 1, 0.4)))
  const voiceAndHiss = level(speechWav(mix(tone(300, 1, 0.4), tone(12000, 1, 0.4))))
  ok(hissOld > 0.08, 'the old conversion lets high hiss through')
  ok(Math.abs(voiceAndHiss - voice) / voice < 0.03, `the filter removes it (${voiceAndHiss.toFixed(3)} vs ${voice.toFixed(3)})`)
  ok(level(speechWav(tone(300, 1, 0.5))) > 0.5, 'speech-band sound is kept')
  // Two seconds of silence before and after are cut, keeping a quarter second on each side.
  const trimmed = speechWav(tone(300, 1, 0.3, 2, 2))
  const secs = (trimmed.length - 44) / 32000
  ok(secs > 1.3 && secs < 1.7, `silence around the words is cut (${secs.toFixed(2)}s)`)
  // A quiet mic is brought up to a normal level; never more than 8 times.
  ok(level(speechWav(tone(300, 1, 0.05))) > 0.25, 'quiet speech is raised')
  ok(level(speechWav(tone(300, 1, 0.01))) < 0.07, 'gain is capped at 8x')
  ok(level(speechWav(Buffer.alloc(48000 * 4))) === 0, 'silence stays silence')
  ok(speechWav(Buffer.alloc(0)).length === 44, 'empty audio is fine')
  eq(endSilenceMs(), 1200, 'a 1.2 second pause ends a sentence by default')
  process.env.DISCORD_END_SILENCE_MS = '2000'
  eq(endSilenceMs(), 2000, 'the pause can be made longer')
  process.env.DISCORD_END_SILENCE_MS = '50'
  eq(endSilenceMs(), 1200, 'a pause outside 0.5 to 4 seconds is ignored')
  delete process.env.DISCORD_END_SILENCE_MS

  const log = { joins: [], subs: [], plays: [], destroyed: 0, sent: [] }
  const lib = {
    VoiceConnectionStatus: { Ready: 'ready', Destroyed: 'destroyed', Disconnected: 'disconnected', Signalling: 'signalling', Connecting: 'connecting' },
    AudioPlayerStatus: { Playing: 'playing', Idle: 'idle' },
    NoSubscriberBehavior: { Pause: 'pause' },
    EndBehaviorType: { AfterSilence: 1 },
    joinVoiceChannel(o) {
      log.joins.push(o)
      const methods = { onVoiceServerUpdate: (d) => (log.server = d), onVoiceStateUpdate: (d) => (log.state = d), destroy() {} }
      const adapter = o.adapterCreator(methods)
      adapter.sendPayload({ op: 4, d: { guild_id: o.guildId, channel_id: o.channelId } })
      const conn = Object.assign(new EventEmitter(), {
        destroy() {
          log.destroyed++
          this.emit('stateChange', {}, { status: 'destroyed' })
        },
        subscribe() {},
        receiver: {
          speaking: new EventEmitter(),
          subscribe(uid) {
            log.subs.push(uid)
            log.stream = new PassThrough()
            return log.stream
          },
        },
      })
      log.conn = conn
      return conn
    },
    entersState: async (x) => x,
    createAudioPlayer: () => (log.player = { state: { status: 'idle' }, play: (r) => log.plays.push(r), stop: () => (log.stops = (log.stops || 0) + 1) }),
    createAudioResource: (stream) => ({ stream }),
    prism: { opus: { Decoder: class extends PassThrough {} } },
  }
  const heard = []
  const spoken = []
  let sttSays = 'מה השעה'
  // 20 ms frames of 48 kHz stereo PCM, as Discord's decoder hands them over: a tone at the given loudness.
  const frames = (count, amp) => Array.from({ length: count }, () => {
    const f = Buffer.alloc(3840)
    for (let i = 0; i < 960; i++) {
      const x = Math.round(amp * 32767 * Math.sin((2 * Math.PI * 220 * i) / 48000))
      f.writeInt16LE(x, i * 4)
      f.writeInt16LE(x, i * 4 + 2)
    }
    return f
  })
  const talk = async (list) => {
    for (const f of list) log.stream.write(f)
    log.stream.end()
    await wait(20)
  }
  const st = {}
  const s = fakeServer()
  const v = createVoice({ sendGateway: (p) => (log.sent.push(p), true), botId: () => 'bot', ownerId: () => OWNER, ask: async (t) => (heard.push(t), 'תשובה קולית'), speakMp3: async (t) => (spoken.push(t), Buffer.from('mp3')), transcribe: async (w) => (w.readUInt32LE(24) === 16000 ? sttSays : ''), rest: s.api.rest, state: st, load: async () => lib, checkEvery: 20 })
  v.onGuildCreate({ id: G, name: 'שרת', channels: [{ id: 'vc1', name: 'לאונג׳', type: 2 }], voice_states: [{ user_id: OWNER, channel_id: 'vc1' }] })
  const where = await v.call({})
  eq([where.guildId, where.channelId, where.created], [G, 'vc1', false], 'joins the owner where he is')
  eq(log.sent[0], { op: 4, d: { guild_id: G, channel_id: 'vc1' } }, 'voice join goes out on the main gateway')
  v.onVoiceServerUpdate({ guild_id: G, endpoint: 'x', token: 'y' })
  eq(log.server?.endpoint, 'x', 'voice server info reaches the voice library')
  await wait(5)
  ok(spoken.some((t) => /אני כאן/.test(t)), 'says hello')
  ok(v.connected())
  // Someone else talks: not heard at all.
  log.conn.receiver.speaking.emit('start', '99')
  eq(log.subs, [], 'other people in the room are never recorded')
  // The owner talks for a second: transcribed, answered, spoken.
  log.conn.receiver.speaking.emit('start', OWNER)
  eq(log.subs, [OWNER])
  await talk(frames(50, 0.2)) // one second of clear speech
  for (let i = 0; i < 50 && !spoken.includes('תשובה קולית'); i++) await wait(5)
  eq(heard, ['מה השעה'], 'speech becomes a turn')
  ok(spoken.includes('תשובה קולית') && log.plays.length >= 2, 'the answer is said aloud')
  // A cough is ignored.
  log.conn.receiver.speaking.emit('start', OWNER)
  await talk(frames(5, 0.2))
  eq(heard.length, 1, 'very short sounds are ignored')
  // A key press or breathing: long enough, but quiet. Not sent for transcription, and Helper is not interrupted.
  log.player.state.status = 'playing'
  const stops = log.stops || 0
  log.conn.receiver.speaking.emit('start', OWNER)
  await talk(frames(60, 0.001))
  eq(heard.length, 1, 'quiet sound is not a turn')
  eq(log.stops || 0, stops, 'quiet sound does not cut Helper off')
  // A short loud noise (a clap) does not cut Helper off either; real speech over Helper does.
  log.conn.receiver.speaking.emit('start', OWNER)
  await talk(frames(BARGE_IN_FRAMES - 5, 0.3))
  eq(log.stops || 0, stops, 'a short sound does not interrupt')
  log.conn.receiver.speaking.emit('start', OWNER)
  await talk(frames(BARGE_IN_FRAMES + 10, 0.2))
  eq(log.stops, stops + 1, 'talking over Helper for half a second stops it')
  log.player.state.status = 'idle'
  await wait(30)
  // What speech-to-text writes for a sound is not a turn.
  const turns = heard.length
  sttSays = '[צליל של לחיצה על מקש במקלדת]'
  log.conn.receiver.speaking.emit('start', OWNER)
  await talk(frames(50, 0.2))
  await wait(20)
  eq(heard.length, turns, 'a "[sound]" transcript is ignored')
  sttSays = 'מה השעה'
  // A packet the receiver could not read broke the stream mid-sentence. What was heard is still used, and the next
  // sentence is heard too (before, the call stopped listening until it was started again).
  const before = heard.length
  log.conn.receiver.speaking.emit('start', OWNER)
  for (const f of frames(50, 0.2)) log.stream.write(f)
  await wait(5)
  log.stream.destroy(new Error('Failed to decrypt packet'))
  for (let i = 0; i < 50 && heard.length === before; i++) await wait(5)
  eq(heard.length, before + 1, 'speech before a broken packet is still answered')
  const subs = log.subs.length
  log.conn.receiver.speaking.emit('start', OWNER)
  eq(log.subs.length, subs + 1, 'and the call keeps listening after it')
  await talk(frames(50, 0.2))
  for (let i = 0; i < 50 && heard.length === before + 1; i++) await wait(5)
  eq(heard.length, before + 2, 'the next sentence is heard')
  await wait(20)
  ok(!isRealSpeech('(רעש)') && !isRealSpeech('♪ ♪') && !isRealSpeech('...') && isRealSpeech('תדליק אור'), 'real speech vs sound labels')
  // A friend joins the room: only a sentence that calls Helper is answered ("היי הלפר", "היי בוט"), then a short
  // window for a follow-up, and alone again every sentence is for Helper (DISCORD_WAKE, src/voice-wake.js).
  {
    const { config } = await import('./config.js')
    const say = async (words) => {
      sttSays = words
      const n = heard.length
      log.conn.receiver.speaking.emit('start', OWNER)
      await talk(frames(50, 0.2))
      for (let i = 0; i < 30 && heard.length === n; i++) await wait(5)
      await wait(10)
    }
    config.discordWakeWindow = 0
    v.onVoiceStateUpdate({ guild_id: G, user_id: '99', channel_id: 'vc1' })
    const n0 = heard.length
    await say('מה אתה עושה מחר')
    eq(heard.length, n0, 'with a friend in the room, talk not addressed to Helper is not answered')
    await say('היי הלפר מה השעה')
    eq(heard.at(-1), 'מה השעה', 'called by name: answered, without the name')
    const spokenBefore = spoken.length
    sttSays = 'היי בוט'
    log.conn.receiver.speaking.emit('start', OWNER)
    await talk(frames(50, 0.2))
    for (let i = 0; i < 30 && spoken.length === spokenBefore; i++) await wait(5)
    ok(spoken.slice(spokenBefore).some((t) => /אני מקשיב/.test(t)) && heard.at(-1) === 'מה השעה', 'only the name: says it is listening, asks nothing')
    config.discordWakeWindow = 20
    await say('היי בוט תדליק אור')
    eq(heard.at(-1), 'תדליק אור', '"היי בוט" works too')
    await say('ומחר בבוקר')
    eq(heard.at(-1), 'ומחר בבוקר', 'a follow-up right after the answer needs no name')
    config.discordWake = false
    await say('מה אתה עושה מחר')
    eq(heard.at(-1), 'מה אתה עושה מחר', 'DISCORD_WAKE=off: every sentence is for Helper')
    config.discordWake = true
    config.discordWakeWindow = 0
    v.onVoiceStateUpdate({ guild_id: G, user_id: '99', channel_id: null })
    await say('מה מזג האוויר')
    eq(heard.at(-1), 'מה מזג האוויר', 'alone again: every sentence is for Helper')
    config.discordWakeWindow = 20
    sttSays = 'מה השעה'
  }
  // The owner moves rooms: the call follows.
  v.onVoiceStateUpdate({ guild_id: G, user_id: OWNER, channel_id: 'vc2' })
  await wait(5)
  eq(log.joins.at(-1).channelId, 'vc2', 'follows the owner')
  // He leaves: the bot hangs up by itself.
  v.onVoiceStateUpdate({ guild_id: G, user_id: OWNER, channel_id: null })
  for (let i = 0; i < 40 && v.connected(); i++) await wait(10)
  ok(!v.connected(), 'hangs up when the owner is gone')
  // Not in any room: a private call room for the two of them.
  const where2 = await v.call({})
  ok(where2.created, 'call room created')
  const room = s.channels.find((c) => c.id === where2.channelId)
  ok(BigInt(room.permission_overwrites.find((o) => o.id === G).deny) & P.VIEW, 'the call room is private')
  ok(room.permission_overwrites.some((o) => o.id === OWNER), 'the owner can enter')
  ok(v.hangup() && !v.connected(), 'hangup')
  const where3 = await v.call({})
  ok(!where3.created && where3.channelId === where2.channelId, 'the call room is reused')
  v.hangup()
  // Without the audio library, a call says why instead of crashing.
  const nolib = createVoice({ sendGateway: () => true, botId: () => 'bot', ownerId: () => OWNER, ask: async () => '', speakMp3: async () => null, transcribe: async () => '', rest: s.api.rest, load: async () => { throw new Error('missing') } })
  await assert.rejects(nolib.call({}), /ספריית הקול/); passed++

  // /call from the menu, through the commands.
  const c = setup({ voice: { call: async () => ({ guildId: G, channelId: 'vc1', created: false, listening: true }), connected: () => true, hangup: () => true, status: () => ({ available: true }), guilds: () => [] } })
  await c.cmds.handle(press('menu:call'))
  ok(buttonsOf(c.s.edits.at(-1)).some((b) => b.url === `https://discord.com/channels/${G}/vc1`), 'join link button')
}

// ---------- 10. through the gateway: registration, old commands, interactions ----------
{
  const calls = []
  const sockets = []
  let failWebhook = true
  const fetchImpl = async (url, opts) => {
    const route = url.replace('https://discord.com/api/v10', '')
    calls.push({ method: opts.method, route, headers: opts.headers, body: opts.body ? JSON.parse(opts.body) : null })
    if (route === '/gateway/bot') return { status: 200, ok: true, json: async () => ({ url: 'wss://gw.test' }) }
    if (route === `/applications/app/guilds/${G}/commands` && opts.method === 'GET') return { status: 200, ok: true, json: async () => [{ name: 'setup' }] }
    if (route.startsWith('/webhooks/') && failWebhook) return { status: 401, ok: false, json: async () => ({ message: 'Invalid Webhook Token' }) }
    return { status: 200, ok: true, json: async () => ({ id: 'x' }) }
  }
  class Sock extends EventEmitter {
    constructor(url) {
      super()
      this.url = url
      this.readyState = 1
      this.sent = []
      sockets.push(this)
    }
    send(raw) {
      this.sent.push(JSON.parse(raw))
    }
    close(code = 1000) {
      this.readyState = 3
      setImmediate(() => this.emit('close', code))
    }
    packet(p) {
      this.emit('message', Buffer.from(JSON.stringify(p)))
    }
  }
  state.discordCommandsHash = ''
  state.discordGuildCmdsChecked = {}
  const asked = []
  const bot = createDiscord({ token: 'tok', ownerId: () => OWNER, ask: async (t) => (asked.push(t), 'ok'), fetchImpl, WebSocketImpl: Sock, log: () => {}, retryBase: 5 })
  for (let i = 0; i < 100 && !sockets.length; i++) await wait(5)
  const ws = sockets[0]
  ws.packet({ op: 10, d: { heartbeat_interval: 100000 } })
  ws.packet({ op: 0, s: 1, t: 'READY', d: { session_id: 's', resume_gateway_url: 'wss://r.test', user: { id: 'bot', username: 'Helper' }, application: { id: 'app' } } })
  for (let i = 0; i < 100 && !calls.some((c) => c.route === '/applications/app/commands'); i++) await wait(5)
  const put = calls.find((c) => c.route === '/applications/app/commands')
  eq(put.method, 'PUT', 'commands registered with one overwrite (removes the old /setup)')
  eq(put.body.length, COMMANDS.length)
  ws.packet({ op: 0, s: 2, t: 'GUILD_CREATE', d: { id: G, name: 'שרת', channels: [], voice_states: [] } })
  for (let i = 0; i < 100 && !calls.some((c) => c.method === 'PUT' && c.route === `/applications/app/guilds/${G}/commands`); i++) await wait(5)
  eq(calls.find((c) => c.method === 'PUT' && c.route === `/applications/app/guilds/${G}/commands`).body, [], 'old server commands cleared')
  eq(bot.status().guilds, 1)
  // A second login with the same commands sends nothing new.
  const before = calls.filter((c) => c.route === '/applications/app/commands').length
  ws.packet({ op: 0, s: 3, t: 'READY', d: { session_id: 's2', resume_gateway_url: 'wss://r.test', user: { id: 'bot', username: 'Helper' }, application: { id: 'app' } } })
  await wait(20)
  eq(calls.filter((c) => c.route === '/applications/app/commands').length, before, 'unchanged commands are not re-sent')
  // An interaction arrives on the gateway and is answered on its own token, without the bot token.
  ws.packet({ op: 0, s: 4, t: 'INTERACTION_CREATE', d: slash('ask', '', { question: 'שלום' }) })
  for (let i = 0; i < 100 && !asked.length; i++) await wait(5)
  eq(asked, ['שלום'])
  const cb = calls.find((c) => c.route.startsWith('/interactions/'))
  ok(cb && !cb.headers.Authorization, 'interaction answers carry no bot token')
  await wait(20)
  // An expired interaction token (401 on a webhook) is not mistaken for a bad bot token.
  ok(bot.status().connected && !bot.status().error, 'a webhook 401 does not stop the bot')
  // Audit-log reason header on server changes.
  ws.packet({ op: 0, s: 5, t: 'INTERACTION_CREATE', d: slash('channel', 'rename', { channel: 'c1', name: 'חדש' }, { resolved: { channels: { c1: { type: 0 } } } }) })
  for (let i = 0; i < 100 && !calls.some((c) => c.route === '/channels/c1'); i++) await wait(5)
  ok(decodeURIComponent(calls.find((c) => c.route === '/channels/c1').headers['X-Audit-Log-Reason']).includes('Helper'), 'audit-log reason sent')
  ok(bot.status().invite.includes('client_id=app'), 'invite link in status')
  bot.stop()
}

// ---------- 11. discord_server: Helper's own tool, from a call, a DM or WhatsApp ----------
{
  const { createDiscordTools } = await import('./discord-tools.js')
  const { DOMAINS } = await import('./domains.js')
  const s = fakeServer()
  const bot = { status: () => ({ connected: true }), rest: s.api.rest, botId: () => 'bot', guilds: () => [{ id: G, name: 'שרת בדיקה' }] }
  const [tool] = createDiscordTools({ bot: () => bot, design: async () => JSON.stringify({ categories: [{ name: 'כללי', channels: [{ name: 'צ׳אט' }] }] }) })
  ok(tool.enabled(), 'available while the bot is connected')
  ok(/use_computer/.test(tool.description), 'tells the model not to click around for Discord')
  ok(DOMAINS.find((d) => d.id === 'discord').words.test('תסדר לי את הדיסקורד'), 'a Discord request gets this tool')
  const asked = []
  const no = { confirm: async (t) => (asked.push(t), false) }
  const yes = { confirm: async (t) => (asked.push(t), true) }
  ok(/general/.test(await tool.run({ action: 'overview' }, no)), 'overview lists channels')
  const r1 = await tool.run({ action: 'build', template: 'friends', wipe: true }, no)
  ok(/לא אישר/.test(r1) && /יימחקו 2 ערוצים/.test(asked.at(-1)), 'a wipe asks first, with counts')
  ok(!s.calls.some((c) => c.method !== 'GET'), 'declined: nothing touched')
  const r2 = await tool.run({ action: 'build', template: 'friends', wipe: true }, yes)
  ok(/נמחקו/.test(r2) && !s.channels.some((c) => c.name === 'general') && s.channels.some((c) => c.name === '💬・כללי'), 'approved: wiped and rebuilt')
  const before = s.calls.filter((c) => c.method === 'DELETE').length
  await tool.run({ action: 'delete_channel', channel: 'כללי' }, no)
  eq(s.calls.filter((c) => c.method === 'DELETE').length, before, 'deleting a channel needs approval')
  await tool.run({ action: 'create_channel', name: 'Movie Night', type: 'voice' }, no)
  ok(s.channels.some((c) => c.name === 'Movie Night' && c.type === 2), 'creating a channel just happens')
  await tool.run({ action: 'build', description: 'שרת קטן' }, no)
  ok(s.channels.some((c) => c.name === 'צ׳אט'), 'build from a description, without wipe, no approval needed')
  await tool.run({ action: 'announce', channel: 'כללי', text: 'שלום לכולם' }, no)
  ok(s.messages.at(-1).body.allowed_mentions.parse.length === 0, 'announcements ping nobody')
  const off = createDiscordTools({ bot: () => null })[0]
  ok(!off.enabled(), 'hidden when the bot is off')
}

console.log(`discord server selftest: ${passed} passed`)
process.exit(0)
