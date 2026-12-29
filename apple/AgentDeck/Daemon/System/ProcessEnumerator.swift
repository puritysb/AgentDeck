#if os(macOS)
// ProcessEnumerator.swift — sandbox-safe process metadata enumeration.
//
// Shared sysctl helper for passive observers (LocalKiroObserver,
// OpenCodeObserver). Reads the kernel process table via
// `sysctl(KERN_PROC_ALL)` and per-process argv via `sysctl(KERN_PROCARGS2)`
// — no `ps`, no `Process()`, no helper binaries, so it stays inside the
// App Store sandbox (process enumeration needs no entitlement).

import Darwin
import Foundation

enum ProcessEnumerator {
    /// A failed kernel probe is unknown, never proof of process exit.
    static func processLiveness(pid: Int) -> Bool? {
        guard pid > 1, let value = Int32(exactly: pid) else { return nil }
        var info = kinfo_proc()
        var size = MemoryLayout<kinfo_proc>.stride
        var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, value]
        guard sysctl(&mib, UInt32(mib.count), &info, &size, nil, 0) == 0 else { return errno == ESRCH ? false : nil }
        if size == 0 { return false }
        return info.kp_proc.p_stat != 5 && (Int32(info.kp_proc.p_flag) & 0x2000) == 0
    }

    struct ProcessSnapshot {
        let pid: pid_t
        let startedAt: Date
        let arguments: [String]
    }

    /// `--flag value` extraction from an argv array.
    static func value(after flag: String, in args: [String]) -> String? {
        guard let idx = args.firstIndex(of: flag), idx + 1 < args.count else { return nil }
        let candidate = args[idx + 1].trimmingCharacters(in: .whitespacesAndNewlines)
        return candidate.isEmpty ? nil : candidate
    }

    static func processSnapshots() -> [ProcessSnapshot] {
        var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_ALL, 0]
        var size = 0
        guard sysctl(&mib, u_int(mib.count), nil, &size, nil, 0) == 0, size > 0 else {
            return []
        }

        let count = size / MemoryLayout<kinfo_proc>.stride
        var processes = [kinfo_proc](repeating: kinfo_proc(), count: count)
        let ok = processes.withUnsafeMutableBytes { ptr in
            sysctl(&mib, u_int(mib.count), ptr.baseAddress, &size, nil, 0)
        }
        guard ok == 0 else { return [] }

        return processes.compactMap { info in
            let pid = info.kp_proc.p_pid
            guard pid > 0 else { return nil }
            let args = processArguments(pid: pid)
            guard !args.isEmpty else { return nil }
            let startedAt = Date(
                timeIntervalSince1970: TimeInterval(info.kp_proc.p_starttime.tv_sec)
                    + TimeInterval(info.kp_proc.p_starttime.tv_usec) / 1_000_000
            )
            return ProcessSnapshot(pid: pid, startedAt: startedAt, arguments: args)
        }
    }

    /// One row per process the kernel will describe: pid, parent pid and the
    /// argv joined into a command line. The coordination tracker walks the
    /// parent chain (a `claude -p` worker's ancestry reaches the session that
    /// launched it) and scans argv (a background job names the session's
    /// scratchpad). `sysctl(KERN_PROC_ALL)` + `KERN_PROCARGS2`, no `ps`.
    struct ProcessRow: Sendable, Equatable {
        let pid: Int
        let ppid: Int
        let command: String
    }

    static func processTable() -> [ProcessRow] {
        var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_ALL, 0]
        var size = 0
        guard sysctl(&mib, u_int(mib.count), nil, &size, nil, 0) == 0, size > 0 else { return [] }
        let count = size / MemoryLayout<kinfo_proc>.stride
        var processes = [kinfo_proc](repeating: kinfo_proc(), count: count)
        let ok = processes.withUnsafeMutableBytes { ptr in
            sysctl(&mib, u_int(mib.count), ptr.baseAddress, &size, nil, 0)
        }
        guard ok == 0 else { return [] }
        return processes.compactMap { info in
            let pid = Int(info.kp_proc.p_pid)
            guard pid > 0 else { return nil }
            let args = processArguments(pid: pid_t(pid))
            guard !args.isEmpty else { return nil }
            return ProcessRow(pid: pid, ppid: Int(info.kp_eproc.e_ppid), command: args.joined(separator: " "))
        }
    }

    /// One process's row without enumerating the table: two `sysctl`s
    /// (`KERN_PROC_PID` for the parent, `KERN_PROCARGS2` for argv). Cheap
    /// enough to call synchronously on the daemon actor, so a hook handler can
    /// classify a brand-new process without a suspension point that would let
    /// a later hook of the same session overtake it. Nil when the process is
    /// gone or unreadable.
    static func processRow(pid: Int) -> ProcessRow? {
        guard pid > 0 else { return nil }
        var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, Int32(pid)]
        var info = kinfo_proc()
        var size = MemoryLayout<kinfo_proc>.stride
        guard sysctl(&mib, u_int(mib.count), &info, &size, nil, 0) == 0,
              size == MemoryLayout<kinfo_proc>.stride,
              Int(info.kp_proc.p_pid) == pid else { return nil }
        let args = processArguments(pid: pid_t(pid))
        guard !args.isEmpty else { return nil }
        return ProcessRow(pid: pid, ppid: Int(info.kp_eproc.e_ppid), command: args.joined(separator: " "))
    }

    struct LocalProcessIdentity: Sendable, Equatable {
        let pid: pid_t
        let startedAt: Date
    }

    struct LocalProcess {
        let identity: LocalProcessIdentity
        let parentPID: pid_t
        let command: String
    }

    static func localProcess(pid: Int) -> LocalProcess? {
        guard pid > 1, let value = pid_t(exactly: pid) else { return nil }
        var mib = [CTL_KERN, KERN_PROC, KERN_PROC_PID, value]
        var info = kinfo_proc()
        var size = MemoryLayout<kinfo_proc>.stride
        guard sysctl(&mib, u_int(mib.count), &info, &size, nil, 0) == 0,
              size == MemoryLayout<kinfo_proc>.stride,
              info.kp_proc.p_pid == value, info.kp_proc.p_stat != 5,
              info.kp_eproc.e_pcred.p_ruid == getuid() else { return nil }
        let start = info.kp_proc.p_starttime
        let date = Date(timeIntervalSince1970: Double(start.tv_sec) + Double(start.tv_usec) / 1_000_000)
        let command = withUnsafeBytes(of: info.kp_proc.p_comm) {
            String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self)
        }
        return LocalProcess(identity: .init(pid: value, startedAt: date),
                            parentPID: info.kp_eproc.e_ppid, command: command)
    }

    private static func processArgumentBytes(pid: pid_t) -> [UInt8] {
        var mib: [Int32] = [CTL_KERN, KERN_PROCARGS2, pid]
        var size = 0
        guard sysctl(&mib, u_int(mib.count), nil, &size, nil, 0) == 0, size > 0 else {
            return []
        }

        var buffer = [UInt8](repeating: 0, count: size)
        let ok = buffer.withUnsafeMutableBytes { ptr in
            sysctl(&mib, u_int(mib.count), ptr.baseAddress, &size, nil, 0)
        }
        guard ok == 0, size >= MemoryLayout<Int32>.size else { return [] }

        buffer.removeSubrange(size...)
        return buffer
    }

    /// Only used after identifying iTerm as the host. A daemon started after
    /// the terminal may have the process but no hook for this session yet.
    static func iTermSessionID(for identity: LocalProcessIdentity) -> String? {
        let bytes = processArgumentBytes(pid: identity.pid)
        guard localProcess(pid: Int(identity.pid))?.identity == identity else { return nil }
        return iTermSessionID(in: bytes)
    }

    static func iTermSessionID(in bytes: [UInt8]) -> String? {
        let header = MemoryLayout<Int32>.size
        guard bytes.count > header else { return nil }
        let argc = bytes.withUnsafeBytes { $0.loadUnaligned(as: Int32.self) }
        guard argc > 0, let end = bytes[header...].firstIndex(of: 0) else { return nil }
        // KERN_PROCARGS2 contains the padded executable path, argc strings,
        // then the environment. Never interpret a command argument as a pane.
        var rest = bytes[end...].drop(while: { $0 == 0 })
        for _ in 0..<argc {
            guard let nul = rest.firstIndex(of: 0) else { return nil }
            rest = rest[(nul + 1)...]
        }
        let key = "ITERM_SESSION_ID=".utf8
        while let nul = rest.firstIndex(of: 0), nul != rest.startIndex {
            let field = rest[..<nul]
            if field.starts(with: key) {
                let value = field.dropFirst(key.count)
                guard value.count <= 128 else { return nil }
                return String(bytes: value, encoding: .utf8)
            }
            rest = rest[(nul + 1)...]
        }
        return nil
    }

    static func processArguments(pid: pid_t) -> [String] {
        let buffer = processArgumentBytes(pid: pid)
        let size = buffer.count
        guard size >= MemoryLayout<Int32>.size else { return [] }
        let argc = buffer.withUnsafeBytes { raw -> Int in
            Int(raw.load(as: Int32.self))
        }
        guard argc > 0 else { return [] }

        var idx = MemoryLayout<Int32>.size
        while idx < size && buffer[idx] != 0 { idx += 1 }
        while idx < size && buffer[idx] == 0 { idx += 1 }

        var args: [String] = []
        while idx < size && args.count < argc {
            let start = idx
            while idx < size && buffer[idx] != 0 { idx += 1 }
            if idx > start,
               let value = String(bytes: buffer[start..<idx], encoding: .utf8),
               !value.isEmpty {
                args.append(value)
            }
            while idx < size && buffer[idx] == 0 { idx += 1 }
        }
        return args
    }
}
#endif
