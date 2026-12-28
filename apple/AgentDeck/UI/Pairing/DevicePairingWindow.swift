#if os(macOS)
// QR contains only public TLS trust material. The pairing secret is
// displayed separately and expires under the daemon's global guess budget.
import SwiftUI
import CoreImage
import CoreImage.CIFilterBuiltins
import AppKit
import UniformTypeIdentifiers

struct DevicePairingWindow: View {
    @EnvironmentObject private var daemonService: DaemonService
    @EnvironmentObject private var preferences: AppPreferences
    @Environment(\.dismiss) private var dismiss

    @StateObject private var pairing = PairingCodeController()
    @State private var selectingIdentity = false

    /// Long enough to walk to a reader on the other side of the room and type
    /// six digits on an e-ink keyboard. The daemon's own default is 120s, which
    /// is sized for a CLI user standing at the device.
    @State private var ttlSeconds: Double = 600
    @State private var deviceCount: Int = 1

    private var port: Int {
        daemonService.port > 0 ? Int(daemonService.port) : preferences.daemonPort
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 18) {
                Text("Pair a device")
                    .font(HUDFont.title)

                Text("Share this Mac’s secure profile with your device, then enter a pairing code on that device.")
                    .font(HUDFont.body)
                    .foregroundStyle(TerrariumHUD.subtext)
                    .multilineTextAlignment(.center)

                cameraSection
                Divider().opacity(0.25)
                if pairing.tlsReady { codeSection }
                if !pairing.devices.isEmpty {
                    DisclosureGroup("Paired devices") {
                        ForEach(pairing.devices) { device in
                            HStack {
                                Text(device.name).lineLimit(1)
                                Text(String(device.id.prefix(8))).font(HUDFont.monoSmall)
                                Spacer()
                                Button("Revoke") { Task { await pairing.revoke(device.id) } }
                                    .disabled(pairing.busy)
                            }
                        }
                    }
                }
                Divider().opacity(0.25)
                PairingRotationSettings(port: port)

                HStack {
                    Spacer()
                    Button("Close") { dismiss() }
                        .keyboardShortcut(.cancelAction)
                }
                .padding(.top, 4)
            }
            .padding(20)
        }
        .frame(width: 440, height: 720)
        .aquariumSurface()
        .fileImporter(isPresented: $selectingIdentity, allowedContentTypes: [.json]) { selection in
            Task { await pairing.importIdentity(from: selection, service: daemonService) }
        }
        .onAppear { pairing.bind(portProvider: { port }) }
        .task(id: port) {
            await pairing.refreshIdentity()
            // Polls whether or not this window opened the pairing window, so a
            // window opened from `agentdeck pair` in a terminal shows up here
            // too. Loopback, once a second — cheaper than the QR re-render.
            while !Task.isCancelled {
                await pairing.refresh()
                try? await Task.sleep(for: .seconds(1))
            }
        }
    }

    private var cameraSection: some View {
        VStack(spacing: 10) {
            HUDSectionHeader(title: "SECURE PROFILE")
            if let profile = pairing.enrollment, let data = try? JSONEncoder().encode(profile),
               let image = renderQR(content: String(decoding: data, as: UTF8.self), size: 580) {
                Text("Scan this QR code directly from this Mac. Verify the fingerprint before entering the pairing code.")
                Image(nsImage: image).interpolation(.none).resizable().scaledToFit()
                    .padding(12).frame(width: 300, height: 300)
                    .background(DesignTokens.Tide.s50, in: RoundedRectangle(cornerRadius: 12))
                    .accessibilityLabel("Secure pairing profile for \(profile.hostname)")
                Text(profile.hostname)
                Text(profile.trust.sha256).font(HUDFont.monoSmall).textSelection(.enabled)
            } else if pairing.tlsReady {
                Text("Import the public profile exported by this host. Check the certificate fingerprint with the operator.")
            } else if pairing.importingIdentity {
                Text("Checking the identity and starting secure pairing…")
            } else if daemonService.isSelfDaemon, pairing.identityImportPort == port {
                Text("Choose this Mac’s private TLS identity JSON file. Only your account should have access. Keep it separate from the public profile you share with devices.")
                    .multilineTextAlignment(.center)
                Button("Import TLS identity") { selectingIdentity = true }
                    .buttonStyle(.borderedProminent)
                    .disabled(pairing.busy)
            } else {
                Text("The secure profile is unavailable. Refresh it when the host is ready.")
            }
            if let error = pairing.identityImportError {
                Text(error)
                    .foregroundStyle(TerrariumHUD.ledAmber)
                    .multilineTextAlignment(.center)
            }
            Button("Refresh profile") { Task { await pairing.refreshIdentity() } }
                .disabled(pairing.importingIdentity)
        }
        .font(HUDFont.caption)
        .foregroundStyle(TerrariumHUD.subtext)
        .fixedSize(horizontal: false, vertical: true)
    }

    // MARK: - Code path

    private var codeSection: some View {
        VStack(spacing: 10) {
            HUDSectionHeader(title: "PAIRING CODE")

            Text("Only share this code with devices you trust to control sessions.")
                .font(HUDFont.caption)
                .foregroundStyle(TerrariumHUD.subtext)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)

            if let code = pairing.code {
                Text(PairingCodeRules.format(code))
                    .font(.system(size: 34, weight: .bold, design: .monospaced))
                    .foregroundStyle(.white)
                    .textSelection(.enabled)
                    .padding(.vertical, 6)

                Text(countdownLine)
                    .font(HUDFont.caption)
                    .foregroundStyle(TerrariumHUD.subtext)

                Button("Stop") { Task { await pairing.close() } }
                    .buttonStyle(.borderless)
                    .tint(TerrariumColors.tetraNeon)
                    .disabled(pairing.busy)
            } else if pairing.isOpen {
                // Someone else opened it — `agentdeck pair` in a terminal. The
                // code is returned only to whoever opened the window, so this
                // window can report the state but never reprint the digits.
                Text("A pairing window is already open elsewhere.")
                    .font(HUDFont.caption)
                    .foregroundStyle(.white)
                Text(countdownLine)
                    .font(HUDFont.caption)
                    .foregroundStyle(TerrariumHUD.subtext)
            } else {
                HStack(spacing: 10) {
                    Picker("", selection: $deviceCount) {
                        Text("1 device").tag(1)
                        Text("2 devices").tag(2)
                        Text("3 devices").tag(3)
                    }
                    .labelsHidden()
                    .frame(width: 110)

                    Picker("", selection: $ttlSeconds) {
                        Text("2 min").tag(120.0)
                        Text("10 min").tag(600.0)
                    }
                    .labelsHidden()
                    .frame(width: 90)
                }

                Button {
                    Task { await pairing.open(ttlSeconds: ttlSeconds, devices: deviceCount) }
                } label: {
                    Label("Show pairing code", systemImage: "number")
                        .font(HUDFont.caption)
                }
                .buttonStyle(.borderedProminent)
                .disabled(pairing.busy || port == 0)
            }

            if let error = pairing.error {
                Text(error)
                    .font(HUDFont.caption)
                    .foregroundStyle(TerrariumHUD.ledAmber)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }

            // The receipt outlives the window on purpose: a one-device window
            // closes itself the moment it succeeds, so without this the
            // successful case would look identical to nothing having happened.
            if !pairing.redemptions.isEmpty {
                VStack(spacing: 4) {
                    ForEach(pairing.redemptions) { row in
                        Label(row.label, systemImage: "checkmark.circle.fill")
                            .font(HUDFont.caption)
                            .foregroundStyle(TerrariumHUD.ledGreen)
                    }
                }
                .padding(.top, 2)
            }
        }
    }

    private var countdownLine: String {
        let mins = pairing.secondsRemaining / 60
        let secs = pairing.secondsRemaining % 60
        let clock = String(format: "%d:%02d", mins, secs)
        var line = "Expires in \(clock)"
        if pairing.attemptsRemaining > 0 {
            line += " · \(pairing.attemptsRemaining) tries left"
        }
        if pairing.failureCount > 0 {
            line += " · \(pairing.failureCount) wrong"
        }
        return line
    }

    private func renderQR(content: String, size: CGFloat) -> NSImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(content.utf8)
        filter.correctionLevel = "M"  // balance density vs recovery
        guard let output = filter.outputImage else { return nil }
        let scale = size / output.extent.width
        let scaled = output.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
        let context = CIContext()
        guard let cgImage = context.createCGImage(scaled, from: scaled.extent) else { return nil }
        return NSImage(cgImage: cgImage, size: NSSize(width: size, height: size))
    }
}
#endif
