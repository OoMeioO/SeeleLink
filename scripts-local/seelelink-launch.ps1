# SeeleLink launcher (run via shortcut with -WindowStyle Hidden)
# If the app is already running -> ask it via Control API to show/focus its window.
# Otherwise -> start a fresh instance.
$ErrorActionPreference = 'SilentlyContinue'
$exe = 'D:\workspace\workspace\projects\seelelink\release\win-unpacked\SeeleLink.exe'

$client = New-Object System.Net.Sockets.TcpClient
$async = $client.BeginConnect('127.0.0.1', 9380, $null, $null)
$connected = $async.AsyncWaitHandle.WaitOne(600) -and $client.Connected

if ($connected) {
  try {
    $payload = ("{`"cmd`":`"app:show`"}" + [char]10)
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($payload)
    $stream = $client.GetStream()
    $stream.Write($bytes, 0, $bytes.Length)
    $stream.Flush()
    Start-Sleep -Milliseconds 300
  } catch {}
  $client.Close()
  exit 0
}

$client.Close()
Start-Process -FilePath $exe -WorkingDirectory (Split-Path -Parent $exe)
