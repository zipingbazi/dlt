@echo off
chcp 65001 >nul
title 大乐透随机选号引擎 - 本地预览
cd /d "%~dp0"
start "" cmd /c "ping -n 2 127.0.0.1 >nul & start http://127.0.0.1:8765/"
python -m http.server 8765 --bind 127.0.0.1
