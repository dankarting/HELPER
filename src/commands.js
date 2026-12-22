// Plain-language commands typed by the owner in WhatsApp. They are matched on the whole message, never inside a
// sentence: "תעצור את השיר" is a request for the model, only "עצור" on its own stops the assistant itself.
const STOP = new Set(['עצור', 'תעצור', 'עצרי', 'עצור עצור', 'stop', '/stop', 'תפסיק לחשוב', 'הפסק'])
// "עזוב" / "לא משנה" said while he waits for an answer: what a person says to call it off. Only then, since on
// their own they also answer a question ("איזה צבע?" / "לא משנה").
const STOP_WHILE_BUSY = new Set(['עזוב', 'תעזוב', 'עזוב את זה', 'תעזוב את זה', 'עזוב זה', 'לא משנה', 'לא חשוב', 'עזוב לא משנה', 'בטל', 'תבטל', 'תבטל את זה', 'די', 'תפסיק', 'never mind', 'nvm', 'cancel'])
const JOBS = new Set(['מה רץ', 'מה רץ עכשיו', 'מה רץ ברקע', 'מה אתה עושה ברקע', 'משימות רקע', '/jobs'])
// The task journal (src/task-journal.js) and the models (src/llm.js), answered with no model.
const TASKS = new Set(['מה עם המשימות', 'מה המצב של המשימות', 'יומן משימות', 'יומן המשימות', 'משימות', '/tasks'])
const MODELS = new Set(['מצב המודלים', 'מה עם המודלים', 'איזה מודל', 'מודלים', '/models'])
const NEW_CONVERSATION = new Set(['שיחה חדשה', 'תתחיל שיחה חדשה', 'התחל שיחה חדשה', 'נקה שיחה', 'new chat', '/new', '/reset'])

// Trailing punctuation, emoji and extra spaces do not change what was meant.
const normalize = (text) =>
  String(text || '')
    .trim()
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+$/u, '')
    .replace(/\s+/g, ' ')

// 'stop' | 'new' | 'jobs' | 'tasks' | 'models' | null
// busy: a turn of his is being answered right now.
export function parseCommand(text, { busy = false } = {}) {
  const t = normalize(text)
  if (STOP.has(t) || (busy && STOP_WHILE_BUSY.has(t))) return 'stop'
  if (NEW_CONVERSATION.has(t)) return 'new'
  if (JOBS.has(t)) return 'jobs'
  if (TASKS.has(t)) return 'tasks'
  if (MODELS.has(t)) return 'models'
  return null
}
