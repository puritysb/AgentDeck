import SwiftUI

/// Contains no coordinates or credentials. Only the local Mac HUD can supply Apple Weather.
struct AquariumReading: Decodable, Equatable, Sendable {
    var southern: Bool?
    var code: Int?
    var issuedAt: Double?
    var validUntil: Double?
    var source: String?
    var appleLegalURL: String?

    func condition(at now: Date) -> String? {
        let ms = now.timeIntervalSince1970 * 1000
        guard let code, let issuedAt, let validUntil, issuedAt <= ms, ms < validUntil,
              ms - issuedAt < Double(TerrariumRules.skyMaxAgeMs),
              source == "met-no" || (source == "apple-weather" && appleLegalURL != nil) else { return nil }
        return TerrariumRules.skyConditions[code]
    }
}

struct AquariumReadingKey: PreferenceKey {
    static let defaultValue = AquariumReading()
    static func reduce(value: inout AquariumReading, nextValue: () -> AquariumReading) {
        value = nextValue()
    }
}

struct PixelSkyKey: PreferenceKey, EnvironmentKey {
    static let defaultValue: AquariumSky? = nil
    static func reduce(value: inout AquariumSky?, nextValue: () -> AquariumSky?) { value = nextValue() }
}

extension EnvironmentValues {
    var pixelSky: AquariumSky? {
        get { self[PixelSkyKey.self] }
        set { self[PixelSkyKey.self] = newValue }
    }
}

struct AquariumSky: Equatable, Sendable {
    let phaseName: String
    var displayStamp: String {
        let phase = TerrariumRules.skyPhases.firstIndex(of: phaseName) ?? 0
        let seasonIndex = TerrariumRules.skySeasonNames.firstIndex(of: season) ?? 0
        let weather = TerrariumRules.skyWeatherNames.firstIndex(of: condition ?? "none") ?? 0
        return "\(phase)\(seasonIndex)\(weather)"
    }
    let orbit: Double
    let daylight: Double
    let twilight: Double
    let season: String
    let condition: String?

    init(date: Date, reading: AquariumReading, zone: TimeZone = .autoupdatingCurrent) {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let parts = calendar.dateComponents([.month, .hour, .minute], from: date)
        let hour = parts.hour ?? 0
        let fraction = Double(parts.minute ?? 0) / 60
        func sample(_ curve: [Double]) -> Double {
            let next = curve[(hour + 1) % curve.count]
            return curve[hour] + (next - curve[hour]) * fraction
        }
        orbit = (Double((hour + 6) % 12) + fraction) / 12
        daylight = sample(TerrariumRules.skyDay)
        twilight = sample(TerrariumRules.skyGlow)
        phaseName = twilight >= TerrariumRules.skyNightLevel ? (hour < 12 ? "dawn" : "dusk")
            : daylight < TerrariumRules.skyNightLevel ? "night" : "day"
        let month = (parts.month ?? 1) - 1
        season = TerrariumRules.skySeasons[(month + (reading.southern == true ? 6 : 0)) % 12]
        condition = reading.condition(at: date)
    }

    var tint: Color {
        switch season {
        case "spring": DesignTokens.Kelp.s300
        case "summer": DesignTokens.Kelp.s500
        case "autumn": DesignTokens.Coral.s500
        default: DesignTokens.Tide.s100
        }
    }

