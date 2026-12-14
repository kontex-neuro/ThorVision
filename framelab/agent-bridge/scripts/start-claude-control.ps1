param(
    [Parameter(Mandatory = $true)][string]$Workspace,
    [string]$Camera = '',
    [string]$ClaudeExecutable = 'claude'
)
$ErrorActionPreference = 'Stop'
$bridgeRoot = Split-Path -Parent $PSScriptRoot
$pluginRoot = Join-Path $bridgeRoot 'plugins/thorvision-framelab'
if (-not (Test-Path -LiteralPath (Join-Path $bridgeRoot 'dist/tools/server.js'))) {
    throw 'Build agent-bridge first: npm ci, then npm run build.'
}
$versionOutput = & $ClaudeExecutable --version
if ($LASTEXITCODE -ne 0 -or "$versionOutput" -notmatch '(\d+\.\d+\.\d+)') {
    throw 'Claude Code was not found. Install it from Anthropic, sign in, then run this launcher again.'
}
if ([version]$Matches[1] -lt [version]'2.1.312') {
    throw "This mod requires Claude Code 2.1.312 or newer. Found: $versionOutput. Pass -ClaudeExecutable to use a newer installation."
}
# The device is reached only through ThorVision Desktop. Start it and connect the device there.
$envBefore = @{}
foreach ($name in @('THORVISION_WORKSPACE','THORVISION_FRAMELAB_URL','THORVISION_EXTENSIONS_URL','THORVISION_CAMERA','THORVISION_SDK_SNAPSHOT')) {
    $envBefore[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}
try {
    # A device address left in the environment would be refused by the server; clear it.
    $env:THORVISION_FRAMELAB_URL = $null
    $env:THORVISION_EXTENSIONS_URL = $null
    New-Item -ItemType Directory -Force -Path $Workspace | Out-Null
    $env:THORVISION_WORKSPACE = (Resolve-Path -LiteralPath $Workspace).Path
    $env:THORVISION_CAMERA = $Camera
    $env:THORVISION_SDK_SNAPSHOT = Join-Path $bridgeRoot 'sdk-snapshot'
    Write-Host 'ThorVision FrameLab: start ThorVision Desktop and connect the device there. /framelab brings the FrameLab panel forward in ThorVision Desktop.'
    Write-Host 'Sign-in and billing use the account configured in Claude Code.'
    Push-Location $Workspace
    try {
        # Authoring uses only ThorVision MCP and Read. Shell/HTTP tools are not
        # supplied to the model. Human controls are in ThorVision Desktop.
        & $ClaudeExecutable --plugin-dir $pluginRoot --tools Read --allowedTools 'mcp__plugin_framelab_framelab__*'
    } finally { Pop-Location }
} finally {
    foreach ($name in $envBefore.Keys) { [Environment]::SetEnvironmentVariable($name, $envBefore[$name], 'Process') }
}
