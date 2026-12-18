// node src/school-groups-selftest.js
// Picking the school groups in the chat (src/groups.js schoolGroupQueries, watchSchoolGroup, unwatchSchoolGroup,
// schoolGroupSuggestions) and the homework tool's actions for it (src/schoolwork-tools.js): .env names and chat
// picks together, a name that matches no group, a group taken off that came from .env, suggestions that are only
// offered, and turning tracking on only through the tool. Offline.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-schoolgroups-'))
process.env.HELPER_DATA_DIR = tmp
process.env.HELPER_ENV_FILE = path.join(tmp, '.env')
process.env.HELPER_OFFLINE = '1'
for (const k of ['SCHOOLWORK', 'SCHOOLWORK_GROUPS', 'SCHOOLWORK_SITE', 'WHATSAPP_GROUPS']) delete process.env[k]
process.env.SCHOOLWORK_GROUPS = 'י3 הורים'
const NOW = Date.now()
fs.writeFileSync(
  path.join(tmp, 'groups.json'),
  JSON.stringify({
    enabled: true,
    groups: {
      'a@g.us': { name: 'י3 הורים 2026', lastAt: NOW - 1000 },
      'b@g.us': { name: 'מתמטיקה 5 יח"ל - כהן', lastAt: NOW - 2000 },
      'c@g.us': { name: 'כיתה י3 תלמידים', lastAt: NOW - 3000 },
      'd@g.us': { name: 'חברים מהשכונה', lastAt: NOW - 500 },
      'e@g.us': { name: 'אנגלית מגמה', lastAt: NOW - 4000, muted: true },
    },
  })
)

