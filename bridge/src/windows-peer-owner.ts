import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { win32 } from 'node:path';
import { createInterface } from 'node:readline';

type Endpoint = { address: string; port: number };

// Win32 returns the PID for the connected four-tuple. Resolve its account SID
// while holding a process handle, then confirm that the tuple still names it.
const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Net;
using System.Runtime.InteropServices;
using System.Security.Principal;

public static class AgentDeckPeerOwner {
    [DllImport("iphlpapi.dll")]
    static extern uint GetExtendedTcpTable(IntPtr table, ref int size, bool order, int family, int tableClass, uint reserved);
    [DllImport("kernel32.dll")]
    static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("advapi32.dll")]
    static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);

    const int StateEstablished = 5;
    const int TableConnectionsWithPid = 4;
    const int InsufficientBuffer = 122;
    const int NotSupported = 50;
    const int NoData = 232;
    const int MaxTableBytes = 8 * 1024 * 1024;
    static readonly string AccountSid = CurrentAccountSid();

    static string CurrentAccountSid() {
        using (var current = WindowsIdentity.GetCurrent()) { return current.User.Value; }
    }

    static IPAddress Normalize(IPAddress address) {
        return address.IsIPv4MappedToIPv6 ? address.MapToIPv4() : address;
    }

    static IPAddress ReadAddress(IntPtr row, int offset, int length) {
        var data = new byte[length];
        Marshal.Copy(IntPtr.Add(row, offset), data, 0, length);
        return Normalize(new IPAddress(data));
    }

    static int ReadPort(IntPtr row, int offset) {
        return (Marshal.ReadByte(row, offset) << 8) | Marshal.ReadByte(row, offset + 1);
    }

    static int Search(bool ipv6, IPAddress peer, int peerPort, IPAddress server, int serverPort) {
        int size = 0;
        int family = ipv6 ? 23 : 2; // AF_INET6 / AF_INET
        int status = (int)GetExtendedTcpTable(IntPtr.Zero, ref size, false, family, TableConnectionsWithPid, 0);
        if (status == NoData || status == NotSupported) return 0;
        if (status != InsufficientBuffer || size < 4 || size > MaxTableBytes) return -1;
        IntPtr table = Marshal.AllocHGlobal(size);
        try {
            if (GetExtendedTcpTable(table, ref size, false, family, TableConnectionsWithPid, 0) != 0) return -1;
            // MIB_TCPROW_OWNER_PID and MIB_TCP6ROW_OWNER_PID use DWORD alignment.
            int stride = ipv6 ? 56 : 24;
            int rows = Marshal.ReadInt32(table);
            if (rows < 0 || rows > (size - 4) / stride) return -1;
            int pid = 0;
            for (int i = 0; i < rows; i++) {
                IntPtr row = IntPtr.Add(table, 4 + i * stride);
                if (Marshal.ReadInt32(row, ipv6 ? 48 : 0) != StateEstablished) continue;
                if (ReadPort(row, ipv6 ? 20 : 8) != peerPort || ReadPort(row, ipv6 ? 44 : 16) != serverPort) continue;
                int width = ipv6 ? 16 : 4;
                if (!ReadAddress(row, ipv6 ? 0 : 4, width).Equals(peer) ||
                    !ReadAddress(row, ipv6 ? 24 : 12, width).Equals(server)) continue;
                int match = Marshal.ReadInt32(row, ipv6 ? 52 : 20);
                if (match <= 0 || (pid != 0 && pid != match)) return -1;
                pid = match;
            }
            return pid;
        } finally {
            Marshal.FreeHGlobal(table);
        }
    }

    static int Find(IPAddress peer, int peerPort, IPAddress server, int serverPort) {
        int ipv6 = Search(true, peer, peerPort, server, serverPort);
        if (peer.AddressFamily == System.Net.Sockets.AddressFamily.InterNetworkV6) return ipv6;
        int ipv4 = Search(false, peer, peerPort, server, serverPort);
        if (ipv4 < 0 || ipv6 < 0 || (ipv4 > 0 && ipv6 > 0 && ipv4 != ipv6)) return -1;
        return Math.Max(ipv4, ipv6);
    }

    public static int SameAccount(string remote, int remotePort, string local, int localPort) {
        var peer = Normalize(IPAddress.Parse(remote));
        var server = Normalize(IPAddress.Parse(local));
        int pid = Find(peer, remotePort, server, localPort);
        if (pid < 1) return 0;
        IntPtr process = OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
        if (process == IntPtr.Zero) return 0;
        try {
            IntPtr token;
            if (!OpenProcessToken(process, 0x0008, out token)) return 0; // TOKEN_QUERY
            try {
                using (var identity = new WindowsIdentity(token)) {
                    return AccountSid == identity.User.Value && Find(peer, remotePort, server, localPort) == pid ? pid : 0;
                }
            } finally { CloseHandle(token); }
        } finally { CloseHandle(process); }
    }
}
'@
[Console]::WriteLine('READY')
while ($null -ne ($line = [Console]::ReadLine())) {
    $fields = $line.Split(' ')
    if ($fields.Length -ne 5) { continue }
    $owner = 0
    try { $owner = [AgentDeckPeerOwner]::SameAccount($fields[1], [int]$fields[2], $fields[3], [int]$fields[4]) } catch {}
    [Console]::WriteLine($fields[0] + ' ' + $owner)
}
`;

let worker: ChildProcessWithoutNullStreams | undefined;
let ready: Promise<boolean> | undefined;
let sequence = 0;
let retryAfter = 0;
/** null: not this account. undefined: no answer, which proves nothing. */
type Answer = number | null | undefined;
const pending = new Map<number, (pid: Answer) => void>();

export function warmWindowsPeerOwner(): Promise<boolean> {
  if (process.platform !== 'win32') return Promise.resolve(false);
  if (ready) return ready;
  if (Date.now() < retryAfter) return Promise.resolve(false);
  const powershell = win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32',
    'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const child = spawn(powershell, [
    '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64'),
  ], { windowsHide: true });
  worker = child;
  child.unref();
  child.stderr.resume();
  ready = new Promise(resolve => {
    // Cold Add-Type compilation competes with other startup work on Windows.
    // Allow time for READY without extending the deadline for a live lookup.
    const timeout = setTimeout(() => { resolve(false); child.kill(); }, 10_000);
    const lines = createInterface({ input: child.stdout });
    const finish = () => {
      clearTimeout(timeout);
      resolve(false);
      if (worker !== child) return;
      worker = undefined;
      ready = undefined;
      retryAfter = Date.now() + 5000;
      for (const callback of pending.values()) callback(undefined);
    };
    child.on('error', finish);
    child.once('close', finish);
    child.stdin.on('error', finish);
    lines.on('line', line => {
      if (line === 'READY') {
        clearTimeout(timeout);
        resolve(true);
        return;
      }
      const match = /^(\d+) (\d+)$/.exec(line);
      if (match) pending.get(Number(match[1]))?.(Number(match[2]) || null);
    });
  });
  // These pipes otherwise keep one-shot CLI processes alive after their work.
  for (const pipe of [child.stdin, child.stdout, child.stderr]) {
    (pipe as typeof pipe & { unref?: () => void }).unref?.();
  }
  return ready;
}

export async function windowsTCPPeerOwner(peer: Endpoint, server: Endpoint): Promise<Answer> {
  if (pending.size >= 32 || !await warmWindowsPeerOwner() || !worker || pending.size >= 32) return undefined;
  const child = worker;
  const id = ++sequence;
  return new Promise(resolve => {
    const timeout = setTimeout(() => finish(undefined), 1000);
    function finish(pid: Answer) {
      clearTimeout(timeout);
      pending.delete(id);
      resolve(pid);
    }
    pending.set(id, finish);
    child.stdin.write(`${id} ${peer.address} ${peer.port} ${server.address} ${server.port}\n`, error => {
      if (error) finish(undefined);
    });
  });
}
