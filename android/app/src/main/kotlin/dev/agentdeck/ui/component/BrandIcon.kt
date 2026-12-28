package dev.agentdeck.ui.component

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.asComposePath
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.core.graphics.PathParser
import dev.agentdeck.terrarium.normalizeSvgArcFlags

/**
 * SVG-path brand icon for agent types — matches Apple SessionListPanel BrandIcon.
 *
 * Renders the canonical agent marks from design/brand as Compose Canvas paths.
 *
 * Android's PathParser doesn't support SVG arc flag compression (e.g. `01` → `0 1`).
 * [normalizeSvgArcFlags] preprocesses path data to insert spaces between compressed flag pairs.
 */
@Composable
fun BrandIcon(
    agentType: String?,
    isEink: Boolean = false,
    size: Dp = 13.dp,
    modifier: Modifier = Modifier,
    tint: Color? = null,
) {
    val spec = remember(agentType) { BrandIconSpec.fromAgentType(agentType) } ?: return
    val color = tint ?: if (isEink) spec.einkColor else spec.color
    val paths = remember(agentType) { spec.pathDataList.map { parseSvgPath(it) } }
    val rainbowBrush = remember(agentType, isEink, tint) {
        if (spec.rainbow && !isEink && tint == null) {
            Brush.linearGradient(
                colors = ANTIGRAVITY_RAINBOW,
                start = Offset(3f, 22f),
                end = Offset(22f, 2f),
            )
        } else {
            null
        }
    }

    Canvas(modifier = modifier.size(size)) {
        val s = this.size.minDimension / spec.viewBox
        // Pivot at the origin: the default (center) pivot shifts the scaled
        // path up-left by center*(s-1), pushing large icons out of their box.
        scale(s, s, pivot = Offset.Zero) {
            val features = dev.agentdeck.terrarium.CreatureBrandFeatures
            val largeMonochrome = isEink && size.value >= features.MONOCHROME_MINIMUM_SIZE
            val canonical = features.canonical(agentType)
            val lightBody = largeMonochrome && canonical in features.monochromeLightBodyAgents
            val bodyTint = if (lightBody) dev.agentdeck.ui.theme.DesignTokens.Tide.s50 else color
            // At 24 dp on mdpi a 0.4-unit outline can vanish completely
            // after thresholding. Keep the edge above half coverage even
            // when it straddles two pixels. Preserve the large artwork.
            val outline = if (lightBody && s > 0f) {
                maxOf(features.MONOCHROME_OUTLINE_WIDTH, 1.25f / s)
            } else features.MONOCHROME_OUTLINE_WIDTH
            for (path in paths) {
                if (rainbowBrush != null) {
                    drawPath(path, rainbowBrush)
                } else {
                    drawPath(path, bodyTint)
                }
                if (largeMonochrome) {
                    drawPath(path, dev.agentdeck.ui.theme.DesignTokens.Ink.s900,
                        style = androidx.compose.ui.graphics.drawscope.Stroke(outline))
                }
            }
            features.draw(this, agentType, compactInkMonochrome = isEink && !largeMonochrome,
                monochromeCreature = largeMonochrome)
        }
    }
}

private fun parseSvgPath(svgPathData: String): Path {
    val fixed = normalizeSvgArcFlags(svgPathData)
    return PathParser.createPathFromPathData(fixed).asComposePath()
}

/**
 * Canonical per-agent brand color, shared by rail consumer dots, session
 * list icons, attention theater badges, etc. Keep in sync with the iOS
 * `SessionBrand.color(for:)` switch and the D200H hardware color map.
 */
fun brandColorForAgent(agentType: String?): Color = when (agentType) {
    "claude-code" -> Color(0xFFC07058)
    "codex"       -> Color(0xFF6166E0)
    "codex-cli"   -> Color(0xFF6166E0)
    "codex-app"   -> Color(0xFF6166E0)
    "openclaw"    -> Color(0xFFFF4D4D)
    "opencode"    -> Color(0xFFF1ECEC)
    "antigravity" -> Color(0xFF5F6368)
    "kiro-cli", "kiro-ide" -> Color(0xFF7C3AED)
    "hermes"      -> dev.agentdeck.ui.theme.DesignTokens.Brand.hermesOnDark  // upstream white Nous girl
    "daemon"      -> Color(0xFF8C8C99)
    else          -> Color(0xFF94A3B8)
}

