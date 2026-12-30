package dev.agentdeck.terrarium

import android.content.Context
import android.graphics.Canvas
import android.graphics.Bitmap
import android.graphics.Paint
import android.graphics.RectF
import dev.agentdeck.net.DotAppearance
import dev.agentdeck.net.DotSurfaceSnapshot
import dev.agentdeck.net.DotSurfaceRules
import android.opengl.Matrix
import com.google.android.filament.EntityManager
import com.google.android.filament.gltfio.AssetLoader
import com.google.android.filament.gltfio.FilamentAsset
import com.google.android.filament.gltfio.ResourceLoader
import com.google.android.filament.gltfio.UbershaderProvider
import com.google.android.filament.utils.ModelViewer
import java.nio.ByteBuffer
import kotlin.math.*

internal fun openClawScale(count: Int, aspect: Float): Float = with(TerrariumRules) {
    if (count <= 0) return NATIVE_OPEN_CLAW_SCALE
    val width = (NATIVE_FLOOR_WIDTH_PER_ASPECT * aspect).coerceIn(NATIVE_FLOOR_MIN_WIDTH, NATIVE_FLOOR_MAX_WIDTH)
    val columns = ceil(sqrt(count * width / NATIVE_FLOOR_COLUMN_AREA)).toInt().coerceIn(1, count)
    minOf(NATIVE_OPEN_CLAW_SCALE, width / columns * NATIVE_FLOOR_CELL_SCALE,
        NATIVE_FLOOR_CROWD_SCALE / sqrt(count.toFloat()))
}

internal fun dotAquariumResident(dot: DotSurfaceSnapshot, now: Long): AquariumResident {
    val code=dot.effectiveCode(now)
    return AquariumResident("habitat:dot","dot",if(code==0) "Dot" else "Dot · "+DotSurfaceRules.compactLabels[code],
        if(code==2) OctopusVisualState.WORKING else if(code==3 || code==5) OctopusVisualState.ASKING else OctopusVisualState.FLOATING,
        dot=dot,habitatActive=dot.inhabitsHabitat(now))
}

/** Uses the canonical state projection, including its observed child census. */
internal data class AquariumResident(val id: String, val kind: String, val title: String,
    val state: OctopusVisualState, val helpers: Int = 0, val backgroundTaskCount: Int? = null, val backgroundAttention: Boolean = false, val ciWaitLabel: String? = null, val ciWait: dev.agentdeck.net.CiWaitStatus? = null, val dot: DotSurfaceSnapshot? = null, val habitatActive: Boolean? = null,
    val observation: String? = null, val failed: Boolean = false)

internal fun aquariumResidents(state: TerrariumState): List<AquariumResident> {
    fun project(item: AgentCreatureState, kind: String) = AquariumResident(
        item.sessionId, kind, item.displayName ?: kind, item.visualState, item.subagentActivity.activeCount)
    val result = state.agents.mapNotNull { item ->
        val kind = when (item.agentType) {
            "claude-code" -> "claudecode"
            "kiro", "kiro-cli", "kiro-ide" -> "kiro"
            else -> null
        }
        kind?.let { project(item, it) }
    } + state.cloudCreatures.map { project(it, "codex") } +
        state.openCodeCreatures.mapNotNull { item ->
            when (item.agentType) {
                "opencode" -> project(item, "opencode")
                "kiro-cli", "kiro-ide" -> project(item, "kiro")
                // assets/terrarium/export-android-hermes.py — the bundled
                // mermaid, decimated with the original live skin and bone hierarchy.
                "hermes" -> project(item, "hermes")
                else -> null
            }
        } +
        state.antigravityCreatures.map { project(it, "antigravity") }
    val claw = if (state.crayfish == CrayfishVisualState.DORMANT) emptyList() else listOf(
        AquariumResident("openclaw-gateway", "openclaw", "OpenClaw", when (state.crayfish) {
            CrayfishVisualState.ROUTING -> OctopusVisualState.WORKING
            CrayfishVisualState.WAITING -> OctopusVisualState.ASKING
            else -> OctopusVisualState.FLOATING
        }, state.workerCrayfishCount))
    return (result + claw + listOfNotNull(state.dot?.takeIf { it.configured }?.let { dotAquariumResident(it,System.currentTimeMillis()) })).distinctBy { it.id }.map { it.copy(backgroundTaskCount = state.backgroundTaskCounts[it.id], backgroundAttention = it.id in state.backgroundAttentionIds, ciWaitLabel = state.ciWaitLabels[it.id], ciWait = state.ciWaits[it.id]) } +
        personalSwimmers(state.aquariumAssistants)
}

/** Keep readable models bounded; every session remains accessible in the roster. */
internal fun visibleAquariumResidents(items: List<AquariumResident>, focusedId: String?): List<AquariumResident> =
    items.sortedWith(compareBy<AquariumResident> {
        when { it.id == focusedId -> 0; it.state == OctopusVisualState.ASKING -> 1
            it.ciWait?.agentWaiting == true || it.ciWait?.phase == "failed" -> 2; it.state == OctopusVisualState.WORKING -> 3; else -> 4 }
    }.thenBy { if (it.ciWait?.agentWaiting == true || it.ciWait?.phase == "failed") it.ciWait.openedAt else 0L }.thenBy { it.id }).take(TerrariumRules.NATIVE_RESIDENT_LIMIT)

