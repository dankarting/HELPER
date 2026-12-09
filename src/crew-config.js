// Settings for the teams Helper puts together on its own (src/crew.js). Kept apart so agent.js can read them
// without importing crew.js (which imports agent.js).
const env = (k, d = '') => String(process.env[k] ?? d).trim()
const num = (k, d, lo, hi) => {
  const n = Number(env(k))
  return Number.isFinite(n) && n > 0 ? Math.min(hi, Math.max(lo, Math.round(n))) : d
}
// CREW=off turns it off. On by default: nothing runs until he asks for something big, and every action that changes
// anything in the world still waits for his yes.
export const crewOn = () => !['off', '0', 'false', 'no'].includes(env('CREW', 'on').toLowerCase())
export const crewMaxAgents = () => num('CREW_MAX_AGENTS', 5, 2, 6)
export const crewParallel = () => num('CREW_PARALLEL', 3, 1, 4)
