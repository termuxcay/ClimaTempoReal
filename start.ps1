# ClimaTempoReal — Iniciar Servidores (Go + Rust)
param([switch]$Rebuild)
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$goDir = Join-Path $Root "go-aggregator"
$rustDir = Join-Path $Root "rust-server"
$goExe = Join-Path $goDir "go-aggregator.exe"
$rustExe = Join-Path $rustDir "target\release\clima-tempo-real-server.exe"

# Encerra instâncias antigas para não dar conflito de porta.
foreach ($port in 8081, 3000) {
    Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue |
        ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }
}

if ($Rebuild -or -not (Test-Path $goExe)) {
    Write-Host "Compilando Go aggregator..." -ForegroundColor Yellow
    Push-Location $goDir; go build -o go-aggregator.exe .; Pop-Location
}
if ($Rebuild -or -not (Test-Path $rustExe)) {
    Write-Host "Compilando Rust server..." -ForegroundColor Yellow
    Push-Location $rustDir; cargo build --release; Pop-Location
}

function Wait-Health($url, $name) {
    for ($i = 0; $i -lt 40; $i++) {
        try { Invoke-RestMethod $url -TimeoutSec 1 | Out-Null; Write-Host "  $name pronto." -ForegroundColor Green; return }
        catch { Start-Sleep -Milliseconds 250 }
    }
    Write-Host "  $name não respondeu em 10s." -ForegroundColor Red
}

Write-Host "[1/2] Iniciando Go Aggregator na porta 8081..." -ForegroundColor Cyan
Start-Process -FilePath $goExe -WorkingDirectory $goDir -WindowStyle Minimized | Out-Null
Wait-Health "http://127.0.0.1:8081/health" "Go aggregator"

Write-Host "[2/2] Iniciando Rust Nowcast & Web Server na porta 3000..." -ForegroundColor Cyan
Start-Process -FilePath $rustExe -WorkingDirectory $rustDir -WindowStyle Minimized | Out-Null
Wait-Health "http://127.0.0.1:3000/api/health" "Rust server"

Write-Host ""
Write-Host "Site aberto em: http://localhost:3000" -ForegroundColor Green
Write-Host "Use .\start.ps1 -Rebuild para recompilar após mudanças no código." -ForegroundColor Gray
Start-Process "http://localhost:3000"
