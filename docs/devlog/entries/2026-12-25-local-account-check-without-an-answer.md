# 2026-12-25 — A slow lsof made the daemon refuse its own user

`device-tls-server.test.ts` failed once in a full local run: a request from the same
account got a 403. The test took 1,271 ms, against 304–523 ms in good runs. The account
check gives `lsof` 1,250 ms.

The code took that timeout for "another account" and kept the answer for as long as the
connection lived, without a log line. A few hours earlier the running daemon had answered
a local `curl /devices` with 401, and the next try worked. That may have been the same,
but the log has no trace of it.

We could not make `lsof` slow again on that Mac:

| Condition | Lookups | Median | Slowest |
|---|---|---|---|
| One at a time, load 13 | 6 | 91 ms | 135 ms |
| 24 at once | 48 | 229 ms | 347 ms |
| During a full test run, load up to 27 | 1,081 | 93 ms | 221 ms |
| While the daemon closed and reopened 11 USB ports | 802 | 88 ms | 131 ms |

Another tool's `lsof` runs in the 40 seconds around the failure took 129–141 ms, so the
whole system was not slow. The cause of the stall is unknown.

- `lsof` exits with 1 when it finds nothing, and that is an answer. Stopped by the limit
  it ends with `SIGTERM` and no exit code (42 of 42 tries).
- Rejected: a longer limit. It holds every local request behind one stuck `lsof`. A
  second try normally costs 0.1 s.
- Rejected: trusting a connection when the check has no answer. Then slowing `lsof` down
  would be a way in.
- The refusal is logged only where a server decides. Clients run the same check, and the
  terminal dashboard redraws only changed cells, so a log line would stay on its screen.
- Still open on Windows: when the query fails inside the PowerShell worker, it replies `0`,
  the same as for another account. Only a missing reply counts as no answer there.
