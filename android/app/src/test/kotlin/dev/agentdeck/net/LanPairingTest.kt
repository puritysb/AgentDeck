package dev.agentdeck.net

import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import dev.agentdeck.data.LanPairingStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import java.math.BigInteger
import java.net.InetAddress
import java.net.Socket
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.cert.X509Certificate
import java.util.Base64
import java.util.Date
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import javax.security.auth.x500.X500Principal
import kotlin.concurrent.thread
import kotlinx.coroutines.runBlocking
import org.bouncycastle.asn1.x509.BasicConstraints
import org.bouncycastle.asn1.x509.Extension
import org.bouncycastle.asn1.x509.GeneralName
import org.bouncycastle.asn1.x509.GeneralNames
import org.bouncycastle.x509.X509V3CertificateGenerator
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.junit.Rule
import org.junit.rules.TemporaryFolder

/** Ephemeral private CA and loopback-only HTTPS/WSS server. No real identity, device or LAN. */
@RunWith(RobolectricTestRunner::class)
class LanPairingTest {
    @get:Rule val folder = TemporaryFolder()

    // Each open uses a new DataStore and an isolated file. In particular, these
    // tests must never turn the onboarding suite's fresh install into an upgrade.
    private suspend fun <T> withStore(action: suspend (LanPairingStore) -> T): T {
        val job = SupervisorJob()
        val store = PreferenceDataStoreFactory.create(scope = CoroutineScope(Dispatchers.IO + job)) {
            folder.root.resolve("test.preferences_pb")
        }
        return try { action(LanPairingStore(store)) } finally { job.cancelAndJoin() }
    }

    @Test fun `reject private files, malformed hosts and unsupported trust profiles`() {
        Peer().use { peer ->
            for ((key, value) in listOf("token" to "ignored", "password" to "ignored", "version" to 2,
                "host" to "127.00.0.1", "host" to "example.test", "hostname" to "name@other",
                "hostname" to "other/path", "hostname" to "10.0.0.1", "port" to 9120,
                "port" to 65536, "ca_der" to "AAAA")) {
                assertTrue(key, runCatching { parse(peer.config().put(key, value)) }.isFailure)
            }
            assertThrows(IllegalArgumentException::class.java) { LanTrust.read(ByteArray(16385).inputStream()) }
            assertTrue(peer.received.isEmpty())
        }
    }

    @Test fun `name chain dates and exact pin verified before sending code or token`() = runBlocking {
        Peer().use { peer ->
            val other = authority()
            val untrusted = Base64.getEncoder().encodeToString(other.second.encoded)
            for (config in listOf(
                peer.config().put("hostname", "wrong.example"),
                peer.config().put("ca_der", untrusted),
                peer.config().apply { getJSONObject("trust").put("sha256", "0".repeat(64)) },
            )) {
                val trust = parse(config)
                assertTrue(redeem(trust) is PairingCodeClient.Result.Unreachable)
                val connection = BridgeConnection()
                try {
                    connection.selectPairing(LanPairing(trust, token))
                    await { connection.lastError.value != null }
                } finally { connection.disconnect() }
            }
            assertTrue(peer.received.isEmpty())
        }
        Peer(expired = true).use { peer ->
            assertTrue(redeem(parse(peer.config())) is PairingCodeClient.Result.Unreachable)
            assertTrue(peer.received.isEmpty())
        }
    }

    @Test fun `pairing and control never follow a redirect`() = runBlocking {
        Peer().use { other ->
            Peer().use { peer ->
                peer.location = "https://127.0.0.1:${other.port}/pair"
                val trust = parse(peer.config())
                assertEquals(PairingCodeClient.Result.Unreachable("daemon answered 302"), redeem(trust))
                val connection = BridgeConnection()
                try {
                    connection.selectPairing(LanPairing(trust, token))
                    await { connection.lastError.value != null }
                    assertEquals("HTTP 302", connection.lastError.value)
                    assertEquals(2, peer.received.size)
                    assertTrue(other.received.isEmpty())
                    assertEquals(0, other.accepts.get())
                } finally { connection.disconnect() }
            }
        }
    }

