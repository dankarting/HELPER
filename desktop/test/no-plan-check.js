// Claude Code login and plan errors are recognised, so they are never shown or spoken as an answer (no Electron).
'use strict'
const assert = require('assert')
// brain.js pulls in the API brain, which needs Electron and Windows; stand-ins are enough to read the pattern.
const Module = require('module')
const load = Module._load
Module._load = function (request, ...rest) { return /^(electron|koffi)$|direct-llm$/.test(request) ? {} : load.call(this, request, ...rest) }
const { NO_PLAN } = require('../src/brain')
const errors = [
  'Failed to authenticate: OAuth session expired and could not be refreshed',
  'Invalid API key · Please run /login',
  'OAuth token has expired',
  '401 Unauthorized',
  'Your subscription has ended',
]
const answers = ['פתחתי לך את ספוטיפיי 🎧', 'המחשב פנוי, 23% מעבד', 'שמתי שיר של עומר אדם']
for (const e of errors) assert.ok(NO_PLAN.test(e), 'should be a login error: ' + e)
for (const a of answers) assert.ok(!NO_PLAN.test(a), 'should be an answer: ' + a)
console.log(`no-plan-check: ${errors.length + answers.length}/${errors.length + answers.length} ok`)
