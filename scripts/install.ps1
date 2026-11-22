<#
  dsh-auto-workspace —— 安装脚本

  做四件事（每一步都可回退）：
    1. 把本目录下的 dsh-auto-workspace 复制到 <DSH>\local-plugins\（已存在则先改名备份）
    2. 备份 <profile>\package.json
    3. 在 profile 里登记这个 bundle（dependencies 的 link: + dsh.profile.bundles）
    4. 跑一次 pnpm install，让 profile 的 node_modules 建出符号链接

  用法：
    pwsh -File install.ps1                 # 默认 profile=desktop，自动找 DSH 数据目录
    pwsh -File install.ps1 -Profile xxx
    pwsh -File install.ps1 -DshHome D:\.dsh
    pwsh -File install.ps1 -DryRun         # 只看会做什么，不动任何文件

  装完重启 DSH 生效。卸载用同目录的 uninstall.ps1。
#>
[CmdletBinding()]
param(
  [string]$DshHome,
  [string]$Profile = 'desktop',
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

$PackageName = 'dsh-auto-workspace'
$Here = Split-Path -Parent $MyInvocation.MyCommand.Path
# 兼容两种布局：
#   1) 仓库布局 —— 本脚本在 <repo>/scripts/，插件文件就在仓库根（package.json 与 lib/ 平级）
#   2) 便携包布局 —— 本脚本在包根，插件在 <包根>/dsh-auto-workspace/
$Source = Join-Path $Here $PackageName
if (-not (Test-Path (Join-Path $Source 'package.json'))) {
  $repoRoot = Split-Path $Here -Parent
  if (Test-Path (Join-Path $repoRoot 'package.json')) { $Source = $repoRoot }
}

function Say([string]$Message) { Write-Host $Message }
function Step([string]$Message) { Write-Host ''; Write-Host "== $Message" -ForegroundColor Cyan }

# ── 0. 定位 DSH 数据目录 ────────────────────────────────────────────────────
if (-not $DshHome) {
  if ($env:DSH_HOME) { $DshHome = $env:DSH_HOME }
  else { $DshHome = Join-Path $env:USERPROFILE '.dsh' }
}
if (-not (Test-Path $DshHome)) {
  throw "找不到 DSH 数据目录：$DshHome`n先启动一次 DSH，或用 -DshHome 指定。"
}

# ── 1. 校验源 ──────────────────────────────────────────────────────────────
if (-not (Test-Path (Join-Path $Source 'package.json'))) {
  throw "找不到 $Source\package.json —— 请把解压出来的整个目录一起拷贝过来。"
}
$manifest = Get-Content (Join-Path $Source 'package.json') -Raw | ConvertFrom-Json
if ($manifest.name -ne $PackageName) {
  throw "package.json 里的 name 是 '$($manifest.name)'，期望 '$PackageName'。"
}

# ── 2. 定位 profile ────────────────────────────────────────────────────────
$ProfilesRoot = Join-Path $DshHome 'profiles'
$ProfileDir = Join-Path $ProfilesRoot $Profile
if (-not (Test-Path $ProfileDir)) {
  $candidates = @(Get-ChildItem $ProfilesRoot -Directory -ErrorAction SilentlyContinue)
  if ($candidates.Count -eq 1) {
    $Profile = $candidates[0].Name
    $ProfileDir = $candidates[0].FullName
    Say "未找到 profile '$($Profile)'，改用唯一的 profile：$Profile"
  } else {
    $names = ($candidates | ForEach-Object { $_.Name }) -join ', '
    throw "找不到 profile 目录：$ProfileDir`n现有 profile：$names`n用 -Profile 指定其中一个。"
  }
}
$ProfileJson = Join-Path $ProfileDir 'package.json'
if (-not (Test-Path $ProfileJson)) { throw "profile 里没有 package.json：$ProfileJson" }

# ── 3. 定位目标插件目录 ────────────────────────────────────────────────────
$LocalPlugins = Join-Path $DshHome 'local-plugins'
$Target = Join-Path $LocalPlugins $PackageName
$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'

Say "DSH 数据目录 : $DshHome"
Say "profile      : $Profile"
Say "插件安装到   : $Target"

if ($DryRun) { Say ''; Say '（-DryRun：只显示计划，不修改任何文件）' }

# ── 4. 复制插件 ────────────────────────────────────────────────────────────
Step '复制插件文件'
if (Test-Path $Target) {
  # 备份名要唯一：同一秒内跑两次时，Move-Item 到已存在目录会把源目录塞进去
  $TargetBackup = "$Target.bak-$Stamp"
  $n = 1
  while (Test-Path $TargetBackup) { $TargetBackup = "$Target.bak-$Stamp-$n"; $n++ }
  Say "已存在同名目录，先备份为：$(Split-Path -Leaf $TargetBackup)"
  if (-not $DryRun) { Move-Item $Target $TargetBackup }
}
if (-not $DryRun) {
  New-Item -ItemType Directory -Path $Target -Force | Out-Null
  # 只复制插件运行时需要的文件 —— 仓库里还有 docs/ scripts/ .git/ 等，不该塞进插件目录
  foreach ($item in @('package.json', 'cordis.patch.yml', 'icon.svg', 'README.md', 'LICENSE', 'lib', 'locale')) {
    $srcItem = Join-Path $Source $item
    if (Test-Path $srcItem) { Copy-Item $srcItem -Destination $Target -Recurse -Force }
  }
}
Say "已复制 $((Get-ChildItem $Target -Recurse -File -ErrorAction SilentlyContinue).Count) 个文件"

# ── 5. 登记进 profile ──────────────────────────────────────────────────────
Step '登记 bundle'
$ProfileBackup = "$ProfileJson.bak-autoworkspace-$Stamp"
$m = 1
while (Test-Path $ProfileBackup) { $ProfileBackup = "$ProfileJson.bak-autoworkspace-$Stamp-$m"; $m++ }
if (-not $DryRun) {
  Copy-Item $ProfileJson $ProfileBackup
  Say "profile package.json 已备份为：$(Split-Path -Leaf $ProfileBackup)"
} else {
  Say "（-DryRun：本应备份为 $(Split-Path -Leaf $ProfileBackup)，实际未改动任何文件）"
}

$json = Get-Content $ProfileJson -Raw | ConvertFrom-Json
# link: 用正斜杠（pnpm 在 Windows 上也认这种写法，且和 DSH 自己写出来的一致）
$linkSpec = 'link:' + ($Target -replace '\\', '/')

if (-not $json.dsh) { $json | Add-Member -NotePropertyName dsh -NotePropertyValue ([pscustomobject]@{}) }
if (-not $json.dsh.profile) {
  $json.dsh | Add-Member -NotePropertyName profile -NotePropertyValue ([pscustomobject]@{ bundles = @() })
}
$bundles = @($json.dsh.profile.bundles)
if ($bundles -contains $PackageName) {
  Say "dsh.profile.bundles 里已有 $PackageName"
} else {
  $json.dsh.profile.bundles = @($bundles + $PackageName)
  Say "已加入 dsh.profile.bundles：$PackageName"
}

if (-not $json.dependencies) {
  $json | Add-Member -NotePropertyName dependencies -NotePropertyValue ([pscustomobject]@{})
}
$existing = $json.dependencies.PSObject.Properties[$PackageName]
if ($existing) {
  if ($existing.Value -ne $linkSpec) {
    Say "dependencies 里已有 $PackageName（$($existing.Value)），更新为：$linkSpec"
    $json.dependencies.$PackageName = $linkSpec
  } else {
    Say "dependencies 里已指向正确路径"
  }
} else {
  $json.dependencies | Add-Member -NotePropertyName $PackageName -NotePropertyValue $linkSpec
  Say "已加入 dependencies：$PackageName -> $linkSpec"
}

if (-not $DryRun) {
  $json | ConvertTo-Json -Depth 20 | Set-Content -Path $ProfileJson -Encoding utf8
}

# ── 6. pnpm install ────────────────────────────────────────────────────────
Step '建立依赖链接（pnpm install）'
$RuntimeRoot = Join-Path $DshHome 'dsh-runtimes'
$nodeExe = Get-ChildItem $RuntimeRoot -Recurse -Filter 'node.exe' -ErrorAction SilentlyContinue |
  Where-Object { $_.FullName -match '\\node\\bin\\node\.exe$' } | Select-Object -First 1 -ExpandProperty FullName
$pnpmMjs = Get-ChildItem $RuntimeRoot -Recurse -Filter 'pnpm.mjs' -ErrorAction SilentlyContinue |
  Select-Object -First 1 -ExpandProperty FullName

if ($DryRun) {
  if ($nodeExe -and $pnpmMjs) {
    Say "会执行：`"$nodeExe`" `"$pnpmMjs`" install  （工作目录：$ProfileDir）"
  } else {
    Say "（本机上没找到 DSH 自带的 node/pnpm —— 真跑时会提示你去插件页启用一次）"
  }
} elseif (-not $nodeExe -or -not $pnpmMjs) {
  Say '找不到 DSH 自带的 node/pnpm。' -ForegroundColor Yellow
  Say '请打开 DSH → 设置 → 插件，在列表里找到 dsh-auto-workspace 并启用一次（那会替你跑安装）。'
} else {
  Say "node: $nodeExe"
  Say "pnpm: $pnpmMjs"
  Push-Location $ProfileDir
  try {
    & $nodeExe $pnpmMjs install
    if ($LASTEXITCODE -ne 0) {
      Say "pnpm install 退出码 $LASTEXITCODE（如果只是网络/registry 问题，可在插件页里再点一次启用）" -ForegroundColor Yellow
    } else {
      Say 'pnpm install 完成'
    }
  } finally {
    Pop-Location
  }
}

Step '完成'
Say '下一步：完全退出并重新启动 DSH（宿主半区的改动必须重启才生效）。'
Say "回退：pwsh -File uninstall.ps1   （或把 $(Split-Path -Leaf $ProfileBackup) 覆盖回 package.json）"
