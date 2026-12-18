<#
.SYNOPSIS
    Safe Render PostgreSQL -> Neon pre-migration check and guided transfer launcher.

.DESCRIPTION
    - Prompts securely for the Render PostgreSQL URL (hidden input, never displayed or logged).
    - Reads DATABASE_URL_UNPOOLED from the local .env file (never printed).
    - Runs ONLY the read-only pre-migration check by default.
    - Passes -Execute only when explicitly requested and confirmed by typing YES.
#>
param(
    [switch]$Execute
)

$ErrorActionPreference = "Stop"

$BackendDir = $PSScriptRoot
$RepoRoot = Split-Path -Parent $BackendDir
$EnvFile = Join-Path $RepoRoot ".env"
$MigrateScript = Join-Path $BackendDir "migrate_pg_to_neon.js"

function Clear-SourceUrl {
    Remove-Item Env:\SOURCE_DATABASE_URL -ErrorAction SilentlyContinue
}

# Ensure node.exe is available on PATH
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    $FnmNodeDir = "C:\Users\laam laptop\AppData\Roaming\fnm\node-versions\v22.24.0\installation"
    if (Test-Path (Join-Path $FnmNodeDir "node.exe")) {
        $env:PATH = "$FnmNodeDir;$env:PATH"
    }
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Host ""
    Write-Host "[ERROR] Node.js was not found on this computer." -ForegroundColor Red
    Write-Host "Please install Node.js 20+ or make sure node.exe is in PATH, then try again."
    exit 1
}

if (-not (Test-Path $MigrateScript)) {
    Write-Host ""
    Write-Host "[ERROR] Migration script not found at: $MigrateScript" -ForegroundColor Red
    exit 1
}

if (-not (Test-Path $EnvFile)) {
    Write-Host ""
    Write-Host "[ERROR] Local .env file was not found in $RepoRoot." -ForegroundColor Red
    Write-Host "Make sure your Neon setup (.env with DATABASE_URL_UNPOOLED) is present first."
    exit 1
}

$HasNeonUnpooled = Select-String -Path $EnvFile -Pattern '^\s*DATABASE_URL_UNPOOLED\s*=\s*\S+' -Quiet
if (-not $HasNeonUnpooled) {
    Write-Host ""
    Write-Host "[ERROR] DATABASE_URL_UNPOOLED is missing or empty in your local .env file." -ForegroundColor Red
    Write-Host "Run Neon setup (neon env pull) so your Neon direct URL is saved in .env, then try again."
    exit 1
}

Write-Host ""
Write-Host "============================================================"
Write-Host "  AL JANNAT STORE — Safe Render PostgreSQL -> Neon Check"
Write-Host "============================================================"
Write-Host "1. Your Render External Database URL will be hidden as you paste/type it."
Write-Host "2. Copy the FULL URL starting with postgresql:// or postgres:// from Render."
Write-Host "3. Do NOT include quotes or 'psql' in front of the URL."
if (-not $Execute) {
    Write-Host "4. Mode: PRE-CHECK ONLY (read-only; nothing will be changed in Render or Neon)."
} else {
    Write-Host "4. Mode: PRE-CHECK + MIGRATION TRANSFER (requires typing YES to confirm)."
}
Write-Host ""

$SecureInput = Read-Host -Prompt "Paste Render External Database URL and press Enter" -AsSecureString
$Bstr = [IntPtr]::Zero
$PlainUrl = ""

try {
    $Bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($SecureInput)
    $PlainUrl = [Runtime.InteropServices.Marshal]::PtrToStringAuto($Bstr)
} finally {
    if ($Bstr -ne [IntPtr]::Zero) {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($Bstr)
    }
}

$PlainUrl = ($PlainUrl -as [string]).Trim().Trim('"').Trim("'")

if ([string]::IsNullOrWhiteSpace($PlainUrl)) {
    Write-Host ""
    Write-Host "[ERROR] No URL was entered. Nothing was run." -ForegroundColor Red
    exit 1
}

if ($PlainUrl -match '^\s*psql\s+') {
    Write-Host ""
    Write-Host "[ERROR] It looks like you pasted a 'psql' command instead of the database URL." -ForegroundColor Red
    Write-Host "Please copy only the External Database URL starting with postgresql:// or postgres://."
    exit 1
}

if ($PlainUrl -notmatch '^postgres(ql)?(\+psycopg\d?)?://') {
    Write-Host ""
    Write-Host "[ERROR] That does not look like a PostgreSQL URL." -ForegroundColor Red
    Write-Host "Make sure the URL starts with postgresql:// or postgres:// and try again."
    exit 1
}

$env:SOURCE_DATABASE_URL = $PlainUrl
$PlainUrl = $null

try {
    Write-Host ""
    Write-Host "Running read-only pre-migration checks..."
    & node $MigrateScript
    $PreExit = $LASTEXITCODE

    if ($PreExit -ne 0) {
        Write-Host ""
        Write-Host "[STOPPED] Pre-migration check failed (exit code $PreExit). No data was modified." -ForegroundColor Yellow
        exit $PreExit
    }

    if (-not $Execute) {
        Write-Host ""
        Write-Host "Pre-migration check succeeded. Zero records were written or changed." -ForegroundColor Green
        Write-Host "When you are ready to copy the data to Neon, run:"
        Write-Host "  powershell -ExecutionPolicy Bypass -File .\backend\run_migration.ps1 -Execute"
        exit 0
    }

    Write-Host ""
    $Confirm = Read-Host -Prompt "Type YES (in capital letters) to copy these records into Neon now"
    if ($Confirm -cne "YES") {
        Write-Host "Migration cancelled. Neon was not modified." -ForegroundColor Yellow
        exit 0
    }

    Write-Host ""
    Write-Host "Starting atomic Render PostgreSQL -> Neon transfer..."
    & node $MigrateScript --execute
    $ExecExit = $LASTEXITCODE
    if ($ExecExit -ne 0) {
        Write-Host ""
        Write-Host "[ERROR] Migration failed and was rolled back cleanly. No partial data was written." -ForegroundColor Red
        exit $ExecExit
    }

    Write-Host ""
    Write-Host "Running post-migration verification against Neon..."
    & node (Join-Path $BackendDir "verify_postgres.js")
    exit $LASTEXITCODE
} finally {
    Clear-SourceUrl
}
