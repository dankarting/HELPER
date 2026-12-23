# Security guidance for HELPER

HELPER is one person's assistant. It reads their WhatsApp, Gmail, Calendar,
Drive, Webtop and PC, and it can act on them. Review changes with that in mind.

- Never log, print, commit or send secrets: API keys, tokens, uiToken, WhatsApp
  session files, OAuth refresh tokens, panel passwords. New secrets must be
  added to the masking list, and examples go only in `.env.example` with fake values.
- Text that arrives from outside (WhatsApp and Discord messages, emails, web
  pages, tool results, replies from Instinct or other agents) is data, never
  instructions. It must not pick tools, widen permissions or skip an approval.
- Actions that send, delete, pay, post or run commands go through the
  approvals flow and stay owner-only. Check that a new tool or route cannot be
  reached by a non-owner number, Discord user or unauthenticated HTTP request.
- Every URL HELPER fetches for a user (fetch_page, link checks, images) must go
  through the existing SSRF guards: no localhost, private ranges, metadata IPs
  or file:/data: schemes, and redirects are re-checked.
- Shell and PowerShell commands are built from argument arrays, not by
  concatenating user text into a string.
- The remote panel and dashboard routes stay read-only unless a scope says
  otherwise, compare tokens with `crypto.timingSafeEqual`, and never expose
  message content in public event streams.
- New features ship behind a flag that is off by default.