internal data class ShellNeighbourSlot(val x:Float,val y:Float,val z:Float)
internal fun shellNeighbour(index:Int,count:Int,aspect:Float):ShellNeighbourSlot {
    val width=min(TerrariumRules.HERMES_HOME_NEIGHBOUR_SCENE_MAX_WIDTH,max(TerrariumRules.HERMES_HOME_NEIGHBOUR_SCENE_MIN_WIDTH,TerrariumRules.HERMES_HOME_NEIGHBOUR_SCENE_ASPECT*aspect))
    val lane=min(TerrariumRules.HERMES_HOME_NEIGHBOUR_LANE_MAX_X,max(TerrariumRules.HERMES_HOME_NEIGHBOUR_LANE_MIN_X,width*TerrariumRules.HERMES_HOME_NEIGHBOUR_LANE_WIDTH_FRACTION))
    val side=if(count>1 && index%2==0) -1f else 1f
    return ShellNeighbourSlot(side*lane,TerrariumRules.HERMES_HOME_NEIGHBOUR_FLOOR+(index/2)*TerrariumRules.HERMES_HOME_NEIGHBOUR_RISE,TerrariumRules.HERMES_HOME_NEIGHBOUR_Z-(index/2)*TerrariumRules.HERMES_HOME_NEIGHBOUR_DEPTH)
}

internal fun shellBerth(index:Int,count:Int,aspect:Float):ShellNeighbourSlot {
    val width=min(TerrariumRules.HERMES_HOME_NEIGHBOUR_SCENE_MAX_WIDTH,max(TerrariumRules.HERMES_HOME_NEIGHBOUR_SCENE_MIN_WIDTH,TerrariumRules.HERMES_HOME_NEIGHBOUR_SCENE_ASPECT*aspect))
    val lane=min(TerrariumRules.HERMES_HOME_BERTH_LANE_MAX_X,max(TerrariumRules.HERMES_HOME_BERTH_LANE_MIN_X,width*TerrariumRules.HERMES_HOME_BERTH_LANE_WIDTH_FRACTION))
    val side=if(count>1 && index%2==0) -1f else 1f
    return ShellNeighbourSlot(side*lane,TerrariumRules.HERMES_HOME_BERTH_FLOOR+(index/2)*TerrariumRules.HERMES_HOME_BERTH_RISE,TerrariumRules.HERMES_HOME_BERTH_Z-(index/2)*TerrariumRules.HERMES_HOME_BERTH_DEPTH)
}

/** Filament resources live and die with the surface's engine, never with recomposition. */
internal class AquariumResidents(private val context: Context, private val viewer: ModelViewer) {
    private val materials = UbershaderProvider(viewer.engine)
    private val loader = AssetLoader(viewer.engine, materials, EntityManager.get())
    private val resources = ResourceLoader(viewer.engine)
    private val buddies = BackgroundAquariumBuddies(context,viewer,loader,resources)
    private val transforms = viewer.engine.transformManager
    // Animation transactions sort TransformManager storage. Only entity IDs are
    // stable across frames, asset additions and removals; resolve instances at use.
    private data class Joint(val entity: Int, val name: String, val rest: FloatArray)
    private data class Body(val asset: FilamentAsset, val support: FilamentAsset?, val joints: List<Joint>, val shellLid: Joint?, val pedestal: FilamentAsset?, val lids: IntArray, val alwaysHidden: IntArray,
        var item: AquariumResident, var phase: Float,
        val swimmer: SwimmerPose? = if (item.observation == null) null else SwimmerPose(phase),
        var swimmerVisible: Boolean = true, var swimmerRetiring: Boolean = false,
        var appearance: DotAppearance? = null, var portrait: Bitmap? = null,
        val hermes: HermesHomeMotion = HermesHomeMotion(phase), var hermesVisible: Boolean = true, var homeX: Float = 0f, var shellY: Float = 0f, var homeZ: Float = 0f, var effort: Float = 0f,
        var attention: Float = 0f, var initialized: Boolean = false, var companion: FilamentAsset? = null, var ciMotion: CiCompanionMotion = CiCompanionMotion(item.id), var size: Float = .78f, val footHeight: Float = 0f, var x: Float = 0f, var y: Float = 0f, var z: Float = 0f,
        /** Model-space silhouette bounds, for keeping tags off other residents. */
        val centerX: Float = 0f, val centerY: Float = 0f, val halfX: Float = .5f, val halfY: Float = .5f)
    private val bodies = linkedMapOf<String, Body>()
    private val shellTraffic=SharedShellTraffic()
    private var sharedOpening=0f
    private var sharedShell:FilamentAsset?=null
    private var sharedLid:Joint?=null
    private fun hasShell(kind:String)=kind=="hermes" || kind=="dot" || kind=="openclaw"
    private fun wantsOutside(body:Body)=body.item.habitatActive ?: (body.item.kind=="openclaw" || body.item.state==OctopusVisualState.WORKING || body.item.state==OctopusVisualState.ASKING)
    private fun entranceY(body:Body)=TerrariumRules.HERMES_HOME_SHARED_FLOOR+body.footHeight*body.size+TerrariumRules.HERMES_HOME_BASIN_CLEARANCE

