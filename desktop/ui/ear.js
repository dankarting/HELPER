// The ear: listens to the room for HELPER's name ("הלפר"), only while the owner has turned it on in the tray.
// A hidden window. It cuts what is said in the room into short pieces (speech between pauses, at most 6 seconds) and
// hands each piece to the app, which reads it with this PC's own speech model and drops it unless it starts with the
// name. Nothing is recorded to disk or sent anywhere from here.
// Far from the microphone a voice is quiet and the room echoes: the browser's own echo cancelling, noise suppression
// and automatic gain are on here, and a piece counts as speech when it stands well above the room's own noise floor.
'use strict'
;(() => {
  const RATE = 16000
  const PRE_MS = 400          // kept from before the voice began (the first sound of the name)
  const END_QUIET_MS = 650    // this long quiet: the piece is done
  const MIN_MS = 350          // shorter is a knock or a click
  const MAX_MS = 6000         // longer is a conversation, not a call; cut and dropped
  let stream = null, ctx = null, node = null, src = null
  let on = false, paused = false, micName = ''
  let floor = 0.003, speechMs = 0, inSpeech = false, quietMs = 0
  let pre = [], preLen = 0, piece = [], pieceLen = 0, tooLong = false

  function reset() { inSpeech = false; speechMs = 0; quietMs = 0; piece = []; pieceLen = 0; tooLong = false }

  async function open() {
    if (stream) return
    let constraints = { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    try {
      const devs = await navigator.mediaDevices.enumerateDevices()
      const inputs = devs.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications')
      const vm = micName ? inputs.find((d) => d.label.toLowerCase().includes(String(micName).toLowerCase())) : null
      if (vm) constraints.deviceId = { exact: vm.deviceId }
    } catch { }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: constraints })
    } catch (e) {
      helper.send('ear-state', 'mic failed: ' + e.name)
      return
    }
    if (!on) return close()
    const track = stream.getAudioTracks()[0]
    helper.send('ear-state', 'on: ' + (track ? track.label : 'mic'))
    ctx = new AudioContext({ sampleRate: RATE })
    await ctx.audioWorklet.addModule('recorder-worklet.js')
    src = ctx.createMediaStreamSource(stream)
    node = new AudioWorkletNode(ctx, 'helper-tap')
    node.port.onmessage = (e) => hear(e.data)
    src.connect(node)
  }

  function close() {
    try { node && node.disconnect() } catch { }
    try { src && src.disconnect() } catch { }
    try { ctx && ctx.close() } catch { }
    if (stream) stream.getTracks().forEach((t) => t.stop())
    stream = ctx = node = src = null
    reset(); pre = []; preLen = 0
  }

  function hear(data) {
    if (!on) return
    let sum = 0
    for (let i = 0; i < data.length; i++) sum += data[i] * data[i]
    const rms = Math.sqrt(sum / data.length)
    const ms = (data.length / RATE) * 1000
    // While HELPER is listening, thinking or speaking: nothing (its own voice must not wake it).
    if (paused) { reset(); return }
    const threshold = Math.max(0.006, floor * 3)
    const loud = rms > threshold
    if (!loud && !inSpeech) floor = rms < floor ? floor * 0.9 + rms * 0.1 : floor * 0.995 + rms * 0.005
    if (!inSpeech) {
      pre.push(data); preLen += data.length
      while (preLen - pre[0].length > (PRE_MS / 1000) * RATE) preLen -= pre.shift().length
      speechMs = Math.max(0, speechMs + (loud ? ms : -ms))
      if (speechMs >= 120) { inSpeech = true; quietMs = 0; piece = pre.slice(); pieceLen = preLen; pre = []; preLen = 0 }
      return
    }
    piece.push(data); pieceLen += data.length
    if (pieceLen > (MAX_MS / 1000) * RATE) { tooLong = true; piece = []; pieceLen = 0 }
    quietMs = loud ? 0 : quietMs + ms
    if (quietMs >= END_QUIET_MS) {
      const keep = !tooLong && pieceLen >= (MIN_MS / 1000) * RATE
      const out = keep ? toWav(piece, pieceLen) : null
      reset()
      if (out) helper.send('ear-audio', { wav: out })
    }
  }

  function toWav(chunks, n) {
    const buf = new ArrayBuffer(44 + n * 2)
    const v = new DataView(buf)
    const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)) }
    str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE')
    str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true)
    v.setUint32(24, RATE, true); v.setUint32(28, RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true)
    str(36, 'data'); v.setUint32(40, n * 2, true)
    const pcm = new Int16Array(buf, 44)
    let o = 0
    for (const c of chunks) for (let i = 0; i < c.length; i++) pcm[o++] = Math.max(-1, Math.min(1, c[i])) * 0x7fff
    return buf
  }

  // From the app: { on, paused, mic }.
  helper.on('ear', (m) => {
    if (!m) return
    if (typeof m.paused === 'boolean') paused = m.paused
    if (typeof m.mic === 'string' && m.mic !== micName) { micName = m.mic; if (stream) { close(); if (on) open() } }
    if (typeof m.on === 'boolean' && m.on !== on) {
      on = m.on
      if (on) open(); else { close(); helper.send('ear-state', 'off') }
    }
  })
})()
