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

/// The illuminated limb is a semicircle. The terminator is a half ellipse
/// whose signed width passes through zero at quarter Moon.
struct AquariumMoon: Shape, Equatable {
    let fraction: Double
    let right: Bool

    init(date: Date, southern: Bool) {
        let t = (date.timeIntervalSince1970 * 1000 - Double(TerrariumRules.skyJ2000Ms))
            / Double(TerrariumRules.skyCenturyMs)
        let rad = Double.pi / 180
        func angle(_ pair: [Double]) -> Double { (pair[0] + pair[1] * t) * rad }
        let d = angle(TerrariumRules.skyLunarElongation)
        let m = angle(TerrariumRules.skyLunarSolarAnomaly)
        let p = angle(TerrariumRules.skyLunarAnomaly)
        let c = TerrariumRules.skyLunarCorrection
        let phase = d + rad * (c[0] * sin(p) + c[1] * sin(m)
            + c[2] * sin(2 * d - p) + c[3] * sin(2 * d)
            + c[4] * sin(2 * p) + c[5] * sin(d))
        fraction = (1 - cos(phase)) / 2
        right = (sin(phase) >= 0) != southern
    }

    func path(in rect: CGRect) -> Path {
        var path = Path()
        guard fraction >= TerrariumRules.skyMoonCutoff else { return path }
        let radius = min(rect.width, rect.height) / 2
        let transform = CGAffineTransform(translationX: rect.midX, y: rect.midY)
            .scaledBy(x: right ? 1 : -1, y: 1)
        path.addArc(center: .zero, radius: radius, startAngle: .degrees(-90), endAngle: .degrees(90),
                    clockwise: false, transform: transform)
        path.addArc(center: .zero, radius: radius, startAngle: .degrees(90), endAngle: .degrees(-90),
                    clockwise: true, transform: transform.scaledBy(x: 1 - 2 * fraction, y: 1))
        path.closeSubpath()
        return path
    }
}

struct AquariumSky: Equatable, Sendable {
    #if os(macOS)
    static let macBandLimit: CGFloat = 74
    #endif
    let phaseName: String
    var displayStamp: String {
        let phase = TerrariumRules.skyPhases.firstIndex(of: phaseName) ?? 0
        let seasonIndex = TerrariumRules.skySeasonNames.firstIndex(of: season) ?? 0
        let weather = TerrariumRules.skyWeatherNames.firstIndex(of: condition ?? "none") ?? 0
        return "\(phase)\(seasonIndex)\(weather)"
    }
    let moon: AquariumMoon
    let night: Bool
    let visibility: Double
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
        moon = AquariumMoon(date: date, southern: reading.southern == true)
        let start = TerrariumRules.skyDayStart, end = TerrariumRules.skyNightStart
        night = hour < start || hour >= end
        let length = end - start
        let elapsed = night ? (hour + 24 - end) % 24 : hour - start
        orbit = (Double(elapsed) + fraction) / Double(night ? 24 - length : length)
        visibility = min(1, min(orbit, 1 - orbit) / TerrariumRules.skyEdgeFade)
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

    private static let rows = TerrariumRules.skySun.map { CGFloat($0.filter { $0 == "#" }.count) }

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

        let water = h * TerrariumRules.skyWaterline
        let count = max(TerrariumRules.skyMinDrops, min(TerrariumRules.skyMaxDrops, Int(w / CGFloat(TerrariumRules.skySpacing))))
        func fleck(_ x: CGFloat, _ y: CGFloat, _ width: CGFloat, _ height: CGFloat, _ color: Color) {
            let rect = CGRect(x: pixel ? (x / cell).rounded() * cell : x,
                              y: pixel ? (y / cell).rounded() * cell : y, width: width, height: height)
            context.fill(pixel ? Path(rect) : Path(ellipseIn: rect), with: .color(color))
        }
        func variation(_ i: Int) -> CGFloat {
            CGFloat(i * TerrariumRules.skyStarStride % TerrariumRules.skyStarPeriod) / CGFloat(TerrariumRules.skyStarPeriod)
        }
        func varied(_ pair: [Double], _ a: CGFloat) -> CGFloat { pair[0] + a * pair[1] }
        func column(_ i: Int) -> CGFloat {
            let index = (i * TerrariumRules.skyDropStride + TerrariumRules.skyDropOffset) % TerrariumRules.skyDropPeriod
            return w * CGFloat(index) / CGFloat(TerrariumRules.skyDropPeriod)
        }

