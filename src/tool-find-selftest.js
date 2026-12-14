// node src/tool-find-selftest.js
// The smart tool warehouse: everyday Hebrew requests find the right extra tool first.
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-find-'))
Object.assign(process.env, { HELPER_DATA_DIR: dir, HELPER_OFFLINE: '1' })

const { forms, queryTerms, findTools } = await import('./tool-find.js')
const { searchTools, extendedTools } = await import('./toolkit/registry.js')

let passed = 0
let failed = 0
const ok = (cond, name) => (cond ? passed++ : (failed++, console.log('FAIL ', name)))

// ── reading Hebrew words ──
ok(forms('לשקלים').includes('שקל'), 'לשקלים -> שקל')
ok(forms('השבת').includes('שבת'), 'השבת -> שבת')
ok(forms('אחוזים').includes('אחוז'), 'אחוזים -> אחוז')
ok(forms('מטבעות').includes('מטבע'), 'מטבעות -> מטבע')
ok(forms('שקל').includes('שקל') && !forms('שקל').includes('קל'), 'a short word keeps its first letter')
ok(forms('Dollars').includes('dollar'), 'English plural')
ok(queryTerms('מה יש לי היום').length === 0, 'stop words carry nothing')

// ── what he says, and what comes first ──
const first = (q) => searchTools(q)[0]?.name
const cases = [
  ['תמיר לי דולרים לשקלים', 'lookup_exchange_rate'],
  ['מה ערך תזונתי של בננה', 'food_nutrition_lookup'],
  ['תחשב אחוזים', 'percent_of'],
  ['מתי כניסת שבת', 'il_shabbat_times'],
  ['סיסמה חזקה', null],
  ['תחלק את החשבון במסעדה', 'split_bill'],
  ['כמה מע"מ על 500', 'il_vat'],
  ['מחיר ביטקוין', 'lookup_crypto_price'],
  ['תבדוק אם ת"ז תקינה', 'il_id_check'],
  ['bmi', 'health_bmi'],
  ['זריחה מחר בחיפה', 'lookup_sun_times'],
  ['תרשום לי ברשימת קניות חלב', 'life_shopping_add'],
  ['כמה קלוריות שורף ריצה', 'health_calories_burned'],
]
for (const [q, want] of cases) {
  const names = searchTools(q).map((t) => t.name)
  if (want) ok(names[0] === want, `"${q}" -> ${want} (got ${names.slice(0, 3).join(', ')})`)
  else ok(names.length && names.slice(0, 4).every((n) => /pass|pwned/.test(n)), `"${q}" -> password tools (got ${names.slice(0, 4).join(', ')})`)
}
ok(searchTools('').length === 0 && searchTools('של לי').length === 0, 'an empty request finds nothing')
ok(findTools('אחוז', []).length === 0, 'no tools, nothing found')

// ── off ──
process.env.SMART_TOOL_SEARCH = 'off'
ok(first('תמיר לי דולרים לשקלים') !== 'lookup_exchange_rate', 'SMART_TOOL_SEARCH=off goes back to the plain match')
delete process.env.SMART_TOOL_SEARCH
ok(extendedTools.length > 200, 'the warehouse is loaded')

console.log(`tool-find: ${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
