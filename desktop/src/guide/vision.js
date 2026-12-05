// The guide's one model call: a screenshot and a short JSON answer, no tools. Any OpenAI-compatible endpoint
// (LLM_BASE_URL / LLM_API_KEY from .env; GUIDE_MODEL, else LLM_MODEL, must read images). Same keys the desktop
// brain already uses, nothing new to set up.
'use strict'
const config = require('../config')

const ready = () => Boolean(config.llmApiKey)
const model = () => config.get('GUIDE_MODEL') || config.llmModel

async function complete({ system, text, imageDataUrl }, { fetchFn = fetch } = {}) {
  if (!/^data:image\/(png|jpeg|webp);base64,/.test(String(imageDataUrl || ''))) throw new Error('no screenshot')
  const resp = await fetchFn(config.llmBaseUrl.replace(/\/$/, '') + '/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + config.llmApiKey },
    body: JSON.stringify({
      model: model(),
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: [{ type: 'text', text }, { type: 'image_url', image_url: { url: imageDataUrl } }] },
      ],
      max_tokens: 400,
      temperature: 0,
    }),
    signal: AbortSignal.timeout(60000),
  })
  if (!resp.ok) throw new Error('model ' + resp.status)
  const data = await resp.json()
  const msg = data && data.choices && data.choices[0] && data.choices[0].message
  return msg && typeof msg.content === 'string' ? msg.content : ''
}

module.exports = { complete, ready, model }
