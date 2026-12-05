# Build standalone Windows x64 executable bundle for OpenOLS Studio
$ErrorActionPreference = "Stop"
$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path

Write-Host "[1/4] Building Frontend Production Bundle (TypeScript + Vite)..." -ForegroundColor Cyan
Push-Location "$RootDir\frontend"
try {
    npm run build
} finally {
    Pop-Location
}

Write-Host "[2/4] Compiling Python + NumPy + FastAPI Core Engine via PyInstaller..." -ForegroundColor Cyan
Push-Location "$RootDir\backend"
try {
    & "$RootDir\backend\.venv\Scripts\pyinstaller.exe" `
        --noconfirm `
        --clean `
        --onedir `
        --noconsole `
        --name openols_backend `
        --paths "$RootDir\backend" `
        --hidden-import "uvicorn.logging" `
        --hidden-import "uvicorn.loops" `
        --hidden-import "uvicorn.loops.auto" `
        --hidden-import "uvicorn.protocols" `
        --hidden-import "uvicorn.protocols.http" `
        --hidden-import "uvicorn.protocols.http.auto" `
        --hidden-import "uvicorn.lifespan" `
        --hidden-import "uvicorn.lifespan.on" `
        --hidden-import "multipart" `
        "$RootDir\backend\run_server.py"
} finally {
    Pop-Location
}

Write-Host "[3/4] Assembling Standalone Portable Desktop App (release\OpenOLS-Studio-win32-x64\OpenOLS_Studio.exe)..." -ForegroundColor Cyan
$OutDir = "$RootDir\release\OpenOLS-Studio-win32-x64"
if (Test-Path $OutDir) {
    Remove-Item -Recurse -Force $OutDir
}
New-Item -ItemType Directory -Path $OutDir -Force | Out-Null

# Copy Electron Win32-x64 runtime
Copy-Item -Path "$RootDir\frontend\node_modules\electron\dist\*" -Destination $OutDir -Recurse -Force
Rename-Item -Path "$OutDir\electron.exe" -NewName "OpenOLS_Studio.exe" -Force

# Replace default_app.asar with built OpenOLS Studio frontend + main.cjs
$DefaultAsar = "$OutDir\resources\default_app.asar"
if (Test-Path $DefaultAsar) {
    Remove-Item -Force $DefaultAsar
}
$AppDir = "$OutDir\resources\app"
New-Item -ItemType Directory -Path "$AppDir\electron" -Force | Out-Null
Copy-Item -Path "$RootDir\frontend\electron\main.cjs" -Destination "$AppDir\electron\main.cjs" -Force
Copy-Item -Path "$RootDir\frontend\dist" -Destination "$AppDir\dist" -Recurse -Force

# Minimal production package.json for packaged Electron app
$ProdPkg = @{
    name = "openols-studio-desktop"
    version = "1.0.0"
    description = "OpenOLS Studio — Universal ECU Firmware Calibration Suite"
    main = "electron/main.cjs"
} | ConvertTo-Json -Depth 3
Set-Content -Path "$AppDir\package.json" -Value $ProdPkg -Encoding UTF8

# Bundle compiled PyInstaller backend inside resources\backend\openols_backend
$BundledBackendDir = "$OutDir\resources\backend"
New-Item -ItemType Directory -Path $BundledBackendDir -Force | Out-Null
Copy-Item -Path "$RootDir\backend\dist\openols_backend" -Destination "$BundledBackendDir\openols_backend" -Recurse -Force

# Copy sample A2L / XDF / BIN files for quick access
New-Item -ItemType Directory -Path "$OutDir\samples" -Force | Out-Null
if (Test-Path "$RootDir\samples") {
    Copy-Item -Path "$RootDir\samples\*" -Destination "$OutDir\samples\" -Recurse -Force
}

Write-Host "[4/4] Creating Root Launcher Executable (OpenOLS_Studio.exe)..." -ForegroundColor Cyan
$CscExe = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (Test-Path $CscExe) {
    $LauncherCs = "$RootDir\release\_launcher.cs"
    $CsSource = @"
using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;

static class OpenOlsLauncher {
    [STAThread]
    static void Main() {
        string baseDir = AppDomain.CurrentDomain.BaseDirectory;
        string targetExe = Path.Combine(baseDir, "release", "OpenOLS-Studio-win32-x64", "OpenOLS_Studio.exe");
        if (!File.Exists(targetExe)) {
            MessageBox.Show("Не найден собранный пакет: " + targetExe, "OpenOLS Studio", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return;
        }
        ProcessStartInfo psi = new ProcessStartInfo(targetExe);
        psi.WorkingDirectory = Path.GetDirectoryName(targetExe);
        psi.UseShellExecute = true;
        Process.Start(psi);
    }
}
"@
    Set-Content -Path $LauncherCs -Value $CsSource -Encoding UTF8
    & $CscExe /nologo /target:winexe /out:"$RootDir\OpenOLS_Studio.exe" /reference:System.Windows.Forms.dll $LauncherCs
    Remove-Item -Force $LauncherCs -ErrorAction SilentlyContinue
}

Write-Host "SUCCESS! Standalone executable ready:" -ForegroundColor Green
Write-Host "  -> Portable Folder EXE: $OutDir\OpenOLS_Studio.exe" -ForegroundColor Green
Write-Host "  -> Root Shortcut EXE:   $RootDir\OpenOLS_Studio.exe" -ForegroundColor Green

