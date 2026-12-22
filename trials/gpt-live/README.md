# GPT-Live trial (standalone, dry)

Separate from the installed Helper. Nothing is clicked or typed for real: tools only record what the model would do.

- Start: `node server.js` (or double-click `start.cmd`), then open http://localhost:8787 in Chrome.
- Key: `OPENAI_API_KEY`, or found in Helper's `.env` / SkyNet settings. It stays in this process; the page never sees it.
- Cap: $2.00 total, counted pessimistically in `spend.json` (live time at the video rate $0.07/min, 15 s minimum per session, backend at 4x gpt-6-luna priority price, $0.03 floor). A new session reserves its worst case first; at most 15 min per session.
- Board tab = the only thing shared with OpenAI. The asks show in a separate window that is not shared.
- Results: `results.jsonl` (per ask: heard text, first-sound time, first-action time, tool calls, auto check, his mark). Errors: `server-log.jsonl`.
- Dry test (cloud, no key): `node test/dry-run.js` → 27/27.
