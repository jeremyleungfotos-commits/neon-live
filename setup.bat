@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul || (echo Install Node.js 22 or newer. & exit /b 1)
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 22 ? 0 : 1)"
if errorlevel 1 (echo Install Node.js 22 or newer. & exit /b 1)
if not defined NEON_FFMPEG set "NEON_FFMPEG=ffmpeg"
if not defined NEON_FFPROBE set "NEON_FFPROBE=ffprobe"
"%NEON_FFMPEG%" -version >nul 2>nul || (echo Install FFmpeg and FFprobe and add them to PATH. & exit /b 1)
"%NEON_FFPROBE%" -version >nul 2>nul || (echo Install FFmpeg and FFprobe and add them to PATH. & exit /b 1)
call npm ci --omit=dev
if errorlevel 1 exit /b 1
if not defined NEON_DATA set "NEON_DATA=data"
if not exist "%NEON_DATA%" mkdir "%NEON_DATA%"
