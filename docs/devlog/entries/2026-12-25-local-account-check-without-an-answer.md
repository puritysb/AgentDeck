# 2026-12-25 — Slow disks and a busy Mac made the daemon refuse its own user

`device-tls-server.test.ts` failed once in a full local run: a request from the same
account got a 403. The test took 1,271 ms, against 304–523 ms in good runs. The account
check gave `lsof` 1,250 ms, took the timeout for "another account", and kept that for as
long as the connection lived, without a log line.

The first fix (#941) asks twice, does not keep a missing answer, and logs it. With that
version running, the daemon still refused a local program five times within 50 minutes, and
its first local deployment failed in the same test after 2,531 ms, which is both tries. So
asking twice was not enough, and we looked at what holds the answer up:

1. **Mounted volumes.** Even when asked about one connection, `lsof` first calls `stat()`
   on every mounted volume, in a child process. One external hard disk sometimes took 12 to
   18 seconds. `-b` leaves the volumes alone, `-w` drops the warnings about that.
2. **A busy Mac.** At load 126 a lookup took up to 2.3 s, so two tries of 1.25 s both ran
   out. The first try now has 3 s. Much more would not help: every local request waits for
   this check, and our own clients give up on a connection after 3 to 5 s.
3. **A late timer.** When the daemon itself is busy past the limit, Node throws away an
   answer that has already arrived and returns empty output without an error. That read as
   "no such connection", which is kept, and logged nothing. With #941, a pause of 1.5 s was
   enough for a program to be refused for its whole connection.
4. **Open files, not solved.** `lsof` also looks at every file this account's programs have
   open. We saw it hang there once, for 14.8 s, with and without `-b`. Nothing can stop it
   in that state: the time limit only sends a signal. The request waits for the disk, and
   then the second try answers it.

For the first cause we ran both forms side by side for 45 minutes, at a load of up to 81:

| 5,158 lookups each, started together | As before | With `-b -w` |
|---|---|---|
| Median | 111 ms | 68 ms |
| Over 1,250 ms | 9 | 0 |
| Slowest | 18.0 s | 0.9 s |

Output and exit codes are the same in both forms for IPv4, IPv6, another process and no
match. In a later stall of the same disk the running daemon, still at #941, answered a local
`curl /devices` with 401 after 2.5 s. The old form took 17.3 s then, and the new one was not
held up.

- Not possible: reading the kernel's connection table (`netstat`, or `sysctl` with
  `net.inet.tcp.pcblist_n`), which looks at no files. macOS 27.3 returns an empty table to
  Homebrew's Node and to everything it starts. The same command lists every connection when
  Apple's own shell starts it.
- Rejected: only a longer limit. Against the disk it would have to be longer than 18 s.
- Rejected: trusting a connection when the check has no answer. Then slowing `lsof` down
  would be a way in.
- `lsof` exits with 1 when it finds nothing, and that is an answer. It never succeeds
  without output.
- The refusal is logged only where a server decides. Clients run the same check, and the
  terminal dashboard redraws only changed cells, so a log line would stay on its screen.
- Still open on Windows: when the query fails inside the PowerShell worker, it replies `0`,
  the same as for another account. Only a missing reply counts as no answer there.
