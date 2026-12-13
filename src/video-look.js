// A video he sends, made into what the model can take: one frame from it (a picture) and what is said in it
// (audio for transcription, the first 3 minutes at most). ffmpeg is in the Docker image; where it is missing
// (a Windows install without it), this throws and the caller falls back to reading the caption only.
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const MAX_AUDIO_SECONDS = 180

function ffmpeg(args, timeoutMs = 60000) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.FFMPEG_PATH || 'ffmpeg', ['-hide_banner', '-loglevel', 'error', ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
    const out = []
    const err = []
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
    child.stdout.on('data', (c) => out.push(c))
    child.stderr.on('data', (c) => err.push(c))
    child.on('error', (e) => (clearTimeout(timer), reject(e)))
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve(Buffer.concat(out))
      else reject(new Error(`ffmpeg exited ${code}: ${Buffer.concat(err).toString('utf8').slice(0, 200)}`))
    })
  })
}

// { frame: JPEG Buffer | null, audio: Ogg Opus Buffer | null }. Throws only when ffmpeg cannot run at all.
export async function lookAtVideo(buffer, { run = ffmpeg } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'helper-video-'))
  const input = path.join(dir, 'in.mp4')
  try {
    await fs.writeFile(input, buffer)
    const shot = (at) => run(['-ss', String(at), '-i', input, '-frames:v', '1', '-vf', "scale='min(1024,iw)':-2", '-f', 'image2', '-c:v', 'mjpeg', 'pipe:1'])
    // A second in, past a black first frame; a clip shorter than that gives nothing there, so its first frame.
    let frame = await shot(1).catch((e) => (e.code === 'ENOENT' ? Promise.reject(e) : null))
    if (!frame?.length) frame = await shot(0).catch(() => null)
    const audio = await run(['-i', input, '-t', String(MAX_AUDIO_SECONDS), '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'libopus', '-b:a', '24k', '-f', 'ogg', 'pipe:1']).catch(() => null)
    return { frame: frame?.length ? frame : null, audio: audio && audio.length > 1000 ? audio : null }
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}
