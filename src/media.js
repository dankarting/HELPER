import mammoth from 'mammoth'
import { extractText, getDocumentProxy } from 'unpdf'
import { config } from './config.js'
import { edgeInstalled, synthesizeSpeech, ttsProvider, voiceFor } from './tts.js'
import { MAX_WHATSAPP_SPEECH } from './whatsapp-speech.js'
import { xlsxText, pptxText } from './office-text.js'
import { lookAtVideo } from './video-look.js'
import { sayable } from './speech-text.js'
import { cleanHeard, readSegments, hearingOn, heardNotes, sttLanguage, hearingPrompt } from './hearing.js'

const TEXT_FILE = /\.(txt|md|csv|json|xml|html?|css|jsx?|tsx?|py|java|c|cpp|h|cs|go|rs|rb|php|sql|sh|ps1|ya?ml|ini|log)$/i

const MAX_FILE_TEXT = 20000
const MAX_PHOTO_FILE = 6 * 1024 * 1024

// Text of a text, PDF, Word, Excel or PowerPoint file; null for a type that cannot be read.
async function fileText({ buffer, mime = '', name = '' }) {
  if (mime === 'application/pdf' || /\.pdf$/i.test(name)) {
    const { text } = await extractText(await getDocumentProxy(new Uint8Array(buffer)), { mergePages: true })
    return text.trim()
  }
  if (/\.docx$/i.test(name) || mime.includes('wordprocessingml')) return (await mammoth.extractRawText({ buffer })).value.trim()
  if (/\.xlsx$/i.test(name) || mime.includes('spreadsheetml')) return xlsxText(buffer)
  if (/\.pptx$/i.test(name) || mime.includes('presentationml')) return pptxText(buffer)
  if (mime.startsWith('text/') || TEXT_FILE.test(name)) return buffer.toString('utf8')
  return null
}

const ELEVEN = 'https://api.elevenlabs.io/v1'

// The model that last answered, when it is not the one set (a fallback), for "/doctor".
let sttUsed = ''
export const sttFallbackUsed = () => (sttUsed && sttUsed !== config.elevenlabs.sttModel ? sttUsed : '')

// The model set first, then older Scribe models, only when the request is refused for the model (a plan or account
// that cannot use it): a voice note is never lost to a model change. Any other failure stops at once.
const SCRIBE_BACKUP = ['scribe_v2', 'scribe_v1']
async function elevenTranscribe({ buffer, mime, language = '' }) {
  const models = [config.elevenlabs.sttModel, ...SCRIBE_BACKUP.filter((m) => m !== config.elevenlabs.sttModel)]
  let last
  for (const model of models) {
    const form = new FormData()
    form.append('model_id', model)
    form.append('file', new Blob([buffer], { type: mime || 'audio/ogg' }), fileName(mime))
    // A short clip with no language hint is often taken for another language and comes out as nonsense.
    if (language) form.append('language_code', language)
    const res = await fetch(`${ELEVEN}/speech-to-text`, { method: 'POST', headers: { 'xi-api-key': config.elevenlabs.apiKey }, body: form, signal: AbortSignal.timeout(120000) })
    if (res.ok) {
      if (sttUsed !== model) console.log(`[elevenlabs] transcription with ${model}`)
      sttUsed = model
      return ((await res.json()).text || '').trim()
    }
    last = new Error(`תמלול נכשל, HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`)
    if (![400, 403, 404, 422].includes(res.status) || !/^scribe_/i.test(model)) throw last
    console.error(`[elevenlabs] ${model} refused (${res.status}), trying an older model`)
  }
  throw last
}

async function elevenOpus(text) {
  if (!config.elevenlabs.voiceId) throw new Error('חסר ELEVENLABS_VOICE_ID בקובץ .env')
  // Ogg/Opus straight from the API, so no local audio conversion is needed.
  const res = await fetch(`${ELEVEN}/text-to-speech/${config.elevenlabs.voiceId}?output_format=opus_48000_32`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'xi-api-key': config.elevenlabs.apiKey },
    body: JSON.stringify({ text, model_id: config.elevenlabs.ttsModel }),
    signal: AbortSignal.timeout(120000),
  })
  if (!res.ok) throw new Error(`הקראה נכשלה, HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`)
  return Buffer.from(await res.arrayBuffer())
}