    @Test fun `pairing survives a cold start and WSS places the credential only in the header`() = runBlocking {
        Peer().use { peer ->
            val trust = parse(peer.config())
            val result = redeem(trust)
            assertTrue(result is PairingCodeClient.Result.Paired)
            val pairing = LanPairing(trust, (result as PairingCodeClient.Result.Paired).token)
            assertFalse(pairing.toString().contains(token))
            withStore { it.save(pairing) }
            val restored = withStore { it.load() }
            assertTrue(restored.containsKey(trust.wsUrl))
            val connection = BridgeConnection()
            try {
                connection.restorePairings(restored)
                connection.autoConnect(trust.wsUrl)
                await { connection.status.value == ConnectionStatus.CONNECTED }
                assertEquals("wss://127.0.0.1:${peer.port}/device/control", connection.url.value)
                assertEquals(2, peer.received.size)
                val (pair, upgrade) = peer.received
                assertEquals("POST /pair HTTP/1.1", pair.first())
                assertFalse(pair.any { it.startsWith("Authorization:", true) })
                assertEquals("482913", JSONObject(peer.pairBody).getString("code"))
                assertEquals("GET /device/control HTTP/1.1", upgrade.first())
                assertTrue(upgrade.contains("Authorization: Bearer $token"))
                assertEquals(1, upgrade.count { it.contains(token) })
                assertFalse(upgrade.any { it.contains("482913") })
                connection.sendFocusSession("session-1")
                connection.sendSelectOption(0) // no session ID, must not go to the network
                connection.sendPermissionDecision("req-1", "deny")
                connection.sendSelectOption(1, "session-1", "Pick?")
                await { peer.messages.count { it.optString("type") != "client_register" } >= 2 }
                val commands = peer.messages.filter { it.optString("type") != "client_register" }
                assertEquals(listOf("permission_decision", "select_option"), commands.map { it.getString("type") })
                assertEquals("req-1", commands.first().getString("requestId"))
                assertEquals("session-1", commands.last().getString("sessionId"))
                assertTrue(commands.none { it.toString().contains(token) })
                connection.connect("ws://127.0.0.1:${peer.port}/?token=legacy")
                assertEquals(trust.wsUrl, connection.url.value)
                assertEquals(2, peer.received.size)
            } finally { connection.disconnect() }
        }
    }

    @Test fun `revocation does not try a weaker path or replace the stored endpoint`() {
        Peer().use { peer ->
            peer.refuse = true
            val pairing = LanPairing(parse(peer.config()), token)
            val connection = BridgeConnection()
            try {
                connection.selectPairing(pairing)
                await { connection.lastError.value != null }
                assertEquals("Device access refused. Pair again with a new code.", connection.lastError.value)
                assertEquals(pairing.wsUrl, connection.url.value)
                assertFalse(connection.isReconnecting.value)
                assertTrue(connection.unauthorizedEndpoints.value.isEmpty())
                assertEquals(1, peer.received.size)
            } finally { connection.disconnect() }
        }
    }

    @Test fun `scoped session snapshots do not require internal port disclosure`() {
        val roster = parseBridgeMessage("""{"type":"sessions_list","sessions":[{"id":"a","alive":true,"state":"idle"}]}""")
        assertEquals(0, (roster as BridgeEvent.SessionsList).sessions.single().port)
    }

    private fun parse(json: JSONObject) = LanTrust.read(json.toString().byteInputStream())
    private suspend fun redeem(trust: LanTrust) = PairingCodeClient.redeem(trust, "482 913", "Fixture", "android")

