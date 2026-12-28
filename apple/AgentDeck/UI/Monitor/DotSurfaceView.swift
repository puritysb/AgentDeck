import SwiftUI

extension DotAppearanceRules {
    // Keep the uppercase labels for hardware. Dashboard and report text
    // share sentence case with the other personal agents and Android.
    static let displayLabels = labels.map { $0.prefix(1).uppercased() + $0.dropFirst().lowercased() }
}

/// One read-only companion across local/remote hosts and Apple surfaces.
enum DotSurfaceStyle { case card, compact, timeline }

struct DotSurfaceView: View {
    let snapshot: DotSurfaceSnapshot
    var style: DotSurfaceStyle = .card
    private var compact: Bool { style == .compact }
    @State private var expanded = false
    static func tint(_ code: Int) -> Color {
        switch code {
        case 2: DesignTokens.Session.working
        case 3: DesignTokens.Session.awaiting
        case 4: DesignTokens.UI.ok
        case 5: DesignTokens.Session.error
        default: DesignTokens.Ink.s300
        }
    }
    private func phaseSymbol(_ code: Int) -> String {
        switch code {
        case 2: "circle.dotted"
        case 3: "exclamationmark"
        case 4: "checkmark"
        case 5: "xmark"
        default: "questionmark"
        }
    }
    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { _ in
            let code = snapshot.effectiveCode
            let status = DotAppearanceRules.displayLabels[code]
            Button { expanded = true } label: {
                if style == .timeline {
                    HStack(spacing: 6) {
                        if let stamp = snapshot.reportedAt {
                            Text(Date(timeIntervalSince1970: Double(stamp) / 1000), format: .dateTime.hour().minute())
                                .foregroundStyle(.secondary)
                        }
                        Image(systemName: phaseSymbol(code)).foregroundStyle(Self.tint(code))
                        Text("Dot").fontWeight(.semibold)
                        Text(status).foregroundStyle(Self.tint(code))
                        Text("· Dot report").foregroundStyle(.secondary)
                        Spacer(minLength: 0)
                        Image(systemName: "chevron.right").foregroundStyle(.secondary)
                    }.font(.custom("JetBrainsMono-Regular", size: 10)).lineLimit(1)
                        .padding(.vertical, 5).contentShape(Rectangle())
                } else {
                    HStack(spacing: 10) {
                        ZStack {
                            if !compact { Circle().stroke(Self.tint(code), lineWidth: 2).frame(width: 52, height: 52) }
                            DotCharacterImage(appearance: snapshot.appearance).frame(width: compact ? 24 : 42, height: compact ? 24 : 42)
                        }.accessibilityHidden(true)
                        if compact {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("Dot").font(.caption.bold())
                                Text(status).font(.caption2).foregroundStyle(.secondary)
                            }
                        } else {
                            VStack(alignment: .leading, spacing: 3) {
                                Text("Dot").font(.headline)
                                Text(status).font(.caption)
                                if let relation = snapshot.relation, relation.evidence == "dot_report" {
                                    Text(verbatim: relation.label).font(.caption2).lineLimit(3)
                                }
                                Text(snapshot.reportState == nil ? "No activity shared yet" : "Dot report").font(.caption2).foregroundStyle(.secondary)
                            }.frame(maxWidth: 200, alignment: .leading)
                        }
                    }.padding(compact ? 4 : 10).background(compact ? Color.clear : DesignTokens.Ink.s800, in: RoundedRectangle(cornerRadius: DesignTokens.Radius.xl))
                }
            }.buttonStyle(.plain).accessibilityLabel("Dot. \(status). Open report details.")
        }
        .sheet(isPresented: $expanded) { DotCompanionView(snapshot: snapshot) }
    }
}
