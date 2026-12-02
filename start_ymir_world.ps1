$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
Write-Host "Launching Ymir World (FastAPI + 17 Real Scientific Solvers + 3D WebGL Mission Control)..." -ForegroundColor Yellow
Write-Host "Open http://127.0.0.1:8000 in your browser." -ForegroundColor Cyan
uv run uvicorn ymir.api.server:app --host 127.0.0.1 --port 8000
