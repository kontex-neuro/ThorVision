# Configure device time for FrameLab

The AIO device package supplies analysis capacity and device time services.
The FrameLab agent bundle reports the device's capacity and time readiness.
An administrator provisions synchronization once for the device's network.

## Choose a time source

When the device has direct Internet access, its native client can use a public
NTP source. Check the existing source with `timedatectl show-timesync` and
`timedatectl show --property=NTPSynchronized` before changing it. NTP requires
UDP port 123. A PC time server is unnecessary when the device already has a
working source. The packaged provisioning helper accepts private lab server
addresses; it does not replace an existing public-source policy automatically.
[Public NTP configuration](https://developers.cloudflare.com/time-services/ntp/usage/)

For an installed laboratory, use an always-on NTP source maintained by the
network administrator, such as a router, domain time server or Linux chrony
server. The AIO uses its native systemd-timesyncd client.
[chrony server configuration](https://chrony-project.org/doc/latest/chrony.conf.html)

For a direct Windows PC connection, Windows Time can serve the device while
the PC is awake and connected. Windows must have a working upstream time source.
Its service and the device client start independently of the agent application.
Use a stable address or a DHCP reservation for the time source so the device
can find it after network reconnection.
[Windows Time](https://learn.microsoft.com/en-us/windows-server/networking/windows-time-service/how-the-windows-time-service-works)

## Set up the Windows source

Run the packaged helper from an elevated PowerShell window. Replace the interface
name and addresses with the actual interface, the PC's address on that interface
and the device's address. These values belong to this installation.

~~~powershell
& "./platform/windows/Enable-DeviceNtp.ps1" -Operation Configure -InterfaceAlias "LAB_INTERFACE" -LocalAddress "PC_LAB_IPV4" -DeviceAddress "DEVICE_IPV4"
~~~

Run this command from the extracted payload/FrameLab directory.
The helper configures the native Windows Time service and a firewall rule scoped
to this interface and device. It preserves the existing upstream time policy,
records previous settings and waits for evidence of synchronization.
The -WhatIf option previews configuration without applying it.

Use the same address and interface arguments with -Operation Status to inspect
the setup, or -Operation Restore to restore its recorded previous configuration.
The administrator checks each result before proceeding to device provisioning.

## Provision the AIO client

The device administrator verifies the helper against the installed device
package manifest, installs its root-owned copy and runs it with sudo.
This helper is shipped by the device package.

~~~sh
sudo install -o root -g root -m 0755 VERIFIED_PACKAGE/tools/aio/thorvision_aio_timesync.py /usr/local/sbin/thorvision-aio-timesync
sudo thorvision-aio-timesync configure --server LAB_SERVER_IPV4 --source-type standard
~~~

When the source is the Windows PC configured above, use --source-type windows.
The standard profile accepts root distance up to five seconds. The Windows
profile accepts up to fifteen seconds to accommodate Windows' reported
uncertainty. This threshold controls source acceptance.
[systemd time configuration](https://www.freedesktop.org/software/systemd/man/latest/timesyncd.conf.html)

~~~sh
sudo thorvision-aio-timesync status
sudo thorvision-aio-timesync wait --timeout 120
~~~

Success requires an accepted recent reply from the selected source and kernel
synchronization. Inspect the reported peer, source profile and UTC time.
If the source becomes unavailable, the native service keeps retrying.
Use restore to restore the recorded settings.

Administrator provisioning uses the site's device-maintenance access.
The normal FrameLab workflow reaches the device only through ThorVision Desktop.

## Verify the package workflow

FrameLab already opens a temporary HTTPS download relay through the PC during
analysis preparation when dependencies are needed. It closes the relay after
the job. This provides Internet access to the allowed package repositories
without Windows Internet Connection Sharing. TLS remains between the device
and the repository, so the device still needs the correct clock to validate
certificates. The download relay does not carry NTP traffic.

Run check-install.mjs --workspace ABSOLUTE_WORKSPACE --check-desktop.
New device packages advertise their analysis capacity and read-only time state.
Older firmware reports time status as unavailable.
The agent's status check (`get_control_status`) reports these diagnostics.

After synchronization succeeds, retry preparation for the exact analysis
package. Verify the passing report before running it from the FrameLab panel
in ThorVision Desktop.
Repeat time checks after a PC restart, device restart and network reconnection
before qualifying a laboratory deployment.
