package dev.agentdeck.ui.monitor

import dev.agentdeck.terrarium.displayPortrait
import dev.agentdeck.terrarium.paperPortrait
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.unit.dp
import dev.agentdeck.net.DotSurfaceSnapshot
import dev.agentdeck.net.DotSurfaceRules
import dev.agentdeck.ui.theme.DesignTokens
import kotlinx.coroutines.delay

enum class DotCompanionStyle { Status, Timeline }

@Composable
fun DotCompanion(dot: DotSurfaceSnapshot, modifier: Modifier = Modifier, scale: MonitorLayoutScale = MonitorLayoutScale.phone,
    style: DotCompanionStyle = DotCompanionStyle.Status) {
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    var expanded by remember { mutableStateOf(false) }
    LaunchedEffect(dot) { while (true) { now = System.currentTimeMillis(); delay(1000) } }
    val code = dot.effectiveCode(now)
    val tint = when (code) {
        2 -> DesignTokens.UI.cyan
        3 -> DesignTokens.UI.attn
        4 -> DesignTokens.UI.ok
        5 -> DesignTokens.UI.error
        else -> DesignTokens.Ink.s300
    }
    val mark = when (code) { 2 -> "◌"; 3 -> "!"; 4 -> "✓"; 5 -> "×"; else -> "?" }
    when (style) {
        DotCompanionStyle.Timeline -> Row(modifier.fillMaxWidth().clickable { expanded = true }.padding(vertical = 5.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
            dot.reportedAt?.let { Text(java.text.SimpleDateFormat("HH:mm", java.util.Locale.getDefault()).format(java.util.Date(it)),
                color = DesignTokens.Ink.s300, fontSize = scale.fontSub) }
            Text(mark, color = tint, fontSize = scale.fontSub)
            Text("Dot · ${DotSurfaceRules.labels[code]}", color = tint, fontSize = scale.fontSub, maxLines = 1,
                modifier = Modifier.weight(1f), overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
            Text("Dot report ›", color = DesignTokens.Ink.s300, fontSize = scale.fontSub)
        }
        DotCompanionStyle.Status -> Row(modifier.heightIn(min = 48.dp).clickable { expanded = true }.padding(6.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
            if (dot.inhabitsHabitat(now)) {
                val image = remember(dot.appearance) { dot.appearance.displayPortrait().asImageBitmap() }
                Image(image, contentDescription = null, modifier = Modifier.size(24.dp))
            }
            Text("Dot · ${DotSurfaceRules.labels[code]}", color = tint, fontSize = scale.fontSub, modifier = Modifier.weight(1f))
        }
    }
    if (expanded) DotReportDialog(dot) { expanded=false }
}

/** A static portrait on paper, using the board's palette even in system dark mode. */
@Composable
fun DotPaperGlyph(dot: DotSurfaceSnapshot, modifier: Modifier = Modifier, monochrome: Boolean = true) {
    val image = remember(dot.appearance, monochrome) {
        if (monochrome) dot.appearance.paperPortrait(Color.Black.toArgb(), Color.White.toArgb()).asImageBitmap()
        else dot.appearance.displayPortrait().asImageBitmap()
    }
    Image(image, contentDescription = null, modifier = modifier.size(24.dp),
        filterQuality = if (monochrome) FilterQuality.None else FilterQuality.Low)
}

@Composable
fun DotReportDialog(dot: DotSurfaceSnapshot, onDismiss: () -> Unit) {
    val code=dot.effectiveCode(System.currentTimeMillis())
    AlertDialog(onDismissRequest = onDismiss,
        title = { Text("Dot report") },
        text = { Column { Text(DotSurfaceRules.labels[code]); Text(if (dot.reportState == null) "No activity shared yet" else "Dot report"); dot.reportedAt?.let { Text(java.util.Date(it).toString()) }; dot.relation?.takeIf { it.evidence == "dot_report" }?.let { Text(it.label) } } },
        confirmButton = { TextButton(onClick = onDismiss) { Text("Done") } })
}