/**
 * Human-readable brand name for an agentType id. The SINGLE Kotlin copy of this
 * map — mirror of shared/src/timeline-label.ts `agentDisplayLabel` and iOS
 * `SessionFormatters.displayAgentLabel`. Timeline surfaces (tablet strip, e-ink
 * panel) route through this instead of hand-rolling the switch. Never
 * abbreviate "OpenClaw" (see memory `brand-direction.md`). Returns "" for null
 * so callers can decide whether to show a fallback.
 */
fun agentDisplayLabel(agentType: String?): String = when (agentType) {
    "claude-code" -> "Claude"
    "codex", "codex-cli" -> "Codex CLI"
    "codex-app" -> "Codex App"
    "openclaw" -> "OpenClaw"
    "opencode" -> "OpenCode"
    "antigravity" -> "Antigravity"
    "kiro-cli" -> "Kiro CLI"
    "kiro-ide" -> "Kiro IDE"
    "hermes" -> "Hermes"
    "monitor" -> "Monitor"
    "daemon" -> "Daemon"
    null -> ""
    else -> agentType.replace('-', ' ').replaceFirstChar { it.uppercase() }
}

private class BrandIconSpec(
    val pathDataList: List<String>,
    val viewBox: Float,
    val color: Color,
    val einkColor: Color,
    val rainbow: Boolean = false,
) {
    companion object {
        fun fromAgentType(agentType: String?): BrandIconSpec? = when (agentType) {
            "claude-code" -> BrandIconSpec(
                pathDataList = listOf(CLAUDE_PATH),
                viewBox = 24f,
                color = Color(0xFFC07058),  // terracotta
                einkColor = Color(0xFF333333),
            )
            // "codex" is the generic provider key emitted by codexLimitRows for the
            // LIMITS surfaces; "codex-cli"/"codex-app" are the session agent types.
            "codex", "codex-cli", "codex-app" -> BrandIconSpec(
                pathDataList = listOf(CODEX_PATH),
                viewBox = 24f,
                color = Color(0xFF6166E0),  // indigo
                einkColor = Color(0xFF444444),
            )
            "openclaw" -> BrandIconSpec(
                pathDataList = OPENCLAW_PATHS,
                viewBox = 24f,
                color = Color(0xFFFF4D4D),  // red
                einkColor = Color(0xFF333333),
            )
            "opencode" -> BrandIconSpec(
                pathDataList = listOf(OPENCODE_PATH),
                viewBox = 24f,
                color = Color(0xFFF1ECEC),  // warm gray
                einkColor = Color(0xFF444444),
            )
            "antigravity" -> BrandIconSpec(
                pathDataList = listOf(ANTIGRAVITY_PATH),
                viewBox = 24f,
                color = Color(0xFF5F6368),
                einkColor = Color(0xFF444444),
                rainbow = true,
            )
            "kiro-cli", "kiro-ide" -> BrandIconSpec(
                pathDataList = listOf(KIRO_PATH),
                viewBox = 24f,
                color = Color(0xFF7C3AED),
                einkColor = Color(0xFF444444),
            )
            "hermes" -> BrandIconSpec(
                pathDataList = dev.agentdeck.terrarium.CreatureGeometry.HERMES_PATH_DATA,
                viewBox = dev.agentdeck.terrarium.CreatureGeometry.HERMES_VIEWBOX,
                color = dev.agentdeck.ui.theme.DesignTokens.Brand.hermesOnDark,
                // Paper shows the upstream black Nous girl.
                einkColor = dev.agentdeck.ui.theme.DesignTokens.Brand.hermes,
            )
            // "zai" is the provider key emitted by zaiLimitRows for the LIMITS
            // surfaces (the z.ai GLM Coding Plan provider, not a session agent
            // type) — upstream mark from design/brand/zai.svg.
            "zai" -> BrandIconSpec(
                pathDataList = ZAI_PATHS,
                viewBox = 30f,
                color = Color(0xFF1F63EC),
                einkColor = Color(0xFF444444),
            )
            else -> null
        }
    }
}

