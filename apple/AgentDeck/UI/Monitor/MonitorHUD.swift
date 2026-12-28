// MonitorHUD.swift — Semi-transparent HUD overlay (matches Android MonitorHUD)

import Combine
import SwiftUI

#if os(macOS)
import CoreLocation
import WeatherKit

extension Notification.Name {
    static let weatherSettingsChanged = Notification.Name("dev.agentdeck.weatherSettingsChanged")
}

private struct DashboardWeatherFeed: Decodable {
    struct Glance: Decodable { let weather: DashboardWeatherSnapshot? }
    let deckSig: String
    let unchanged: Bool?
    let glance: Glance?
}

struct DashboardWeatherKey: PreferenceKey {
    static let defaultValue: DashboardWeatherSnapshot? = nil
    static func reduce(value: inout DashboardWeatherSnapshot?, nextValue: () -> DashboardWeatherSnapshot?) {
        value = nextValue()
    }
}

struct DashboardWeatherSnapshot: Decodable, Equatable, Sendable {
    struct Source: Decodable, Equatable, Sendable {
        let id: String?
        let displayName: String
        let attributionUrl: String
        let markUrlDark: String?
    }
    let place: String?
    let tempC: Int?
    let code: Int?
    let summary: String?
    let todayMinC: Int?
    let todayMaxC: Int?
    let source: Source?
    var issuedAt: Double? = nil
    var validUntil: Double? = nil

    static func wmo(_ raw: String) -> Int {
        let value = raw.lowercased()
        if value.contains("thunder") { return 95 }
        if value.contains("snow") || value.contains("sleet") { return 75 }
        if value.contains("rain") || value.contains("drizzle") { return 63 }
        if value.contains("fog") || value.contains("haze") { return 45 }
        if value.contains("cloud") || value.contains("overcast") { return 3 }
        if value.contains("clear") { return 0 }
        return 2
    }

    static func summary(_ raw: String) -> String {
        switch wmo(raw) {
        case 0: "Clear"; case 3: "Cloudy"; case 45: "Fog"; case 63: "Rain"
        case 75: "Snow"; case 95: "Storm"; default: "Fair"
        }
    }
}
#endif

/// Shared landscape bounds for HUD cards. The water region ends where the
/// Timeline begins, so both side rails must consume the same finite budget.
/// Width grows modestly on larger dashboards to reduce wrapped session names,
/// then caps so the terrarium remains the visual center.
enum DashboardHUDLayout {
    static let edgePadding: CGFloat = 12
    static let timelineClearance: CGFloat = 12
    static let minimumPanelHeight: CGFloat = 80
    static let compactSwitcherHeight: CGFloat = 30
    static let compactSwitcherGap: CGFloat = 6

    static func landscapePanelMaxHeight(
        availableHeight: CGFloat,
        showsTimeline: Bool
    ) -> CGFloat {
        let visibleRegion = showsTimeline
            ? availableHeight * (1 - MonitorLayout.sandFraction)
            : availableHeight
        return max(0, visibleRegion - edgePadding - timelineClearance)
    }

    #if os(macOS)
    static let headerHeight: CGFloat = 44
    /// Room the Mac wordmark and its rule take above the session rail.
    static let brandClearance: CGFloat = 38

    static func showsDashboardRails(availableWidth: CGFloat) -> Bool {
        availableWidth >= 640
    }

    static func usageWidth(availableWidth: CGFloat) -> CGFloat {
        min(300, max(216, availableWidth * 0.30))
    }

    static let weatherMinimumWidth: CGFloat = 900
    static let usageButtonWidth: CGFloat = 24

    /// Leave the entire arc visible even at dusk, when the disk reaches the right rail.
    static func weatherWidth(availableWidth: CGFloat, hasUsageButton: Bool) -> CGFloat {
        let radius = AquariumSky.macBandLimit * TerrariumRules.skyDiskSize / 2
        let controls = hasUsageButton ? usageButtonWidth + edgePadding : 0
        let room = availableWidth * TerrariumRules.skyOrbitInset - radius - 2 * edgePadding - controls
        return max(0, min(usageWidth(availableWidth: availableWidth), room))
    }
    #endif

