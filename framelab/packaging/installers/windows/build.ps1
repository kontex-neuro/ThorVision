<#
.SYNOPSIS
Builds the FrameLab Windows installer from a setup kit.

.DESCRIPTION
Stages the pinned Node.js runtime beside the setup kit (stage.py), then compiles FrameLab.iss with
Inno Setup 6. Prints the path of the installer. Needs Python 3.9 or newer and Inno Setup 6.3 or newer.

.PARAMETER Handoff
Setup kit folder written by build-package.py.

.PARAMETER NodeArchive
Official Node.js Windows x64 ZIP, as pinned in node-runtime.json.

.PARAMETER OutputDir
Folder for the installer. The staged files go to its "stage" subfolder, which must not exist yet.

.PARAMETER NodeRuntime
Pinned runtime record to use instead of node-runtime.json.

.PARAMETER SignCommand
Inno Setup sign tool command that signs the installer and its uninstaller during the build.
Write $q for a quotation mark and $f for the file to sign.
#>
param(
  [Parameter(Mandatory)][string]$Handoff,
  [Parameter(Mandatory)][string]$NodeArchive,
  [Parameter(Mandatory)][string]$OutputDir,
  [string]$NodeRuntime,
  [string]$SignCommand
)
$ErrorActionPreference = 'Stop'

$OutputDir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDir)
$stage = Join-Path $OutputDir 'stage'
$stageArgs = @((Join-Path $PSScriptRoot '..\stage.py'), '--platform', 'windows-x64', '--handoff', $Handoff,
  '--node-archive', $NodeArchive, '--output', $stage)
if ($NodeRuntime) { $stageArgs += @('--node-runtime', $NodeRuntime) }
$staged = & python @stageArgs
if ($LASTEXITCODE) { throw "Staging failed with exit code $LASTEXITCODE." }
$info = ($staged -join "`n") | ConvertFrom-Json
# Inno Setup opens every staged file by its full path. Windows opens at most 259 characters unless
# long paths are enabled, and the failure is otherwise reported without naming the file.
if ($stage.Length + 1 + $info.longestPathLength -gt 259) {
  throw "The output folder path is too long: $stage plus the longest staged path ($($info.longestPathLength) characters) exceeds 259 characters. Choose a shorter -OutputDir."
}

$iscc = (Get-Command 'iscc.exe' -ErrorAction SilentlyContinue).Source
if (-not $iscc) {
  $iscc = @("${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe", "$env:ProgramFiles\Inno Setup 6\ISCC.exe") |
    Where-Object { Test-Path $_ } | Select-Object -First 1
}
if (-not $iscc) { throw 'Inno Setup 6 (ISCC.exe) was not found.' }

$isccArgs = @('/Q', "/DAppVersion=$($info.version)", "/DStageDir=$stage", "/DOutputDir=$OutputDir",
  "/DLongestPath=$($info.longestPathLength)")
if ($SignCommand) { $isccArgs += @('/DSignToolName=framelab', "/Sframelab=$SignCommand") }
& $iscc @isccArgs (Join-Path $PSScriptRoot 'FrameLab.iss') | Out-Host
if ($LASTEXITCODE) { throw "Inno Setup failed with exit code $LASTEXITCODE." }

$installer = Join-Path $OutputDir "FrameLab-Agent-$($info.version)-windows-x64.exe"
if (-not (Test-Path $installer)) { throw "Inno Setup did not write $installer." }
Write-Output $installer
