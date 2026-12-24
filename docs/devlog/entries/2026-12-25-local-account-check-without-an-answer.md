# 2026-12-25 — A slow hard disk made the daemon refuse its own user

`device-tls-server.test.ts` failed once in a full local run: a request from the same
account got a 403. The test took 1,271 ms, against 304–523 ms in good runs. The account
check gives `lsof` 1,250 ms.

The code took that timeout for "another account" and kept the answer for as long as the
connection lived, without a log line. A few hours earlier the running daemon had answered
a local `curl /devices` with 401, and the next try worked. That was probably the same, but
the log has no trace of it.

Load alone did not explain it: 24 lookups at once took at most 347 ms. Two lookups a second
for 25 minutes then caught one that took 17.4 seconds. `lsof` was not busy, only waiting.

Even when it is only asked about a connection, `lsof` first calls `stat()` on every mounted
volume, in a child process. With `-b` it leaves the volumes alone, and `-w` drops its
warnings about that. We ran both forms side by side for 45 minutes, on a Mac that was busy
at times (load up to 81):

| 5,158 lookups each, started together | As before | With `-b -w` |
|---|---|---|
| Median | 111 ms | 68 ms |
| Over the limit of 1,250 ms | 9 | 0 |
| Slowest | 18.0 s | 0.9 s |

Five of the nine took 12 to 18 seconds. Each time `stat()` on the same external hard disk
took about as long, and the other 19 volumes answered in under half a second. Why that disk
is so slow at times is not known. Until it answers, the daemon refuses every local program
that sends no token.

The same morning two local deployments failed in tests that go through this check. In the
first, three of them ran during an 11-second stall of the disk. The second already had the
second try, and a test still got its 403 after 2,531 ms: both tries had run out of time.
Nobody timed the disk then. The same commit passed when it ran again.

Output and exit codes are the same in both forms for IPv4, IPv6, another process and no
match.

- The second try stays for other delays. Against a stall like this it does not help.
- `lsof` exits with 1 when it finds nothing, and that is an answer. Stopped by the limit
  it ends with `SIGTERM` and no exit code (42 of 42 tries).
- Rejected: a longer limit. It would have to be longer than the disk needs, and every
  local request would wait that long.
- Rejected: trusting a connection when the check has no answer. Then slowing `lsof` down
  would be a way in.
- The refusal is logged only where a server decides. Clients run the same check, and the
  terminal dashboard redraws only changed cells, so a log line would stay on its screen.
- Still open on Windows: when the query fails inside the PowerShell worker, it replies `0`,
  the same as for another account. Only a missing reply counts as no answer there.
