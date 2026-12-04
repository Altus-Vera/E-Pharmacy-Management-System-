@echo off
cd /d "%~dp0..\backend"
if not exist node_modules call npm install
npm run dev
