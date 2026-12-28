# AgentDeck for Vobot Mini Dock

A stock-firmware app for Vobot Mini Dock. It connects to a paired AgentDeck daemon
using the [read-only Surface profile](../../docs/surface-protocol.md). This
limits app behavior. The daemon also scopes credentials issued through device TLS. The LCD
shows up to six live sessions with AgentDeck creature icons. When a live session
needs approval, an answer, or a review, a full-screen alert shows its animated
creature and session name. The dock keeps the first wait it saw on screen and
shows how many others are waiting as `+N`. When that session clears, the next
waiting session takes its place. The dashboard returns when none are left. The
rear light pulses amber while the alert is active. The dock
resumes control of the light when the app pauses, closes, or loses its connection.

While AgentDeck is open, the dock follows the computer's display. When the
display sleeps, the LCD goes black and the rear light stays off. If the
daemon's display dimming is set to `min`, the LCD dims to that level instead
and stays readable. When the display wakes, the app restores the brightness
it saw before dimming. The same happens when the app pauses, closes, or loses
its connection.

Claude shows the reported quota windows and up to three readings, including
Fable when the daemon reports that model limit. Codex shows the reported plan
windows or the applicable credit balance and Luna reserve. The Luna number
shows the percent left. An older Codex reading includes its age.

## Install and pair

