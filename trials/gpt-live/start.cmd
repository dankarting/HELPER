@echo off
rem GPT-Live trial: starts the local page on http://localhost:8787 (does not touch Helper).
cd /d "%~dp0"
node server.js
