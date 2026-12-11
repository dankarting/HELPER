// discord_server: Helper's own handle on the Discord servers its bot is in, so "תסדר לי את הדיסקורד" in a call,
// in a DM or on WhatsApp is done with the bot's server tools, not by clicking around the home PC.
// Deleting anything (a wipe, a channel, a role) and making a role with management rights goes through ctx.confirm,
// the same approval as every other outward step. Building only adds; a wipe always takes a backup first.
import { discordBot } from './discord.js'
import { BLUEPRINTS, normalizeBlueprint, blueprintSummary, buildServer, snapshot, restore, healthCheck, readGuild, parseDesign, PRESET, PRESET_NAMES, TYPE, channelName } from './discord-guild.js'
import { state, save } from './store.js'
import { str, obj } from './tool-helpers.js'

const ACTIONS = ['servers', 'overview', 'health', 'fix', 'build', 'backup', 'restore', 'create_channel', 'rename_channel', 'delete_channel', 'create_role', 'delete_role', 'announce']
const REASON = 'Helper: asked by the owner'

function pickGuild(bot, wanted) {
  const list = bot.guilds()
  if (!list.length) throw new Error('הבוט לא נמצא באף שרת. צריך להזמין אותו קודם (/status בדיסקורד נותן קישור).')
  if (!wanted) {
    if (list.length === 1) return list[0]
    const last = list.find((g) => g.id === state.discordCallGuild)
    if (last) return last
    throw new Error(`הבוט בכמה שרתים: ${list.map((g) => g.name).join(', ')}. באיזה מהם?`)
  }
  const w = String(wanted).trim().toLowerCase()
  const g = list.find((x) => x.id === w || x.name.toLowerCase() === w) || list.find((x) => x.name.toLowerCase().includes(w))
  if (!g) throw new Error(`לא מצאתי שרת בשם "${wanted}". השרתים: ${list.map((x) => x.name).join(', ')}`)
  return g
}

