<#
.SYNOPSIS
Serve Windows Time to ThorVision devices over directly connected lab links.

.DESCRIPTION
Configure enables the native Windows Time NTP server provider, sets W32Time to
Automatic startup, starts it, and adds one inbound UDP 123 firewall rule for a
binding: the selected interface, this PC's address on it, the device address and
the W32Time service. The upstream source, domain hierarchy and Group Policy are
used as they are. This script never changes them and never declares the local
clock a reliable source.

Configure succeeds only after `w32tm /resync /rediscover` succeeds and a raw NTP
query to the selected local address on UDP 123 returns a valid synchronized
server reply. The reply must echo the request nonce, use server mode with NTP
version 3 or 4, have leap indicator other than 3 and stratum 1-15, carry fresh
receive and transmit timestamps, have a root distance of at most 15 s, and name
an upstream reference other than the local clock. w32tm output is diagnostic only.
-TimeoutSeconds is one wall-clock budget for resync, raw queries and retries.
Each w32tm.exe call runs hidden, is limited to the remaining budget, and is
killed if it does not finish in time.

One global baseline (W32Time startup and state, NTP server provider) and the list
of bindings are saved in an administrator-protected state file. Global settings
stay configured while any managed binding remains. Restore with the three
binding parameters removes that binding. Restore without them removes all
bindings. The global settings this script changed are restored when the last
binding is removed, and only where they still have the values it set. A binding
whose rule was edited is kept as unresolved and keeps the global settings
configured until it is resolved. The state directory and file must be owned by
Administrators or SYSTEM, must be writable only by them, and must not be or lie
under a reparse point. A new state is written to a durably flushed temporary file
and then replaces the previous one in one step.

Status is read-only and needs no elevation. Configure and Restore require an
elevated session and hold a per-state-directory named mutex for their whole run,
so two runs cannot overwrite each other's baseline or bindings. A second run
waits at most -LockTimeoutSeconds (default 10) and then stops with an
explanation. -WhatIf lists the planned changes without elevation, without
taking the lock and without creating any file.

A shared, always-on lab NTP server is recommended for production. This helper
supports the direct-cable case where the operator's Windows PC is the source.

.EXAMPLE
.\Enable-DeviceNtp.ps1 -InterfaceAlias 'Ethernet 2' -LocalAddress 192.168.177.101 -DeviceAddress 192.168.177.100

.EXAMPLE
.\Enable-DeviceNtp.ps1 -Operation Status