async function elevenMp3(text) {
  if (!config.elevenlabs.apiKey) throw new Error('חסר ELEVENLABS_API_KEY בקובץ .env')
  if (!config.elevenlabs.voiceId) throw new Error('חסר ELEVENLABS_VOICE_ID בקובץ .env')
  const spoken = spokenText(text)
  const models = [config.elevenlabs.ttsModel, 'eleven_multilingual_v2', 'eleven_turbo_v2_5'].filter(Boolean)

  let lastErr = null
  for (const model_id of models) {
    try {
      const res = await fetch(`${ELEVEN}/text-to-speech/${config.elevenlabs.voiceId}?output_format=mp3_44100_128`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'xi-api-key': config.elevenlabs.apiKey },
        body: JSON.stringify({ text: spoken, model_id }),
        signal: AbortSignal.timeout(120000),
      })
      if (res.ok) {
        return Buffer.from(await res.arrayBuffer())
      }
      const errText = await res.text()
      console.error(`[elevenlabs] Model ${model_id} failed (${res.status}): ${errText.slice(0, 150)}`)
      lastErr = new Error(`ElevenLabs HTTP ${res.status}: ${errText.slice(0, 150)}`)
    } catch (e) {
      lastErr = e
    }
  }
  throw lastErr || new Error('ElevenLabs speaking failed')
}

// The old name. Callers get whatever TTS_PROVIDER selects; Edge is the default.
export const elevenSpeakMp3 = (text) => speakMp3(text)

