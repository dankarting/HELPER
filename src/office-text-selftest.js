// Excel and PowerPoint files he sends are read as text (src/office-text.js), like PDF and Word already were.
import JSZip from 'jszip'
import { xlsxText, pptxText } from './office-text.js'

let passed = 0
let failed = 0
const ok = (cond, name) => {
  if (cond) passed++
  else {
    failed++
    console.log(`FAIL  ${name}`)
  }
}

const xlsx = new JSZip()
xlsx.file('xl/workbook.xml', '<workbook><sheets><sheet name="משמרות" sheetId="1" r:id="rId1"/><sheet name="Tom &amp; Jerry" sheetId="2" r:id="rId2"/></sheets></workbook>')
xlsx.file('xl/sharedStrings.xml', '<sst><si><t>שם</t></si><si><t>יום</t></si><si><r><t>נא</t></r><r><t>ור</t></r></si><si><t>ראשון &lt;בוקר&gt;</t></si></sst>')
xlsx.file('xl/worksheets/sheet1.xml', '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="C2"><v>8.5</v></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>תומאס</t></is></c><c r="B3" t="s"><v>3</v></c></row></sheetData></worksheet>')
xlsx.file('xl/worksheets/sheet2.xml', '<worksheet><sheetData><row r="1"><c r="A1"><v>42</v></c></row></sheetData></worksheet>')
const sheet = await xlsxText(await xlsx.generateAsync({ type: 'nodebuffer' }))
ok(sheet.includes('גיליון: משמרות') && sheet.includes('גיליון: Tom & Jerry'), `sheet names: ${sheet}`)
ok(sheet.includes('שם\tיום'), 'header row')
ok(sheet.includes('נאור\t\t8.5'), 'rich text joined, an empty cell keeps its place')
ok(sheet.includes('תומאס\tראשון <בוקר>'), 'inline strings and entities')
ok(sheet.includes('\n42'), 'second sheet values')

const pptx = new JSZip()
pptx.file('ppt/slides/slide2.xml', '<p:sld><a:p><a:r><a:t>סיכום</a:t></a:r></a:p></p:sld>')
pptx.file('ppt/slides/slide10.xml', '<p:sld><a:p><a:r><a:t>אחרון</a:t></a:r></a:p></p:sld>')
pptx.file('ppt/slides/slide1.xml', '<p:sld><a:p><a:r><a:t>שלום </a:t></a:r><a:r><a:t>עולם</a:t></a:r></a:p><a:p><a:r><a:t>שורה שנייה</a:t></a:r></a:p></p:sld>')
const deck = await pptxText(await pptx.generateAsync({ type: 'nodebuffer' }))
ok(deck.startsWith('שקף 1:\nשלום עולם\nשורה שנייה'), `slides in order, runs joined: ${deck}`)
ok(deck.indexOf('סיכום') < deck.indexOf('אחרון'), 'slide 10 comes after slide 2')

let threw = false
await xlsxText(Buffer.from('not a zip')).catch(() => (threw = true))
ok(threw, 'a broken file throws, and media.js says reading it failed')

console.log(`${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