        func clearSky() {
            // Keep the disk in the Mac title bar on tall windows.
            #if os(macOS)
            let band = min(h, Self.macBandLimit)
            #else
            let band = h
            #endif
            let inset = TerrariumRules.skyOrbitInset
            let x = w * (inset + orbit * (1 - 2 * inset))
            let y = band * (TerrariumRules.skyOrbitLow - TerrariumRules.skyOrbitRise * sin(orbit * .pi))
            let diameter = min(band, w) * TerrariumRules.skyDiskSize
            let radius = diameter / 2
            let lit = night ? moon.fraction : 1
            if night {
                for i in 0..<count {
                    let sx = column(i)
                    let sy = h * (TerrariumRules.skyStarTop + variation(i * i + i + 1) * TerrariumRules.skyStarDepth)
                    if lit >= TerrariumRules.skyMoonCutoff && hypot(sx - x, sy - y) < radius * TerrariumRules.skyStarClearance { continue }
                    let a = variation(i * i + 1)
                    let side = max(1, cell * varied(TerrariumRules.skyStarSize, a))
                    fleck(sx, sy, side, side, light.opacity(varied(TerrariumRules.skyStarAlpha, a) * (1 - twilight)))
                }
            }
            guard lit >= TerrariumRules.skyMoonCutoff, visibility > 0 else { return }
            let color = night ? DesignTokens.UI.hudText : DesignTokens.Tide.s100
            let opacity = TerrariumRules.skyDiskOpacity * visibility
            let radiance = visibility * sqrt(lit)
            if pixel {
                let n = CGFloat(Self.rows.count)
                let unit = max(1, (diameter / n).rounded(.down))
                let left = (x - unit * n / 2).rounded()
                let top = max(0, (y - unit * n / 2).rounded())
                for (i, width) in Self.rows.enumerated() {
                    let edge = left + unit * (n - width) / 2
                    let solid = floor(width * lit)
                    let partial = width * lit - solid
                    let right = night && moon.right
                    let start = right ? width - solid : 0
                    let rect = CGRect(x: edge + start * unit, y: top + CGFloat(i) * unit,
                                      width: solid * unit, height: unit)
                    if solid > 0 { context.fill(Path(rect), with: .color(color.opacity(opacity))) }
                    if partial > 0 {
                        let fringe = CGRect(x: right ? rect.minX - unit : rect.maxX, y: rect.minY, width: unit, height: unit)
                        context.fill(Path(fringe), with: .color(color.opacity(opacity * partial)))
                    }
                }
            } else {
                let center = CGPoint(x: x, y: y)
                let halo = radius * TerrariumRules.skyHaloSize
                let glow = color.opacity(TerrariumRules.skyHaloOpacity * radiance)
                context.fill(Path(CGRect(x: 0, y: 0, width: w, height: h)),
                             with: .radialGradient(Gradient(colors: [glow, .clear]), center: center,
                                                   startRadius: 0, endRadius: halo))
                let disk = CGRect(x: x - radius, y: y - radius, width: diameter, height: diameter)
                let face = night ? moon.path(in: disk) : Path(ellipseIn: disk)
                context.fill(face, with: .linearGradient(Gradient(colors: [light.opacity(opacity), color.opacity(opacity)]),
                               startPoint: CGPoint(x: x, y: disk.minY), endPoint: CGPoint(x: x, y: disk.maxY)))
            }
            for (i, scale) in TerrariumRules.skyReflectionWidths.enumerated() {
                let dx = diameter * TerrariumRules.skyReflectionOffsets[i]
                let dy = h * TerrariumRules.skyReflectionStep * CGFloat(i + 1)
                let alpha = TerrariumRules.skyReflectionOpacity * radiance / Double(i + 1)
                fleck(x + dx - radius * scale, water + dy, diameter * scale, max(1, cell / 2), color.opacity(alpha))
            }
        }