Install AgentDeck using the App ID from its listing when available in the
[Vobot App Gallery](https://app.myvobot.com/). Follow the
[Mini Dock installation guide](https://dock.myvobot.com/guide/download-app/).
For a new connection, use the [local operator workflow](#local-operator-workflow)
to provision a daemon identity and copy the dock's device configuration over USB.

An updated dock can reconnect with its saved legacy pairing until you migrate it.
Keep these older connections on trusted, isolated LANs. They send the shared
daemon credential and session data over an unencrypted WebSocket. Treat the
saved `/apps/AgentDeck/pairing.txt` file as a secret. Its shared token can grant
more authority than the Vobot app uses.

## Forget a connection

In Application Settings → AgentDeck, type `UNPAIR` into **Forget saved
connection**, save, leave Settings and reopen AgentDeck. Opening Settings
pauses the app and closes its connection; reopening processes the removal
before any connection attempt. The app deletes saved device TLS and legacy settings,
clears any old one-time code and shows **Pair via USB**. A deletion failure stops connection and keeps the request pending.
This is local deletion, not cryptographic erasure or server-side revocation.

If a token may have leaked, run `agentdeck token rotate` on the daemon computer.
Rotation retires the **shared** credential for the active daemon owner and can
disconnect other paired devices; plan to pair affected devices again. Global
revocation across every inactive profile or older daemon is incomplete; follow
the [rotation scope and limitations](../../docs/daemon.md#lan-security-model-issue-145).
Check other hosts and inactive profiles separately; an unreachable or older
daemon may still accept the previous credential.
Do not rotate automatically just to forget one dock. Device-specific revocation
is available for device TLS connections.

## Device TLS transport

The source includes a separate HTTPS polling endpoint for Vobot. It requires a
random per-device credential and serves bounded session, usage and display fields according to the device credential.
Both Node and Swift implement the same authority format. The device credential
is rejected by the legacy HTTP and WebSocket routes, including local-trust and
IP-approval shortcuts. A Surface profile never grants authority.

Existing installations continue to use their saved pairing unless an operator
provisions `/apps/AgentDeck/device-tls.json` over the trusted USB connection.
An invalid configuration or TLS failure stops the connection. Once the dock
loads a valid TLS configuration, it records that TLS is required. If the
configuration later goes missing, restore it or explicitly forget the
connection before provisioning a replacement. Existing devices remain on
legacy transport until individually upgraded; this does not encrypt the fleet
or retire its shared credential.

### Local operator workflow

Use a private identity configuration with `version: 1`, `role: "owner"`, a DNS
`hostname`, a dedicated `port` outside 9120–9139, base64 PKCS#12 `pfx`, its
`password`, and base64 DER trust anchor `caDER`. The certificate must include
its DNS name and the server-auth extended key usage. The identity and device
configuration files contain secrets and must stay outside the repository with
owner-only file permissions. The native daemon imports the identity through
Security.framework without an external runtime.

```sh
agentdeck device-security install /absolute/private/identity.json
agentdeck device-security pair Vobot --host 192.168.1.10 --output /absolute/private/device-tls.json
agentdeck device-security status
agentdeck device-security revoke DEVICE_ID
```

The host address must be this computer's device-reachable LAN IPv4 address.
Pairing verifies the running TLS server before issuing a credential and writes
a new file with mode 0600; it refuses to overwrite an existing output. Transfer
that file and the compatible app modules over USB. Do not paste its contents
into logs, a URL, a ticket, or an unverified LAN endpoint. Installation refuses
to replace an existing server identity. Certificate renewal and trust-root
replacement require a coordinated operator migration before expiry; there is
no automatic rotation or downgrade path.

Revocation records a durable tombstone for one device. Every HTTPS request
checks it before collection and again before sending data; each connection
closes after its response. Credentials grant a subset of `sessions.read`, `usage.read` and `display-state.read`, and cannot invoke controls, hooks, relay, audio, or pairing endpoints.
New Vobot pairing files include the display scope. To enable it on an older dock,
install the updated app and provision a new pairing file over USB. Older clients
keep receiving their existing snapshot unless they request display state.
Only verifiers are retained on the server. The device keeps its bearer secret
in its app filesystem; this is not hardware-backed encrypted storage.

### Firmware verification and owner handover

On the tested Mini Dock firmware 1.2.6, native TLS rejects wrong hostnames and
untrusted issuers but accepts an expired leaf certificate. The client therefore
also checks the owner-provisioned leaf SHA-256 pin and the verified chain's
validity interval before sending its bearer credential. An unset clock or a
clock earlier than provisioning fails closed. This depends on the device's
clock: the firmware has no demonstrated tamper-resistant time source, so the
checks do not establish protection against malicious clock rollback. The
custom stream adapter also avoids `asyncio.Stream`, which this runtime does
not export.

The current owner stops its TLS listener before transferring the identity,
verifiers and revocations to an admitted local same-user successor. Node sends
its transfer only to one registered local native socket and waits for a durable
receipt within the shutdown budget. Node taking over from Swift captures a
fresh sealed response before stand-down. If the Node supervisor restarts first,
the new owner challenges its current local native connection and recovers a
freshly sealed transfer; the receipt is tied to that socket and expires. An
inactive replica never promotes
itself from stale data when its previous owner is unreachable. Interrupted
handover can therefore leave device TLS unavailable and needs operator
recovery from the latest authoritative store; legacy connections remain
independent. Neither cold recovery nor an older daemon may revive a revoked
device credential.

Automated tests cover both TLS listeners, scope projection, revocation during
collection, store interoperability, and failed receipt handling. Physical RAM
tests on firmware 1.2.6 exercised valid, wrong-host, expired and wrong-CA cases,
Node and Swift snapshots, repeated polling, and rejection after revocation.
Those RAM results do not prove that the installed app or a Gallery package has
been updated. Confirm installed hashes, operating TLS traffic and both live
owner transitions before reporting deployment complete.

## Gallery release

Version 2.3.0 is the submission candidate. It includes both modules for the optional USB-provisioned TLS connection, full-screen input alerts and host display sleep. Legacy Wi-Fi pairing still requires a trusted, isolated network.

Version 0.3.0 was approved on 2026-11-13 with security recommendations.
Approval is not a security certification or evidence that a newer package has
been published. The first submission adds Wi-Fi pairing to the USB prototype.
This is the Vobot package version; it does not change the AgentDeck daemon or
Surface protocol version.

The full-screen input alerts described above are available in development
builds. Use the development install below to try the current source on Mini
Dock firmware 1.2.6 or later. Follow the [security limitations](#install-and-pair)
when pairing either build.

## Install a development build

Enable Developer Mode and upload the `AgentDeck/` folder to `/apps` over USB
using the [Vobot developer guide](https://dock.myvobot.com/developer/getting_started/).
Then follow the Wi-Fi pairing steps. Existing development installs with a
`pairing.txt` file can keep that connection.

If AgentDeck has the Vobot USB port open, stop the daemon with
`agentdeck daemon stop` and reconnect the dock before opening Thonny.
After uploading and closing Thonny, run `agentdeck daemon start`.

For Gallery submission, package the folder with the
[Vobot App Bundler](https://dock.myvobot.com/developer/guides/publishing-guide/).
The manifest lists the source files and assets to ship. Keep device-specific
pairing files outside the folder used for packaging.

### Recover the USB console and deploy one icon on macOS

This procedure worked on a Mini Dock D1 with stock firmware 1.2.6 and the Node
daemon on 2026-12-28. Use it when boot logs are visible but Thonny reports
`Device is busy` or MicroPython never returns a prompt. The daemon can hold
the USB port even while the app receives its dashboard over Wi-Fi.

1. Enable Developer Mode in the [Vobot developer guide](https://dock.myvobot.com/developer/getting_started/)
   and power-cycle the dock if you just enabled it. Record the dock's USB
   serial number, location ID and device path with `system_profiler SPUSBDataType`
   and `python3 -m serial.tools.list_ports -v` (pySerial). Several boards may
   share the Espressif ID `303a:1001`. Stop if the match is ambiguous.
2. Close other serial clients. Record the connected boards and check that no
   other flash or serial lease is active. For a short automated transfer,
   send an authenticated loopback `POST /esp32/serial/suspend` to the running
   daemon with `{"seconds":175,"reason":"Vobot USB maintenance"}`. This pauses
   **all** managed serial boards. Arrange `POST /esp32/serial/resume` with
   `{}` in a `finally` block before starting. Finish before the lease expires.
   Keep the bearer token out of
   command arguments and logs. For a longer manual session use the daemon
   stop/start procedure above. Wait for the port to be released and check
   both the callout and dial-in paths with `lsof`. An acknowledgement can
   arrive before release. Stop on an unknown holder or an inconclusive check.
3. With the port free, reconnect the USB cable or ask macOS to
   re-enumerate the dock. For the software reconnect, match the serial number on the macOS
   `IOUSBHostDevice`, obtain `IOUSBDeviceInterface245` through IOKit and
   recheck vendor, product and location. Call `USBDeviceOpen` followed by
   `USBDeviceReEnumerate(device, 0)` on that device alone. Check both return
   codes. Discard the old handle. Wait for the port to return, recheck its
   identity and ownership, then open it exclusively. The same path can be
   reused. A 6.8-second delay after re-enumeration worked for the second
   readback. Timing alone cannot identify the device.
4. Use Thonny or a single pySerial connection at 115200 baud. For raw REPL,
   set DTR and RTS true before opening. Send `\r\x02\x03`, wait 150 ms, send
   `\x03`, wait 250 ms, clear the input buffer and send `\r\x01`. Require
   `raw REPL; CTRL-B to exit\r\n>` within 2.2 seconds. Retry once, then
   release the port and recheck ownership. Boot messages alone do not
   confirm console access. Keep the connection open for the whole transfer.
5. Back up the installed PNG on the host. Check the installed app's resource
   directory and expected old bytes before replacing anything. If the new
   bytes already match, skip the write. For this update the target was
   `/apps/AgentDeck/resources/antigravity.png`. Leave Wi-Fi, pairing files
   and firmware untouched. Stop if a previous `.new` or `.orig` exists.
   Write a sibling `.new` file in 240-byte chunks, close it and compare
   every byte with the host PNG. Rename the original to `.orig`, then rename
   the verified file into place. Restore the original if replacement or
   verification fails. Read back the final path before removing `.orig`.
6. Exit raw REPL with Ctrl+B and restart with Ctrl+D. If the app does not
   resume, use a normal reset. On the tested dock we held DTR low, pulsed
   RTS high for 160 ms and released it. Check for AgentDeck's `on_start`
   and `on_resume`. Close the serial handle and always resume the daemon
   or restart it if stopped. Confirm the other boards return.
7. Repeat the console procedure in a fresh session to compare the installed
   PNG after reboot. Restore normal operation again. Check several polling
   cycles on the configured TLS port against the dock's current address.
   Each response closes its connection, so one empty socket listing is
   inconclusive. Check the dashboard and alert on the LCD with an active
   Antigravity session to verify the displayed colors.

The Antigravity update replaced a 645-byte gray mask with a 3,533-byte
48×48 RGBA tile generated from [the full-color artwork](../../design/brand/antigravity-color.png).
The second device read matched SHA-256
`ccf3392070ab118be40660a84861e10e86332baa37e0693008b9e0ca71e02ec3`.
App startup, repeated TLS transfers and the return of 11 other boards were
verified. The LCD colors were not inspected directly. For future builds,
compare against the newly generated file because PNG encoding can change.

## Verify on the dock

Open the app and compare its session names and states against the daemon. While
keeping the app visible, make a disposable agent session ask for input. Check
that the session name and animated creature fill the LCD and the strip pulses
amber. Add a second waiting session and check that the first remains on screen
with `+1`. Resolve the first to reveal the second, then resolve the second to
restore the dashboard and turn the strip off. In a brightly lit room, check
whether the pulse is visible from your usual viewing position. Leave the app
and check that the dock resumes its ambient light setting. With the app open, put the
computer's display to sleep (`pmset displaysleepnow`). Within about 15 seconds,
check that the LCD is black and the strip is off. Wake the display and check
that the LCD returns to its previous brightness.

Install the workspace dependencies with `pnpm install --frozen-lockfile` for Sharp.
Regenerate the bundled LCD icons and palette with `python3 integrations/vobot/generate_assets.py` from the repository root after changing their AgentDeck sources.
