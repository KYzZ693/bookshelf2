# Starts the Ollama server the way the Librarian's local model needs it on a 6 GB laptop GPU.
# Run it in its own PowerShell window and leave that window open:  .\scripts\chat-local\start-ollama.ps1
#
# - OLLAMA_FLASH_ATTENTION=1 + OLLAMA_KV_CACHE_TYPE=q8_0 halve the memory the conversation needs,
#   which is what lets qwen3:8b keep 33 of its 37 layers on the RTX 4050.
# - OLLAMA_MODELS points at D:, where the models are (C: is nearly full).
# - The Ollama desktop app is stopped first: its own server does not start on this machine, and two
#   servers cannot share port 11434.
# These settings last only for this window; nothing is changed system-wide.

$ErrorActionPreference = 'Stop'
$exe = 'D:\Ollama\ollama.exe'
if (-not (Test-Path $exe)) { throw "Ollama not found at $exe" }

Get-Process 'ollama app', 'ollama' -ErrorAction SilentlyContinue | Stop-Process -Force -Confirm:$false
Start-Sleep -Seconds 1

$env:OLLAMA_MODELS = 'D:\Ollama\models'
$env:OLLAMA_FLASH_ATTENTION = '1'
$env:OLLAMA_KV_CACHE_TYPE = 'q8_0'
$env:OLLAMA_HOST = '127.0.0.1:11434'   # localhost only: Ollama has no password, never expose it

Write-Host 'Ollama for the Librarian: models on D:, flash attention on, 8-bit KV cache. Leave this window open.'
& $exe serve
