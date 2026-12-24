@echo off
cd /d "%~dp0"
if not exist node_modules call npm install
rem 字幕編輯器（port 3300）。可帶 YouTube ID：edit_subs.bat okctzi0u47Y
call node tools/subtitle-editor/server.mjs %1 --open
pause
