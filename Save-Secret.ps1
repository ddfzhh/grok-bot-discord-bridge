param([Parameter(Mandatory)][ValidateSet('webhook','discord-token')][string]$Kind)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
. (Join-Path $PSScriptRoot 'Credential.ps1')
$cfg = Get-Content (Join-Path $PSScriptRoot 'config.json') -Raw -Encoding UTF8 | ConvertFrom-Json
function Resolve-Cfg([string]$p) { if ([IO.Path]::IsPathRooted($p)) { $p } else { Join-Path $PSScriptRoot $p } }

if ($Kind -eq 'webhook') {
    $target = Resolve-Cfg $cfg.webhookSecretFile
    $title  = 'Discord bridge - save webhook secret'
    $prompt = "Paste the webhook secret your agent uses to verify requests."
} else {
    $target = Resolve-Cfg $cfg.tokenFile
    $title  = 'Discord bridge - save Discord bot token'
    $prompt = "Paste the Discord bot token (Developer Portal > Bot > Reset Token). An existing file is backed up first."
}

$form = New-Object Windows.Forms.Form
$form.Text = $title; $form.StartPosition = 'CenterScreen'; $form.Size = New-Object Drawing.Size(560,260)
$form.FormBorderStyle = 'FixedDialog'; $form.MaximizeBox = $false; $form.TopMost = $true
$label = New-Object Windows.Forms.Label; $label.Text = $prompt; $label.Location = '15,15'; $label.Size = '520,70'
$box = New-Object Windows.Forms.TextBox; $box.UseSystemPasswordChar = $true; $box.Location = '15,95'; $box.Size = '520,25'
$ok = New-Object Windows.Forms.Button; $ok.Text = 'Save'; $ok.Location = '15,140'; $ok.Size = '130,36'
$cancel = New-Object Windows.Forms.Button; $cancel.Text = 'Cancel'; $cancel.Location = '160,140'; $cancel.Size = '130,36'
$cancel.Add_Click({ $form.Close() })
$ok.Add_Click({
    $v = $box.Text.Trim()
    if ($v.Length -lt 16 -or $v -match '\s') { [Windows.Forms.MessageBox]::Show('That does not look right (too short or contains spaces). Please copy it again.','Discord bridge') | Out-Null; return }
    if ($Kind -eq 'discord-token' -and $v -notmatch '^[\w-]{20,}\.[\w-]{4,}\.[\w-]{20,}$') { [Windows.Forms.MessageBox]::Show('That does not look like a Discord bot token (it has two dots). Please copy it again.','Discord bridge') | Out-Null; return }
    try {
        New-Item -ItemType Directory -Force -Path (Split-Path $target) | Out-Null
        if (Test-Path -LiteralPath $target) { Copy-Item -LiteralPath $target ($target + '.bak-' + (Get-Date -Format 'yyyyMMdd-HHmmss')) }
        [IO.File]::WriteAllText($target, (Protect-Credential $v))
        if ((Read-Credential $target) -ne $v) { throw 'Round-trip check failed.' }
        $box.Text = ''; $v = $null
        [Windows.Forms.MessageBox]::Show('Saved (encrypted, this Windows account only).','Discord bridge') | Out-Null
        $form.Close()
    } catch { [Windows.Forms.MessageBox]::Show("Save failed: $($_.Exception.Message)",'Discord bridge') | Out-Null }
})
$form.Controls.AddRange(@($label,$box,$ok,$cancel)); $form.AcceptButton = $ok
[void]$form.ShowDialog()
