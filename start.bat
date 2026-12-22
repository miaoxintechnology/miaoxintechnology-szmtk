@echo off
chcp 65001 >nul
cd /d "%~dp0"
title 数之谜题库离线版

where python >nul 2>nul
if not errorlevel 1 (
  python serve.py
  goto :end
)
where py >nul 2>nul
if not errorlevel 1 (
  py -3 serve.py
  goto :end
)
where node >nul 2>nul
if not errorlevel 1 (
  node serve.mjs
  goto :end
)

echo.
echo 未找到 Python 或 Node.js，无法启动本地服务器。
echo 请先安装 Python 3（https://www.python.org/）或 Node.js（https://nodejs.org/），
echo 或者把你常用的静态服务器指向本目录。
echo.
pause

:end
