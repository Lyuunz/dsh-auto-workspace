<#
  dsh-auto-workspace —— 卸载脚本（install.ps1 的逆操作）

    1. 从 profile 的 dsh.profile.bundles 里移除
    2. 从 dependencies 里移除
    3. 跑一次 pnpm install 清掉链接
    4. 把插件目录改名成 .removed-<时间>（不直接删，方便反悔）

  用法：
    pwsh -File uninstall.ps1
    pwsh -File uninstall.ps1 -Profile xxx -DryRun

  注意：不会删除你的会话数据，也不会删除 ~\.dsh\workspaces 下的时间目录。
#>
[CmdletBinding()]
param(
  [string]$DshHome,
  [string]$Profile = 'desktop',
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

$PackageName = 'dsh-auto-workspace'
function Say([string]$Message) { Write-Host $Message }
function Step([string]$Message) { Write-Host ''; Write-Host "== $Message" -ForegroundColor Cyan }

if (-not $DshHome) {
  if ($env:DSH_HOME) { $DshHome = $env:DSH_HOME }
  else { $DshHome = Join-Path $env:USERPROFILE '.dsh' }
}
if (-not (Test-Path $DshHome)) { throw "找不到 DSH 数据目录：$DshHome" }

$ProfileDir = Join-Path (Join-Path $DshHome 'profiles') $Profile
if (-not (Test-Path $ProfileDir)) {
  $candidates = @(Get-ChildItem (Join-Path $DshHome 'profiles') -Directory -ErrorAction SilentlyContinue)
  if ($candidates.Count -eq 1) { $ProfileDir = $candidates[0].FullName; $Profile = $candidates[0].Name }
  else { throw "找不到 profile：$ProfileDir（用 -Profile 指定）" }
}
$ProfileJson = Join-Path $ProfileDir 'package.json'
$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'

Say "profile: $Profile"

Step '从 profile 移除登记'
$json = Get-Content $ProfileJson -Raw | ConvertFrom-Json
$bundles = @($json.dsh.profile.bundles) | Where-Object { $_ -ne $PackageName }
$json.dsh.profile.bundles = @($bundles)
Say "dsh.profile.bundles 现有：$($bundles -join ', ')"

if ($json.dependencies -and $json.dependencies.PSObject.Properties[$PackageName]) {
  $json.dependencies.PSObject.Properties.Remove($PackageName)
  Say "已从 dependencies 移除 $PackageName"
}

if ($DryRun) {
  Say '（-DryRun：未写入）'
} else {
  Copy-Item $ProfileJson "$ProfileJson.bak-uninstall-$Stamp"
  $json | ConvertTo-Json -Depth 20 | Set-Content -Path $ProfileJson -Encoding utf8
  Say "已写入（备份：package.json.bak-uninstall-$Stamp）"
}

Step '回收插件目录'
$Target = Join-Path (Join-Path $DshHome 'local-plugins') $PackageName
if (Test-Path $Target) {
  if ($DryRun) { Say "会改名：$Target -> $Target.removed-$Stamp" }
  else { Move-Item $Target "$Target.removed-$Stamp"; Say "已改名为 $PackageName.removed-$Stamp" }
} else {
  Say '插件目录不存在，跳过'
}

Step '清依赖链接（pnpm install）'
$RuntimeRoot = Join-Path $DshHome 'dsh-runtimes'
$nodeExe = Get-ChildItem $RuntimeRoot -Recurse -Filter 'node.exe' -ErrorAction SilentlyContinue |
  Where-Object { $_.FullName -match '\\node\\bin\\node\.exe$' } | Select-Object -First 1 -ExpandProperty FullName
$pnpmMjs = Get-ChildItem $RuntimeRoot -Recurse -Filter 'pnpm.mjs' -ErrorAction SilentlyContinue |
  Select-Object -First 1 -ExpandProperty FullName
if ($DryRun) {
  Say "会执行：`"$nodeExe`" `"$pnpmMjs`" install"
} elseif ($nodeExe -and $pnpmMjs) {
  Push-Location $ProfileDir
  try { & $nodeExe $pnpmMjs install } finally { Pop-Location }
} else {
  Say '找不到 DSH 自带的 node/pnpm，跳过（重启 DSH 后不影响残留链接的正确性，只是文件还在）' -ForegroundColor Yellow
}

Step '完成'
Say '重新启动 DSH 即恢复官方侧栏。'