.EXAMPLE
.\Enable-DeviceNtp.ps1 -Operation Restore -InterfaceAlias 'Ethernet 2' -LocalAddress 192.168.177.101 -DeviceAddress 192.168.177.100
#>
[CmdletBinding(SupportsShouldProcess)]
param(
    # The original three parameters keep their names and positions.
    [ipaddress]$LocalAddress,
    [ipaddress]$DeviceAddress,
    [string]$InterfaceAlias,
    [ValidateSet('Configure', 'Status', 'Restore')][string]$Operation = 'Configure',
    [ValidateRange(5, 600)][int]$TimeoutSeconds = 60,
    [switch]$RestoreOnFailure,
    [string]$StateDirectory = (Join-Path $env:ProgramData 'ThorVision-DeviceNtp'),
    # Bounded wait for another Configure/Restore on this PC to finish.
    [ValidateRange(1, 120)][int]$LockTimeoutSeconds = 10,
    # Test seam for the raw UDP exchange: { param($address, [byte[]]$request, $timeoutMs) [byte[]]reply or $null }.
    [Parameter(DontShow)][scriptblock]$NtpExchange,
    # Test seam for w32tm.exe: { param([string[]]$arguments, [double]$timeoutSeconds) @{exitCode; output; timedOut} }.
    [Parameter(DontShow)][scriptblock]$W32tmRunner
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 3.0
$StateDirectory = [IO.Path]::GetFullPath($StateDirectory).TrimEnd('\')
$MutexName = 'Global\ThorVision-DeviceNtp-' + (-join ([Security.Cryptography.SHA256]::Create().ComputeHash(
    [Text.Encoding]::UTF8.GetBytes($StateDirectory.ToLowerInvariant()))[0..7] | ForEach-Object { $_.ToString('x2') }))

$Schema = 'thorvision.windows-device-ntp/2'
$GroupName = 'ThorVision Device NTP'
$ProviderKey = 'HKLM:\SYSTEM\CurrentControlSet\Services\W32Time\TimeProviders\NtpServer'
$PolicyKey = 'HKLM:\SOFTWARE\Policies\Microsoft\W32Time\TimeProviders\NtpServer'
$StatePath = Join-Path $StateDirectory 'state.json'
$TrustedWriters = @('S-1-5-32-544', 'S-1-5-18')  # BUILTIN\Administrators, LocalSystem
$StartTypes = @('Automatic', 'AutomaticDelayedStart', 'Manual', 'Disabled', 'Boot', 'System')
$MaxRootDistance = 15.0     # Same limit as the device helper's windows source type.
$FreshSeconds = 10.0        # The server is this PC, so its timestamps must be close to the local clock.
$NtpEpoch = [DateTime]::new(1900, 1, 1, 0, 0, 0, [DateTimeKind]::Utc)

function Test-Elevated {
    # Locale-independent: an elevated token carries the High (or System) mandatory label.
    $groups = & whoami.exe /groups /fo csv 2>$null
    return [bool]($groups -match 'S-1-16-12288|S-1-16-16384')
}

function Assert-Elevated([string]$what) {
    if (-not (Test-Elevated)) { throw "Open an elevated PowerShell session to $what." }
}

function Test-UnicastIPv4([ipaddress]$address) {
    return $null -ne $address -and $address.AddressFamily -eq 'InterNetwork' -and -not $address.Equals([ipaddress]::Any) -and
        -not $address.Equals([ipaddress]::Broadcast) -and -not [ipaddress]::IsLoopback($address) -and $address.GetAddressBytes()[0] -lt 224
}

function Get-SelectedBinding([switch]$Required) {
    $given = @($LocalAddress, $DeviceAddress, $InterfaceAlias | Where-Object { $null -ne $_ -and "$_" -ne '' }).Count
    if ($given -eq 0 -and -not $Required) { return $null }
    if ($given -ne 3) { throw 'Give all of -LocalAddress, -DeviceAddress and -InterfaceAlias to select a binding.' }
    foreach ($pair in @(@($LocalAddress, 'LocalAddress'), @($DeviceAddress, 'DeviceAddress'))) {
        if (-not (Test-UnicastIPv4 $pair[0])) { throw "Expected an IPv4 unicast address for -$($pair[1]), got $($pair[0])" }
    }
    if ($LocalAddress.Equals($DeviceAddress)) { throw 'The PC and device need distinct addresses.' }
    $pc = $LocalAddress.IPAddressToString
    $device = $DeviceAddress.IPAddressToString
    return [pscustomobject]@{ name = "ThorVision-DeviceNtp-$pc-$device"; localAddress = $pc; deviceAddress = $device
        interface = $InterfaceAlias; ruleOwned = $false }
}

function Get-RegistryDword([string]$key, [string]$name) {
    $item = Get-ItemProperty -LiteralPath $key -Name $name -ErrorAction SilentlyContinue
    if ($null -eq $item) { return $null }
    return [int]$item.$name
}

function Get-RuleScope([string]$name) {
    $rule = Get-NetFirewallRule -Name $name -ErrorAction SilentlyContinue
    if (-not $rule) { return $null }
    $port = Get-NetFirewallPortFilter -AssociatedNetFirewallRule $rule
    $addresses = Get-NetFirewallAddressFilter -AssociatedNetFirewallRule $rule
    $binding = Get-NetFirewallInterfaceFilter -AssociatedNetFirewallRule $rule
    $service = Get-NetFirewallServiceFilter -AssociatedNetFirewallRule $rule
    return [ordered]@{
        group = [string]$rule.Group; direction = [string]$rule.Direction; action = [string]$rule.Action
        enabled = [string]$rule.Enabled; protocol = [string]$port.Protocol; localPort = ($port.LocalPort -join ',')
        localAddress = ($addresses.LocalAddress -join ','); remoteAddress = ($addresses.RemoteAddress -join ',')
        interface = ($binding.InterfaceAlias -join ','); service = [string]$service.Service
    }
}

function Test-RuleMatches($binding) {
    $actual = Get-RuleScope $binding.name
    if ($null -eq $actual) { return $null }
    $expected = [ordered]@{ group = $GroupName; direction = 'Inbound'; action = 'Allow'; enabled = 'True'; protocol = 'UDP'
        localPort = '123'; localAddress = $binding.localAddress; remoteAddress = $binding.deviceAddress
        interface = $binding.interface; service = 'W32Time' }
    foreach ($key in $expected.Keys) { if ([string]$actual[$key] -cne [string]$expected[$key]) { return $false } }
    return $true
}

# ---- Raw NTP verification -------------------------------------------------------------

function Invoke-UdpNtpExchange([string]$address, [byte[]]$request, [int]$timeoutMs) {
    $local = [ipaddress]::Parse($address)
    $client = [Net.Sockets.UdpClient]::new([Net.IPEndPoint]::new($local, 0))
    try {
        $client.Client.ReceiveTimeout = $timeoutMs
        $server = [Net.IPEndPoint]::new($local, 123)
        $null = $client.Send($request, $request.Length, $server)
        $remote = [Net.IPEndPoint]::new([ipaddress]::Any, 0)
        $reply = $client.Receive([ref]$remote)
        if (-not $remote.Equals($server)) { return $null }
        return , $reply
    } catch [Net.Sockets.SocketException] {
        return $null
    } finally { $client.Dispose() }
}

function Get-NtpTime([byte[]]$data, [int]$offset) {
    $seconds = [double](([uint32]$data[$offset] -shl 24) -bor ([uint32]$data[$offset + 1] -shl 16) -bor
        ([uint32]$data[$offset + 2] -shl 8) -bor [uint32]$data[$offset + 3])
    $fraction = [double](([uint32]$data[$offset + 4] -shl 24) -bor ([uint32]$data[$offset + 5] -shl 16) -bor
        ([uint32]$data[$offset + 6] -shl 8) -bor [uint32]$data[$offset + 7]) / 4294967296.0
    if ($seconds -lt 2147483648.0) { $seconds += 4294967296.0 }  # NTP era 1 starts in 2036.
    return $seconds + $fraction
}

function Test-NtpReply([byte[]]$request, $reply, [DateTime]$now) {
    $result = [ordered]@{ valid = $false; reason = ''; stratum = $null; rootDistance = $null; reference = $null }
    if ($null -eq $reply -or $reply.Length -lt 48) { $result.reason = 'no NTP reply'; return $result }
    $leap = $reply[0] -shr 6; $version = ($reply[0] -shr 3) -band 7; $mode = $reply[0] -band 7; $stratum = [int]$reply[1]
    $result.stratum = $stratum
    $delay = [BitConverter]::ToInt32([byte[]]@($reply[7], $reply[6], $reply[5], $reply[4]), 0)
    $dispersion = [BitConverter]::ToUInt32([byte[]]@($reply[11], $reply[10], $reply[9], $reply[8]), 0)
    # Negative signed root delay counts as zero (as in timesyncd), so it cannot hide dispersion.
    $distance = [Math]::Max(0, $delay) / 65536.0 / 2 + $dispersion / 65536.0
    $result.rootDistance = [Math]::Round($distance, 6)
    $reference = '0x' + (($reply[12..15] | ForEach-Object { $_.ToString('X2') }) -join '')
    $result.reference = $reference
    $nowNtp = ($now - $NtpEpoch).TotalSeconds
    for ($index = 0; $index -lt 8; $index++) {
        if ($reply[24 + $index] -ne $request[40 + $index]) { $result.reason = 'reply does not echo the request nonce'; return $result }
    }
    $receive = Get-NtpTime $reply 32; $transmit = Get-NtpTime $reply 40
    if ($mode -ne 4) { $result.reason = "NTP mode $mode, not server mode 4" }
    elseif ($version -notin 3, 4) { $result.reason = "unsupported NTP version $version" }
    elseif ($leap -eq 3) { $result.reason = 'Windows Time reports that it is not synchronized (leap indicator 3)' }
    elseif ($stratum -lt 1 -or $stratum -gt 15) { $result.reason = "stratum $stratum is not a synchronized server" }
    elseif ($reference -in '0x00000000', '0x4C4F434C') { $result.reason = "reference $reference is not an upstream time source" }
    elseif ((@($reply[32..39]) -ne 0).Count -eq 0 -or (@($reply[40..47]) -ne 0).Count -eq 0) { $result.reason = 'receive or transmit timestamp is zero' }
    elseif ([Math]::Abs($transmit - $nowNtp) -gt $FreshSeconds -or [Math]::Abs($receive - $nowNtp) -gt $FreshSeconds -or $receive -gt $transmit + 0.001) {
        $result.reason = 'receive/transmit timestamps are not fresh' }
    elseif ($distance -gt $MaxRootDistance) { $result.reason = ('root distance {0:N3} s exceeds {1} s' -f $distance, $MaxRootDistance) }
    else { $result.valid = $true }
    return $result
}

function Test-NtpServer([string]$address, [int]$timeoutMs = 1000) {
    $request = [byte[]]::new(48)
    $request[0] = 0x23  # LI 0, version 4, client mode
    $nonce = [byte[]]::new(8)
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($nonce) } finally { $rng.Dispose() }
    [Array]::Copy($nonce, 0, $request, 40, 8)  # Transmit field carries a nonce, not the local clock.
    $exchange = if ($NtpExchange) { $NtpExchange } else { ${function:Invoke-UdpNtpExchange} }
    $reply = & $exchange $address $request ([Math]::Max(50, $timeoutMs))
    return Test-NtpReply $request $reply ([DateTime]::UtcNow)
}

function Invoke-NativeW32tm([string[]]$arguments, [double]$timeoutSeconds) {
    # Hidden window, captured output, and a hard wall-clock bound with kill and cleanup.
    $info = [Diagnostics.ProcessStartInfo]::new((Join-Path ([Environment]::SystemDirectory) 'w32tm.exe'), ($arguments -join ' '))
    $info.UseShellExecute = $false; $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true; $info.RedirectStandardError = $true
    $process = [Diagnostics.Process]::Start($info)
    try {
        $stdout = $process.StandardOutput.ReadToEndAsync(); $stderr = $process.StandardError.ReadToEndAsync()
        $exited = $process.WaitForExit([int][Math]::Max(1, $timeoutSeconds * 1000))
        if (-not $exited) {
            try { $process.Kill($true) } catch { try { $process.Kill() } catch { } }
            $null = $process.WaitForExit(5000)
            return @{ exitCode = $null; output = ''; timedOut = $true }
        }
        $process.WaitForExit()
        return @{ exitCode = $process.ExitCode; output = ($stdout.Result + $stderr.Result).Trim(); timedOut = $false }
    } finally {
        if (-not $process.HasExited) { try { $process.Kill() } catch { } }  # Also on Ctrl+C.
        $process.Dispose()
    }
}

function Invoke-W32tm([string[]]$arguments, [double]$timeoutSeconds) {
    $runner = if ($W32tmRunner) { $W32tmRunner } else { ${function:Invoke-NativeW32tm} }
    return & $runner $arguments ([Math]::Max(0.05, $timeoutSeconds))
}

function Get-W32tmStatus {
    $result = Invoke-W32tm @('/query', '/status') 5
    if ($result.timedOut) { return 'w32tm /query /status did not answer within 5 s' }
    return [string]$result.output
}

function Wait-ServerSynchronized([string]$address, [int]$seconds) {
    # One monotonic budget covers resync, raw queries and pauses: the requested wall time is a hard bound.
    $watch = [Diagnostics.Stopwatch]::StartNew()
    $remaining = { $seconds - $watch.Elapsed.TotalSeconds }
    $resynced = $false
    $check = [ordered]@{ valid = $false; reason = 'no attempt completed' }
    while ((& $remaining) -gt 0) {
        if (-not $resynced) {
            $resync = Invoke-W32tm @('/resync', '/rediscover') (& $remaining)
            $resynced = -not $resync.timedOut -and $resync.exitCode -eq 0
            if (-not $resynced) {
                $check.reason = if ($resync.timedOut) { 'w32tm /resync /rediscover did not finish in time' }
                    else { "w32tm /resync /rediscover failed (exit $($resync.exitCode))" }
            }
        }
        if ($resynced -and (& $remaining) -gt 0) {
            $check = Test-NtpServer $address ([int][Math]::Min(1000, (& $remaining) * 1000))
            if ($check.valid) { return $check }
        }
        $pause = [int][Math]::Min(2000, (& $remaining) * 1000)
        if ($pause -gt 0) { Start-Sleep -Milliseconds $pause }
    }
    return $check
}

function Wait-ServiceRunning([int]$seconds) {
    $watch = [Diagnostics.Stopwatch]::StartNew()
    while ((Get-Service W32Time).Status -ne 'Running') {
        if ($watch.Elapsed.TotalSeconds -ge $seconds) { throw "Windows Time did not start within $seconds s." }
        Start-Sleep -Milliseconds 500
    }
}

# ---- Administrator-protected state ----------------------------------------------------

function Assert-NoRedirection([string]$path) {
    # A junction or symbolic link in any existing parent could redirect the state elsewhere.
    for ($parent = [IO.Path]::GetDirectoryName($path); $parent -and $parent -ne [IO.Path]::GetPathRoot($parent);
            $parent = [IO.Path]::GetDirectoryName($parent)) {
        if ((Test-Path -LiteralPath $parent) -and ((Get-Item -LiteralPath $parent -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "$parent is a reparse point; refusing to keep Windows Time state beneath it. Review it manually."
        }
    }
}

function Assert-ProtectedParents([string]$path) {
    # Parents may allow creating new children (normal ProgramData) but must protect existing children.
    $control = [Security.AccessControl.FileSystemRights]'Delete, DeleteSubdirectoriesAndFiles, ChangePermissions, TakeOwnership'
    for ($parent = [IO.Path]::GetDirectoryName($path); $parent -and $parent -ne [IO.Path]::GetPathRoot($parent);
            $parent = [IO.Path]::GetDirectoryName($parent)) {
        if (-not (Test-Path -LiteralPath $parent)) { continue }
        $acl = Get-Acl -LiteralPath $parent
        $owner = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
        if ($owner -notin $TrustedWriters) {
            throw "$parent is owned by $owner, not Administrators or SYSTEM; use a protected state directory."
        }
        foreach ($rule in $acl.Access) {
            if ($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) { continue }
            $sid = try { $rule.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value } catch { [string]$rule.IdentityReference }
            if ($rule.AccessControlType -eq 'Allow' -and ($rule.FileSystemRights -band $control) -and $sid -notin $TrustedWriters) {
                throw "$parent is writable by $($rule.IdentityReference) in a way that can replace state; use a protected state directory."
            }
        }
    }
}

function Assert-Trusted([string]$path) {
    $item = Get-Item -LiteralPath $path -Force
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw "$path is a reparse point; refusing to trust the Windows Time state. Review it manually."
    }
    $acl = Get-Acl -LiteralPath $path
    # Any owner can rewrite the DACL, so a non-administrator owner makes a read-only ACL meaningless.
    $owner = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
    if ($owner -notin $TrustedWriters) {
        throw "$path is owned by $owner, not Administrators or SYSTEM; refusing to trust the Windows Time state. Review it manually."
    }
    $write = [Security.AccessControl.FileSystemRights]'Write, Delete, ChangePermissions, TakeOwnership, DeleteSubdirectoriesAndFiles'
    foreach ($rule in $acl.Access) {
        $sid = try { $rule.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value } catch { [string]$rule.IdentityReference }
        if ($rule.AccessControlType -eq 'Allow' -and ($rule.FileSystemRights -band $write) -and $sid -notin $TrustedWriters) {
            throw "$path is writable by $($rule.IdentityReference); refusing to trust the Windows Time state. Review it manually."
        }
    }
}

function Assert-StateShape($state) {
    function Assert-Names($object, [string[]]$names, [string]$what) {
        if ($null -eq $object -or $object -isnot [pscustomobject] -or
            (@($object.PSObject.Properties.Name | Sort-Object) -join ',') -cne (@($names | Sort-Object) -join ',')) {
            throw "Malformed $what in $StatePath; refusing to change Windows Time settings."
        }
    }
    Assert-Names $state @('schema', 'baseline', 'owned', 'bindings') 'state'
    if ($state.schema -cne $Schema) { throw "Unrecognized state schema in $StatePath; refusing to change Windows Time settings." }
    Assert-Names $state.baseline @('ntpServerEnabled', 'startType', 'running') 'baseline'
    Assert-Names $state.owned @('ntpServerEnabled', 'startType', 'started') 'ownership'
    $enabled = $state.baseline.ntpServerEnabled
    if (($null -ne $enabled -and $enabled -isnot [int] -and $enabled -isnot [long]) -or $state.baseline.startType -cnotin $StartTypes -or
        $state.baseline.running -isnot [bool] -or @($state.owned.PSObject.Properties.Value | Where-Object { $_ -isnot [bool] }).Count) {
        throw "Malformed baseline or ownership in $StatePath; refusing to change Windows Time settings."
    }
    foreach ($binding in @($state.bindings)) {
        Assert-Names $binding @('name', 'localAddress', 'deviceAddress', 'interface', 'ruleOwned') 'binding'
        $local = $null; $device = $null
        if (-not [ipaddress]::TryParse([string]$binding.localAddress, [ref]$local) -or -not (Test-UnicastIPv4 $local) -or
            -not [ipaddress]::TryParse([string]$binding.deviceAddress, [ref]$device) -or -not (Test-UnicastIPv4 $device) -or
            $binding.name -cne "ThorVision-DeviceNtp-$($binding.localAddress)-$($binding.deviceAddress)" -or
            $binding.interface -isnot [string] -or [string]::IsNullOrWhiteSpace($binding.interface) -or $binding.ruleOwned -isnot [bool]) {
            throw "Malformed binding in $StatePath; refusing to change Windows Time settings."
        }
    }
}

function Read-State {
    Assert-NoRedirection $StateDirectory
    Assert-ProtectedParents $StateDirectory
    if (-not (Test-Path -LiteralPath $StateDirectory)) { return $null }
    Assert-Trusted $StateDirectory
    if (-not (Test-Path -LiteralPath $StatePath)) { return $null }
    Assert-Trusted $StatePath
    try { $state = Get-Content -LiteralPath $StatePath -Raw -Encoding utf8 | ConvertFrom-Json }
    catch { throw "Malformed state in $StatePath; refusing to change Windows Time settings." }
    Assert-StateShape $state
    $state.bindings = @($state.bindings | Where-Object { $null -ne $_ })
    return $state
}

function Save-State($state) {
    # Called only while holding the single-writer lock. The previous valid state stays in place
    # until the complete new file is durably written, then replaces it in one step.
    $administrators = [Security.Principal.SecurityIdentifier]'S-1-5-32-544'
    Assert-NoRedirection $StateDirectory
    Assert-ProtectedParents $StateDirectory
    if (-not (Test-Path -LiteralPath $StateDirectory)) {
        $null = New-Item -ItemType Directory -Path $StateDirectory -WhatIf:$false
        $acl = New-Object Security.AccessControl.DirectorySecurity
        $acl.SetOwner($administrators)
        $acl.SetAccessRuleProtection($true, $false)
        $inherit = [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
        foreach ($entry in @(@('S-1-5-32-544', 'FullControl'), @('S-1-5-18', 'FullControl'), @('S-1-5-32-545', 'ReadAndExecute'))) {
            $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule(
                (New-Object Security.Principal.SecurityIdentifier($entry[0])), $entry[1], $inherit, 'None', 'Allow')))
        }
        Set-Acl -LiteralPath $StateDirectory -AclObject $acl -WhatIf:$false
    }
    Assert-Trusted $StateDirectory
    $temporary = "$StatePath.tmp"
    if ((Test-Path -LiteralPath $temporary) -or (Get-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue)) {
        Assert-Trusted $temporary  # Never follow or reuse a planted link or foreign file.
        [IO.File]::Delete($temporary)  # A leftover from an interrupted write.
    }
    $bytes = [Text.UTF8Encoding]::new($false).GetBytes(($state | ConvertTo-Json -Depth 6))
    $stream = [IO.FileStream]::new($temporary, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None,
        4096, [IO.FileOptions]::WriteThrough)
    try { $stream.Write($bytes, 0, $bytes.Length); $stream.Flush($true) } finally { $stream.Dispose() }
    $security = Get-Acl -LiteralPath $temporary
    $security.SetOwner($administrators)
    Set-Acl -LiteralPath $temporary -AclObject $security -WhatIf:$false
    if (Test-Path -LiteralPath $StatePath) {
        Assert-Trusted $StatePath
        [IO.File]::Replace($temporary, $StatePath, [NullString]::Value)
    } else {
        [IO.File]::Move($temporary, $StatePath)
    }
}

function Update-State($state) {
    # Keep the file while any ownership remains; it is the only record of what this script changed.
    if (@($state.bindings).Count -or $state.owned.ntpServerEnabled -or $state.owned.startType -or $state.owned.started) {
        Save-State $state
    } elseif (Test-Path -LiteralPath $StatePath) {
        Assert-Trusted $StatePath
        [IO.File]::Delete($StatePath)
    }
}

function Enter-WriterLock {
    # One writer per state directory across sessions; released in the caller's finally block.
    $mutex = [Threading.Mutex]::new($false, $MutexName)
    $acquired = $false
    try {
        $acquired = $mutex.WaitOne([TimeSpan]::FromSeconds($LockTimeoutSeconds))
    } catch [Threading.AbandonedMutexException] {
        $acquired = $true  # The previous holder ended without releasing; the state file is still replaced atomically.
        Write-Warning 'A previous Enable-DeviceNtp run ended without releasing its lock; continuing with the saved state.'
    }
    if (-not $acquired) {
        $mutex.Dispose()
        throw ("Another Enable-DeviceNtp Configure or Restore is running for $StateDirectory and did not finish within " +
            "$LockTimeoutSeconds s. Wait for it to finish, then run this command again.")
    }
    return $mutex
}

function Exit-WriterLock($mutex) {
    if ($null -ne $mutex) {
        try { $mutex.ReleaseMutex() } finally { $mutex.Dispose() }
    }
}

function New-State {
    $service = Get-Service W32Time
    return [pscustomobject]@{
        schema = $Schema
        baseline = [pscustomobject]@{ ntpServerEnabled = (Get-RegistryDword $ProviderKey 'Enabled')
            startType = [string]$service.StartType; running = ($service.Status -eq 'Running') }
        owned = [pscustomobject]@{ ntpServerEnabled = $false; startType = $false; started = $false }
        bindings = @()
    }
}

# ---- Restore --------------------------------------------------------------------------

function Remove-BindingRule($binding) {
    # Returns $true when the binding is resolved, $false when its rule was edited and is kept.
    if (-not $binding.ruleOwned) { return $true }  # A matching rule that predates this script stays.
    $ruleState = Test-RuleMatches $binding
    if ($null -eq $ruleState) { return $true }
    if (-not $ruleState) {
        Write-Warning "Kept firewall rule $($binding.name): it was edited after this script added it. Windows Time stays configured until it is resolved."
        return $false
    }
    if ($PSCmdlet.ShouldProcess($binding.name, 'Remove the firewall rule this script added')) { Remove-NetFirewallRule -Name $binding.name }
    return $true
}

function Restore-Globals($state, [hashtable]$which) {
    $service = Get-Service W32Time
    if ($which.ntpServerEnabled -and $state.owned.ntpServerEnabled) {
        if ((Get-RegistryDword $ProviderKey 'Enabled') -eq 1) {
            if ($PSCmdlet.ShouldProcess('Windows Time NTP server provider', "Restore Enabled=$($state.baseline.ntpServerEnabled)")) {
                if ($null -eq $state.baseline.ntpServerEnabled) { Remove-ItemProperty -LiteralPath $ProviderKey -Name Enabled }
                else { Set-ItemProperty -LiteralPath $ProviderKey -Name Enabled -Value ([int]$state.baseline.ntpServerEnabled) -Type DWord }
                $null = Invoke-W32tm @('/config', '/update') 30
            }
        } else { Write-Warning 'Left unchanged: the NTP server provider setting was changed after configuration.' }
        $state.owned.ntpServerEnabled = $false
    }
    if ($which.started -and $state.owned.started) {
        if ($service.Status -eq 'Running' -and $PSCmdlet.ShouldProcess('W32Time', 'Stop the service this script started')) { Stop-Service W32Time }
        $state.owned.started = $false
    }
    if ($which.startType -and $state.owned.startType) {
        if ([string]$service.StartType -eq 'Automatic') {
            if ($PSCmdlet.ShouldProcess('W32Time', "Restore startup type $($state.baseline.startType)")) {
                Set-Service W32Time -StartupType $state.baseline.startType
            }
        } else { Write-Warning 'Left unchanged: the W32Time startup type was changed after configuration.' }
        $state.owned.startType = $false
    }
}

function Invoke-Restore($state, $selected) {
    $targets = @($state.bindings | Where-Object { $null -eq $selected -or $_.name -eq $selected.name })
    if ($null -ne $selected -and -not $targets) {
        Write-Output "Binding $($selected.name) is not managed by this script; nothing to restore for it."
        return
    }
    $targetNames = @($targets | ForEach-Object { $_.name })
    $remaining = @($state.bindings | Where-Object { $_.name -notin $targetNames })
    foreach ($binding in $targets) { if (-not (Remove-BindingRule $binding)) { $remaining += $binding } }
    $state.bindings = @($remaining)
    if (@($state.bindings).Count -eq 0) {
        Restore-Globals $state @{ ntpServerEnabled = $true; started = $true; startType = $true }
    }
    if (-not $WhatIfPreference) { Update-State $state }
    if (@($state.bindings).Count) {
        Write-Output "Windows Time stays configured for $(@($state.bindings).Count) remaining binding(s): $(@($state.bindings | ForEach-Object { $_.name }) -join ', ')."
    } else { Write-Output 'Restored the Windows Time settings this script had changed.' }
}

# ---- Configure ------------------------------------------------------------------------

function Invoke-Configure {
    $binding = Get-SelectedBinding -Required
    $pc = $binding.localAddress; $device = $binding.deviceAddress
    $null = Get-NetIPAddress -AddressFamily IPv4 -InterfaceAlias $InterfaceAlias -IPAddress $pc
    $state = Read-State
    $existing = $null -ne $state
    if (-not $existing) { $state = New-State }
    if ((Get-RegistryDword $PolicyKey 'Enabled') -eq 0) {
        throw 'Group Policy disables the Windows Time NTP server on this PC; ask the domain administrator instead of overriding it.'
    }
    $policyEnabled = (Get-RegistryDword $PolicyKey 'Enabled') -eq 1
    $managed = @($state.bindings | Where-Object { $_.name -eq $binding.name }) | Select-Object -First 1
    $ruleState = Test-RuleMatches $binding
    if ($false -eq $ruleState) { throw "Existing firewall rule $($binding.name) differs from the requested scope; it is left untouched." }
    $service = Get-Service W32Time
    $plan = [ordered]@{
        startType = [string]$service.StartType -ne 'Automatic'
        start = $service.Status -ne 'Running'
        provider = -not $policyEnabled -and (Get-RegistryDword $ProviderKey 'Enabled') -ne 1
        rule = $null -eq $ruleState
        binding = $null -eq $managed
    }
    $actions = @()
    if ($plan.startType) { $actions += 'set W32Time startup to Automatic' }
    if ($plan.start) { $actions += 'start W32Time' }
    if ($plan.provider) { $actions += 'enable the Windows Time NTP server provider' }
    if ($plan.rule) { $actions += "allow UDP 123 from $device to ${pc} on $InterfaceAlias for W32Time only" }
    if ($plan.binding) { $actions += "record binding $($binding.name)" }
    if ($true -eq $ruleState -and -not ($managed -and $managed.ruleOwned)) {
        Write-Warning "Firewall rule $($binding.name) already exists and was not added by this script; Restore keeps it."
    }
    if (-not $PSCmdlet.ShouldProcess("$InterfaceAlias ($pc) for $device",
            'Configure Windows Time: ' + $(if ($actions) { $actions -join '; ' } else { 'no changes; verify synchronized NTP service' }))) { return }

    # Record intended ownership before changing anything, so an interruption is still restorable.
    if ($plan.startType) { $state.owned.startType = $true }
    if ($plan.start -and -not $state.baseline.running) { $state.owned.started = $true }
    if ($plan.provider) { $state.owned.ntpServerEnabled = $true }
    if ($plan.binding) { $managed = $binding; $state.bindings = @($state.bindings) + $binding }
    if ($plan.rule) { $managed.ruleOwned = $true }
    if ($actions) { Save-State $state }  # An unchanged repeat leaves the saved state untouched.
    try {
        if ($plan.startType) { Set-Service W32Time -StartupType Automatic }
        if ($plan.start) { Start-Service W32Time }
        Wait-ServiceRunning 30
        if ($plan.provider) {
            Set-ItemProperty -LiteralPath $ProviderKey -Name Enabled -Value 1 -Type DWord
            $refresh = Invoke-W32tm @('/config', '/update') 30
            if ($refresh.timedOut -or $refresh.exitCode) { throw 'Windows Time configuration refresh (w32tm /config /update) failed or did not finish within 30 s.' }
        }
        if ($plan.rule) {
            $null = New-NetFirewallRule -Name $binding.name -DisplayName "ThorVision NTP from $device on $InterfaceAlias" `
                -Group $GroupName -Direction Inbound -Action Allow -Protocol UDP -LocalPort 123 `
                -LocalAddress $pc -RemoteAddress $device -InterfaceAlias $InterfaceAlias -Service W32Time
        }
        $check = Wait-ServerSynchronized $pc $TimeoutSeconds
        if (-not $check.valid) {
            throw ("Windows Time does not serve synchronized time on ${pc}:123 within $TimeoutSeconds s: $($check.reason). " +
                "The device would reject this PC. Fix the PC's upstream time source, then run Configure again, or run " +
                "-Operation Restore.`n$(Get-W32tmStatus)")
        }
    } catch {
        if ($RestoreOnFailure) {
            Write-Warning 'Restoring the changes from this run because -RestoreOnFailure was given.'
            # A rule edited meanwhile is kept, so its binding and the global settings it needs stay recorded.
            $resolved = $true
            if ($plan.rule) { $resolved = Remove-BindingRule $managed; if ($resolved) { $managed.ruleOwned = $false } }
            if ($plan.binding -and $resolved) { $state.bindings = @($state.bindings | Where-Object { $_.name -ne $binding.name }) }
            if (@($state.bindings).Count -eq 0) {
                # Earlier bindings keep the global settings they depend on.
                Restore-Globals $state @{ ntpServerEnabled = $plan.provider; started = $plan.start; startType = $plan.startType }
            }
            Update-State $state
        }
        throw
    }
    Write-Output ("Windows Time serves synchronized NTP (stratum $($check.stratum), root distance $($check.rootDistance) s) " +
        "to $device at ${pc}:123 on $InterfaceAlias. On the device run: " +
        "sudo thorvision-aio-timesync configure --server $pc --source-type windows")
}

function Get-Status {
    $state = Read-State
    $service = Get-Service W32Time
    $bindings = @()
    foreach ($binding in @(if ($state) { $state.bindings })) {
        $bindings += [pscustomobject]@{ name = $binding.name; interface = $binding.interface; ruleOwned = $binding.ruleOwned
            rule = $(switch (Test-RuleMatches $binding) { $true { 'present' } $false { 'edited' } default { 'missing' } })
            ntp = [pscustomobject](Test-NtpServer $binding.localAddress) }
    }
    return [pscustomobject]@{
        managed = $null -ne $state
        ntpServerEnabled = Get-RegistryDword $ProviderKey 'Enabled'
        policyNtpServerEnabled = Get-RegistryDword $PolicyKey 'Enabled'
        service = [string]$service.Status
        startType = [string]$service.StartType
        owned = $(if ($state) { $state.owned } else { $null })
        bindings = $bindings
        w32tm = Get-W32tmStatus
    }
}

switch ($Operation) {
    'Status' { Get-Status }
    default {
        # Configure and Restore hold one writer lock across read, plan, write, change, verify and rollback.
        # -WhatIf neither needs elevation nor creates a lock or state.
        $lock = $null
        if (-not $WhatIfPreference) {
            Assert-Elevated $(if ($Operation -eq 'Restore') { 'restore Windows Time and its firewall rules' } else { 'configure Windows Time and its firewall rule' })
            $lock = Enter-WriterLock
        }
        try {
            if ($Operation -eq 'Restore') {
                $selected = Get-SelectedBinding
                $state = Read-State
                if ($null -eq $state) { Write-Output 'No Windows Time changes are recorded by this script; nothing to restore.' }
                else { Invoke-Restore $state $selected }
            } else { Invoke-Configure }
        } finally { Exit-WriterLock $lock }
    }
}