    private var ciSource: ByteArray? = null
    private fun loadCompanion(): FilamentAsset {
        val bytes=ciSource ?: context.assets.open("residents/ci-companion.glb").use { it.readBytes() }.also { ciSource=it }
        val buffer=ByteBuffer.allocateDirect(bytes.size).apply { put(bytes);flip() }
        val asset=requireNotNull(loader.createAsset(buffer));resources.loadResources(asset);asset.releaseSourceData()
        return asset
    }
    private var all = emptyList<AquariumResident>()
    private var focusedId: String? = null
    private val matrix = FloatArray(16)
    private val pose = FloatArray(16)
    private val viewProjection = FloatArray(16)
    private val cameraView = DoubleArray(16)
    private val floatView = FloatArray(16)
    private val cameraProjection = DoubleArray(16)
    private val floatProjection = FloatArray(16)
    private val point = FloatArray(4)
    private val projected = FloatArray(4)
    private val overlay = AquariumResidentOverlay(context)
    private val portraitPaint=Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    private val portraitRect=RectF()
    private var screenX = 0f
    private var screenY = 0f
    // Fauna snail remains in the shared habitat hierarchy. Its authored
    // animation follows the rock surface and feelers; applyAnimation owns it.
    private data class Fish(val entity: Int, var dx: Float = 0f, var dy: Float = 0f, var dz: Float = 0f)
    private val fish = viewer.asset?.entities?.map { entity ->
        if (viewer.asset?.getName(entity)?.startsWith("Fish yaw") == true)
            Fish(entity) else null
    }?.filterNotNull().orEmpty()

    /** Add a damped disturbance after authored swimming, so work strokes part the school. */
    private fun disturbSchool(dt: Float) {
        val blend = 1f - exp(-dt * 4f)
        for (f in fish) {
            transforms.getTransform(transforms.getInstance(f.entity), pose)
            var dx = 0f; var dy = 0f; var dz = 0f
            for (body in bodies.values) {
                val x = pose[12] - body.x
                val y = (pose[13] - body.y) * .5f
                val z = pose[14] - body.z
                val distance = sqrt(x*x + y*y + z*z).coerceAtLeast(.1f)
                val stroke = max(0f, sin(body.phase)).pow(4) * body.effort
                val influence = max(0f, 1f - distance / 2.8f) * (.12f + stroke)
                dx += x / distance * influence
                dy += y / distance * influence
                dz += z / distance * influence
            }
            f.dx += (dx.coerceIn(-.7f, .7f) - f.dx) * blend
            f.dy += (dy.coerceIn(-.3f, .3f) - f.dy) * blend
            f.dz += (dz.coerceIn(-.7f, .7f) - f.dz) * blend
            pose[12] += f.dx; pose[13] += f.dy; pose[14] += f.dz
            transforms.setTransform(transforms.getInstance(f.entity), pose)
        }
    }

    fun sync(state: TerrariumState, focus: String?) {
        val projected = aquariumResidents(state)
        val projectedIDs=projected.map { it.id }.toSet()
        val returning=bodies.values.filter { hasShell(it.item.kind) && it.item.id !in projectedIDs && (it.hermes.shellOpen>0f || it.hermes.emergence>0f) }
            .map { it.item.copy(dot=null,habitatActive=false,state=OctopusVisualState.SLEEPING) }
        val retiringSwimmers=bodies.values.filter { it.swimmer != null && it.item.id !in projectedIDs && it.swimmer.arrival > 0f }
            .map { it.item.copy(state=OctopusVisualState.FLOATING,failed=false) }
        val retiringSwimmerIDs = retiringSwimmers.map { it.id }.toSet()
        val next=projected+returning+retiringSwimmers
        if(all==next && focusedId==focus)return
        all = next
        focusedId = focus
        val visible = visibleAquariumResidents(all, focus)
        val ids = visible.map { it.id }.toSet()
        for (id in bodies.keys.toList()) if (id !in ids) {
            val old = bodies.remove(id)!!
            viewer.scene.removeEntities(old.asset.entities)
            loader.destroyAsset(old.asset)
            old.support?.let { viewer.scene.removeEntities(it.entities); loader.destroyAsset(it) }
            old.pedestal?.let { viewer.scene.removeEntities(it.entities); loader.destroyAsset(it) }
            old.companion?.let { viewer.scene.removeEntities(it.entities); loader.destroyAsset(it) }
        }
        for (item in visible) {
            val existing = bodies[item.id]
            if (existing != null) {
                existing.item = item
                existing.swimmerRetiring = item.id in retiringSwimmerIDs
                existing.support?.let { viewer.scene.addEntities(it.entities) }
                if(item.ciWait==null) {
                    existing.companion?.let { viewer.scene.removeEntities(it.entities);loader.destroyAsset(it) }
                    existing.companion=null;existing.ciMotion=CiCompanionMotion(item.id)
                }
                continue
            }
            fun load(kind: String): FilamentAsset {
                val bytes = context.assets.open("residents/$kind.glb").use { it.readBytes() }
                val buffer = ByteBuffer.allocateDirect(bytes.size).apply { put(bytes); flip() }
                val asset = requireNotNull(loader.createAsset(buffer)) { "Invalid resident $kind" }
                resources.loadResources(asset)
                return asset
            }
            val asset = load(item.kind)
            val support = if (item.kind == "claudecode" || item.kind == "openclaw") load("substrate") else null
            support?.let { viewer.scene.addEntities(it.entities); it.releaseSourceData() }
            val joints = asset.entities.toList().mapNotNull { entity ->
                val name = asset.getName(entity) ?: ""
                if (!name.startsWith("joint_") && !(item.kind == "hermes" && name in setOf("spine", "tail_base", "tail_mid", "tail_tip", "fin", "fin_left", "fin_right", "wrist_left", "wrist_right", "hermes_head", "hermes_eye_left", "hermes_eye_right", "hermes_pupil_left", "hermes_pupil_right"))) null else {
                    val instance = transforms.getInstance(entity)
                    Joint(entity, name, transforms.getTransform(instance, FloatArray(16)))
                }
            }
            viewer.scene.addEntities(asset.entities)
            asset.releaseSourceData()
            val pedestal:FilamentAsset?=null
            if(hasShell(item.kind) && sharedShell==null) {
                sharedShell=load("hermes-shell").also { viewer.scene.addEntities(it.entities);it.releaseSourceData() }
                val house=sharedShell!!
                sharedLid=house.entities.firstOrNull { house.getName(it)=="shell_lid" }?.let { Joint(it,"shell_lid",transforms.getTransform(transforms.getInstance(it),FloatArray(16))) }
            }
            val shellLid = support?.entities?.firstOrNull { support.getName(it) == "shell_lid" }?.let {
                Joint(it, "shell_lid", transforms.getTransform(transforms.getInstance(it), FloatArray(16)))
            }
            val lids=if(item.kind=="hermes") asset.entities.filter { asset.getName(it)?.let { n -> n.startsWith("lid_skin_") || n.startsWith("closed_lid_") }==true }.toIntArray() else intArrayOf()
            val alwaysHidden=if(item.kind=="hermes") asset.entities.filter { asset.getName(it) in setOf("mouth_open","laptop_screen_alert") }.toIntArray() else intArrayOf()
            viewer.scene.removeEntities(lids);viewer.scene.removeEntities(alwaysHidden)
            bodies[item.id] = Body(asset, support, joints, shellLid, pedestal, lids, alwaysHidden, item, (item.id.hashCode().toLong() and 65535L) / 65535f * 6.28f,
                footHeight = asset.boundingBox.halfExtent[1] - asset.boundingBox.center[1],
                centerX = asset.boundingBox.center[0], centerY = asset.boundingBox.center[1],
                halfX = asset.boundingBox.halfExtent[0], halfY = asset.boundingBox.halfExtent[1])
        }
    }

