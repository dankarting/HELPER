// Small builders for Discord messages: embeds, buttons, rows, modals. Plain objects in Discord's own JSON shape,
// so the rest of the bot reads like the API docs and the self-test can compare them directly.

export const EPHEMERAL = 64
export const COLOR = { brand: 0x5865f2, ok: 0x57f287, warn: 0xfee75c, danger: 0xed4245, info: 0x3ba7f0, dark: 0x2b2d31 }
export const STYLE = { primary: 1, secondary: 2, success: 3, danger: 4, link: 5 }

const clip = (s, n) => {
  s = String(s ?? '')
  return s.length > n ? s.slice(0, n - 1) + '…' : s
}

export function embed({ title, description, fields, color = COLOR.brand, footer, url } = {}) {
  const e = { color }
  if (title) e.title = clip(title, 256)
  if (description) e.description = clip(description, 4000)
  if (url) e.url = url
  if (fields?.length) e.fields = fields.slice(0, 25).map((f) => ({ name: clip(f.name || '​', 256), value: clip(f.value || '​', 1024), inline: Boolean(f.inline) }))
  if (footer) e.footer = { text: clip(footer, 2048) }
  return e
}

export function button(id, label, style = STYLE.secondary, emoji) {
  const b = { type: 2, style, label: clip(label, 80) }
  if (style === STYLE.link) b.url = id
  else b.custom_id = clip(id, 100)
  if (emoji) b.emoji = { name: emoji }
  return b
}

// Discord takes at most 5 buttons per row and 5 rows per message.
export function rows(buttons) {
  const out = []
  for (let i = 0; i < buttons.length && out.length < 5; i += 5) out.push({ type: 1, components: buttons.slice(i, i + 5) })
  return out
}

export function modal(id, title, inputs) {
  return {
    custom_id: id,
    title: clip(title, 45),
    components: inputs.slice(0, 5).map((i) => ({
      type: 1,
      components: [{ type: 4, custom_id: i.id, label: clip(i.label, 45), style: i.long ? 2 : 1, required: i.required !== false, placeholder: i.placeholder ? clip(i.placeholder, 100) : undefined, max_length: i.max || 1000, value: i.value }],
    })),
  }
}

// Values typed into a modal, by input id.
export function modalValues(data) {
  const out = {}
  for (const row of data?.components || []) for (const c of row.components || (row.component ? [row.component] : [])) out[c.custom_id] = c.value
  return out
}

// Options of a slash command, flattened: { group, sub, values: { name: value } }.
export function commandOptions(data) {
  let opts = data?.options || []
  let group = ''
  let sub = ''
  if (opts[0]?.type === 2) {
    group = opts[0].name
    opts = opts[0].options || []
  }
  if (opts[0]?.type === 1) {
    sub = opts[0].name
    opts = opts[0].options || []
  }
  const values = {}
  for (const o of opts) values[o.name] = o.value
  return { group, sub, values }
}

// Discord allows 2000 characters a message (WhatsApp uses it with 3500). Cut between paragraphs, then on a line
// break, then a space, never inside a word if avoidable.
export function splitMessage(text, max = 1900) {
  const out = []
  let rest = String(text || '').trim()
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n\n', max)
    if (cut < max / 2) cut = rest.lastIndexOf('\n', max)
    if (cut < max / 2) cut = rest.lastIndexOf(' ', max)
    if (cut < max / 2) cut = max
    let piece = rest.slice(0, cut).trim()
    rest = rest.slice(cut).trim()
    // A cut inside a code block closes it in this piece and opens it again in the next, so both still show as code.
    if ((piece.match(/```/g) || []).length % 2) {
      piece += '\n```'
      rest = '```\n' + rest
    }
    out.push(piece)
  }
  if (rest) out.push(rest)
  return out
}