private val ANTIGRAVITY_RAINBOW = listOf(
    Color(0xFF5CD64D),
    Color(0xFF1FC6B3),
    Color(0xFF3AC7EB),
    Color(0xFF247EFF),
    Color(0xFF666FE1),
    Color(0xFFB75CB6),
    Color(0xFFFF5241),
    Color(0xFFFF8410),
    Color(0xFFF5CB24),
)

// Claude Code mark — lobe-icons MIT (viewBox 0 0 24 24, grid pattern)
private const val CLAUDE_PATH =
    "M20.998 10.949H24v3.102h-3v3.028h-1.487V20H18v-2.921h-1.487V20H15v-2.921H9V20H7.488v-2.921H6V20H4.487v-2.921H3V14.05H0V10.95h3V5h17.998v5.949zM6 10.949h1.488V8.102H6v2.847zm10.51 0H18V8.102h-1.49v2.847z"

// Codex — canonical Codex mark (design/brand/codex.svg)
private const val CODEX_PATH =
    "M8.086.457a6.105 6.105 0 013.046-.415c1.333.153 2.521.72 3.564 1.7a.117.117 0 00.107.029c1.408-.346 2.762-.224 4.061.366l.063.03.154.076c1.357.703 2.33 1.77 2.918 3.198.278.679.418 1.388.421 2.126a5.655 5.655 0 01-.18 1.631.167.167 0 00.04.155 5.982 5.982 0 011.578 2.891c.385 1.901-.01 3.615-1.183 5.14l-.182.22a6.063 6.063 0 01-2.934 1.851.162.162 0 00-.108.102c-.255.736-.511 1.364-.987 1.992-1.199 1.582-2.962 2.462-4.948 2.451-1.583-.008-2.986-.587-4.21-1.736a.145.145 0 00-.14-.032c-.518.167-1.04.191-1.604.185a5.924 5.924 0 01-2.595-.622 6.058 6.058 0 01-2.146-1.781c-.203-.269-.404-.522-.551-.821a7.74 7.74 0 01-.495-1.283 6.11 6.11 0 01-.017-3.064.166.166 0 00.008-.074.115.115 0 00-.037-.064 5.958 5.958 0 01-1.38-2.202 5.196 5.196 0 01-.333-1.589 6.915 6.915 0 01.188-2.132c.45-1.484 1.309-2.648 2.577-3.493.282-.188.55-.334.802-.438.286-.12.573-.22.861-.304a.129.129 0 00.087-.087A6.016 6.016 0 015.635 2.31C6.315 1.464 7.132.846 8.086.457zm-.804 7.85a.848.848 0 00-1.473.842l1.694 2.965-1.688 2.848a.849.849 0 001.46.864l1.94-3.272a.849.849 0 00.007-.854l-1.94-3.393zm5.446 6.24a.849.849 0 000 1.695h4.848a.849.849 0 000-1.696h-4.848z"

// OpenCode mark — lobe-icons MIT (viewBox 0 0 24 24, nested-square)
private const val OPENCODE_PATH =
    "M16 6H8v12h8V6zm4 16H4V2h16v20z"

// Antigravity mark — lobe-icons MIT (viewBox 0 0 24 24, peak/arc)
private const val ANTIGRAVITY_PATH =
    "M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z"

// Kiro ghost — @lobehub/icons-static-svg@1.94.0, MIT (design/brand/kiro.svg)
private const val KIRO_PATH =
    "M4.594 6.677C6.67-2.226 18.746-2.211 21.16 6.632c.353 1.297 1.725 7.582-1.673 13.747-1.545 2.797-5.841 5.49-6.99 1.883C8.6 25.477 3.315 24.1 5.789 18.609l-.318.143c-3.57 1.305-3.863-1.208-3.173-2.513.45-.84.727-1.335.937-1.897.353-.975.458-1.568.593-2.498.27-1.837.277-3.607.765-5.167zm8.37.01a.92.92 0 00-.81.428c-.217.323-.33.825-.33 1.462 0 .705.15 1.89 1.14 1.89h.008c.757 0 1.214-.705 1.214-1.89 0-.622-.127-1.125-.367-1.455a1.014 1.014 0 00-.855-.435zm4.08 0a.92.92 0 00-.81.428c-.217.323-.33.825-.33 1.462 0 .705.15 1.89 1.14 1.89h.008c.757 0 1.215-.705 1.215-1.89 0-.622-.128-1.125-.368-1.455a1.014 1.014 0 00-.855-.435z"