    // Only the surface receives light. No state colors, poses, labels or hit tests change.
    func paint(_ context: inout GraphicsContext, size: CGSize, pixel: Bool, tick: Int) {
        let w = size.width, h = size.height * TerrariumRules.skyFraction
        guard w > 0, h > 0 else { return }
        let cell = max(1, (min(w, size.height) / CGFloat(TerrariumRules.pixelShortEdge)).rounded())
        let light = DesignTokens.Tide.s50
        let wet = condition == "rain" || condition == "storm"
        let snow = condition == "snow"
        let overcast = wet || snow || condition == "cloud" || condition == "fog"
        let strength = overcast ? TerrariumRules.skyLightOvercast : TerrariumRules.skyLightClear
        func wash(_ color: Color, _ opacity: Double) {
            guard opacity > 0 else { return }
            if pixel {
                for i in 0..<TerrariumRules.pixelDepthBands {
                    let step = h / CGFloat(TerrariumRules.pixelDepthBands)
                    let y = CGFloat(i) * step
                    let band = CGRect(x: 0, y: y.rounded(), width: w, height: (y + step).rounded() - y.rounded())
                    context.fill(Path(band), with: .color(color.opacity(opacity * (1 - y / h))))
                }
            } else {
                context.fill(Path(CGRect(x: 0, y: 0, width: w, height: h)),
                             with: .linearGradient(Gradient(colors: [color.opacity(opacity), .clear]),
                                                   startPoint: .zero, endPoint: CGPoint(x: 0, y: h)))
            }
        }
        wash(tint, TerrariumRules.skyLightBase + daylight * strength)
        wash(DesignTokens.Coral.s500, twilight * strength)
        wash(TerrariumColors.deepSea, (1 - daylight) * TerrariumRules.skyShadow)
        if overcast { wash(condition == "storm" ? TerrariumColors.deepSea : DesignTokens.Ink.s300,
                           condition == "fog" ? TerrariumRules.skyMist : TerrariumRules.skyHaze) }

        func fleck(_ x: CGFloat, _ y: CGFloat, _ width: CGFloat, _ height: CGFloat, _ color: Color) {
            let rect = CGRect(x: pixel ? (x / cell).rounded() * cell : x,
                              y: pixel ? (y / cell).rounded() * cell : y, width: width, height: height)
            context.fill(pixel ? Path(rect) : Path(ellipseIn: rect), with: .color(color))
        }
        if !overcast {
            let moon = daylight < TerrariumRules.skyNightLevel
            let sprite = moon ? TerrariumRules.skyMoon : TerrariumRules.skySun
            let unit = min(cell, h / 12)
            let x = w * (0.16 + orbit * 0.68)
            let y = h * (0.42 - 0.30 * sin(orbit * .pi))
            let color = light.opacity(0.76)
            if pixel {
                for (row, line) in sprite.enumerated() {
                    for (column, point) in line.enumerated() where point == "#" {
                        let rect = CGRect(x: x.rounded() + CGFloat(column) * unit,
                                          y: y.rounded() + CGFloat(row) * unit, width: unit, height: unit)
                        context.fill(Path(rect), with: .color(color))
                    }
                }
            } else {
                let diameter = CGFloat(sprite.count) * unit
                fleck(x, y, diameter, diameter, color)
                if moon {
                    fleck(x + unit * 2, y - unit, diameter, diameter, TerrariumColors.deepSea.opacity(0.95))
                }
            }
        }
        let count = max(TerrariumRules.skyMinDrops, min(TerrariumRules.skyMaxDrops, Int(w / CGFloat(TerrariumRules.skySpacing))))
        for i in 0..<count {
            let column = (i * TerrariumRules.skyDropStride + TerrariumRules.skyDropOffset) % TerrariumRules.skyDropPeriod
            let x = CGFloat(column) / CGFloat(TerrariumRules.skyDropPeriod) * w
            let phase = i * TerrariumRules.skyPhaseStride + tick * (wet ? TerrariumRules.skyRainStep : 1)
            let fraction = CGFloat(phase % TerrariumRules.skyCycle) / CGFloat(TerrariumRules.skyCycle)
            let y = h * (0.05 + fraction * 0.76)
            if wet {
                if fraction < TerrariumRules.skySplashStart {
                    fleck(x, y, cell * 0.6, cell * 2, light.opacity(0.48))
                } else {
                    let radius = cell * (2 + 9 * (fraction - TerrariumRules.skySplashStart))
                    fleck(x - radius, h * TerrariumRules.skyWaterline, 2 * radius, cell * 0.5, light.opacity(1 - fraction))
                }
            } else if snow {
                fleck(x + sin(fraction * 6) * cell, y, cell, cell, light.opacity(0.62))
            } else if overcast {
                fleck(x, h * CGFloat(i % 5 + 1) / 9, cell * 6, cell, light.opacity(0.09))
            } else if daylight < TerrariumRules.skyNightLevel {
                fleck(x, h * CGFloat(i % 7 + 1) / 10, cell * 0.6, cell * 0.6, light.opacity(0.42))
            } else if i % 3 == 0 {
                fleck(x, h * 0.36, cell * 3, cell, tint.opacity(0.6))
            }
        }
    }
}