    static func sessionPanelWidth(availableWidth: CGFloat) -> CGFloat {
        min(max(220, availableWidth * 0.25), 280)
    }

    /// A phone in portrait cannot support two readable HUD rails side by
    /// side. iPad portrait stays in the dual-rail composition.
    static func usesSingleReadableRail(
        availableWidth: CGFloat,
        availableHeight: CGFloat
    ) -> Bool {
        availableHeight > availableWidth && availableWidth < 600
    }

    static func compactPanelWidth(availableWidth: CGFloat) -> CGFloat {
        min(max(0, availableWidth - 16), 420)
    }

    static func compactPanelMaxHeight(
        availableHeight: CGFloat,
        showsTimeline: Bool
    ) -> CGFloat {
        max(
            0,
            landscapePanelMaxHeight(
                availableHeight: availableHeight,
                showsTimeline: showsTimeline
            ) - compactSwitcherHeight - compactSwitcherGap
        )
    }

    static func setupCardLeadingInset(
        availableWidth: CGFloat,
        isLandscape: Bool,
        showsSessionList: Bool
    ) -> CGFloat {
        guard isLandscape, showsSessionList else { return 14 }
        return edgePadding + sessionPanelWidth(availableWidth: availableWidth) + timelineClearance
    }

    static let attentionPreferredWidth: CGFloat = 460
    static let attentionMinimumGapWidth: CGFloat = 300
    static func rightRailWidth(availableWidth: CGFloat) -> CGFloat {
        min(availableWidth * 0.32, 300)
    }

    /// Landscape attention card placement between the two top rails.
    ///
    /// The card is centred on screen at 460 pt. Where that would cover both
    /// rails but the gap between them still holds a readable card (the
    /// unfolded, fully flat iPhone Duo at ~856 pt), it narrows to the gap
    /// and centres on it instead. Narrower gaps (phone landscape) keep the
    /// established centred card; wider ones (iPad) never reach the rails.
    static func landscapeAttentionPlacement(
        availableWidth: CGFloat,
        showsSessions: Bool,
        showsSystem: Bool
    ) -> (width: CGFloat, centreOffset: CGFloat) {
        let leading = edgePadding + (showsSessions ? sessionPanelWidth(availableWidth: availableWidth) + timelineClearance : 0)
        let trailing = edgePadding + (showsSystem ? rightRailWidth(availableWidth: availableWidth) + timelineClearance : 0)
        let gap = availableWidth - leading - trailing
        guard gap < attentionPreferredWidth, gap >= attentionMinimumGapWidth else {
            return (attentionPreferredWidth, 0)
        }
        return (gap, (leading - trailing) / 2)
    }

    /// The strip never covers another touch target. On phones in portrait
    /// it gets a row above the rails. A book uses the leading pane only.
    static func assistantFrame(size: CGSize, fold: DashboardFoldFrames?, height: CGFloat,
                               sessions: Bool, system: Bool, hiddenHUD: Bool) -> CGRect {
        let water = fold?.notice ?? CGRect(origin: .zero, size: size)
        if let fold, case .sideBySide = fold.posture {
            var row = fold.attention
            row.size.height = height
            return row
        }
        var left = edgePadding
        var right = edgePadding
        var centerY = water.minY + water.height * 0.42
        if fold == nil && !hiddenHUD {
            #if os(macOS)
            let rails = showsDashboardRails(availableWidth: size.width)
            if rails && sessions { left += sessionPanelWidth(availableWidth: size.width) + timelineClearance }
            if rails && system { right += usageWidth(availableWidth: size.width) + timelineClearance }
            centerY = max(centerY, headerHeight + height / 2)
            #else
            if size.width > size.height {
                if sessions { left += sessionPanelWidth(availableWidth: size.width) + timelineClearance }
                if system { right += rightRailWidth(availableWidth: size.width) + timelineClearance }
            } else {
                centerY = height / 2
            }
            #endif
        }
        return CGRect(x: water.minX + left, y: max(water.minY, centerY - height / 2),
                      width: max(1, water.width - left - right), height: height)
    }