    fun step(delta: Float, aspect: Float, animate: Boolean = true) {
        val dt = delta.coerceIn(0f, .05f)
        val blend = if (animate) 1f - exp(-dt * 3f) else 1f
        val columns = if (aspect < 1f) 2 else 4
        val width = min(6f, max(2f, aspect * 4f))
        val baseScale = if (aspect < 1f) .60f else .78f
        val groundedCount = bodies.values.count { it.item.kind in setOf("claudecode", "openclaw", "hermes", "dot") }
        val personalByKind = bodies.values.filter { it.swimmer != null }.groupBy { it.item.kind }
        val codingWaterCount = bodies.size - groundedCount - bodies.values.count { it.swimmer != null }
        val clawScale = openClawScale(groundedCount, aspect)
        val hasSharedHome=bodies.values.any { hasShell(it.item.kind) }
        val neighbourCount=bodies.values.count { it.item.kind=="claudecode" || it.item.kind=="openclaw" }
        val shellCount=bodies.values.count { hasShell(it.item.kind) && it.item.kind!="openclaw" }
        var shellIndex=0
        var neighbourIndex=0
        var groundIndex = 0
        var waterIndex = 0
        shellTraffic.update(bodies.values.filter { hasShell(it.item.kind) }.map { body ->
            SharedShellTraffic.Request(body.item.id,wantsOutside(body),body.hermes.emergence,
                sqrt((body.hermes.x-TerrariumRules.HERMES_HOME_SHARED_X).pow(2)+(body.hermes.y-body.hermes.mouthY(entranceY(body),body.size)).pow(2)+(body.hermes.z-body.hermes.mouthZ).pow(2))/max(.1f,body.size))
        })
        bodies.values.forEach { body ->
            body.item.dot?.let { body.item=dotAquariumResident(it,System.currentTimeMillis()) }
            val appearance=body.item.dot?.appearance
            if (appearance != body.appearance) {
                body.appearance = appearance
                body.portrait = appearance?.decodePortrait()
            }
            val oldX = body.x; val oldY = body.y; val oldZ = body.z
            body.effort += ((if (body.item.state == OctopusVisualState.WORKING) 1f else 0f) - body.effort) * blend
            body.attention += ((if (body.item.state == OctopusVisualState.ASKING) 1f else 0f) - body.attention) * blend
            val speed = body.swimmer?.let { dev.agentdeck.net.ExternalTaskArt.motion[body.item.kind]?.period }
            val idle = TerrariumRules.NATIVE_ACTIVITY_IDLE_RATE
            val rate = if (speed == null) idle + body.effort * TerrariumRules.NATIVE_ACTIVITY_WORK_RATE
                else idle + (2000f * PI.toFloat() / speed - idle) * max(body.effort, body.attention)
            body.phase += dt * rate
            val grounded = body.item.kind in setOf("claudecode", "openclaw", "hermes", "dot")
            var scale = if (grounded) min(baseScale, 1.8f / sqrt(groundedCount.toFloat())) else baseScale
            val isHermes = body.item.kind == "hermes"
            val swimmer = body.swimmer
            val habitatSlot = swimmer?.let {
                val peers = personalByKind[body.item.kind].orEmpty()
                personalHabitatSlot(body.item.kind, peers.indexOf(body).coerceAtLeast(0), peers.size, aspect)
            }
            if (swimmer != null && habitatSlot != null) {
                swimmer.stepHabitat(body.item.kind, dt, habitatSlot, !body.swimmerRetiring, body.effort, body.attention, animate)
                swimmer.update(body.item, dt, body.phase, body.effort, body.attention, animate)
                scale = habitatSlot.scale
            } else if (!grounded) {
                scale = min(scale, width / columns * .44f)
            }
            val hasShell = hasShell(body.item.kind)
            val floatingBerth=hasShell && body.item.kind!="openclaw"
            if (isHermes) scale *= 1.35f
            if (body.item.kind == "openclaw") scale = clawScale
            else if (grounded && !floatingBerth && hasSharedHome) scale = min(scale, TerrariumRules.HERMES_HOME_NEIGHBOUR_SIZE)
            body.size = scale
            val swing = sin(body.phase) * body.effort
            var homeX = 0f
            var surfaceY = .95f
            var neighbour: ShellNeighbourSlot? = null
            if (swimmer != null) {
                body.x = swimmer.x; body.y = swimmer.y; body.z = swimmer.z
                val showMesh = swimmer.visible
                if (body.swimmerVisible != showMesh) {
                    body.swimmerVisible = showMesh
                    if (showMesh) viewer.scene.addEntities(body.asset.entities) else viewer.scene.removeEntities(body.asset.entities)
                }
            } else {
                val index = if (grounded) groundIndex++ else waterIndex++
                val row = index / columns
                val count = min(columns, (if (grounded) groundedCount else codingWaterCount) - row * columns)
                val spacing = width / (if (grounded) min(columns, groundedCount) else columns).coerceAtLeast(1)
                // A lone clam gets a side home when mid-water residents occupy the centre.
                homeX = (index % columns - (count - 1) / 2f) * spacing -
                    if (hasShell && groundedCount == 1 && bodies.size > groundedCount) width * .25f else 0f
                neighbour = if(grounded && !floatingBerth && hasSharedHome) shellNeighbour(neighbourIndex++,neighbourCount,aspect) else null
                val berth = if(floatingBerth) shellBerth(shellIndex++,shellCount,aspect) else null
                if(neighbour!=null) homeX=neighbour.x
                if(berth!=null) homeX=berth.x
                surfaceY = berth?.y ?: neighbour?.y ?: (.95f + row * .48f)
                body.x = homeX + scale * if (grounded) sin(body.phase * .5f) * body.effort * TerrariumRules.NATIVE_ACTIVITY_GROUND_TRAVEL
                    else sin(body.phase * .5f) * .18f + swing * TerrariumRules.NATIVE_ACTIVITY_WATER_TRAVEL
                val waterRows = (codingWaterCount + columns - 1) / columns
                body.y = if (grounded) body.footHeight * scale + surfaceY
                    else swimmingHeight(row, waterRows) + sin(body.phase * .7f) * .06f
                body.z = if (grounded) berth?.let { it.z+scale*.35f } ?: neighbour?.z ?: (1.8f - row * 1.1f) else .9f - row * .65f
                val homeY = body.footHeight * scale + surfaceY + if (floatingBerth) .12f else 0f
                val homeZ = body.z
                body.homeX=homeX; body.shellY=surfaceY; body.homeZ=homeZ-scale*.35f
                if (hasShell) {
                    body.hermes.step(dt,shellTraffic.active(body.item.id,wantsOutside(body),body.hermes.emergence),
                        body.item.state==OctopusVisualState.ASKING,TerrariumRules.HERMES_HOME_SHARED_X,entranceY(body),
                        TerrariumRules.HERMES_HOME_SHARED_Z+scale*.35f,scale,aspect,animate,
                        berthX=homeX,berthY=homeY,berthZ=homeZ+(if(floatingBerth) TerrariumRules.HERMES_HOME_BERTH_FRONT else 0f),grounded=body.item.kind=="openclaw",aperture=sharedOpening,effort=body.effort)
                    body.homeX=TerrariumRules.HERMES_HOME_SHARED_X;body.shellY=TerrariumRules.HERMES_HOME_SHARED_FLOOR;body.homeZ=TerrariumRules.HERMES_HOME_SHARED_Z
                    body.x = body.hermes.x; body.y = body.hermes.y; body.z = body.hermes.z
                    // Hide the stock mesh when a profile supplies its own silhouette and eyes.
                    val showMesh = body.hermes.visible && body.portrait == null
                    if (body.hermesVisible != showMesh) {
                        body.hermesVisible = showMesh
                        if (body.hermesVisible) viewer.scene.addEntities(body.asset.entities) else viewer.scene.removeEntities(body.asset.entities)
                    }
                }
            }
            body.support?.let { shelf ->
                Matrix.setIdentityM(matrix, 0)
                if (floatingBerth) {
                    Matrix.translateM(matrix, 0, homeX, surfaceY, body.homeZ)
                    Matrix.scaleM(matrix, 0, scale * (if(isHermes) .8f else .65f), scale * .8f, scale * (if(isHermes) .8f else .9f))
                } else {
                    Matrix.translateM(matrix, 0, homeX, 0f, body.z)
                    if(neighbour!=null) Matrix.scaleM(matrix,0,max(TerrariumRules.HERMES_HOME_NEIGHBOUR_ROCK_MIN_WIDTH,scale*TerrariumRules.HERMES_HOME_NEIGHBOUR_ROCK_WIDTH),surfaceY,max(TerrariumRules.HERMES_HOME_NEIGHBOUR_ROCK_MIN_DEPTH,scale*TerrariumRules.HERMES_HOME_NEIGHBOUR_ROCK_DEPTH))
                    else Matrix.scaleM(matrix, 0, max(.65f, scale * 1.35f), surfaceY, max(.55f, scale))
                }
                transforms.setTransform(transforms.getInstance(shelf.root), matrix)
            }
            body.pedestal?.let { shelf ->
                Matrix.setIdentityM(matrix,0)
                Matrix.translateM(matrix,0,homeX,0f,body.homeZ)
                Matrix.scaleM(matrix,0,max(.65f,scale*1.35f),body.shellY,max(.55f,scale))
                transforms.setTransform(transforms.getInstance(shelf.root),matrix)
            }
            body.shellLid?.let { lid ->
                lid.rest.copyInto(pose)
                Matrix.rotateM(pose, 0, Math.toDegrees((-TerrariumRules.HERMES_HOME_LID_ANGLE * body.hermes.shellOpen).toDouble()).toFloat(), 1f, 0f, 0f)
                transforms.setTransform(transforms.getInstance(lid.entity), pose)
            }
            if (body.initialized && !hasShell && swimmer == null) {
                body.x = oldX+(body.x-oldX)*blend; body.y = oldY+(body.y-oldY)*blend; body.z = oldZ+(body.z-oldZ)*blend
            }
            body.initialized = true
            Matrix.setIdentityM(matrix, 0)
            Matrix.translateM(matrix, 0, body.x, body.y - if (hasShell) (1f-body.hermes.dockScale)*body.footHeight*scale else 0f, body.z)
            val yaw = if (hasShell) body.hermes.yaw else if (swimmer != null) swimmer.yaw else sin(body.phase * .5f) * if (grounded) body.effort * TerrariumRules.NATIVE_ACTIVITY_GROUND_YAW
                else .20f + body.effort * TerrariumRules.NATIVE_ACTIVITY_WORK_YAW
            Matrix.rotateM(matrix, 0, Math.toDegrees(yaw.toDouble()).toFloat(), 0f, 1f, 0f)
            if (hasShell && body.hermes.emergence==1f && body.item.kind!="openclaw") {
                Matrix.rotateM(matrix, 0, Math.toDegrees(body.hermes.pitch.toDouble()).toFloat(), 1f, 0f, 0f)
                Matrix.rotateM(matrix, 0, Math.toDegrees(body.hermes.roll.toDouble()).toFloat(), 0f, 0f, 1f)
            } else if (!grounded && swimmer == null) {
                Matrix.rotateM(matrix, 0, Math.toDegrees((swing * TerrariumRules.NATIVE_ACTIVITY_WORK_YAW).toDouble()).toFloat(), 1f, 0f, 0f)
                Matrix.rotateM(matrix, 0, Math.toDegrees((-swing * TerrariumRules.NATIVE_ACTIVITY_WORK_ROLL).toDouble()).toFloat(), 0f, 0f, 1f)
            }
            val breath = if (grounded || swimmer != null) 0f else sin(body.phase * 1.3f) * .009f + swing * TerrariumRules.NATIVE_ACTIVITY_WORK_BREATH
            val visibleScale=scale*(if(hasShell) body.hermes.dockScale else 1f)
            Matrix.scaleM(matrix, 0, visibleScale * (1f + breath), visibleScale * (1f - breath * .6f), visibleScale * (1f + breath))
            if (swimmer != null) {
                Matrix.translateM(matrix, 0, 0f, swimmer.lift, swimmer.depth)
                Matrix.rotateM(matrix, 0, Math.toDegrees(swimmer.roll.toDouble()).toFloat(), 0f, 0f, 1f)
                Matrix.rotateM(matrix, 0, Math.toDegrees(swimmer.pitch.toDouble()).toFloat(), 1f, 0f, 0f)
                val widthScale = swimmer.scale * (1f - swimmer.stretch / 2f)
                Matrix.scaleM(matrix, 0, widthScale, swimmer.scale * (1f + swimmer.stretch), widthScale)
            }
            transforms.setTransform(transforms.getInstance(body.asset.root), matrix)
            body.item.ciWait?.let { wait ->
                body.ciMotion.update(wait,dt)
                if(body.ciMotion.visible(wait)) {
                    val helper=body.companion ?: loadCompanion().also { body.companion=it }
                    viewer.scene.addEntities(helper.entities)
                    val angle=body.ciMotion.angle
                    Matrix.setIdentityM(matrix,0)
                    Matrix.translateM(matrix,0,body.x+cos(angle)*TerrariumRules.CI_COMPANION_NATIVE_RADIUS_X*scale,
                        body.y+sin(angle)*TerrariumRules.CI_COMPANION_NATIVE_RADIUS_Y*scale,
                        body.z+(.44f+sin(angle)*TerrariumRules.CI_COMPANION_NATIVE_DEPTH)*scale)
                    val helperSize=TerrariumRules.CI_COMPANION_NATIVE_SIZE*scale
                    Matrix.scaleM(matrix,0,helperSize,helperSize,helperSize)
                    transforms.setTransform(transforms.getInstance(helper.root),matrix)
                } else body.companion?.let { viewer.scene.removeEntities(it.entities) }
            }

            val limbEffort=if(body.item.kind=="openclaw") max(body.effort,min(1f,sqrt(body.hermes.vx.pow(2)+body.hermes.vy.pow(2)+body.hermes.vz.pow(2))*2f)) else body.effort
            for ((i, joint) in body.joints.withIndex()) {
                joint.rest.copyInto(pose)
                if (swimmer != null) {
                    if (joint.name.startsWith("joint_eye")) {
                        Matrix.scaleM(pose, 0, 1f, 1f - .88f * swimmer.blink, 1f)
                    } else {
                        val direction = if (joint.name == "joint_wingL") -1f else 1f
                        Matrix.rotateM(pose, 0, direction * Math.toDegrees(swimmer.detail.toDouble()).toFloat(), 0f, 0f, 1f)
                    }
                } else if (isHermes) {
                    val phase = body.hermes.elapsed * (1.1f + body.effort * 1.4f) + body.phase * .1f
                    val stroke = .08f + min(1f, sqrt(body.hermes.vx.pow(2)+body.hermes.vy.pow(2)+body.hermes.vz.pow(2))*2f)*.1f + body.effort*.03f
                    val angle = when(joint.name) {
                        "spine" -> sin(phase-.15f)*.025f
                        "tail_base" -> sin(phase)*stroke-.12f*(1f-body.effort)
                        "tail_mid" -> sin(phase-.65f)*stroke*1.2f
                        "tail_tip" -> sin(phase-1.3f)*stroke*1.5f
                        "fin" -> sin(phase-1.9f)*stroke*1.3f
                        "fin_left", "fin_right" -> sin(phase-2.1f)*.09f
                        "wrist_left" -> sin(body.hermes.elapsed*3.5f)*body.effort*.16f
                        "wrist_right" -> -sin(body.hermes.elapsed*3.5f)*body.effort*.16f
                        else -> -body.hermes.roll*.3f
                    }
                    if(joint.name.startsWith("hermes_eye_")) Matrix.scaleM(pose,0,1f,if(animate) max(.05f,body.hermes.blink) else 1f,1f)
                    else if(joint.name.startsWith("hermes_pupil_")) Matrix.translateM(pose,0,sin(body.hermes.elapsed*.43f)*.004f,-body.effort*.002f,0f)
                    else Matrix.rotateM(pose,0,Math.toDegrees(angle.toDouble()).toFloat(),1f,0f,0f)
                } else if (joint.name.startsWith("joint_foot")) {
                    Matrix.translateM(pose, 0, 0f, 0f, -max(0f, sin(body.phase * 2f + i * PI.toFloat())) * limbEffort * TerrariumRules.NATIVE_ACTIVITY_FOOT_LIFT)
                } else {
                    val side = if (joint.name.endsWith("_0")) -1f else 1f
                    Matrix.rotateM(pose, 0, side * (body.attention * 24f + body.effort * (12f + sin(body.phase) * 33f)), 0f, 1f, 0f)
                }
                transforms.setTransform(transforms.getInstance(joint.entity), pose)
            }
            if (isHermes) {
                viewer.scene.removeEntities(body.alwaysHidden)
                if(body.hermesVisible && animate && body.hermes.blink<=.12f) viewer.scene.addEntities(body.lids) else viewer.scene.removeEntities(body.lids)
                body.asset.instance.animator.updateBoneMatrices()
            }
        }
        val occupied=shellTraffic.owner!=null || bodies.values.any { hasShell(it.item.kind) && it.hermes.emergence<1f && (wantsOutside(it) || it.hermes.emergence>0f) }
        sharedOpening=if(!animate) 0f else if(occupied) min(1f,sharedOpening+dt*TerrariumRules.HERMES_HOME_OPEN_RATE) else max(0f,sharedOpening-dt*TerrariumRules.HERMES_HOME_CLOSE_RATE)
        sharedShell?.let { house ->
            Matrix.setIdentityM(matrix,0);Matrix.translateM(matrix,0,TerrariumRules.HERMES_HOME_SHARED_X,TerrariumRules.HERMES_HOME_SHARED_FLOOR,TerrariumRules.HERMES_HOME_SHARED_Z)
            Matrix.scaleM(matrix,0,TerrariumRules.HERMES_HOME_SHARED_SIZE,TerrariumRules.HERMES_HOME_SHARED_SIZE,TerrariumRules.HERMES_HOME_SHARED_SIZE)
            transforms.setTransform(transforms.getInstance(house.root),matrix)
            sharedLid?.let { lid ->
                lid.rest.copyInto(pose)
                val opening=sharedOpening
                Matrix.rotateM(pose,0,Math.toDegrees((-TerrariumRules.HERMES_HOME_LID_ANGLE*opening).toDouble()).toFloat(),1f,0f,0f)
                transforms.setTransform(transforms.getInstance(lid.entity),pose)
            }
        }
        for (id in bodies.keys.filter {
            bodies[it]?.let { b ->
                (hasShell(b.item.kind) && b.item.habitatActive==false && b.item.dot==null && b.hermes.shellOpen==0f) ||
                (b.swimmer != null && b.swimmerRetiring && b.swimmer.arrival == 0f)
            } == true
        }) {
            bodies.remove(id)?.let { body ->
                for(asset in listOfNotNull(body.asset,body.support,body.pedestal,body.companion)) { viewer.scene.removeEntities(asset.entities);loader.destroyAsset(asset) }
            }
        }
        buddies.retain(bodies.keys)
        for(body in bodies.values) {
            val r=max(.001f,body.halfX*body.size)
            var nearest=Float.POSITIVE_INFINITY
            for(other in bodies.values)if(other!==body && abs(other.y-body.y)/r<2.5f && abs(other.x-body.x)/r>.01f) nearest=min(nearest,abs(other.x-body.x)/r)
            buddies.update(body.item,body.x,body.y,body.z,r,dt,animate,nearest)
        }
        disturbSchool(dt)
    }

