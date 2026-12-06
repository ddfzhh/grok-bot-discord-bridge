$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
. (Join-Path $root 'Credential.ps1')
$cfg = Get-Content (Join-Path $root 'config.json') -Raw -Encoding UTF8 | ConvertFrom-Json
function Resolve-Cfg([string]$p) { if ([IO.Path]::IsPathRooted($p)) { $p } else { Join-Path $root $p } }
$logs = Join-Path $root 'logs'
New-Item -ItemType Directory -Force -Path $logs | Out-Null
function Write-Launcher([string]$Msg) { Add-Content -Path (Join-Path $logs 'launcher.log') -Value ("{0:o} {1}" -f (Get-Date), $Msg) }

while ($true) {
    try {
        if (-not (Test-Path -LiteralPath (Resolve-Cfg $cfg.webhookSecretFile))) { throw 'webhook-secret.dpapi is missing. Run Save-Webhook-Secret.cmd first.' }
        $env:DISCORD_BOT_TOKEN = Read-Credential (Resolve-Cfg $cfg.tokenFile)
        $env:WEBHOOK_SECRET = Read-Credential (Resolve-Cfg $cfg.webhookSecretFile)
        $out = Join-Path $logs 'bridge-out.log'
        $err = Join-Path $logs 'bridge-err.log'
        $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
        foreach ($f in $out, $err) {
            if (Test-Path $f) { Move-Item -Force $f ($f -replace '\.log$', ".$stamp.log") }
            $base = [IO.Path]::GetFileNameWithoutExtension($f)
            Get-ChildItem $logs -Filter "$base.*.log" | Sort-Object LastWriteTime -Descending | Select-Object -Skip 10 | Remove-Item -Force -ErrorAction SilentlyContinue
        }
        Write-Launcher 'starting node'
        $p = Start-Process -FilePath $cfg.nodePath -ArgumentList 'bridge.mjs' -WorkingDirectory $root -WindowStyle Hidden `
             -RedirectStandardOutput $out -RedirectStandardError $err -Wait -PassThru
        Write-Launcher ("node exited with code {0}" -f $p.ExitCode)
    } catch {
        Write-Launcher ("launcher error: {0}" -f $_.Exception.Message)
    } finally {
        Remove-Item Env:\DISCORD_BOT_TOKEN, Env:\WEBHOOK_SECRET -ErrorAction SilentlyContinue
    }
    Start-Sleep -Seconds 15
}
