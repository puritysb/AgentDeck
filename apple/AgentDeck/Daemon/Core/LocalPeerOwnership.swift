#if os(macOS)
// LocalPeerOwnership.swift — who owns the process behind a same-machine daemon.
// Mirrors the CONTRACT of `localPeerOwnership` in bridge/src/auth.ts.

import Foundation
import Darwin
import Network
import Security
import CryptoKit

/// A PID reported by a peer is only a supplemental check. Credential
/// custody and operator access require proof from the live TCP connection.
enum LocalPeerOwnership {
    case sameUser
    case otherUser
    case unknown

    static func of(pid: Int?) -> LocalPeerOwnership {
        guard let pid, pid > 0 else { return .unknown }
        var info = proc_bsdinfo()
        let size = Int32(MemoryLayout<proc_bsdinfo>.size)
        let read = proc_pidinfo(Int32(pid), PROC_PIDTBSDINFO, 0, &info, size)
        guard read == size else { return .unknown }
        return info.pbi_uid == getuid() ? .sameUser : .otherUser
    }

    /// True when a peer daemon demonstrably belongs to another user and must
    /// therefore be left entirely alone — not adopted from, not stood down
    /// for, not attached to.
    static func isForeignDaemon(health: [String: Any]?) -> Bool {
        let pid = health?["pid"] as? Int
        return of(pid: pid) == .otherUser
    }
}

enum LocalTCPPeer {
    // Public Darwin PCB records let the sandbox check the actual four-tuple
    // without inferring ownership from a PID in an application response.
    private static let table = "net.inet.tcp.pcblist64"
    private static let maxBytes = 8 * 1024 * 1024

    struct Endpoint: Equatable, Sendable {
        let address: Data
        let port: UInt16

        init?(endpoint: NWEndpoint?) {
            guard case let .hostPort(host, port)? = endpoint, port.rawValue > 0 else { return nil }
            switch host {
            case .ipv4(let address): self.address = address.rawValue
            case .ipv6(let address): self.address = Self.normalize(address.rawValue)
            case .name: return nil
            @unknown default: return nil
            }
            self.port = port.rawValue
        }

        init(port: UInt16, address: Data) {
            self.port = port
            self.address = Self.normalize(address)
        }

        private static func normalize(_ bytes: Data) -> Data {
            let prefix = Data([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 255])
            return bytes.count == 16 && bytes.starts(with: prefix) ? Data(bytes.suffix(4)) : bytes
        }
    }

    static func sameUser(on connection: NWConnection) -> Bool {
        guard let local = Endpoint(endpoint: connection.currentPath?.localEndpoint),
              let remote = Endpoint(endpoint: connection.currentPath?.remoteEndpoint) else { return false }
        return sameUser(client: remote, server: local)
    }

    static func sameUser(client: Endpoint, server: Endpoint, uid: uid_t = getuid()) -> Bool {
        for _ in 0..<2 {
            var length = 0
            guard sysctlbyname(table, nil, &length, nil, 0) == 0,
                  length >= 2 * MemoryLayout<xinpgen>.size, length <= maxBytes else { return false }
            var bytes = Data(count: length)
            let rc = bytes.withUnsafeMutableBytes { sysctlbyname(table, $0.baseAddress, &length, nil, 0) }
            if rc != 0 { continue }
            return bytes.withUnsafeBytes { readTable($0, length: length, peer: client, listener: server) } == uid
        }
        return false
    }

