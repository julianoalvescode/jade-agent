# Jade CLI launcher for PowerShell (Python 3.10+, standard library only).
$cli = Join-Path $PSScriptRoot '..\cli'
$env:PYTHONPATH = if ($env:PYTHONPATH) { "$cli;$($env:PYTHONPATH)" } else { $cli }
$py = $env:JADE_PYTHON
if (-not $py) {
    foreach ($c in 'py', 'python', 'python3') { if (Get-Command $c -ErrorAction SilentlyContinue) { $py = $c; break } }
}
if (-not $py) { Write-Error 'jade: Python 3.10+ not found'; exit 127 }
if ($py -eq 'py') { & py -3 -m jade_cli @args } else { & $py -m jade_cli @args }
exit $LASTEXITCODE
