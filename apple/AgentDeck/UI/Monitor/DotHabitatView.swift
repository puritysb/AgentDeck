import SwiftUI

/// Dot in the habitat, with the same shell clock and name-tag treatment as its neighbours.
struct DotHabitatView: View {
    let snapshot: DotSurfaceSnapshot
    var animationPaused = false
    var labelsVisible = true
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var swim = HermesSwim(id: "habitat:dot", position: [Float((DotHabitatRules.homeX-0.5)*8), Float((0.82-DotHabitatRules.homeY)*7), 0])
    @State private var showReport = false
    private var home: SIMD3<Float> { [Float((DotHabitatRules.homeX-0.5)*8),Float((0.82-DotHabitatRules.homeY)*7),0] }
    private var playbackID: String { "\(snapshot.configured)|\(snapshot.hosting)|\(snapshot.reportedAt ?? 0)|\(snapshot.phase(at: Int(Date().timeIntervalSince1970*1000)))|\(scenePhase == .active)|\(animationPaused)|\(reduceMotion)" }
    var body: some View {
        GeometryReader { geo in
            let side = min(DotHabitatRules.maxSize,max(DotHabitatRules.minSize,geo.size.height*DotHabitatRules.sizeFraction))
            let now = Int(Date().timeIntervalSince1970 * 1000)
            let parked = reduceMotion || animationPaused
            let emergence = parked ? (snapshot.inhabitsHabitat(at: now) ? 1.0 : 0.0) : Double(swim.emergence)
            let x = parked ? geo.size.width * DotHabitatRules.homeX : CGFloat(0.5 + swim.position.x / 8) * geo.size.width
            let y = (parked ? geo.size.height * DotHabitatRules.homeY : CGFloat(0.82 - swim.position.y / 7) * geo.size.height)
                + (1 - emergence) * side / 2
            let phase = snapshot.phase(at: now)
            if emergence > 0.02 {
                ZStack {
                    DotCharacterImage(appearance: snapshot.appearance)
                        .frame(width: side, height: side).position(x: x, y: y)
                        .allowsHitTesting(false)
                    if labelsVisible && snapshot.configured {
                        Canvas { context, size in
                            drawTerrariumNameTag(context: &context, name: "Dot", cx: x, bodyTopY: y - side / 2,
                                bodyMetric: terrariumNameTagMetric(canvasWidth: size.width, scale: 1),
                                backgroundColor: TerrariumColors.deepSea,
                                rank: phase == 3 || phase == 5 ? .awaiting : phase == 2 ? .working : .idle)
                        }.allowsHitTesting(false)
                    }
                    Button { showReport = true } label: {
                        Color.clear.frame(width: max(44, side), height: max(44, side)).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).position(x: x, y: y)
                    .accessibilityLabel("Dot. \(DotAppearanceRules.displayLabels[phase]). Open report.")
                }.opacity(emergence)
            }
        }
        .task(id:playbackID) {
            let enabled=scenePhase == .active && !animationPaused && !reduceMotion
            var previous=ProcessInfo.processInfo.systemUptime
            repeat {
                let time=ProcessInfo.processInfo.systemUptime
                let now=Int(Date().timeIntervalSince1970*1000),code=snapshot.phase(at:Int(Date().timeIntervalSince1970*1000))
                swim.step(enabled ? Float(time-previous) : 0,home:[(TerrariumRules.hermesHomeCanvasX-0.5)*8,(0.82-TerrariumRules.hermesHomeCanvasY)*7,0],size:0.5,
                    activity:code==2 ? .working : code==3 ? .waiting : code==5 ? .error : .idle,
                    neighbours:[],aspect:1.6,shellActive:snapshot.inhabitsHabitat(at:now),berth:home)
                previous=time
                if !enabled { break }
                try? await Task.sleep(for:.seconds(1.0/30))
            } while !Task.isCancelled
        }
        .sheet(isPresented: $showReport) { DotCompanionView(snapshot: snapshot) }
    }
}