        func clouds() {
            // Fog hugs the surface. Higher clouds gather into irregular banks.
            let fog = condition == "fog"
            let banks = max(2, Int(w / CGFloat(TerrariumRules.skyCloudSpacing)) + 1)
            for i in 0..<banks {
                let a = variation(i * i + i + 1)
                let x = (CGFloat(i) + a) * w / CGFloat(banks)
                let y = h * (fog ? TerrariumRules.skyFogTop + a * TerrariumRules.skyFogDepth
                                 : TerrariumRules.skyCloudTop + a * TerrariumRules.skyCloudDepth)
                let span = h * TerrariumRules.skyCloudWidth * (TerrariumRules.skyCloudMinScale + a)
                let ink = light.opacity(TerrariumRules.skyCloudOpacity)
                if fog {
                    fleck(x - span, y, span * 2, cell, ink)
                    fleck(x - span / 2, y - cell * 2, span, cell, ink)
                } else {
                    var bank = Path()
                    for j in TerrariumRules.skyCloudX.indices {
                        let dx = x + span * TerrariumRules.skyCloudX[j]
                        let dy = y + h * TerrariumRules.skyCloudY[j]
                        let rect = CGRect(x: pixel ? (dx / cell).rounded() * cell : dx,
                                          y: pixel ? (dy / cell).rounded() * cell : dy,
                                          width: span * TerrariumRules.skyCloudW[j],
                                          height: h * TerrariumRules.skyCloudH[j])
                        if pixel { bank.addRect(rect) } else { bank.addEllipse(in: rect) }
                    }
                    context.fill(bank, with: .color(ink))
                }
            }
        }

        func precipitation() {
            for i in 0..<count {
                let x = column(i)
                let phase = i * TerrariumRules.skyPhaseStride + tick * (wet ? TerrariumRules.skyRainStep : 1)
                let fraction = CGFloat(phase % TerrariumRules.skyCycle) / CGFloat(TerrariumRules.skyCycle)
                let a = variation(i)
                if snow {
                    let side = cell * varied(TerrariumRules.skySnowSize, a)
                    let sway = sin((fraction + a) * 2 * .pi) * h * TerrariumRules.skySnowDrift
                    fleck(x + sway, fraction * water, side, side, light.opacity(varied(TerrariumRules.skySnowAlpha, a)))
                } else if fraction < TerrariumRules.skySplashStart {
                    let fall = fraction / TerrariumRules.skySplashStart
                    let drift = h * TerrariumRules.skyRainDrift
                    let length = h * varied(TerrariumRules.skyRainLength, a)
                    let top = CGPoint(x: x + drift * (1 - fall), y: fall * (water - length))
                    let ink = light.opacity(varied(TerrariumRules.skyRainAlpha, a))
                    if pixel {
                        fleck(top.x, top.y, max(1, cell / 2), length, ink)
                    } else {
                        var streak = Path()
                        streak.move(to: top)
                        streak.addLine(to: CGPoint(x: top.x - drift * length / water, y: top.y + length))
                        context.stroke(streak, with: .color(ink), lineWidth: max(1, cell / 3))
                    }
                } else {
                    let spread = (fraction - TerrariumRules.skySplashStart) / (1 - TerrariumRules.skySplashStart)
                    let radius = cell * (1 + 2 * spread)
                    fleck(x - radius, water, 2 * radius, max(1, cell / 3), light.opacity((1 - spread) * TerrariumRules.skySplashAlpha))
                }
            }
        }

        if !overcast { clearSky() }
        else if wet || snow { precipitation() }
        else { clouds() }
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