    private static func readTable(_ bytes: UnsafeRawBufferPointer, length: Int, peer: Endpoint, listener: Endpoint) -> uid_t? {
        let header = MemoryLayout<xinpgen>.size
        let stride = MemoryLayout<xtcpcb64>.size
        guard length <= bytes.count, length >= header * 2 else { return nil }
        let start = bytes.loadUnaligned(as: xinpgen.self)
        guard start.xig_len == header else { return nil }
        var offset = header
        var result: uid_t?
        while offset <= length - header {
            let size = Int(bytes.loadUnaligned(fromByteOffset: offset, as: UInt32.self))
            if size == header && offset == length - header {
                let end = bytes.loadUnaligned(fromByteOffset: offset, as: xinpgen.self)
                return start.xig_gen == end.xig_gen ? result : nil
            }
            guard size == stride && offset <= length - size - header else { return nil }
            let row = bytes.loadUnaligned(fromByteOffset: offset, as: xtcpcb64.self)
            offset += size
            guard row.t_state == TCPS_ESTABLISHED, row.xt_inpcb.inp_gencnt <= start.xig_gen,
                  UInt16(bigEndian: row.xt_inpcb.inp_lport) == peer.port,
                  UInt16(bigEndian: row.xt_inpcb.inp_fport) == listener.port else { continue }
            let localAddress: Data
            let foreignAddress: Data
            if row.xt_inpcb.inp_vflag & 1 != 0 {
                localAddress = withUnsafeBytes(of: row.xt_inpcb.inp_dependladdr.inp46_local.ia46_addr4) { Data($0) }
                foreignAddress = withUnsafeBytes(of: row.xt_inpcb.inp_dependfaddr.inp46_foreign.ia46_addr4) { Data($0) }
            } else if row.xt_inpcb.inp_vflag & 2 != 0 {
                localAddress = withUnsafeBytes(of: row.xt_inpcb.inp_dependladdr.inp6_local) { Data($0) }
                foreignAddress = withUnsafeBytes(of: row.xt_inpcb.inp_dependfaddr.inp6_foreign) { Data($0) }
            } else {
                continue
            }
            guard Endpoint(port: peer.port, address: localAddress) == peer,
                  Endpoint(port: listener.port, address: foreignAddress) == listener else { continue }
            guard result == nil else { return nil }
            result = row.xt_inpcb.xi_socket.so_uid
        }
        return nil
    }
}

/// This per-listener credential lets the user's launchd service prove its
/// account even when TCC blocks it from opening the app container's socket.
struct LocalHandoverKey {
    private let file: URL
    private let key: [UInt8]

    static func create(port: UInt16, directory: URL?) -> Self? {
        guard let directory else { return nil }
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false,
                                                 attributes: [.posixPermissions: 0o700])
        var folder = stat()
        guard lstat(directory.path, &folder) == 0, folder.st_uid == getuid(),
              folder.st_mode & S_IFMT == S_IFDIR, folder.st_mode & 0o077 == 0 else { return nil }

        var entropy = [UInt8](repeating: 0, count: DaemonParityRules.localHandoverKeyBytes)
        guard SecRandomCopyBytes(kSecRandomDefault, entropy.count, &entropy) == errSecSuccess else { return nil }
        let key = Array(entropy.map { String(format: "%02x", $0) }.joined().utf8)
        let file = directory.appendingPathComponent("s-\(port)-\(getpid())" + DaemonParityRules.localHandoverKeySuffix)
        let temporary = directory.appendingPathComponent(".handover-\(UUID().uuidString)")
        let descriptor = open(temporary.path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600)
        guard descriptor >= 0 else { return nil }
        defer { close(descriptor); unlink(temporary.path) }
        guard key.withUnsafeBytes({ write(descriptor, $0.baseAddress, $0.count) }) == key.count,
              rename(temporary.path, file.path) == 0 else { return nil }
        return Self(file: file, key: key)
    }

    func matches(_ credential: String) -> Bool {
        let bytes = Array(credential.utf8)
        guard bytes.count == key.count else { return false }
        return zip(bytes, key).reduce(UInt8(0)) { $0 | ($1.0 ^ $1.1) } == 0
    }

    func remove() { _ = unlink(file.path) }
}

/// Only this OS account can create or connect to entries in this directory.
enum DaemonOwnerSocket {
    private static var directory: URL { AgentDeckPaths.daemonOwnerSocketDirectory }