#if os(iOS)
private final class SkyRequestDelegate: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping @Sendable (URLRequest?) -> Void) { completionHandler(nil) }
}

extension AquariumReading {
    static func request(_ endpoint: String) -> URLRequest? {
        guard var parts = URLComponents(string: endpoint), let scheme = parts.scheme?.lowercased(),
              ["ws", "wss"].contains(scheme), parts.host != nil,
              parts.user == nil, parts.password == nil else { return nil }
        parts.scheme = scheme == "wss" ? "https" : "http"
        parts.path = TerrariumRules.skyPath
        parts.query = nil
        parts.fragment = nil
        guard let url = parts.url else { return nil }
        var request = URLRequest(url: url)
        request.timeoutInterval = Double(TerrariumRules.skyTimeoutMs) / 1000
        if let token = PairingCredential.token(in: endpoint) {
            request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        }
        request.setValue(DeviceIdentity.current, forHTTPHeaderField: PairingCodeRules.DEVICE_ID_HEADER)
        return request
    }

    static func fetch(_ endpoint: String) async throws -> Self {
        guard let request = request(endpoint) else { return Self() }
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForResource = request.timeoutInterval
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        let (data, response) = try await session.data(for: request, delegate: SkyRequestDelegate())
        guard (response as? HTTPURLResponse)?.statusCode == 200, data.count < 4096 else { return Self() }
        let reading = try JSONDecoder().decode(Self.self, from: data)
        return reading.source == "met-no" ? reading : Self(southern: reading.southern)
    }
}
#endif

struct AquariumSkyView: View {
    let pixel: Bool
    let endpoint: String?
    let local: AquariumReading
    let needsCredit: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var phase
    @State private var remote = AquariumReading()
    private var reading: AquariumReading { endpoint == nil ? local : remote }

    var body: some View {
        TimelineView(.periodic(from: .now, by: 60)) { clock in
            let sky = AquariumSky(date: max(clock.date, Date()), reading: reading)
            let hz = Double(pixel ? TerrariumRules.skyPixelHz : TerrariumRules.skyLivingHz)
            let moving = ["rain", "storm", "snow"].contains(sky.condition ?? "")
            ZStack(alignment: .topTrailing) {
                if pixel {
                    // Let the resident canvas draw the sky behind sprites and labels.
                    Color.clear.preference(key: PixelSkyKey.self, value: sky).allowsHitTesting(false)
                } else {
                    TimelineView(.animation(minimumInterval: 1 / hz,
                                            paused: reduceMotion || phase != .active || !moving)) { frame in
                        Canvas { context, size in
                            let tick = Int(frame.date.timeIntervalSinceReferenceDate * hz) % TerrariumRules.skyCycle
                            sky.paint(&context, size: size, pixel: pixel, tick: reduceMotion ? 0 : tick)
                        }
                    }
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
                }
                if needsCredit, sky.condition != nil,
                   let url = URL(string: reading.appleLegalURL ?? "https://api.met.no/"), url.scheme == "https" {
                    Link(reading.source == "apple-weather" ? " Weather" : "MET Norway", destination: url)
                        .font(.caption2).foregroundStyle(DesignTokens.Tide.s50)
                        .padding(4).background(TerrariumColors.deepSea.opacity(0.8), in: Capsule())
                        .padding(.trailing, 52).padding(.top, 8)
                }
            }
        }
        #if os(iOS)
        .task(id: phase == .active ? endpoint : nil) {
            guard phase == .active, let endpoint else { remote = AquariumReading(); return }
            remote = AquariumReading()
            while !Task.isCancelled {
                do {
                    let next = try await AquariumReading.fetch(endpoint)
                    try Task.checkCancellation()
                    remote = next
                } catch { if Task.isCancelled { return } }
                do { try await Task.sleep(for: .milliseconds(TerrariumRules.skyRefreshMs)) } catch { return }
            }
        }
        #endif
    }
}
