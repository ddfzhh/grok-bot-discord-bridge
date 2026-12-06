if (-not ('System.Security.Cryptography.ProtectedData' -as [type])) { Add-Type -AssemblyName System.Security }

function Protect-Credential([string]$Value) {
    $bytes = [Text.Encoding]::Unicode.GetBytes($Value)
    try {
        $blob = [Security.Cryptography.ProtectedData]::Protect($bytes,$null,'CurrentUser')
        return [BitConverter]::ToString($blob).Replace('-','').ToLowerInvariant()
    } finally { [Array]::Clear($bytes,0,$bytes.Length) }
}

function Read-Credential([string]$Path) {
    $hex = [IO.File]::ReadAllText($Path).Trim()
    if ($hex -notmatch '^(?:[0-9a-fA-F]{2})+$') { throw 'Invalid encrypted credential format.' }
    $blob = [byte[]]::new($hex.Length / 2)
    for ($i=0; $i -lt $blob.Length; $i++) { $blob[$i] = [Convert]::ToByte($hex.Substring(2*$i,2),16) }
    $bytes = [Security.Cryptography.ProtectedData]::Unprotect($blob,$null,'CurrentUser')
    try { return [Text.Encoding]::Unicode.GetString($bytes) }
    finally { [Array]::Clear($bytes,0,$bytes.Length) }
}
