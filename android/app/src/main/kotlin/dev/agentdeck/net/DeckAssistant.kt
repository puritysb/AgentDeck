package dev.agentdeck.net

import java.util.Base64
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.longOrNull

/** A local deck's last receipt. No session, task text or control endpoint. */
data class DeckAssistant(
    val id: String,
    val phase: String,
    val portrait: String? = null,
    val taskProvider: String? = null,
    val portrait2x: String? = null,
) {
    // Paper uses a fixed 16px mask. A missing or transparent detail must
    // never hide a usable portrait from an older launcher.
    internal fun displayPixels(monochrome: Boolean): ByteArray? {
        fun ByteArray.visible() = (3 until size step 4).any { this[it] != 0.toByte() }
        if (!monochrome) decodePortrait(portrait2x, doubleSize = true)?.takeIf { it.visible() }?.let { return it }
        return decodePortrait(portrait)?.takeIf { it.visible() }
    }

    val personal get() = taskProvider == null || ExternalTaskArt.providers[taskProvider]?.tab == true
    val name get() = taskProvider?.let { ExternalTaskArt.providers.getValue(it).name }
        ?: names.getValue(id)
    val label get() = if (taskProvider == null) labels.getValue(phase) else ExternalTaskArt.labels.getValue(phase)

    /** Disambiguate only peers in the same live snapshot. Never use this text for routing. */
    fun taskTag(snapshot: List<DeckAssistant>): String? {
        val provider = taskProvider ?: return null
        val peers = snapshot.filter { it.taskProvider == provider }
        if (peers.size < 2) return null
        val suffix = id.takeLast(4)
        val matches = peers.map { it.id }.filter { it.endsWith(suffix) }.sorted()
        val code = suffix.uppercase()
        return if (matches.size > 1) "$code-${matches.indexOf(id) + 1}" else code
    }

    fun status(snapshot: List<DeckAssistant>) = taskTag(snapshot)?.let { "$label · $it" } ?: label

    companion object {
        // Keep the same bubbles and paper rows in place as reply order changes.
        internal fun dashboardTasks(visible: List<DeckAssistant>): List<DeckAssistant> {
            val positions = visible.indices.filter { index ->
                visible[index].taskProvider?.let { ExternalTaskArt.providers[it]?.tab } == true
            }
            if (positions.size < 2) return visible
            val tabs = positions.map { visible[it] }.sortedWith(compareBy({ it.taskProvider }, { it.id }))
            val result = visible.toMutableList()
            positions.forEachIndexed { i, index -> result[index] = tabs[i] }
            return result
        }

        private val names = mapOf("muse" to "Muse", "pickle" to "Pickle")
        private val labels = mapOf(
            "ready" to "Ready", "opening" to "Opening", "waiting" to "Awaiting reply",
            "answered" to "Replied", "blocked" to "Blocked", "unknown" to "Unknown", "error" to "Error",
        )
        private const val portraitBytes = 16 * 16 * 4

        // Accept only canonical, fixed-size RGBA. Android never loads a local path, URL or encoded image.
        internal fun decodePortrait(value: String?, doubleSize: Boolean = false): ByteArray? {
            val expected = if (doubleSize) portraitBytes * 4 else portraitBytes
            if (value == null || value.length != (expected + 2) / 3 * 4) return null
            val bytes = runCatching { Base64.getDecoder().decode(value) }.getOrNull() ?: return null
            return bytes.takeIf { it.size == expected && Base64.getEncoder().encodeToString(it) == value }
        }

        private val handle = Regex("[0-9a-f]{16}")
        private fun JsonObject.string(key: String) = (get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content
        private fun JsonObject.literal(key: String) = (get(key) as? JsonPrimitive)?.takeUnless { it.isString }

        // Read-only tablet projection. Ignore arbitrary content, URLs and supplied art.
        internal fun fromTasks(value: JsonElement?): List<DeckAssistant> {
            val snapshot = value as? JsonObject ?: return emptyList()
            if (snapshot.literal("version")?.longOrNull != 1L) return emptyList()
            val rows = snapshot["items"] as? JsonArray ?: return emptyList()
            if (rows.size > ExternalTaskArt.limit) return emptyList()
            val valid = rows.mapNotNull { item ->
                val row = item as? JsonObject ?: return@mapNotNull null
                val id = row.string("id")?.takeIf { handle.matches(it) } ?: return@mapNotNull null
                val provider = row.string("provider") ?: return@mapNotNull null
                val art = ExternalTaskArt.providers[provider] ?: return@mapNotNull null
                val state = row.string("state") ?: return@mapNotNull null
                val revision = row.literal("revision")?.longOrNull ?: return@mapNotNull null
                val focus = row.literal("canFocus")?.booleanOrNull ?: return@mapNotNull null
                if (revision !in 1L..9007199254740991L) return@mapNotNull null
                if (art.tab) {
                    if (state !in ExternalTaskArt.tabStates) return@mapNotNull null
                } else if (focus || state !in ExternalTaskArt.hookStates) return@mapNotNull null
                DeckAssistant(id, state, art.portrait, provider)
            }
            return if (valid.distinctBy { it.id }.size == valid.size) valid else emptyList()
        }

        internal fun fromWire(value: JsonElement?): List<DeckAssistant> {
            val rows = value as? JsonArray ?: return emptyList()
            if (rows.size > names.size) return emptyList()
            val valid = rows.mapNotNull { raw ->
                val row = raw as? JsonObject ?: return@mapNotNull null
                val id = row.string("id")?.takeIf { it in names } ?: return@mapNotNull null
                val phase = row.string("phase")?.takeIf { it in labels } ?: return@mapNotNull null
                DeckAssistant(id, phase, row.string("portrait")?.takeIf { decodePortrait(it) != null },
                    portrait2x = row.string("portrait2x")?.takeIf { decodePortrait(it, doubleSize = true) != null })
            }
            return names.keys.mapNotNull { id -> valid.firstOrNull { it.id == id } }
        }
    }
}