    static func swiftListener(port: UInt16, directory: URL) throws -> (NWListener, URL) {
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false,
                                                 attributes: [.posixPermissions: 0o700])
        guard privateDirectory(directory) else { throw POSIXError(.EACCES) }
        let socket = directory.appendingPathComponent("s-\(port)-\(getpid()).sock")
        guard socket.path.utf8.count < MemoryLayout.size(ofValue: sockaddr_un().sun_path)
        else { throw POSIXError(.ENAMETOOLONG) }
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .unix(path: socket.path)
        return (try NWListener(using: parameters), socket)
    }

    static func nodeEndpoints(port: UInt16) -> [NWEndpoint] {
        guard privateDirectory(directory),
              let entries = try? FileManager.default.contentsOfDirectory(atPath: directory.path)
        else { return [] }
        let prefix = "n-\(port)-"
        let candidates: [(path: String, modified: timespec)] = entries.compactMap { name in
            guard name.hasPrefix(prefix), name.hasSuffix(".sock") else { return nil }
            let candidate = directory.appendingPathComponent(name).path
            guard candidate.utf8.count < MemoryLayout.size(ofValue: sockaddr_un().sun_path) else { return nil }
            var status = stat()
            guard lstat(candidate, &status) == 0, status.st_uid == getuid(),
                  status.st_mode & S_IFMT == S_IFSOCK else { return nil }
            return (candidate, status.st_mtimespec)
        }
        return candidates.sorted {
            ($0.modified.tv_sec, $0.modified.tv_nsec) > ($1.modified.tv_sec, $1.modified.tv_nsec)
        }.prefix(4).map { .unix(path: $0.path) }
    }

    private static func privateDirectory(_ directory: URL) -> Bool {
        var status = stat()
        return lstat(directory.path, &status) == 0 && status.st_uid == getuid()
            && status.st_mode & S_IFMT == S_IFDIR && status.st_mode & 0o077 == 0
    }
}

/// Health metadata may change local credential custody, so bind it to the
/// actual connected peer before sending the request.
enum OwnerVerifiedHealth {
    // When the sandbox cannot inspect TCP ownership, only send a public
    // challenge. Never trust the body until this connection's proof matches.
    struct Challenge {
        let port: UInt16
        let client: UInt16
        let nonce: String
        let directory: URL

        func verifies(_ body: Data, proof: String) -> Bool {
            guard let tag = Data(base64Encoded: proof), tag.count == SHA256.byteCount else { return false }
            var status = stat()
            guard lstat(directory.path, &status) == 0, status.st_uid == getuid(),
                  status.st_mode & S_IFMT == S_IFDIR, status.st_mode & 0o077 == 0 else { return false }
            let file = directory.appendingPathComponent("n-\(port)" + DaemonParityRules.localHandoverKeySuffix)
            let fd = open(file.path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
            guard fd >= 0 else { return false }
            defer { close(fd) }
            let count = DaemonParityRules.localHandoverKeyBytes
            guard fstat(fd, &status) == 0, status.st_uid == getuid(), status.st_size == count,
                  status.st_mode & S_IFMT == S_IFREG, status.st_mode & 0o077 == 0 else { return false }
            var key = Data(count: count)
            guard key.withUnsafeMutableBytes({ Darwin.read(fd, $0.baseAddress, count) }) == count else { return false }
            let message = Data("\(port)\n\(client)\n\(nonce)\n".utf8) + body
            return HMAC<SHA256>.isValidAuthenticationCode(tag, authenticating: message, using: SymmetricKey(data: key))
        }
    }

    static func read(port: UInt16, timeout: TimeInterval) async -> Data? {
        guard let endpoint = NWEndpoint.Port(rawValue: port) else { return nil }
        let tcp = NWEndpoint.hostPort(host: "127.0.0.1", port: endpoint)
        let local = DaemonOwnerSocket.nodeEndpoints(port: port)
        return await withTaskGroup(of: Data?.self) { group in
            for target in local + [tcp] {
                group.addTask {
                    await withCheckedContinuation { continuation in
                        Request(target: target, port: endpoint, timeout: timeout, continuation: continuation).start()
                    }
                }
            }
            for await result in group {
                if let result { group.cancelAll(); return result }
            }
            return nil
        }
    }