let ok = true
const check = (name, cond, info = '') => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${info && !cond ? '  ' + String(info).slice(0, 400) : ''}`)
  if (!cond) ok = false
}

const groups = await import('./groups.js')
const { schoolworkTools } = await import('./schoolwork-tools.js')
const tool = schoolworkTools.find((t) => t.name === 'school_homework')
const run = (args) => tool.run(args)

check('.env names are read', JSON.stringify(groups.schoolGroupQueries()) === JSON.stringify(['י3 הורים']))
let sug = groups.schoolGroupSuggestions()
check('suggestions: class and subject groups not read yet, newest first', JSON.stringify(sug) === JSON.stringify(['מתמטיקה 5 יח"ל - כהן', 'כיתה י3 תלמידים']), JSON.stringify(sug))
check('a friends group and a muted group are never suggested', !sug.includes('חברים מהשכונה') && !sug.includes('אנגלית מגמה'))
check('suggesting adds nothing', groups.schoolGroupQueries().length === 1)

let r = groups.watchSchoolGroup('גאוגרפיה')
check('a name that matches no group is not saved', r.unknown === true && groups.schoolGroupQueries().length === 1)
r = groups.watchSchoolGroup('מתמטיקה')
check('a real group is added', JSON.stringify(r.added) === JSON.stringify(['מתמטיקה 5 יח"ל - כהן']) && groups.schoolGroupQueries().includes('מתמטיקה'), JSON.stringify(r))
r = groups.watchSchoolGroup('מתמטיקה')
check('adding it again says so', r.already === true && groups.schoolGroupQueries().filter((q) => q === 'מתמטיקה').length === 1)
check('a group being read is no longer suggested', !groups.schoolGroupSuggestions().includes('מתמטיקה 5 יח"ל - כהן'))

let gone = groups.unwatchSchoolGroup('י3 הורים')
check('a group from .env can be taken off', JSON.stringify(gone) === JSON.stringify(['י3 הורים']) && !groups.schoolGroupQueries().includes('י3 הורים'), JSON.stringify(gone))
check('and the change is saved', (JSON.parse(fs.readFileSync(path.join(tmp, 'groups.json'), 'utf8')).schoolGroupsOff || []).includes('י3 הורים'))
r = groups.watchSchoolGroup('י3 הורים')
check('and can be put back', groups.schoolGroupQueries().includes('י3 הורים'), JSON.stringify(groups.schoolGroupQueries()))
check('a group that is not read cannot be taken off', groups.unwatchSchoolGroup('חברים').length === 0)

// The tool.
check('with tracking off, the list says how to turn it on', /turn_on/.test(await run({ action: 'list' })))
check('groups lists what is read and what is offered', /מתמטיקה/.test(await run({ action: 'groups' })) && /כיתה י3 תלמידים/.test(await run({ action: 'groups' })))
check('watch through the tool', /מעכשיו אני קורא את כיתה י3 תלמידים/.test(await run({ action: 'watch', group: 'כיתה י3' })))
check('watch with no name asks which', /איזו קבוצה/.test(await run({ action: 'watch' })))
check('watch says it only reads', /לא כותב בקבוצה/.test(await run({ action: 'watch', group: 'י3 תלמידים' })) || /כבר קורא/.test(await run({ action: 'watch', group: 'י3 תלמידים' })))
check('unwatch through the tool', /הפסקתי/.test(await run({ action: 'unwatch', group: 'כיתה י3' })))
check('site with no server: says so', /כבוי|עוד לא עלה/.test(await run({ action: 'site' })))
const on = await run({ action: 'turn_on' })
check('turn_on turns tracking on and keeps it in .env', process.env.SCHOOLWORK === 'on' && /SCHOOLWORK=on/.test(fs.readFileSync(path.join(tmp, '.env'), 'utf8')), on)
check('turn_on says what it did', /הפעלתי/.test(on))
check('turn_on a second time says it already is', /כבר פעיל/.test(await run({ action: 'turn_on' })))

// Extraction: the subject the model gives, the subject from the group's name when it gives none, and the hand-in
// date read from the message when the model gave none ("לשיעור הבא" stays without one).
{
  const SW = await import('./schoolwork.js')
  process.env.WHATSAPP_GROUPS = 'on'
  process.env.SCHOOLWORK = 'on'
  process.env.SCHOOLWORK_GROUPS = 'י3 מתמטיקה'
  groups.reset()
  groups.setEnabled(true, NOW - 3600000)
  groups.setGroupNames([{ jid: 'm@g.us', name: 'י3 מתמטיקה' }])
  const sec = Math.floor(NOW / 1000) - 60
  groups.capture({ group: 'm@g.us', id: 'x1', sender: '1@s.whatsapp.net', at: sec, text: 'שיעורי בית למחר: עמוד 45 תרגילים 1-6' })
  groups.capture({ group: 'm@g.us', id: 'x2', sender: '1@s.whatsapp.net', at: sec + 1, text: 'לשיעור הבא לקרוא את הסיכום' })
  groups.capture({ group: 'm@g.us', id: 'x3', sender: '1@s.whatsapp.net', at: sec + 2, text: 'עבודה באנגלית עד יום שלישי' })
  groups.setModel(async () =>
    JSON.stringify({
      items: [
        { msg: 1, type: 'homework', title: 'עמוד 45 תרגילים 1-6', subject: '', date: '', time: '', importance: 4 },
        { msg: 2, type: 'homework', title: 'לקרוא את הסיכום', date: '', time: '', importance: 3 },
        { msg: 3, type: 'homework', title: 'עבודה', subject: 'English', date: '', time: '', importance: 3 },
      ],
    })
  )
  const sent = []
  const notify = async (m) => void sent.push(m)
  await groups.tick({ notify, onFresh: SW.groupsHook(notify) }, NOW)
  const items = SW.load().items
  const page = items.find((i) => i.title.includes('עמוד 45'))
  const read = items.find((i) => i.title.includes('הסיכום'))
  const eng = items.find((i) => i.title === 'עבודה')
  const tomorrow = SW.wall(NOW + 86400000).day
  check('the subject comes from the group name when the model gives none', page?.subject === 'מתמטיקה', JSON.stringify(page))
  check('the subject the model gives wins', eng?.subject === 'אנגלית', JSON.stringify(eng))
  check('"למחר" in the message gives tomorrow when the model gave no date', page?.due?.day === tomorrow, JSON.stringify(page?.due))
  check('"לשיעור הבא" gives no date', read && read.due === null, JSON.stringify(read))
  check('a weekday in the message gives a date', /^\d{4}-\d{2}-\d{2}$/.test(eng?.due?.day || ''), JSON.stringify(eng))
}

fs.rmSync(tmp, { recursive: true, force: true })
console.log(ok ? '\nschool-groups: all passed' : '\nschool-groups: FAILED')
process.exit(ok ? 0 : 1)