    static func usesCompactSessionRows(sessionCount: Int) -> Bool {
        sessionCount > 6
    }
}

private enum CompactDashboardHUDPage: String, CaseIterable, Identifiable {
    case sessions = "Sessions"
    #if os(macOS)
    case system = "Panel"
    #else
    case system = "System"
    #endif

    var id: String { rawValue }
}

struct MonitorHUD: View {
    @EnvironmentObject private var stateHolder: AgentStateHolder
    @EnvironmentObject private var preferences: AppPreferences
    /// Folded-display frames (iPhone Duo); nil keeps the form-factor layouts.
    var fold: DashboardFoldFrames? = nil
    var assistantHeaderHeight: CGFloat = 0
    let showsSessionList: Bool
    @State private var compactPage: CompactDashboardHUDPage = .sessions
    #if os(macOS)
    @EnvironmentObject private var daemonService: DaemonService
    @State private var weather: DashboardWeatherSnapshot?
    @State private var weatherDeckSig: String?
    @State private var nativeWeatherFetchedAt: Date?
    @State private var southern: Bool?
    @State private var weatherRevision = 0

    private var aquariumReading: AquariumReading {
        let apple = weather?.source?.id == "apple-weather"
        let fetched = nativeWeatherFetchedAt.map { $0.timeIntervalSince1970 * 1000 }
        return AquariumReading(southern: southern, code: weather?.code,
            issuedAt: apple ? fetched : weather?.issuedAt,
            validUntil: apple ? fetched.map { $0 + 3_600_000 } : weather?.validUntil,
            source: weather?.source?.id, appleLegalURL: apple ? weather?.source?.attributionUrl : nil)
    }
    #endif

    var body: some View {
        GeometryReader { geo in
            #if os(macOS)
            macHUD(size: geo.size)
            #else
            let isLandscape = geo.size.width > geo.size.height
            let panelMaxHeight = DashboardHUDLayout.landscapePanelMaxHeight(
                availableHeight: geo.size.height,
                showsTimeline: preferences.showTimeline
            )
            let usesSingleRail = DashboardHUDLayout.usesSingleReadableRail(
                availableWidth: geo.size.width,
                availableHeight: geo.size.height
            )

            if let fold {
                foldHUD(fold)
            } else if usesSingleRail {
                compactHUD(geo: geo)
            } else if isLandscape {
                // iPad landscape: matches Android Box layout
                ZStack(alignment: .topLeading) {
                    // Top-left: bounded session roster. Unlike the previous
                    // natural-height card, this can never paint into Timeline.
                    if showsSessionList {
                        if panelMaxHeight >= DashboardHUDLayout.minimumPanelHeight {
                            SessionListPanel(maxHeight: panelMaxHeight)
                                .frame(width: DashboardHUDLayout.sessionPanelWidth(
                                    availableWidth: geo.size.width
                                ))
                                .padding(.leading, DashboardHUDLayout.edgePadding)
                                .padding(.top, DashboardHUDLayout.edgePadding)
                        }
                    }

                    // Top-right: relationship-centric topology rail
                    // (replaces old TankStatus + DeviceDiagnostic boxes).
                    // Visible if either of the legacy preferences is on; the
                    // rail is a single unified view so we don't try to hide
                    // upstream or downstream independently anymore.
                    if showsRightPanel {
                        if panelMaxHeight >= DashboardHUDLayout.minimumPanelHeight {
                            HStack {
                                Spacer()
                                dashboardRightRail(maxHeight: panelMaxHeight)
                                    .frame(maxWidth: DashboardHUDLayout.rightRailWidth(availableWidth: geo.size.width))
                                    .padding(.trailing, DashboardHUDLayout.edgePadding)
                                    .padding(.top, DashboardHUDLayout.edgePadding)
                            }
                        }
                    }

                    // Stale data banner when disconnected
                    if !stateHolder.state.bridgeConnected, let lastReceived = stateHolder.lastDataReceivedAt {
                        VStack {
                            Spacer()
                            HStack {
                                Spacer()
                                StaleDataBanner(lastReceived: lastReceived)
                                Spacer()
                            }
                            .padding(.bottom, 12)
                        }
                    }
                }
            } else {
                // iPhone portrait: vertical stack
                VStack(spacing: 0) {
                    // Stale data banner when disconnected
                    if !stateHolder.state.bridgeConnected, let lastReceived = stateHolder.lastDataReceivedAt {
                        StaleDataBanner(lastReceived: lastReceived)
                            .padding(.top, 8)
                    }

                    HStack(alignment: .top, spacing: 8) {
                        if showsSessionList {
                            SessionListPanel(maxHeight: max(0, panelMaxHeight - assistantHeaderHeight))
                                .frame(maxWidth: .infinity)
                        }
                        if showsRightPanel {
                            dashboardRightRail(maxHeight: max(0, panelMaxHeight - assistantHeaderHeight))
                                .frame(maxWidth: .infinity)
                        }
                    }
                    .padding(.horizontal, 8)
                    .padding(.top, 8 + assistantHeaderHeight)

                    Spacer()
                }
            }
            #endif
        }
        #if os(macOS)
        .preference(key: AquariumReadingKey.self, value: aquariumReading)
        .preference(key: DashboardWeatherKey.self, value: weather)
        .task(id: "\(daemonService.port)-\(weatherRevision)") { await weatherRefreshLoop() }
        .onReceive(NotificationCenter.default.publisher(for: .weatherSettingsChanged)) { _ in
            weatherDeckSig = nil
            weather = nil
            southern = nil
            weatherRevision &+= 1
        }
        #endif
    }

