@echo off
setlocal
cd /d "%~dp0workbench" || goto :error
where node >nul 2>nul || goto :node
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>24||a===24&&b>=12?0:1)" || goto :node
if not exist "node_modules\esbuild\package.json" (
  call npm ci --no-audit --no-fund || goto :error
)
node build.mjs || goto :error
node src\start.ts --open || goto :error
exit /b 0
:node
echo FoxOS requires Node.js 24.12 or newer.
:error
echo FoxOS could not start. Review the message above.
pause
exit /b 1
