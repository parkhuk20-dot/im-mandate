# 시연 환경 띄우기(전부 모의). Windows PowerShell용. 맥·리눅스는 scripts/demo.sh를 쓴다.
#   .\scripts\demo.ps1              켜기. 블록체인이 이미 켜져 있으면 그대로 두고 기록을 이어 쓴다.
#   .\scripts\demo.ps1 -Fresh       처음부터. 블록체인과 기록을 모두 지운다.
#   .\scripts\demo.ps1 stop         앱·은행·가맹점·에이전트만 끈다.
#   .\scripts\demo.ps1 stop -All    블록체인까지 모두 끈다.
# 포트: 체인 8546, 가맹점 8801~8804, 게이트웨이 8790, 에이전트 8795, 앱 5183.
param([Parameter(Position = 0)][string]$Command = "", [switch]$Fresh, [switch]$All)
$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")
$Logs = ".demo-logs"
New-Item -ItemType Directory -Force -Path $Logs | Out-Null
if (-not $env:ANCHOR_RPC_URL) { $env:ANCHOR_RPC_URL = "http://127.0.0.1:8546" }

function Test-Port([int]$Port) {
  try { $c = New-Object Net.Sockets.TcpClient; $c.Connect("127.0.0.1", $Port); $c.Close(); return $true }
  catch { return $false }
}
function Wait-Port([int]$Port) {
  for ($i = 0; $i -lt 60; $i++) { if (Test-Port $Port) { return }; Start-Sleep -Milliseconds 500 }
  Write-Error "포트 $Port 대기 실패. $Logs 를 확인한다"
}
function Stop-Pids([string]$File) {
  if (Test-Path $File) {
    Get-Content $File | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }
    Remove-Item $File -Force
  }
}
function Stop-Services { Stop-Pids "$Logs\pids" }
function Stop-Chain { Stop-Pids "$Logs\chain.pid" }
# 로그 파일로 돌리고 PID를 남긴다. npm·npx는 윈도우에서 .cmd 라서 그대로 적는다.
function Start-Bg([string]$Name, [string]$File, [string[]]$Args, [string]$Dir = ".") {
  $p = Start-Process -FilePath $File -ArgumentList $Args -WorkingDirectory $Dir -NoNewWindow -PassThru `
    -RedirectStandardOutput "$Logs\$Name.log" -RedirectStandardError "$Logs\$Name.err.log"
  Add-Content "$Logs\pids" $p.Id
  return $p
}

if ($Command -eq "stop") {
  Stop-Services
  if ($All) { Stop-Chain; Write-Host "모두 껐다(다음에 켜면 기록이 초기화된다)" }
  else { Write-Host "껐다. 블록체인은 켜 둬서 다음에 켜면 기록이 남아 있다(모두 끄려면 stop -All)" }
  exit 0
}
Stop-Services

$chainAlive = (Test-Path "$Logs\chain.pid") -and (Get-Process -Id (Get-Content "$Logs\chain.pid") -ErrorAction SilentlyContinue) -and (Test-Port 8546)
if ($Fresh -or -not $chainAlive -or -not (Test-Path "ledger\data\chain.json")) {
  if ($Fresh) { Write-Host "처음부터 시작한다(기록을 지운다)" }
  else { Write-Host "블록체인 서버가 꺼져 있어 새로 시작한다(이전 기록은 이어 쓸 수 없어 지운다)" }
  Stop-Chain
  Remove-Item -Recurse -Force gateway\data, ledger\data -ErrorAction SilentlyContinue
  $chain = Start-Process -FilePath "npx.cmd" -ArgumentList @("hardhat", "node", "--port", "8546") `
    -WorkingDirectory "ledger\chain" -NoNewWindow -PassThru `
    -RedirectStandardOutput "$Logs\chain.log" -RedirectStandardError "$Logs\chain.err.log"
  Set-Content "$Logs\chain.pid" $chain.Id
  Wait-Port 8546
  # 포트가 열려도 노드가 RPC를 받기까지 잠깐 걸릴 수 있어 몇 번 다시 시도한다
  $ok = $false
  for ($n = 0; $n -lt 10; $n++) {
    & node ledger\scripts\deploy.ts
    if ($LASTEXITCODE -eq 0) { $ok = $true; break }
    Start-Sleep -Seconds 1
  }
  if (-not $ok) { Write-Error "배포 실패. $Logs\chain.log 를 확인한다" }
}
else { Write-Host "켜져 있는 블록체인과 이전 기록을 이어서 쓴다(처음부터 하려면 -Fresh)" }

# 분쟁 판정 화면이 "알려진 레지스트리 주소"만 읽도록 앱에 알려 준다
$address = (Get-Content "ledger\data\chain.json" | ConvertFrom-Json).address
Set-Content "app\.env.local" "VITE_REGISTRY_ADDRESS=$address"

Start-Bg merchants "node" @("merchants\src\server.ts") | Out-Null; Wait-Port 8804
Start-Bg gateway   "node" @("gateway\src\server.ts")   | Out-Null; Wait-Port 8790
# 셸에서 물려받은 ANTHROPIC_*(다른 도구가 넣은 BASE_URL 등)가 .env보다 앞서면 키가 엉뚱한 주소로 가 401이 난다.
if (Test-Path ".env") {
  Select-String -Path ".env" -Pattern '^(ANTHROPIC_[A-Z_]+)=' | ForEach-Object {
    Remove-Item "Env:\$($_.Matches[0].Groups[1].Value)" -ErrorAction SilentlyContinue
  }
}
Start-Bg agent "node" @("--env-file-if-exists=.env", "agent\src\server.ts") | Out-Null; Wait-Port 8795
Start-Bg app "npm.cmd" @("--prefix", "app", "run", "dev", "--", "--host", "127.0.0.1", "--port", "5183", "--strictPort") | Out-Null; Wait-Port 5183
Write-Host "준비됨: http://127.0.0.1:5183  (로그 $Logs\, 끄기 .\scripts\demo.ps1 stop)"