// z.ai mark — upstream logo.svg from z-cdn.chatglm.cn (design/brand/zai.svg,
// viewBox 0 0 30 30): the Z's three strokes, mark without the app-icon plate.
private val ZAI_PATHS = listOf(
    "M15.47,7.1l-1.3,1.85c-0.2,0.29-0.54,0.47-0.9,0.47h-7.1V7.09C6.16,7.1,15.47,7.1,15.47,7.1z",
    "M14.53,22.91l1.31-1.86c0.2-0.29,0.54-0.47,0.9-0.47h7.09v2.33H14.53z",
    "M24.3,7.1L13.14,22.91L5.7,22.91L16.86,7.1Z",
)

// OpenClaw — front-facing crayfish multi-path (viewBox 0 0 24 24)
private val OPENCLAW_PATHS = listOf(
    "M9.046 7.104a.527.527 0 110 1.055.527.527 0 010-1.055z",
    "M15.376 7.104a.528.528 0 110 1.056.528.528 0 010-1.056z",
    "M16.877 1.912c.58-.27 1.14-.323 1.616-.037a.317.317 0 01-.326.542c-.227-.136-.547-.153-1.022.068-.352.165-.765.45-1.234.866 2.683 1.17 4.4 3.5 5.148 5.921a6.421 6.421 0 00-.704.184c-.578.016-1.174.204-1.502.735-.338.55-.268 1.276.072 2.069l.005.012.007.014c.523 1.045 1.318 1.91 2.2 2.284-.912 3.274-3.44 6.144-5.972 6.988v2.109h-2.11v-2.11c-1.043.417-2.086.01-2.11 0v2.11h-2.11v-2.11c-2.531-.843-5.061-3.713-5.973-6.987.882-.373 1.678-1.238 2.2-2.284l.007-.014.006-.012c.34-.793.41-1.518.071-2.069-.327-.531-.923-.719-1.503-.735a6.409 6.409 0 00-.704-.183c.749-2.421 2.466-4.751 5.149-5.922-.47-.416-.88-.701-1.234-.866-.474-.221-.794-.204-1.021-.068a.318.318 0 01-.435-.109.317.317 0 01.109-.433c.476-.286 1.036-.233 1.615.037.49.229 1.031.628 1.621 1.182A9.924 9.924 0 0112 2.568c1.199 0 2.284.19 3.256.526.59-.554 1.13-.953 1.62-1.182zM8.835 6.577a1.266 1.266 0 100 2.532 1.266 1.266 0 000-2.532zm6.33 0a1.267 1.267 0 100 2.533 1.267 1.267 0 000-2.533z",
    "M.395 13.118c-.966-1.932-.163-3.863 2.41-3.365v-.001l.05.01c.084.018.17.038.26.06.033.009.067.017.1.027.084.022.168.048.255.076l.09.027c.528 0 .95.158 1.16.501.212.343.212.87-.105 1.61-.085.17-.178.333-.276.489l-.01.017a4.967 4.967 0 01-.62.791l-.019.02c-1.092 1.117-2.496 1.336-3.295-.262z",
    "M21.193 9.753c2.574-.5 3.378 1.433 2.411 3.365-.58 1.159-1.476 1.361-2.342.96l-.011-.005a2.419 2.419 0 01-.114-.056l-.019-.01a2.751 2.751 0 01-.115-.067l-.023-.014c-.035-.022-.071-.044-.106-.068l-.05-.035c-.55-.388-1.062-1.007-1.44-1.76-.276-.647-.311-1.132-.174-1.472.176-.439.636-.639 1.23-.639.032-.011.066-.02.099-.03.08-.026.16-.05.238-.072l.117-.03a5.502 5.502 0 01.3-.067z",
)