    private final class Request: @unchecked Sendable {
        private static let limit = 1024 * 1024
        private let queue = DispatchQueue(label: "dev.agentdeck.owner-health")
        private let connection: NWConnection
        private let verifiedBySocketDirectory: Bool
        private let port: NWEndpoint.Port
        private let timeout: TimeInterval
        private var continuation: CheckedContinuation<Data?, Never>?
        private var challenge: Challenge?
        private var response = Data()

        init(target: NWEndpoint, port: NWEndpoint.Port, timeout: TimeInterval, continuation: CheckedContinuation<Data?, Never>) {
            self.port = port
            self.timeout = timeout
            self.continuation = continuation
            if case .unix = target { verifiedBySocketDirectory = true }
            else { verifiedBySocketDirectory = false }
            self.connection = NWConnection(to: target, using: .tcp)
        }

        func start() {
            connection.stateUpdateHandler = { [self] state in
                switch state {
                case .ready:
                    var header = ""
                    if !verifiedBySocketDirectory && !LocalTCPPeer.sameUser(on: connection) {
                        guard let directory = AgentDeckPaths.daemonHandoverKeyDirectory,
                              let client = LocalTCPPeer.Endpoint(endpoint: connection.currentPath?.localEndpoint)
                        else { finish(nil); return }
                        let nonce = UUID().uuidString
                        challenge = Challenge(port: port.rawValue, client: client.port, nonce: nonce, directory: directory)
                        header = "\(DaemonParityRules.healthProofHeader): \(nonce)\r\n"
                    }
                    let request = "GET /health HTTP/1.0\r\nHost: 127.0.0.1:\(port.rawValue)\r\n\(header)Connection: close\r\n\r\n"
                    connection.send(content: Data(request.utf8), completion: .contentProcessed { [self] error in
                        if error == nil { receive() } else { finish(nil) }
                    })
                // Network.framework can park a refused loopback connect or
                // missing owner socket in .waiting until the patient deadline.
                // This probe has no peer on that endpoint. Other endpoints
                // still get their full budget and promotion checks both TCP families.
                case .waiting(.posix(.ECONNREFUSED)), .waiting(.posix(.ENOENT)),
                     .failed, .cancelled: finish(nil)
                default: break
                }
            }
            queue.asyncAfter(deadline: .now() + timeout) { [weak self] in self?.finish(nil) }
            connection.start(queue: queue)
        }

        private func receive() {
            connection.receive(minimumIncompleteLength: 1, maximumLength: 32 * 1024) { [self] data, _, complete, error in
                guard continuation != nil else { return }
                if let data {
                    guard response.count + data.count <= Self.limit else { finish(nil); return }
                    response.append(data)
                }
                if error != nil { finish(nil) }
                else if complete { finish(responseBody(response)) }
                else { receive() }
            }
        }

        private func responseBody(_ data: Data) -> Data? {
            guard let delimiter = data.range(of: Data("\r\n\r\n".utf8)),
                  delimiter.lowerBound <= 16 * 1024,
                  let header = String(data: data[..<delimiter.lowerBound], encoding: .utf8)
            else { return nil }
            let lines = header.components(separatedBy: "\r\n")
            let status = lines.first?.split(separator: " ").dropFirst().first
            guard status == "200",
                  !lines.dropFirst().contains(where: { $0.lowercased().hasPrefix("transfer-encoding:") })
            else { return nil }
            let body = Data(data[delimiter.upperBound...])
            if let challenge {
                let prefix = DaemonParityRules.healthProofHeader + ":"
                let headers = lines.dropFirst().filter { $0.lowercased().hasPrefix(prefix) }
                guard headers.count == 1, let value = headers.first,
                      challenge.verifies(body, proof: value.dropFirst(prefix.count).trimmingCharacters(in: .whitespaces))
                else { return nil }
            }
            return body
        }

        private func finish(_ data: Data?) {
            guard let continuation else { return }
            self.continuation = nil
            connection.stateUpdateHandler = nil
            connection.cancel()
            continuation.resume(returning: data)
        }
    }
}
#endif