    private var showsRightPanel: Bool {
        preferences.showTankStatus || preferences.showDeviceDiagnostic
    }

    #if os(macOS)
    private func macHUD(size: CGSize) -> some View {
        let edge = DashboardHUDLayout.edgePadding
        let brandClearance = DashboardHUDLayout.brandClearance
        let hasRails = DashboardHUDLayout.showsDashboardRails(availableWidth: size.width)
        let showsUsage = hasRails && showsRightPanel
        let showSessions = hasRails && showsSessionList
        let maxHeight = DashboardHUDLayout.landscapePanelMaxHeight(
            availableHeight: size.height, showsTimeline: preferences.showTimeline
        ) - DashboardHUDLayout.headerHeight

        return ZStack(alignment: .top) {
            if maxHeight >= DashboardHUDLayout.minimumPanelHeight {
                HStack(alignment: .top, spacing: 0) {
                    if showSessions {
                        SessionListPanel(maxHeight: maxHeight - brandClearance)
                            .frame(width: DashboardHUDLayout.sessionPanelWidth(availableWidth: size.width))
                            .padding(.top, brandClearance)
                    }
                    Spacer(minLength: edge)
                    if showsUsage {
                        TopologyRail(maxHeight: maxHeight)
                            .frame(width: DashboardHUDLayout.usageWidth(availableWidth: size.width))
                    }
                }
                .padding(.horizontal, edge)
                .padding(.top, DashboardHUDLayout.headerHeight + 2)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    }
    #else
    private func dashboardRightRail(maxHeight: CGFloat) -> some View {
        TopologyRail(maxHeight: maxHeight)
    }
    #endif

    #if !os(macOS)
    /// Compact portrait keeps the full information set but avoids squeezing
    /// Sessions and System into two ~half-width columns. The explicit switch
    /// makes the alternate rail discoverable while each page keeps readable
    /// line lengths and its own bounded scroll position.
    @ViewBuilder
    private func compactHUD(geo: GeometryProxy) -> some View {
        let contentMaxHeight = DashboardHUDLayout.compactPanelMaxHeight(
            availableHeight: geo.size.height,
            showsTimeline: preferences.showTimeline
        )
        switchedRail(contentMaxHeight: contentMaxHeight - assistantHeaderHeight)
            .frame(width: DashboardHUDLayout.compactPanelWidth(availableWidth: geo.size.width))
            .padding(.top, 8 + assistantHeaderHeight)
            .frame(maxWidth: .infinity, alignment: .top)
    }

    /// Sessions and System behind one explicit switch, each page keeping its
    /// own bounded scroll. Shared by compact portrait and the folded deck.
    @ViewBuilder
    private func switchedRail(contentMaxHeight: CGFloat) -> some View {
        let showsSessions = showsSessionList
        let pages: [CompactDashboardHUDPage] = [
            showsSessions ? .sessions : nil,
            showsRightPanel ? .system : nil,
        ].compactMap { $0 }
        let resolvedPage: CompactDashboardHUDPage? = pages.contains(compactPage)
            ? compactPage
            : pages.first

        VStack(spacing: DashboardHUDLayout.compactSwitcherGap) {
            if pages.count > 1 {
                CompactDashboardHUDSwitcher(
                    pages: pages,
                    selection: compactPage,
                    onSelect: { compactPage = $0 }
                )
                .frame(height: DashboardHUDLayout.compactSwitcherHeight)
            }

            if contentMaxHeight >= DashboardHUDLayout.minimumPanelHeight {
                switch resolvedPage {
                case .sessions:
                    SessionListPanel(maxHeight: contentMaxHeight)
                case .system:
                    dashboardRightRail(maxHeight: contentMaxHeight)
                case nil:
                    EmptyView()
                }
            }
        }
    }

    /// Folded display: each rail stays inside its pane.
    @ViewBuilder
    private func foldHUD(_ fold: DashboardFoldFrames) -> some View {
        ZStack(alignment: .topLeading) {
            if fold.sharesRail, let rail = fold.sessions {
                let pageCount = (showsSessionList ? 1 : 0) + (showsRightPanel ? 1 : 0)
                let switcher = pageCount > 1
                    ? DashboardHUDLayout.compactSwitcherHeight + DashboardHUDLayout.compactSwitcherGap : 0
                switchedRail(contentMaxHeight: rail.height - switcher)
                    .frame(width: rail.width, alignment: .top)
                    .offset(x: rail.minX, y: rail.minY)
            } else {
                if let rail = fold.sessions, rail.height >= DashboardHUDLayout.minimumPanelHeight {
                    SessionListPanel(maxHeight: rail.height)
                        .frame(width: rail.width)
                        .offset(x: rail.minX, y: rail.minY)
                }
                if let rail = fold.system, rail.height >= DashboardHUDLayout.minimumPanelHeight {
                    dashboardRightRail(maxHeight: rail.height)
                        .frame(width: rail.width)
                        .offset(x: rail.minX, y: rail.minY)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    #endif

    #if os(macOS)
    @MainActor
    private func weatherRefreshLoop() async {
        await refreshWeather()
        while !Task.isCancelled {
            do { try await Task.sleep(for: .seconds(30 * 60)) } catch { return }
            await refreshWeather()
        }
    }

    @MainActor
    private func refreshWeather() async {
        if await refreshNativeWeather() || Task.isCancelled {
            weatherDeckSig = nil
            return
        }
        // The native request can be unavailable before the signed WeatherKit
        // capability is enabled. Fall back visibly to the portable provider;
        // its own source attribution prevents a silent provider switch.
        weatherDeckSig = nil
        var components = URLComponents(string: "http://127.0.0.1:\(daemonService.port)/feed")
        if let weatherDeckSig {
            components?.queryItems = [URLQueryItem(name: "sig", value: weatherDeckSig)]
        }
        guard let url = components?.url else { return }
        do {
            let request = URLRequest(url: url, timeoutInterval: Double(TerrariumRules.skyTimeoutMs) / 1000)
            let (data, response) = try await URLSession.shared.data(for: request)
            guard !Task.isCancelled else { return }
            guard (response as? HTTPURLResponse)?.statusCode == 200 else { return }
            let feed = try JSONDecoder().decode(DashboardWeatherFeed.self, from: data)
            weatherDeckSig = feed.deckSig
            if feed.unchanged != true { weather = feed.glance?.weather }
        } catch {
            // Apple Weather is only a short in-memory performance cache. Do
            // not leave it on screen indefinitely when both providers fail.
            if weather?.source?.id == "apple-weather",
               let nativeWeatherFetchedAt,
               Date().timeIntervalSince(nativeWeatherFetchedAt) >= 60 * 60 {
                weather = nil
            }
        }
    }

    @MainActor
    private func refreshNativeWeather() async -> Bool {
        guard let data = try? Data(contentsOf: AgentDeckPaths.settingsJson),
              let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let config = root["weather"] as? [String: Any],
              let latitude = (config["lat"] as? NSNumber)?.doubleValue,
              let longitude = (config["lon"] as? NSNumber)?.doubleValue else { return false }
        do {
            southern = latitude < 0
            let result = try await WeatherService.shared.weather(
                for: CLLocation(latitude: latitude, longitude: longitude)
            )
            let attribution = try await WeatherService.shared.attribution
            guard !Task.isCancelled else { return false }
            let currentCondition = String(describing: result.currentWeather.condition)
            let today = result.dailyForecast.forecast.first
            weather = DashboardWeatherSnapshot(
                place: config["place"] as? String,
                tempC: Int(result.currentWeather.temperature.converted(to: .celsius).value.rounded()),
                code: DashboardWeatherSnapshot.wmo(currentCondition),
                summary: DashboardWeatherSnapshot.summary(currentCondition),
                todayMinC: today.map { Int($0.lowTemperature.converted(to: .celsius).value.rounded()) },
                todayMaxC: today.map { Int($0.highTemperature.converted(to: .celsius).value.rounded()) },
                source: .init(
                    id: "apple-weather",
                    displayName: attribution.serviceName,
                    attributionUrl: attribution.legalPageURL.absoluteString,
                    markUrlDark: attribution.combinedMarkDarkURL.absoluteString
                )
            )
            nativeWeatherFetchedAt = Date()
            return true
        } catch {
            // A failed WeatherKit call falls back to the portable MET Norway
            // feed, whose own attribution makes the switch visible on screen —
            // but nothing else says WHY. Measured 2026-09-02: every build,
            // including one whose profile carried the entitlement, showed
            // "MET Norway" because the App ID had WeatherKit enabled under
            // Capabilities but not under App Services, and this catch was
            // silent. Name the error so the next diagnosis reads it here.
            DaemonLogger.shared.error(
                "WeatherKit request failed; showing the portable feed instead: \(error)"
            )
            return false
        }
    }
    #endif
}

#if os(macOS)
struct DashboardWeatherPill: View {
    let weather: DashboardWeatherSnapshot
    let reading: AquariumReading

    private func symbol(night: Bool) -> String {
        switch weather.code ?? -1 {
        case 0, 1: "sun.max.fill"
        case 2: night ? "cloud.fill" : "cloud.sun.fill"
        case 3: "cloud.fill"
        case 45, 48: "cloud.fog.fill"
        case 71...77, 85, 86: "cloud.snow.fill"
        case 95...99: "cloud.bolt.rain.fill"
        case 51...67, 80...82: "cloud.rain.fill"
        default: "cloud.fill"
        }
    }

    var body: some View {
        HStack(spacing: 9) {
            TimelineView(.periodic(from: .now, by: 60)) { clock in
                let sky = AquariumSky(date: clock.date, reading: reading)
                if sky.night, weather.code == 0 || weather.code == 1 {
                    if sky.moon.fraction < TerrariumRules.skyMoonCutoff {
                        Image(systemName: "sparkles")
                    } else {
                        sky.moon.fill().frame(width: 18, height: 18)
                    }
                } else {
                    Image(systemName: symbol(night: sky.night))
                }
            }
            .frame(width: 24, height: 22)
            .font(.system(size: 18, weight: .medium))
            .symbolRenderingMode(.hierarchical)
            .foregroundStyle(TerrariumHUD.tetraNeon)
            .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 5) {
                    if let tempC = weather.tempC { Text("\(tempC)°") }
                    if let summary = weather.summary { Text(summary) }
                }
                .font(.system(size: 12, weight: .semibold))
                HStack(spacing: 5) {
                    if let low = weather.todayMinC, let high = weather.todayMaxC {
                        Text("L \(low)°  H \(high)°")
                    }
                    if let place = weather.place { Text(place) }
                }
                .font(.system(size: 9))
                .foregroundStyle(TerrariumHUD.subtext)
            }
            if let source = weather.source,
               let legalURL = URL(string: source.attributionUrl) {
                Link(destination: legalURL) {
                    Group {
                        if let mark = source.markUrlDark.flatMap(URL.init(string:)) {
                            AsyncImage(url: mark) { image in
                                image.resizable().scaledToFit()
                            } placeholder: {
                                // WeatherKit's mark is fetched independently
                                // from the forecast. Keep the required
                                // trademark visible if that image is still
                                // loading or temporarily unavailable.
                                Text(source.id == "apple-weather" ? " Weather" : source.displayName)
                            }
                        } else {
                            Text(source.id == "apple-weather" ? " Weather" : source.displayName)
                        }
                    }
                    .font(.system(size: 8, weight: .medium))
                    .frame(maxWidth: 74, maxHeight: 12)
                    .foregroundStyle(TerrariumHUD.subtext)
                }
                .buttonStyle(.plain)
                .layoutPriority(1)
                .help("Weather data attribution")
            }
        }
        .lineLimit(1)
        .padding(.horizontal, 10)
        .padding(.vertical, 4)
        .background(DesignTokens.UI.popupBgDeep.opacity(0.88), in: Capsule())
        .overlay(Capsule().stroke(TerrariumHUD.tetraNeon.opacity(0.18), lineWidth: 0.5))
        .accessibilityElement(children: .combine)
    }
}
#endif

private struct CompactDashboardHUDSwitcher: View {
    let pages: [CompactDashboardHUDPage]
    let selection: CompactDashboardHUDPage
    let onSelect: (CompactDashboardHUDPage) -> Void

    var body: some View {
        HStack(spacing: 3) {
            ForEach(pages) { page in
                Button {
                    onSelect(page)
                } label: {
                    Text(page.rawValue)
                        .font(.system(size: 11, weight: .semibold, design: .monospaced))
                        .foregroundStyle(
                            selection == page ? TerrariumHUD.text : TerrariumHUD.subtext
                        )
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(
                            selection == page
                                ? TerrariumHUD.tetraNeon.opacity(0.18)
                                : Color.clear,
                            in: RoundedRectangle(cornerRadius: 6)
                        )
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Show \(page.rawValue.lowercased())")
            }
        }
        .padding(3)
        .background(TerrariumHUD.bg, in: RoundedRectangle(cornerRadius: 8))
    }
}

// MARK: - Stale Data Banner

private struct StaleDataBanner: View {
    let lastReceived: Date
    @State private var now = Date()

    private let timer = Timer.publish(every: 10, on: .main, in: .common).autoconnect()

    private var timeAgoText: String {
        let elapsed = now.timeIntervalSince(lastReceived)
        if elapsed < 60 {
            return "\(Int(elapsed))s"
        } else if elapsed < 3600 {
            return "\(Int(elapsed / 60))m"
        } else {
            return "\(Int(elapsed / 3600))h"
        }
    }

    var body: some View {
        Text("Data from \(timeAgoText) ago")
            .font(.caption2)
            .foregroundStyle(.secondary)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(.ultraThinMaterial, in: Capsule())
            .onReceive(timer) { self.now = $0 }
    }
}
