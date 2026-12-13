// A video he sends: one frame to look at and what is said in it (src/video-look.js, media.js seeVideo).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-video-test-'))
process.env.HELPER_DATA_DIR = tmp
process.env.HELPER_OFFLINE = '1'
const { lookAtVideo } = await import('./video-look.js')
const { seeVideoForTest: seeVideo, preparePhotos } = await import('./media.js')

let passed = 0
let failed = 0
let skipped = 0
const ok = (cond, name) => {
  if (cond) passed++
  else {
    failed++
    console.log(`FAIL  ${name}`)
  }
}

// Without ffmpeg: what he wrote is still read, and nothing pretends to have watched it.
{
  const none = async () => Promise.reject(Object.assign(new Error('spawn ffmpeg ENOENT'), { code: 'ENOENT' }))
  let threw = false
  await lookAtVideo(Buffer.from('x'), { run: none }).catch(() => (threw = true))
  ok(threw, 'no ffmpeg: lookAtVideo says so')
  const r = await seeVideo('תראה', 'תראה', { buffer: Buffer.from('x') }, () => Promise.reject(new Error('no ffmpeg')))
  ok(!r.image && r.text.startsWith('תראה\n[הוא שלח סרטון. אין לך איך לצפות'), `fallback keeps his words: ${r.text}`)
}

// A frame and no speech: the picture goes to the model, marked as one frame only.
{
  const r = await seeVideo('', '', { buffer: Buffer.from('x') }, async () => ({ frame: Buffer.from([0xff, 0xd8, 1]), audio: null }))
  ok(r.image?.startsWith('data:image/jpeg;base64,') && /תמונה אחת מתוכו, לא כל הסרטון/.test(r.text) && r.text.endsWith('מה יש בסרטון?'), `one frame: ${r.text}`)
  const gif = await seeVideo('', '', { buffer: Buffer.from('x'), gif: true }, async () => ({ frame: Buffer.from([0xff, 0xd8, 1]), audio: Buffer.alloc(2000) }))
  ok(/שלח GIF/.test(gif.text) && !/נשמע/.test(gif.text), 'a GIF is not transcribed')
}

// A video sent as a file goes the same way.
{
  const { prepare } = await import('./media.js')
  const r = await prepare({ text: 'מה רואים', media: { kind: 'file', buffer: Buffer.from('not a video'), mime: 'application/octet-stream', name: 'clip.MOV' } })
  ok(/שלח סרטון/.test(r.text) && !/אין לך אפשרות לקרוא סוג כזה/.test(r.text), `a .MOV file is a video: ${r.text}`)
}

// The real thing, where ffmpeg is installed (it is in the Docker image).
if (spawnSync('ffmpeg', ['-version']).status === 0) {
  const make = (name, args) => (spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args, path.join(tmp, name)]).status === 0 ? fs.readFileSync(path.join(tmp, name)) : null)
  const talk = make('talk.mp4', ['-f', 'lavfi', '-i', 'testsrc=duration=3:size=320x240:rate=10', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac'])
  const blink = make('blink.mp4', ['-f', 'lavfi', '-i', 'testsrc=duration=0.4:size=160x120:rate=10', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an'])
  if (talk && blink) {
    const a = await lookAtVideo(talk)
    ok(a.frame?.[0] === 0xff && a.frame?.[1] === 0xd8, 'a frame comes out as JPEG')
    ok(a.audio?.subarray(0, 4).toString() === 'OggS', 'the sound comes out as Ogg')
    const b = await lookAtVideo(blink)
    ok(b.frame?.[0] === 0xff && b.audio === null, 'a clip under a second still gives a frame, and no sound is no sound')
    const junk = await lookAtVideo(Buffer.from('not a video'))
    ok(!junk.frame && !junk.audio, 'a broken file gives nothing, without throwing')
    ok(!fs.readdirSync(os.tmpdir()).some((d) => d.startsWith('helper-video-') && !d.startsWith('helper-video-test-') && fs.existsSync(path.join(os.tmpdir(), d, 'in.mp4'))), 'the temporary copy is removed')
  } else {
    skipped++
    console.log('SKIP  ffmpeg could not make test clips here')
  }
} else {
  skipped++
  console.log('SKIP  real video: no ffmpeg on this machine')
}

fs.rmSync(tmp, { recursive: true, force: true })
// Several photos in one turn: every picture, in order, and a question when he wrote nothing.
{
  const jpg = { buffer: Buffer.from('a'), mime: 'image/jpeg' }
  const two = preparePhotos('', [jpg, { buffer: Buffer.from('b'), mime: 'image/png' }])
  ok(Array.isArray(two.image) && two.image.length === 2 && two.image[1].startsWith('data:image/png;base64,'), 'two photos: two pictures, in order')
  ok(/\[2 תמונות ששלח ברצף, לפי הסדר\]/.test(two.text) && /מה יש בתמונות\?/.test(two.text), 'and a note with the count, and the question')
  const said = preparePhotos('[משיב ל: x]\nתפתור', [jpg, null])
  ok(typeof said.image === 'string' && /לא נפתחה/.test(said.text) && /תפתור/.test(said.text) && !/מה יש/.test(said.text), 'one photo did not open: he is told, and his words stay')
  const none = preparePhotos('', [null])
  ok(!none.image && /לא הצלחתי לפתוח/.test(none.text), 'no photo opened: no picture, and he is asked to send again')
}

console.log(`${passed} passed, ${failed} failed${skipped ? `, ${skipped} skipped` : ''}`)
if (failed) process.exit(1)
