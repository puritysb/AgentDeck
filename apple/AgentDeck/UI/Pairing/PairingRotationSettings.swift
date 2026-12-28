#if os(macOS)
import SwiftUI

struct PairingRotationSettings: View {
    let port: Int
    @StateObject private var controller = PairingCodeController()
    @State private var confirmation = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Pairing security").font(HUDFont.body)
            Text("Renew this host’s legacy token. Older hosts may still accept previous tokens. To disconnect a secure LAN device, open Devices › Pair Device and revoke it under Paired devices.")
                .font(HUDFont.caption).foregroundStyle(TerrariumHUD.subtext)
            HStack {
                Button("Renew pairing token…") { confirmation = true }
                    .disabled(port <= 0 || controller.renewalBusy)
                if controller.renewalBusy { ProgressView().controlSize(.small) }
            }
            if let status = controller.renewalStatus { Text(status).font(HUDFont.caption).foregroundStyle(TerrariumHUD.subtext) }
        }
        .onAppear { controller.bind(portProvider: { port }) }
        .onChange(of: port) { _, value in controller.bind(portProvider: { value }) }
        .confirmationDialog("Renew the active host’s pairing token?", isPresented: $confirmation) {
            Button("Renew legacy token", role: .destructive) {
                Task { await controller.renewPairingToken() }
            }
        } message: { Text("This renews only the active host’s legacy token. Secure LAN devices keep their individual credentials.") }
    }
}
#endif
