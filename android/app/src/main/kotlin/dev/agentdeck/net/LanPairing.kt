package dev.agentdeck.net

import java.io.InputStream
import java.net.InetAddress
import java.net.Proxy
import java.net.UnknownHostException
import java.security.KeyStore
import java.security.MessageDigest
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.util.Base64
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager
import okhttp3.ConnectionSpec
import okhttp3.Dns
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject

/** Operator-exported public trust. Discovery and the pairing response cannot set any of these fields. */
class LanTrust private constructor(
    val host: String,
    val port: Int,
    val hostname: String,
    private val ca: X509Certificate,
    private val sha256: String,
) {
    val wsUrl = "wss://$host:$port$CONTROL_PATH"
    internal val pairUrl = "https://$hostname:$port$PAIR_PATH"
    internal val controlUrl = "wss://$hostname:$port$CONTROL_PATH"

    companion object {
        const val PAIR_PATH = "/pair"
        const val CONTROL_PATH = "/device/control"
        private const val MAX_FILE = 16_384
        private val label = Regex("[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")
        private val fingerprint = Regex("[0-9a-f]{64}")

        fun read(input: InputStream): LanTrust {
            val bytes = ByteArray(MAX_FILE + 1)
            var count = 0
            while (count <= MAX_FILE) {
                val n = input.read(bytes, count, bytes.size - count)
                if (n == -1) break
                require(n > 0)
                count += n
            }
            require(count in 1..MAX_FILE)
            val json = JSONObject(bytes.decodeToString(0, count, throwOnInvalidSequence = true))
            require(!json.has("token") && !json.has("pfx") && !json.has("password"))
            return parse(json)
        }

        internal fun parse(json: JSONObject): LanTrust {
            val trust = json.getJSONObject("trust")
            require(json.get("version") == 1 && trust.get("version") == 1)
            val host = json.get("host") as String
            val octets = host.split('.')
            require(octets.size == 4 && octets.all { (it.toIntOrNull() ?: -1) in 0..255 && it.toInt().toString() == it })
            require(octets[0].toInt() in 1..223)
            val port = json.get("port") as Int
            require(port in 1024..65535 && port !in 9120..9139)
            val name = json.get("hostname") as String
            require(name.length <= 253 && name.any { it in 'a'..'z' } && name.split('.').all(label::matches))
            val pin = trust.get("sha256") as String
            require(fingerprint.matches(pin))
            val der = Base64.getDecoder().decode(json.get("ca_der") as String)
            require(der.size in 1..8192)
            val ca = CertificateFactory.getInstance("X.509").generateCertificate(der.inputStream()) as X509Certificate
            require(ca.basicConstraints >= 0 && ca.encoded.contentEquals(der))
            return LanTrust(host, port, name, ca, pin)
        }
    }

    internal fun encode(): JSONObject = JSONObject()
        .put("version", 1).put("host", host).put("hostname", hostname).put("port", port)
        .put("ca_der", Base64.getEncoder().encodeToString(ca.encoded))
        .put("trust", JSONObject().put("version", 1).put("sha256", sha256))

    // A client belongs to one imported identity. Use its DNS name for SNI and hostname
    // verification, but dial only the provisioned literal. Never consult DNS or a proxy.
    internal val client by lazy {
        val address = InetAddress.getByAddress(host.split('.').map { it.toInt().toByte() }.toByteArray())
        val roots = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
            load(null, null)
            setCertificateEntry("operator", ca)
        }
        val manager = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).run {
            init(roots)
            trustManagers.single() as X509TrustManager
        }
        val ssl = SSLContext.getInstance("TLS").apply { init(null, arrayOf(manager), null) }
        val base = OkHttpClient()
        base.newBuilder().proxy(Proxy.NO_PROXY)
            .dns(object : Dns {
                override fun lookup(hostname: String): List<InetAddress> {
                    if (hostname != this@LanTrust.hostname) throw UnknownHostException()
                    return listOf(address)
                }
            })
            .connectionSpecs(listOf(ConnectionSpec.MODERN_TLS))
            .sslSocketFactory(ssl.socketFactory, manager)
            .hostnameVerifier { name, session ->
                runCatching {
                    val leaf = session.peerCertificates.first() as X509Certificate
                    ca.checkValidity()
                    leaf.checkValidity()
                    val digest = MessageDigest.getInstance("SHA-256").digest(leaf.encoded)
                    name == hostname && base.hostnameVerifier.verify(name, session) &&
                        digest.joinToString("") { "%02x".format(it) } == sha256
                }.getOrDefault(false)
            }
            .followRedirects(false).followSslRedirects(false)
            .retryOnConnectionFailure(false)
            .connectTimeout(5, TimeUnit.SECONDS)
            .readTimeout(22, TimeUnit.SECONDS)
            .pingInterval(15, TimeUnit.SECONDS)
            .build()
    }
}

/** Stored atomically as a single record in the app's backup-excluded preferences. */
class LanPairing internal constructor(val trust: LanTrust, private val token: String) {
    init { require(validToken(token)) }
    val wsUrl get() = trust.wsUrl

    internal fun request(): Request = Request.Builder().url(trust.controlUrl)
        .header("Authorization", "Bearer $token").build()

    internal fun encode(): String = trust.encode().put("token", token).toString()

    companion object {
        private val credential = Regex("addev1\\.[0-9a-f]{32}\\.[0-9a-f]{64}")
        internal fun validToken(token: String) = credential.matches(token)
        internal fun decode(value: String): LanPairing {
            val json = JSONObject(value)
            return LanPairing(LanTrust.parse(json), json.get("token") as String)
        }
    }
}

/** The only cleartext transport is the local ADB socket. No path, query, user-info or proxy. */
internal object UsbControl {
    private val endpoint = Regex("""ws://(127\.0\.0\.1|localhost|\[::1]):([0-9]{1,5})/?""")
    fun accepts(url: String): Boolean = (endpoint.matchEntire(url)?.groupValues?.get(2)?.toInt() ?: 0) in 1..65535

    fun request(url: String, device: String? = DeviceIdentity.current): Request {
        require(accepts(url))
        return Request.Builder().url(url.replace("ws://localhost:", "ws://127.0.0.1:")).apply {
            device?.let { header(PairingCodeRules.DEVICE_ID_HEADER, it) }
        }.build()
    }
}
