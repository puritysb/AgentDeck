# 2026-12-24 — Claude skipped our receipts because of how we spelled /tmp

A D200X follow-up on [#675](https://github.com/puritysb/AgentDeck/issues/675) found that
held and refused dictation stayed at `receipt pending` on Claude Code 2.1.319. The
[November 3 check](docs/devlog/entries/2026-11-03-inbox-and-cmux-acceptance.md) had
received both.

Real sessions open `/tmp/cc-socks/<pid>.sock`. The daemon resolved the link and asked
for the reply at `/private/tmp/cc-socks/…`. Claude compares the two folders as text,
so it sent nothing. Its debug file says `hold-receipt skipped: reply address unshaped
or outside our socket namespace`; nothing else shows it. In a folder already spelled
`/private/tmp`, both receipts arrive. The November notes do not say which spelling that
check used, but this would explain the difference.

The same run on 2.1.357 showed a second cause. That version gives the transcript row
its own UUID and keeps ours in `origin.msg_id`, so normal deliveries were not confirmed
either.

| Claude Code | Recipient | Before | After |
|---|---|---|---|
| 2.1.319 | accept | delivered | delivered |
| 2.1.319 | hold, refuse | submitted | held, refused |
| 2.1.357 | accept | submitted | delivered |
| 2.1.357 | hold, refuse | submitted | held, refused |

These were disposable sessions with a synthetic loopback model endpoint. A sandbox
denied external networking, the home directory and the real sessions' sockets.

- `--messaging-socket-path` hides both problems: it keeps the given spelling and our
  UUID. Test with the default socket and point `CLAUDE_CODE_TMPDIR` through `/tmp`.
- We suspected that a new session deletes the daemon's reply socket. It does not: the
  file was still there after three later sessions had started.
- A hold that comes from a repository setting offers no approval in the session.
  Claude's notice says to remove the setting instead.