export const canHear = () => Boolean(config.elevenlabs.apiKey || config.voice.sttModel)
// Which engine and model turn his voice into text, for "/doctor". scribe_v1 is the first ElevenLabs model, which
// ElevenLabs lists as replaced by scribe_v2 and scribe_v3. fallback: an older model that answered instead.
export function transcriber() {
  if (config.voice.sttModel) return { engine: /groq/i.test(config.voice.baseUrl) ? 'Groq' : config.voice.baseUrl.replace(/^https?:\/\//, '').split('/')[0], model: config.voice.sttModel, old: false }
  if (config.elevenlabs.apiKey) return { engine: 'ElevenLabs', model: config.elevenlabs.sttModel, old: /^scribe_v1$/i.test(config.elevenlabs.sttModel), fallback: sttFallbackUsed() }
  return null
}
// Edge needs no key. ElevenLabs and the OpenAI-compatible endpoint are optional providers.
export const canSpeak = () => {
  const provider = ttsProvider()
  if (provider === 'elevenlabs') return Boolean(config.elevenlabs.apiKey && config.elevenlabs.voiceId)
  if (provider === 'openai') return Boolean(config.voice.ttsModel)
  return edgeInstalled() || Boolean(config.elevenlabs.apiKey && config.elevenlabs.voiceId)
}

// Providers pick the decoder by the file name, so a WAV from the TV must not be called voice.ogg.
const fileName = (mime = '') =>
  mime.includes('wav') ? 'voice.wav' : mime.includes('mpeg') ? 'voice.mp3' : /mp4|m4a|aac/.test(mime) ? 'voice.m4a' : mime.includes('webm') ? 'voice.webm' : 'voice.ogg'
// The type of a recording sent as a file, from its name when WhatsApp gives a generic one.
const AUDIO_EXT = { m4a: 'audio/mp4', mp3: 'audio/mpeg', ogg: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav', aac: 'audio/aac' }

// Speech from the HELPER home screen on the TV (a short WAV), as text.
export const transcribeAudio = (buffer, mime = 'audio/wav', { language = '', prompt = '' } = {}) => transcribe({ buffer, mime, language, prompt })

// A failed voice note is said the way a person would ("didn't catch that"), not as a service error, and a passing
// network or server error is tried once more first.
export const HEARD_NOTHING = 'לא הצלחתי להבין מה אמרת בהודעה הקולית. תוכל לחזור על זה, או לכתוב?'
export const COULD_NOT_HEAR = 'לא הצלחתי לשמוע את ההודעה הקולית כרגע, שירות התמלול לא ענה. תשלח שוב עוד רגע, או תכתוב לי?'
const passing = (e) => /HTTP (?:5\d\d|429)|fetch failed|ECONN|ETIMEDOUT|EAI_AGAIN|socket hang up|timeout/i.test(String(e?.message || e))

// What was heard, cleaned (src/hearing.js), with the parts Whisper was unsure of when it said so.
async function listen(media, { retryMs = 1500, once = transcribeOnce } = {}) {
  let got
  try {
    got = await once(media)
  } catch (e) {
    if (!passing(e)) throw e
    console.log(`[voice] transcription failed, trying once more: ${e.message}`)
    await new Promise((r) => setTimeout(r, retryMs))
    got = await once(media).catch((e2) => {
      console.log(`[voice] transcription failed again: ${e2.message}`)
      throw new Error(COULD_NOT_HEAR)
    })
  }
  const text = cleanHeard(typeof got === 'string' ? got : got?.text || '')
  if (!text) throw new Error(HEARD_NOTHING)
  return { text, unclear: (got && typeof got === 'object' && got.unclear) || [] }
}
export const listenForTest = listen

async function transcribe(media, opts) {
  return (await listen(media, opts)).text
}
export const transcribeForTest = transcribe

// STT_MODEL, when set, wins over ElevenLabs for understanding speech: it names a transcription model at the
// voice provider (Whisper on Groq answers in under a second). Speaking is Edge-TTS unless TTS_PROVIDER says otherwise.
const transcribeOnce = (media) => (config.voice.sttModel || !config.elevenlabs.apiKey ? openaiTranscribe(media) : elevenTranscribe(media))

async function openaiTranscribe({ buffer, mime, language = '', prompt = '' }, { verbose = hearingOn() && /whisper/i.test(config.voice.sttModel || '') } = {}) {
  if (!config.voice.sttModel) throw new Error('קיבלתי הודעה קולית, אבל תמלול לא מוגדר. צריך למלא STT_MODEL בקובץ .env')
  const form = new FormData()
  form.append('model', config.voice.sttModel)
  form.append('file', new Blob([buffer], { type: mime || 'audio/ogg' }), fileName(mime))
  // A short clip with no language hint is often taken for another language and comes out as nonsense.
  if (language) form.append('language', language)
  if (prompt) form.append('prompt', prompt)
  // Whisper can also say how sure it was of each piece (src/hearing.js readSegments). Same price.
  if (verbose) form.append('response_format', 'verbose_json')
  const res = await fetch(config.voice.baseUrl + '/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.voice.apiKey}` },
    body: form,
    signal: AbortSignal.timeout(120000),
  })
  // A provider that does not take verbose_json gets the plain request again.
  if (verbose && res.status === 400) return openaiTranscribe({ buffer, mime, language, prompt }, { verbose: false })
  if (!res.ok) throw new Error(`תמלול נכשל, HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`)
  const body = await res.json()
  if (verbose && Array.isArray(body.segments) && body.segments.length) return readSegments(body.segments)
  return (body.text || '').trim()
}

const MAX_SPOKEN = 1500

// What is worth saying aloud: no WhatsApp markup, and links replaced by a word.
export const spokenText = (text) =>
  text
    .replace(/https?:\/\/\S+/g, 'קישור')
    .replace(/[*_~`]/g, '')
    .replace(/^[•\-]\s*/gm, '')
    // Math signs (src/style.js turns LaTeX into them) are said in words, as a person reads them out.
    .replace(/\s*×\s*/g, ' כפול ').replace(/\s*÷\s*/g, ' חלקי ').replace(/\s*±\s*/g, ' פלוס מינוס ')
    .replace(/√/g, 'שורש ').replace(/²/g, ' בריבוע').replace(/³/g, ' בשלישית').replace(/π/g, 'פאי')
    .replace(/\s*≤\s*/g, ' קטן או שווה ל').replace(/\s*≥\s*/g, ' גדול או שווה ל').replace(/\s*≠\s*/g, ' שונה מ').replace(/\s*≈\s*/g, ' בערך ')
    .replace(/(\d)°/g, '$1 מעלות').replace(/ = /g, ' שווה ')
    // Money, dates, clock times, phone numbers, abbreviations and emoji in words (src/speech-text.js).
    .replace(/^[\s\S]*$/, (all) => sayable(all))
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
    .replace(/^[\s\S]+$/, (all) => (all.length > MAX_SPOKEN ? endOnSentence(all.slice(0, MAX_SPOKEN)) : all))
    .trim()
// A long answer said aloud stops at the end of a sentence, not in the middle of a word.
const endOnSentence = (head) => {
  const end = Math.max(head.lastIndexOf('. '), head.lastIndexOf('.\n'), head.lastIndexOf('? '), head.lastIndexOf('! '), head.lastIndexOf('\n'))
  return end > MAX_SPOKEN / 2 ? head.slice(0, end + 1) : head
}

async function openaiAudio(text, format) {
  if (!config.voice.ttsModel) throw new Error('TTS_MODEL לא מוגדר')
  const response_format = format === 'opus' ? 'opus' : format === 'pcm' ? 'pcm' : 'mp3'
  const res = await fetch(config.voice.baseUrl + '/audio/speech', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.voice.apiKey}` },
    body: JSON.stringify({ model: config.voice.ttsModel, voice: config.voice.ttsVoice, input: text, response_format }),
    signal: AbortSignal.timeout(120000),
  })
  if (!res.ok) throw new Error(`הקראה נכשלה, HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`)
  return Buffer.from(await res.arrayBuffer())
}