    private fun project(canvas: Canvas, x: Float, y: Float, z: Float): Boolean {
        point[0] = x; point[1] = y; point[2] = z; point[3] = 1f
        Matrix.multiplyMV(projected, 0, viewProjection, 0, point, 0)
        if (projected[3] <= 0f) return false
        screenX = (projected[0] / projected[3] + 1f) * canvas.width / 2f
        screenY = (1f - projected[1] / projected[3]) * canvas.height / 2f
        return true
    }

    private var hitRegions: List<ResidentHitRegion> = emptyList()
    fun hitSession(x: Float, y: Float): String? = residentAtPoint(hitRegions, x, y)

    private class Projected(val body: Body, val bodyX: Float, val bodyY: Float, val unit: Float,
        val tagX: Float, val tagY: Float, val box: LabelBox)

    fun drawLabels(canvas: Canvas, labelsVisible: Boolean = true) {
        viewer.camera.getViewMatrix(cameraView)
        viewer.camera.getProjectionMatrix(cameraProjection)
        for (i in 0..15) {
            floatView[i] = cameraView[i].toFloat()
            floatProjection[i] = cameraProjection[i].toFloat()
        }
        Matrix.multiplyMM(viewProjection, 0, floatProjection, 0, floatView, 0)
        val onScreen = bodies.values.mapNotNull { body ->
            if (hasShell(body.item.kind) && !body.hermes.visible) return@mapNotNull null
            if (body.swimmer != null && !body.swimmer.visible) return@mapNotNull null
            if (!project(canvas, body.x, body.y, body.z)) return@mapNotNull null
            val bodyX = screenX; val bodyY = screenY
            if (!project(canvas, body.x + body.size, body.y, body.z)) return@mapNotNull null
            val unit = abs(screenX - bodyX)
            // Silhouette from the model's own bounds, so a tag can keep off it.
            val cx = body.x + body.centerX * body.size; val cy = body.y + body.centerY * body.size
            if (!project(canvas, cx - body.halfX * body.size, cy + body.halfY * body.size, body.z)) return@mapNotNull null
            val left = screenX; val top = screenY
            if (!project(canvas, cx + body.halfX * body.size, cy - body.halfY * body.size, body.z)) return@mapNotNull null
            val box = LabelBox(min(left, screenX), min(top, screenY), max(left, screenX), max(top, screenY))
            if (!project(canvas, body.x, body.y + .75f, body.z)) return@mapNotNull null
            Projected(body, bodyX, bodyY, unit, screenX, screenY, box)
        }
        hitRegions = onScreen.filter { it.body.swimmer == null }.map { p ->
            project(canvas, p.body.x, p.body.y, p.body.z)
            ResidentHitRegion(p.body.item.id, p.box, projected[3])
        }
        // The habitat stays selectable while its resident is hidden or swimming elsewhere.
        hitRegions = hitRegions + bodies.values.filter { hasShell(it.item.kind) }.takeIf { it.size==1 }.orEmpty().mapNotNull { body ->
            if (!project(canvas,body.homeX-body.size*.85f,body.shellY+body.size*.55f,body.homeZ)) return@mapNotNull null
            val left=screenX;val top=screenY;val depth=projected[3]
            if (!project(canvas,body.homeX+body.size*.85f,body.shellY-body.size*.1f,body.homeZ)) return@mapNotNull null
            ResidentHitRegion(body.item.id,LabelBox(min(left,screenX),min(top,screenY),max(left,screenX),max(top,screenY)),depth)
        }
        for (p in onScreen) {
            p.body.portrait?.let { portrait ->
                val half = p.unit * dev.agentdeck.net.DotHabitatRules.pearlRadius.toFloat() * p.body.hermes.dockScale
                portraitPaint.alpha = (p.body.hermes.emergence * 255).toInt().coerceIn(0, 255)
                portraitRect.set(p.bodyX-half,p.bodyY-half,p.bodyX+half,p.bodyY+half)
                canvas.drawBitmap(portrait,null,portraitRect,portraitPaint)
            }
            overlay.drawCues(canvas, p.body.item, p.bodyX, p.bodyY, p.unit, p.body.phase, p.body.item.id == focusedId)
        }
        for(p in onScreen) p.body.item.ciWait?.let { wait ->
            if(p.body.ciMotion.visible(wait)) {
                val angle=p.body.ciMotion.angle
                if(project(canvas,p.body.x+cos(angle)*TerrariumRules.CI_COMPANION_NATIVE_RADIUS_X*p.body.size,
                    p.body.y+sin(angle)*TerrariumRules.CI_COMPANION_NATIVE_RADIUS_Y*p.body.size,
                    p.body.z+(.44f+sin(angle)*TerrariumRules.CI_COMPANION_NATIVE_DEPTH)*p.body.size)) {
                    overlay.drawCompanionCaption(canvas,wait,screenX,screenY,p.unit*TerrariumRules.CI_COMPANION_NATIVE_SIZE)
                }
            }
        }
        if (!labelsVisible) return
        val byId = onScreen.associateBy { it.body.item.id }
        val decisions = resolveResidentLabels(onScreen.map { p ->
            val item = p.body.item
            ResidentLabelInput(item.id, when {
                item.id == focusedId -> LABEL_RANK_FOCUSED
                item.state == OctopusVisualState.ASKING -> LABEL_RANK_AWAITING
                item.state == OctopusVisualState.WORKING -> LABEL_RANK_WORKING
                else -> LABEL_RANK_IDLE
            }, p.box, overlay.fullTagBox(item, p.tagX, p.tagY), overlay.compactTagBox(item, p.tagX, p.tagY))
        })
        for (decision in decisions) {
            val p = byId[decision.id] ?: continue
            overlay.drawTag(canvas, p.body.item, p.tagX, p.tagY, decision)
        }
        if (all.size > bodies.size) overlay.drawOverflow(canvas, all.size)
    }

    fun dispose() {
        buddies.dispose()
        for (body in bodies.values) {
            viewer.scene.removeEntities(body.asset.entities)
            loader.destroyAsset(body.asset)
            body.support?.let { viewer.scene.removeEntities(it.entities); loader.destroyAsset(it) }
            body.pedestal?.let { viewer.scene.removeEntities(it.entities); loader.destroyAsset(it) }
            body.companion?.let { viewer.scene.removeEntities(it.entities);loader.destroyAsset(it) }
        }
        bodies.clear()
        hitRegions = emptyList()
        for(asset in listOfNotNull(sharedShell)) { viewer.scene.removeEntities(asset.entities);loader.destroyAsset(asset) }
        sharedShell=null;sharedLid=null
        resources.destroy()
        loader.destroy()
        materials.destroyMaterials()
        materials.destroy()
    }
}
