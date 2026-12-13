// The text of an Excel (.xlsx) or PowerPoint (.pptx) file he sends, so Helper can read it the way it already reads
// PDF and Word. Both are zip files of XML; only the text is taken (cell values, slide text), never formulas or macros.
import JSZip from 'jszip'

const MAX_ROWS = 400
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const decode = (s) =>
  String(s).replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e) =>
    e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENTITIES[e.toLowerCase()]
  )
const texts = (xml, tag) => [...String(xml).matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'g'))].map((m) => decode(m[1]))
const byNumber = (a, b) => Number(a.match(/(\d+)\.xml$/)?.[1] || 0) - Number(b.match(/(\d+)\.xml$/)?.[1] || 0)

// "A1" -> 0, "C7" -> 2: the column, so empty cells keep their place.
const column = (ref) => [...String(ref).replace(/\d+$/, '')].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1

export async function xlsxText(buffer) {
  const zip = await JSZip.loadAsync(buffer)
  const read = (p) => zip.file(p)?.async('string') ?? Promise.resolve('')
  const shared = [...(await read('xl/sharedStrings.xml')).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => texts(m[1], 't').join(''))
  const names = [...(await read('xl/workbook.xml')).matchAll(/<sheet\b[^>]*\bname="([^"]*)"/g)].map((m) => decode(m[1]))
  const sheets = Object.keys(zip.files).filter((p) => /^xl\/worksheets\/sheet\d+\.xml$/.test(p)).sort(byNumber)
  const out = []
  let rows = 0
  for (const [i, p] of sheets.entries()) {
    const xml = await read(p)
    const lines = []
    for (const row of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      if (rows >= MAX_ROWS) break
      const cells = []
      for (const c of row[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = c[1]
        const type = attrs.match(/\bt="([^"]*)"/)?.[1]
        const ref = attrs.match(/\br="([^"]*)"/)?.[1]
        const v = texts(c[2] || '', 'v')[0]
        const value = type === 's' ? shared[Number(v)] ?? '' : type === 'inlineStr' ? texts(c[2] || '', 't').join('') : v ?? ''
        cells[ref ? column(ref) : cells.length] = String(value).replace(/\s+/g, ' ').trim()
      }
      const line = Array.from(cells, (x) => x ?? '').join('\t').replace(/\t+$/, '')
      if (line.trim()) lines.push(line), rows++
    }
    if (lines.length) out.push(`גיליון: ${names[i] || i + 1}`, ...lines, '')
  }
  if (rows >= MAX_ROWS) out.push(`(הוצגו ${MAX_ROWS} השורות הראשונות)`)
  return out.join('\n').trim()
}

export async function pptxText(buffer) {
  const zip = await JSZip.loadAsync(buffer)
  const slides = Object.keys(zip.files).filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p)).sort(byNumber)
  const out = []
  for (const [i, p] of slides.entries()) {
    const xml = await zip.file(p).async('string')
    const paras = [...xml.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)].map((m) => texts(m[1], 'a:t').join('').trim()).filter(Boolean)
    if (paras.length) out.push(`שקף ${i + 1}:`, ...paras, '')
  }
  return out.join('\n').trim()
}