function synthesizeTo(text, format) {
  return synthesizeSpeech(text, {
    format,
    provider: ttsProvider(),
    edgeInstalled: edgeInstalled(),
    voice: voiceFor(text),
    elevenConfigured: Boolean(config.elevenlabs.apiKey && config.elevenlabs.voiceId),
    eleven: () => (format === 'mp3' ? elevenMp3(text) : elevenOpus(text)),
    openai: () => openaiAudio(text, format),
  })
}

// Text to an Ogg/Opus buffer, the format WhatsApp plays as a voice note. Null when voice replies are off.
export async function speak(text, { prepared = false } = {}) {
  if (!canSpeak()) return null
  // Prepared WhatsApp speech skips markup cleanup and slicing, but its numbers, dates and times are still said in words.
  const raw = String(text ?? '').trim()
  const worded = prepared ? sayable(raw).trim() : ''
  const input = prepared ? (worded && worded.length <= MAX_WHATSAPP_SPEECH ? worded : raw) : spokenText(text)
  // Prepared WhatsApp text must not pass through legacy markup removal or slicing again.
  if (prepared && input.length > MAX_WHATSAPP_SPEECH) throw new Error('Prepared speech exceeds WhatsApp speech budget')
  if (!input) return null
  return synthesizeTo(input, 'opus')
}

// MP3 for the face, the desktop bridge, and Discord. Edge-TTS audio is already MP3.
export async function speakMp3(text) {
  const input = spokenText(String(text ?? ''))
  if (!input) return null
  if (!canSpeak()) return null
  return synthesizeTo(input, 'mp3')
}