function findChannel(channels, wanted, types) {
  const w = String(wanted || '').trim().toLowerCase().replace(/^#/, '')
  const pool = types ? channels.filter((c) => types.includes(c.type)) : channels
  return pool.find((c) => c.id === w || c.name.toLowerCase() === w) || pool.find((c) => c.name.toLowerCase().includes(w))
}

function tree(channels) {
  const icon = { 0: '#', 2: '🔊', 5: '📢', 13: '🎤', 15: '🗂️' }
  const cats = channels.filter((c) => c.type === 4).sort((a, b) => (a.position || 0) - (b.position || 0))
  const under = (id) => channels.filter((c) => c.type !== 4 && (c.parent_id || '') === id).sort((a, b) => (a.position || 0) - (b.position || 0)).map((c) => `  ${icon[c.type] || '#'} ${c.name}`)
  const loose = under('')
  return [...(loose.length ? ['(בלי קטגוריה)', ...loose] : []), ...cats.flatMap((c) => [c.name, ...under(c.id)])].join('\n')
}

// design(description) => the model's JSON plan. Swapped in by the self-test.
export function createDiscordTools({ bot: getBot = discordBot, design } = {}) {
  return [
    {
      name: 'discord_server',
      enabled: () => Boolean(getBot()?.status?.().connected),
      description:
        'ניהול שרתי הדיסקורד שהבוט של הלפר נמצא בהם, ישירות דרך הבוט. להשתמש בזה (ולא ב-use_computer) לכל בקשה לסדר, לבנות, לנקות או לשנות שרת דיסקורד. ' +
        'servers = באילו שרתים הבוט. overview = מבנה השרת (קטגוריות, ערוצים, תפקידים). health = בדיקת אבטחה וסדר. fix = מתקן את מה ש-health מצא. ' +
        `build = בונה שרת מתבנית (template: ${Object.keys(BLUEPRINTS).join(', ')}) או לפי תיאור חופשי (description). wipe=true מוחק קודם את כל הערוצים והתפקידים (עם גיבוי ואישור). ` +
        'backup / restore (מחזיר רק מה שחסר). create_channel (name, type: text/voice/forum/announcement/stage/category, category), rename_channel (channel, name), delete_channel (channel), create_role (name, preset: member/mod/admin), delete_role (role), announce (channel, text, title).',
      parameters: obj(
        {
          action: { type: 'string', enum: ACTIONS, description: 'מה לעשות' },
          guild: str('שם השרת או המזהה שלו (לא חובה כשיש רק אחד)'),
          template: { type: 'string', enum: Object.keys(BLUEPRINTS), description: 'תבנית לבנייה' },
          description: str('תיאור חופשי של השרת הרצוי, לבנייה לפי תיאור'),
          wipe: { type: 'boolean', description: 'למחוק קודם את הקיים (דורש אישור)' },
          name: str('שם (ערוץ, תפקיד, או שם חדש לשרת בבנייה)'),
          channel: str('שם הערוץ או המזהה שלו'),
          category: str('שם הקטגוריה לערוץ חדש'),
          type: str('סוג ערוץ'),
          role: str('שם התפקיד'),
          preset: { type: 'string', enum: Object.keys(PRESET_NAMES), description: 'הרשאות תפקיד' },
          text: str('תוכן ההכרזה'),
          title: str('כותרת ההכרזה'),
        },
        ['action']
      ),
      async run(args, ctx = {}) {
        const bot = getBot()
        if (!bot?.status?.().connected) return 'בוט הדיסקורד לא מחובר כרגע.'
        const api = { rest: bot.rest }
        const ask = ctx.confirm || (async () => false)
        if (args.action === 'servers') return bot.guilds().map((g) => `• ${g.name}`).join('\n') || 'הבוט לא נמצא באף שרת.'
        const g = pickGuild(bot, args.guild)
        const { guild, channels, roles } = await readGuild(api, g.id)
        switch (args.action) {
          case 'overview':
            return `שרת ${guild?.name}: ${guild?.approximate_member_count ?? '?'} חברים, ${channels.length} ערוצים.\nתפקידים: ${roles.filter((r) => r.id !== g.id && !r.managed).map((r) => r.name).join(', ') || 'אין'}\n\n${tree(channels)}`
          case 'health':
          case 'fix': {
            const h = await healthCheck(api, { guildId: g.id, botId: bot.botId(), reason: REASON })
            if (args.action === 'health') return `ציון ${h.score}/100.\n${h.findings.map((f) => `• ${f.text}${f.fix ? ' (אפשר לתקן)' : ''}`).join('\n') || 'הכל תקין.'}`
            const out = []
            for (const f of h.findings.filter((x) => x.fix)) out.push(await f.fix().catch((e) => `נכשל: ${e.message}`))
            return out.length ? `תוקן:\n${out.map((x) => `• ${x}`).join('\n')}` : 'אין מה לתקן אוטומטית.'
          }
          case 'build': {
            let bp
            if (args.template) bp = normalizeBlueprint({ ...BLUEPRINTS[args.template], name: args.name || '' })
            else if (args.description && design) bp = parseDesign(await design(args.description))
            else return `צריך template (${Object.keys(BLUEPRINTS).join(', ')}) או description.`
            const sum = blueprintSummary(bp)
            if (args.wipe) {
              const delRoles = roles.filter((r) => r.id !== g.id && !r.managed).length
              if (!(await ask(`לנקות את שרת הדיסקורד "${guild?.name}" ולבנות מחדש?\nיימחקו ${channels.length} ערוצים ו-${delRoles} תפקידים (נשמר גיבוי קודם), וייבנו ${sum.channels} ערוצים ו-${sum.roles} תפקידים.`))) return 'המשתמש לא אישר. לא נמחק ולא נבנה כלום.'
              state.discordBackups ||= {}
              state.discordBackups[g.id] = [...(state.discordBackups[g.id] || []), await snapshot(api, g.id)].slice(-5)
              save()
            }
            const r = await buildServer(api, { guildId: g.id, botId: bot.botId(), blueprint: bp, wipe: Boolean(args.wipe), reason: REASON })
            return `נבנה: ${r.created} פריטים חדשים${args.wipe ? `, נמחקו ${r.deleted}` : ' (לא נמחק כלום)'}.${r.failed.length ? `\nלא הצליחו ${r.failed.length}: ${r.failed.slice(0, 5).join('; ')}` : ''}`
          }
          case 'backup': {
            const snap = await snapshot(api, g.id)
            state.discordBackups ||= {}
            state.discordBackups[g.id] = [...(state.discordBackups[g.id] || []), snap].slice(-5)
            save()
            return `נשמר גיבוי של ${snap.channels.length} ערוצים ו-${snap.roles.length} תפקידים.`
          }
          case 'restore': {
            const snap = state.discordBackups?.[g.id]?.at(-1)
            if (!snap) return 'אין גיבוי לשרת הזה.'
            const r = await restore(api, g.id, snap, { reason: REASON })
            return `הוחזרו ${r.created} פריטים מהגיבוי האחרון (לא נמחק כלום).`
          }
          case 'create_channel': {
            if (!args.name) return 'חסר שם לערוץ.'
            const type = TYPE[args.type] ?? TYPE.text
            const cat = args.category && type !== TYPE.category ? findChannel(channels, args.category, [4]) : null
            const made = await bot.rest('POST', `/guilds/${g.id}/channels`, { name: channelName(args.name, type), type, parent_id: cat?.id }, REASON)
            return `נוצר ${made.name}${cat ? ` בתוך ${cat.name}` : ''}.`
          }
          case 'rename_channel': {
            const ch = findChannel(channels, args.channel)
            if (!ch || !args.name) return 'לא מצאתי את הערוץ, או שחסר שם חדש.'
            await bot.rest('PATCH', `/channels/${ch.id}`, { name: channelName(args.name, ch.type) }, REASON)
            return `${ch.name} שונה ל-${args.name}.`
          }
          case 'delete_channel': {
            const ch = findChannel(channels, args.channel)
            if (!ch) return `לא מצאתי ערוץ בשם "${args.channel}".`
            if (!(await ask(`למחוק את הערוץ "${ch.name}" בשרת הדיסקורד "${guild?.name}"? ההודעות בו יימחקו לתמיד.`))) return 'המשתמש לא אישר. הערוץ נשאר.'
            await bot.rest('DELETE', `/channels/${ch.id}`, undefined, REASON)
            return `הערוץ ${ch.name} נמחק.`
          }
          case 'create_role': {
            if (!args.name) return 'חסר שם לתפקיד.'
            const preset = args.preset || 'member'
            if ((preset === 'admin' || preset === 'mod') && !(await ask(`ליצור בדיסקורד את התפקיד "${args.name}" עם הרשאות ${PRESET_NAMES[preset]}?`))) return 'המשתמש לא אישר.'
            await bot.rest('POST', `/guilds/${g.id}/roles`, { name: args.name, permissions: String(PRESET[preset]) }, REASON)
            return `נוצר התפקיד ${args.name} (${PRESET_NAMES[preset]}).`
          }
          case 'delete_role': {
            const w = String(args.role || '').toLowerCase()
            const role = roles.find((r) => r.id !== g.id && !r.managed && (r.name.toLowerCase() === w || r.id === w)) || roles.find((r) => r.id !== g.id && !r.managed && r.name.toLowerCase().includes(w))
            if (!w || !role) return `לא מצאתי תפקיד בשם "${args.role}".`
            if (!(await ask(`למחוק את התפקיד "${role.name}" בשרת הדיסקורד "${guild?.name}"?`))) return 'המשתמש לא אישר.'
            await bot.rest('DELETE', `/guilds/${g.id}/roles/${role.id}`, undefined, REASON)
            return `התפקיד ${role.name} נמחק.`
          }
          case 'announce': {
            const ch = findChannel(channels, args.channel, [0, 5])
            if (!ch || !args.text) return 'לא מצאתי את הערוץ, או שחסר תוכן.'
            // Only what he asked to post. Never anything from his memory, mail or calendar.
            await bot.rest('POST', `/channels/${ch.id}/messages`, { allowed_mentions: { parse: [] }, embeds: [{ title: args.title || '📢 הודעה', description: String(args.text).slice(0, 3500), color: 0x5865f2 }] })
            return `פורסם ב-${ch.name}.`
          }
        }
        return 'פעולה לא מוכרת.'
      },
    },
  ]
}