    private fun await(done: () -> Boolean) {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15)
        while (!done() && System.nanoTime() < deadline) Thread.sleep(10)
        assertTrue("No socket result", done())
    }

    private class Peer(expired: Boolean = false) : AutoCloseable {
        private val ca = authority()
        private val keys = keypair()
        private val leaf = cert(keys, ca.first, false, expired)
        private val listener = run {
            val pass = CharArray(0)
            val store = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
                load(null, null)
                setKeyEntry("server", keys.private, pass, arrayOf(leaf, ca.second))
            }
            val factory = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm()).apply { init(store, pass) }
            SSLContext.getInstance("TLS").apply { init(factory.keyManagers, null, null) }
                .serverSocketFactory.createServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))
        }
        val port = listener.localPort
        val received = CopyOnWriteArrayList<List<String>>()
        val accepts = java.util.concurrent.atomic.AtomicInteger()
        val messages = CopyOnWriteArrayList<JSONObject>()
        @Volatile var refuse = false
        @Volatile var location: String? = null
        @Volatile var pairBody = ""
        private val sockets = CopyOnWriteArrayList<Socket>()
        private val worker = thread(isDaemon = true) {
            while (!listener.isClosed) {
                val socket = runCatching { listener.accept() }.getOrNull() ?: break
                accepts.incrementAndGet()
                sockets += socket
                runCatching {
                    socket.soTimeout = 8_000
                    val stream = socket.getInputStream().bufferedReader()
                    val lines = generateSequence { stream.readLine() }.takeWhile { it.isNotEmpty() }.toList()
                    if (lines.isEmpty()) return@runCatching
                    received += lines
                    val length = lines.firstOrNull { it.startsWith("Content-Length:", true) }
                        ?.substringAfter(':')?.trim()?.toInt() ?: 0
                    if (length > 0) pairBody = buildString { repeat(length) { append(stream.read().toChar()) } }
                    val output = socket.getOutputStream()
                    if (refuse) {
                        output.write("HTTP/1.1 401 Refused\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray())
                    } else if (location != null) {
                        output.write("HTTP/1.1 302 Found\r\nLocation: $location\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray())
                    } else if (lines.first().startsWith("POST ")) {
                        val body = """{"token":"$token","host":"other","port":9120}"""
                        output.write("HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n$body".toByteArray())
                    } else {
                        val key = lines.first { it.startsWith("Sec-WebSocket-Key:", true) }.substringAfter(':').trim()
                        val accept = Base64.getEncoder().encodeToString(MessageDigest.getInstance("SHA-1")
                            .digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray()))
                        output.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: $accept\r\n\r\n".toByteArray())
                        val event = """{"type":"connection","status":"connected"}""".toByteArray()
                        output.write(byteArrayOf(0x81.toByte(), event.size.toByte()) + event)
                    }
                    output.flush()
                    if (refuse || location != null || !lines.first().startsWith("GET ")) {
                        // Honor Connection: close, including TLS close_notify, before accepting
                        // another socket. No WebSocket frames exist on an HTTP refusal.
                        socket.close()
                    } else {
                        val input = java.io.DataInputStream(socket.getInputStream())
                        while (input.readUnsignedByte() == 0x81) {
                            val count = input.readUnsignedByte()
                            check(count and 0x80 != 0)
                            val n = if ((count and 127) == 126) input.readUnsignedShort() else count and 127
                            check(n in 1..8192)
                            val mask = ByteArray(4).also(input::readFully)
                            val bytes = ByteArray(n).also(input::readFully)
                            for (i in bytes.indices) bytes[i] = (bytes[i].toInt() xor mask[i % 4].toInt()).toByte()
                            messages += JSONObject(bytes.decodeToString())
                        }
                    }
                }
            }
        }
        fun config() = JSONObject().put("version", 1)
            .put("host", "127.0.0.1").put("hostname", "agentdeck.test").put("port", port)
            .put("ca_der", Base64.getEncoder().encodeToString(ca.second.encoded))
            .put("trust", JSONObject().put("version", 1).put("sha256",
                MessageDigest.getInstance("SHA-256").digest(leaf.encoded).joinToString("") { "%02x".format(it) }))

        override fun close() {
            listener.close()
            sockets.forEach { runCatching { it.close() } }
            worker.join(1_000)
        }
    }

    companion object {
        private val token = "addev1." + "a".repeat(32) + "." + "b".repeat(64)
        private fun keypair(): KeyPair = KeyPairGenerator.getInstance("EC").apply { initialize(256) }.generateKeyPair()
        private fun authority() = keypair().let { it to cert(it, it, true, false) }

        @Suppress("DEPRECATION") // Provided by Robolectric's existing bcprov dependency.
        private fun cert(keys: KeyPair, ca: KeyPair, root: Boolean, expired: Boolean): X509Certificate {
            val now = System.currentTimeMillis()
            return X509V3CertificateGenerator().run {
                setSerialNumber(if (root) BigInteger.ONE else BigInteger.TWO)
                setIssuerDN(X500Principal("CN=Local test root"))
                setSubjectDN(X500Principal(if (root) "CN=Local test root" else "CN=agentdeck.test"))
                setNotBefore(Date(now - 3600000))
                setNotAfter(Date(now + if (expired) -10000 else 3600000))
                setPublicKey(keys.public)
                setSignatureAlgorithm("SHA256withECDSA")
                addExtension(Extension.basicConstraints, true, BasicConstraints(root))
                if (!root) addExtension(Extension.subjectAlternativeName, false,
                    GeneralNames(GeneralName(GeneralName.dNSName, "agentdeck.test")))
                generate(ca.private)
            }
        }
    }
}