// Turns an incoming message into what the model gets: text, plus an image data URL if one was sent.
// `voice` marks a message that was spoken, so the reply can be spoken too.
export async function prepare({ text, media }) {
  text = text.trim()
  if (!media) return { text }
  // A note in front (what a swipe-reply answers, a forward; src/reply-context.js) stays in front of the media's text.
  const words = text.replace(/^\[[^\]\n]*\]\s*/, '')
  // A recording sent as a file (a call, a lecture, a voice memo from another app) is transcribed too. It is not
  // a spoken message, so the answer stays in writing.
  if (media.kind === 'file' && (/^audio\//i.test(media.mime || '') || /\.(?:m4a|mp3|ogg|opus|wav|aac)$/i.test(media.name || '')))
    return { text: `${text ? `${text}\n` : ''}[קובץ שמע "${media.name}", תמלול] ${await transcribe({ ...media, mime: /^audio\//i.test(media.mime || '') ? media.mime : AUDIO_EXT[String(media.name).split('.').pop().toLowerCase()] })}` }
  // A video (also one sent as a file): one frame to look at and what is said in it. Without ffmpeg, only what he
  // wrote with it.
  if (media.kind === 'file' && (/^video\//i.test(media.mime || '') || /\.(?:mp4|mov|m4v|webm|mkv|3gp)$/i.test(media.name || ''))) media = { ...media, kind: 'video' }
  if (media.kind === 'video') return seeVideo(text, words, media)
  // A voice note he swipe-replied to in words is read, not a spoken message: the answer stays in writing.
  if (media.kind === 'audio') {
    // His own voice: Hebrew hint and the names he uses (src/hearing.js), and notes on what may be misheard.
    const heard = await listen({ ...media, language: media.language ?? sttLanguage(), prompt: media.prompt ?? hearingPrompt() })
    return { text: `${text ? `${text}\n` : ''}[${media.quoted ? 'ההודעה הקולית שהוא עונה עליה' : 'הודעה קולית'}, תמלול] ${heard.text}${heardNotes(heard.text, heard)}`, voice: !media.quoted }
  }
  // A photo sent as a file (to keep its quality) is still a photo. A very large one is more than the model takes.
  const photoFile = media.kind === 'file' && (/^image\/(?:jpe?g|png|webp|gif)$/i.test(media.mime || '') || /\.(?:jpe?g|png|webp)$/i.test(media.name || ''))
  if (photoFile && media.buffer.length > MAX_PHOTO_FILE)
    return { text: `${text}\n\n[הוא שלח תמונה כקובץ ("${media.name}"), גדולה מדי בשביל שתוכל להסתכל עליה. בקש שישלח אותה כתמונה רגילה.]`.trim() }
  if (photoFile)
    media = { ...media, kind: 'image', mime: /^image\//i.test(media.mime || '') ? media.mime : `image/${/\.png$/i.test(media.name) ? 'png' : /\.webp$/i.test(media.name) ? 'webp' : 'jpeg'}` }
  if (media.kind === 'image') return { text: words ? text : `${text}\nמה יש בתמונה?`.trim(), image: `data:${media.mime || 'image/jpeg'};base64,${media.buffer.toString('base64')}` }
  const content = await fileText(media).catch((e) => `(קריאת הקובץ נכשלה: ${e.message})`)
  if (content !== null) return { text: `${text}\n\n[קובץ מצורף: ${media.name}]\n${content.slice(0, MAX_FILE_TEXT) || '(לא נמצא טקסט בקובץ - ייתכן שהוא סרוק כתמונה)'}`.trim() }
  return { text: `${text}\n\n[המשתמש שלח קובץ "${media.name}" מסוג ${media.mime}, אבל אין לך אפשרות לקרוא סוג כזה. אמור לו את זה.]`.trim() }
}

async function seeVideo(text, words, media, look = lookAtVideo) {
  const what = media.gif ? 'GIF' : 'סרטון'
  const seen = await look(media.buffer).catch((e) => (console.log(`[video] ${e.message}`), null))
  if (!seen?.frame && !seen?.audio)
    return { text: `${text ? `${text}\n` : ''}[הוא שלח ${what}. אין לך איך לצפות בו, רק לקרוא מה שכתב איתו]`.trim() }
  const spoken = seen.audio && !media.gif ? await transcribe({ buffer: seen.audio, mime: 'audio/ogg' }).catch(() => '') : ''
  const note = `[הוא שלח ${what}. ${seen.frame ? 'מצורפת תמונה אחת מתוכו, לא כל הסרטון, אז אל תתאר מה קורה בו מעבר למה שרואים בה' : 'לא הצלחתי להוציא ממנו תמונה'}${spoken ? '. מתחת: מה שנשמע בו' : ''}]`
  const lines = [text, note, spoken && `[נשמע בסרטון, תמלול] ${spoken.slice(0, MAX_FILE_TEXT)}`, !words && `מה יש ב${what === 'GIF' ? 'GIF' : 'סרטון'}?`].filter(Boolean)
  return { text: lines.join('\n'), ...(seen.frame && { image: `data:image/jpeg;base64,${seen.frame.toString('base64')}` }) }
}
export const seeVideoForTest = seeVideo

// Several photos sent together (pages of one worksheet) as one turn: their pictures in order, and his words.
export function preparePhotos(text, photos) {
  text = String(text || '').trim()
  const words = text.replace(/^(?:\[[^\]\n]*\]\n?)+/, '').trim()
  const images = photos.filter((p) => p?.buffer).map((p) => `data:${/^image\//.test(p.mime || '') ? p.mime : 'image/jpeg'};base64,${p.buffer.toString('base64')}`)
  if (!images.length) return { text: [text, '[הוא שלח תמונות, אבל לא הצלחתי לפתוח אותן. אמור לו ובקש שישלח שוב]'].filter(Boolean).join('\n') }
  const lost = photos.length - images.length
  const note = images.length > 1 || lost ? `[${images.length > 1 ? `${images.length} תמונות ששלח ברצף, לפי הסדר` : 'תמונה ששלח'}${lost ? `. ${lost === 1 ? 'תמונה אחת' : `${lost} תמונות`} לא נפתחה, אמור לו` : ''}]` : ''
  return { text: [note, text, !words && (images.length > 1 ? 'מה יש בתמונות?' : 'מה יש בתמונה?')].filter(Boolean).join('\n'), image: images.length > 1 ? images : images[0] }
}

