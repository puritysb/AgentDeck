import SwiftUI

/// One report sheet shared by the menu, dashboard, timeline and habitats.
/// Request content stays on the owning Mac. A remote dashboard only has
/// the status and the reported relationship carried on its connection.
struct DotCompanionView: View {
    let snapshot: DotSurfaceSnapshot
    @Environment(\.dismiss) private var dismiss
    #if os(macOS)
    @EnvironmentObject private var daemonService: DaemonService
    @EnvironmentObject private var stateHolder: AgentStateHolder
    @State private var localRequest: DotBriefing?

    private var localHost: Bool {
        guard daemonService.isSelfDaemon, stateHolder.state.bridgeConnected,
              let endpoint = stateHolder.connection.url else { return false }
        return daemonService.isCurrentReadyURL(endpoint)
    }
    #endif

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                DotCharacterImage(appearance: snapshot.appearance).frame(width: 36, height: 36)
                Text("Dot report").font(.headline)
                Spacer()
                Button("Done") { dismiss() }
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    TimelineView(.periodic(from: .now, by: 1)) { _ in
                        let code = snapshot.effectiveCode
                        Text(DotAppearanceRules.displayLabels[code]).font(.headline)
                            .foregroundStyle(DotSurfaceView.tint(code))
                    }
                    if let stamp = snapshot.reportedAt {
                        Text(Date(timeIntervalSince1970: Double(stamp) / 1000), format: .dateTime)
                            .font(.caption).foregroundStyle(.secondary)
                    }
                    if snapshot.authorized == false {
                        Text("No client is authorized to share activity.")
                    } else if snapshot.reportState == nil {
                        Text("No task report received yet.")
                    }
                    if let relation = snapshot.relation, relation.evidence == "dot_report" {
                        Text(verbatim: relation.label)
                        Text(Date(timeIntervalSince1970: Double(relation.receivedAt) / 1000), format: .dateTime)
                            .font(.caption).foregroundStyle(.secondary)
                    }
                    #if os(macOS)
                    if localHost, let request = localRequest, snapshot.matches(request), let report = request.report {
                        Text(verbatim: DotSettingsView.displayText(report.summary)).textSelection(.enabled)
                        if let events = request.interactions, !events.isEmpty {
                            DotInteractionView(events: events, now: Int(Date().timeIntervalSince1970 * 1000))
                        }
                    }
                    #endif
                    Text("Only reports explicitly shared with AgentDeck appear here.")
                        .font(.caption).foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding()
        #if os(macOS)
        .frame(minWidth: 320, idealWidth: 440, minHeight: 240, idealHeight: 380)
        .task(id: "\(localHost)|\(snapshot.reportedAt ?? 0)|\(snapshot.relation?.receivedAt ?? 0)") {
            localRequest = nil
            guard localHost, snapshot.reportedAt != nil else { return }
            let host = await DotHost.shared.snapshot()
            guard !Task.isCancelled, localHost, host.available else { return }
            let matches = host.reports.filter { snapshot.matches($0) }
            if matches.count == 1 { localRequest = matches.first }
        }
        #endif
    }
}

#if os(macOS)
extension DotSurfaceSnapshot {
    func matches(_ request: DotBriefing) -> Bool {
        guard authorized == true, let report = request.report else { return false }
        return reportedAt == report.receivedAt && expiresAt == request.expiresAt
            && (reportState == report.state || reportState == "stale")
            && relation?.receivedAt == request.interactions?.last?.receivedAt
    }
}
#endif
