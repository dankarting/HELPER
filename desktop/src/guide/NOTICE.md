# Where the guide comes from

The guide mode (`src/guide/`) reimplements ideas from the NŪS Desktop Companion
("Knot"): https://github.com/potlakai/nus-desktop (MIT License, Copyright (c) 2026
Pranav Desu). Read from the public MIT source only; nothing was taken from the
closed NŪS Companion binary.

What was carried over, rewritten for HELPER (Hebrew, uia.ps1, uiohook, CommonJS
without Electron so tests run in Node):

- One model call per step that names ONE next action and picks ONE control,
  preferably by id from the Windows UI Automation list (pointing.js).
- Reconciling the model's box with what Windows reports before anything is drawn,
  "best guess" labelling when Windows cannot confirm, and the click-on-target
  test that moves the guide on (verify.js).
- A local, enforced refusal to point at password, card or ID fields (sensitive.js).
- Learn once, replay: a finished guide the user chose to keep is replayed next
  time by control name, with no screenshot and no model call (walkthroughs.js).
- The session state machine (session.js).

MIT License text, as required:

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in the
Software without restriction, including without limitation the rights to use,
copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the
Software, and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS
FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN
AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
