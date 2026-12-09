import { hasVerifiedHealthOwner, socketOwnerProofSupported } from './local-peer.js';
import { DAEMON_HANDOVER } from '@agentdeck/shared';
/**
 * What `agentdeck daemon start` does about a daemon already answering on the
 * port it wants.
 *
 * This used to live inline in the CLI action, which made it untestable and hid
 * how much trust it extends: it ADOPTS the incumbent's pairing token and can
 * ask it to stand down or shut down — all on the strength of `/health`
 * answering on 127.0.0.1. That was right when the only two daemons on a
 * machine were the Node CLI and the macOS app belonging to the same human. On
 * a shared host it is a credential leak in one direction and a denial of
 * service in the other: user B's `daemon start` copies user A's token into B's
 * home, then demotes A's daemon (see docs/ENTERPRISE-ROADMAP.md §1.2, §1.3).
 *
 * So the decision now asks who owns the incumbent process before doing either.
 * Everything with an effect is a dependency, which is what lets a test drive
 * this against a foreign-owned incumbent and prove the adopt and the
 * stand-down never happened — a truth table over the ownership predicate would
 * stay green while this function forgot to call it.
 */

import { localPeerOwnership, type LocalPeerOwnership } from './auth.js';
import { log as defaultLog } from './logger.js';

/** The subset of `/health` this decision reads. */
export interface IncumbentHealth {
  mode?: string;
  pid?: number;
  isSwift?: boolean;
  /** Digest of the built JavaScript this daemon STARTED with (may be absent
   *  on a daemon older than the field). See daemon-build-identity.ts. */
  build?: string;
  pairingToken?: string;
  pairingRetirement?: unknown;
  deviceSecurity?: {version:number;state:string};
}

/**
 * Everything with an effect is required, not optional-with-a-default. A
 * defaulted `standDown` that resolves false reads as "the app refused" and a
 * defaulted `waitForBindable` as "the port never came back" — so a caller that
 * forgot to wire one would take a fallback port and log a hardware excuse for
 * it, silently and plausibly. Making them required turns that into a type
 * error. Only the two dependencies whose real implementation is always correct
 * (ownership, logging) carry defaults.
 */
export interface TakeoverDeps {
  ownership?: (pid: number | null | undefined) => LocalPeerOwnership;
  log?: (msg: string) => void;
  /** Returns true when the served token actually changed. */
  adoptToken: (token: unknown, retirement?: unknown) => boolean;
  captureDeviceSecurity: (port:number, incumbent:IncumbentHealth) => Promise<boolean>;
  standDown: (port: number) => Promise<boolean>;
  shutdown: (port: number) => Promise<void>;
  waitForExit: (port: number, timeoutMs: number) => Promise<boolean>;
  waitForBindable: (port: number, timeoutMs: number) => Promise<boolean>;
  /** Best-effort derived APME projection capture before the Swift listener
   *  disappears. Never blocks takeover on failure. */
  captureActivity?: (port: number, token: unknown) => Promise<boolean>;
  captureTimeline?: (port: number, token: unknown) => Promise<boolean>;
}

export type TakeoverOutcome =
  /** Nothing in the way (or it yielded) — go bind. */
  | 'proceed'
  /** Our own daemon is already serving this port; exit 0. */
  | 'already-running'
  /** The foreground worker must capture and negotiate before it binds. */
  | 'deferred-to-foreground'
  /** The user asked for a port we must not take. Exit 1 with the reason. */
  | 'refuse';

/**
 * True when a daemon answering on this machine belongs to a DIFFERENT OS user,
 * and must therefore be left alone entirely: not evicted, not stood down, not
 * conceded to, not adopted from.
 *
 * The daemon's own startup sweeps the whole port window and shuts down every
 * Swift daemon it finds there, which on a shared host means shutting down a
 * coworker's macOS app the moment this user starts a CLI daemon. Only
 * `other-user` — a definite refusal from the OS — blocks; `unknown` stays
 * permissive for the same reason it does everywhere else (see
 * `localPeerOwnership`), so a peer that reports no pid keeps working exactly
 * as it did before.
 */
export function isForeignDaemon(
  health: { pid?: number } | null | undefined,
  ownership: (pid: number | null | undefined) => LocalPeerOwnership = localPeerOwnership,
): boolean {
  return ownership(health?.pid) === 'other-user';
}

/** 12s: `waitForDaemonExit` only proves the daemon stopped ANSWERING. */
const EXIT_WAIT_MS = DAEMON_HANDOVER.exitWaitMs;
/** 30s, and not padding: macOS keeps a NECP reservation on a cancelled
 *  listener's port for ~14s, during which `lsof` shows no sockets at all and
 *  bind() still returns EADDRINUSE (measured 2026-08-06 — bindable at ~17s). */
const BINDABLE_WAIT_MS = DAEMON_HANDOVER.bindableWaitMs;

export async function negotiateIncumbentDaemon(
  args: {
    port: number;
    incumbent: IncumbentHealth | null;
    portWasExplicit: boolean;
    /** Digest of the build THIS process would start (daemon-build-identity.ts).
     *  Absent when it could not be computed — which must read as "no
     *  information", never as "different". */
    localBuild?: string | null;
    /** Replace an incumbent of ours that is running a different build.
     *  Default true: `daemon start` is a request for this build to be the one
     *  serving the port. `--no-upgrade` turns it off. */
    replaceStaleBuild?: boolean;
    /** A background launcher must not stand Swift down before its worker
     *  starts: the worker needs the live peer's timeline for admission. */
    deferSwiftHandover?: boolean;
  },
  deps: TakeoverDeps,
): Promise<TakeoverOutcome> {
  const { port, incumbent, portWasExplicit, localBuild } = args;
  const replaceStaleBuild = args.replaceStaleBuild !== false;
  if (incumbent?.mode !== 'daemon') return 'proceed';

  const log = deps.log ?? defaultLog;
  const ownership = deps.ownership ? deps.ownership(incumbent.pid)
    : socketOwnerProofSupported ? (hasVerifiedHealthOwner(incumbent) ? 'same-user' : 'unknown')
    : localPeerOwnership(incumbent.pid);

  if (ownership === 'other-user') {
    // Neither half of the handover is available across users. Adopting would
    // copy their credential into this user's home; standing them down would
    // let any local account demote any other's daemon. Both are refused
    // together — a daemon we may not talk to is also one we may not take the
    // port from.
    log(`Port ${port} is held by a daemon belonging to another user on this machine.`);
    log(`Not adopting its pairing token and not asking it to stand down — a daemon is per-user.`);
    if (portWasExplicit) {
      log(`Choose another port with -p, or ask that user to stop their daemon.`);
      return 'refuse';
    }
    log(`Starting on a free port instead; clients of yours resolve it from your own daemon.json.`);
    return 'proceed';
  }

  if (ownership === 'unknown' && socketOwnerProofSupported) {
    log(`Could not confirm which user owns the daemon on port ${port}. The current owner remains in place.`);
    return portWasExplicit ? 'refuse' : 'proceed';
  }

  if (incumbent.isSwift && args.deferSwiftHandover) return 'deferred-to-foreground';

  // Take over the fleet's credential along with the port. The app's daemon
  // keeps its token inside its sandbox container, unreadable from here, so
  // this loopback answer is the only place we can learn what every paired
  // board is currently holding. Adopting it BEFORE the stand-down means the
  // handover costs no device its pairing.
  if (deps.adoptToken(incumbent.pairingToken, incumbent.pairingRetirement)) {
    log(`Adopted the incumbent daemon's pairing token so paired devices survive the handover.`);
  }

  if (!incumbent.isSwift) {
    // Same code as the one we would start? Then it IS this daemon, and the
    // command has already achieved what it asked for.
    //
    // A different build is a different answer, and the difference is invisible
    // from outside: `dist/cli.js` is rewritten in place, so a daemon started
    // before a rebuild keeps executing bytes that no longer exist on disk while
    // reporting the same pid, port and version as one started after it. Exiting
    // 0 there says "already running" about code the user just replaced. Both
    // sides must be KNOWN to differ — an absent `build` (a daemon predating the
    // field) is no information, and evicting on no information would make every
    // start a restart.
    const stale = !!localBuild && !!incumbent.build && incumbent.build !== localBuild;
    if (!stale) {
      log(`Daemon already running on port ${port}. Use 'agentdeck daemon stop' first.`);
      return 'already-running';
    }
    if (!replaceStaleBuild) {
      log(`Daemon already running on port ${port}, on an OLDER build `
        + `(${incumbent.build} — this CLI is ${localBuild}).`);
      log(`Left alone because --no-upgrade was passed. Run 'agentdeck daemon restart' to pick up the new build.`);
      return 'already-running';
    }
    log(`Daemon on port ${port} (PID ${incumbent.pid ?? '?'}) is running build ${incumbent.build}; `
      + `this CLI is build ${localBuild}.`);
    log(`Restarting it so the port serves the current build (pass --no-upgrade to leave it alone).`);
    if (incumbent.deviceSecurity && incumbent.deviceSecurity.state !== 'disabled' &&
        (ownership !== 'same-user' || !await deps.captureDeviceSecurity(port, incumbent))) {
      log('Device TLS custody could not be transferred; leaving the current daemon in place.');
      return 'refuse';
    }
    await deps.shutdown(port);
    return finishYield(true, { port, portWasExplicit }, deps, log, {
      subject: `The previous daemon`,
      onExplicitPort: `Run 'agentdeck daemon stop' and retry, or choose another port.`,
      onFallbackPort: `For the canonical port, run 'agentdeck daemon stop' and retry.`,
    });
  }

  if (deps.captureActivity) {
    const captured = await deps.captureActivity(port, incumbent.pairingToken);
    if (captured) log(`Merged the app daemon's activity history into the CLI dashboard cache.`);
  }

  if (deps.captureTimeline) {
    const captured = await deps.captureTimeline(port, incumbent.pairingToken);
    if (!captured) {
      log(`Could not capture the app daemon’s timeline; leaving it running to preserve history. Retry when it responds.`);
      return 'refuse';
    }
  }

  if (incumbent.deviceSecurity && incumbent.deviceSecurity.state !== 'disabled' &&
      (ownership !== 'same-user' || !await deps.captureDeviceSecurity(port, incumbent))) {
    log('Device TLS custody could not be transferred; leaving the app daemon in place.');
    return 'refuse';
  }

  // Reverse two-tier upgrade path: the macOS app may already own the canonical
  // port with its in-process Swift daemon (Tier 1 — limited: no ADB devices,
  // no subscription usage, …). A plain "already running → exit" would strand
  // the user on Tier 1. Ask it to STAND DOWN (demote to client, app keeps
  // running) so this CLI daemon can take over with the full feature set.
  log(`AgentDeck app's in-process daemon holds port ${port} — requesting stand-down to take over with the full CLI feature set…`);
  // Prefer /stand-down (clean demote: the app stays running as a client).
  // Fall back to /shutdown for older app builds that predate the endpoint.
  let acked = await deps.standDown(port);
  if (!acked) {
    await deps.shutdown(port);
    acked = true; // shutdown is best-effort (no ack body); rely on the exit wait
  }

  return finishYield(acked, { port, portWasExplicit }, deps, log, {
    subject: `The AgentDeck app`,
    onExplicitPort: `Quit the AgentDeck app and retry, or choose another port.`,
    onFallbackPort: `For the canonical port, quit the AgentDeck app and retry, or pass -p.`,
  });
}

/**
 * Wait for an incumbent that has agreed to go away to actually be gone, and say
 * what happened when it is not.
 *
 * Shared by both eviction paths — the macOS app standing down, and one of our
 * own daemons being replaced because it runs an older build — because the wait
 * is about the PORT, not about who was holding it.
 *
 * Two conditions, not one. `waitForExit` proves the incumbent stopped
 * answering; `waitForBindable` proves the socket is actually gone. The app
 * releases the port with NWListener.cancel(), which returns before the teardown
 * completes — binding on the first signal alone is what silently demoted this
 * daemon to the 9121 fallback and left the canonical port ownerless.
 */
async function finishYield(
  acked: boolean,
  args: { port: number; portWasExplicit: boolean },
  deps: TakeoverDeps,
  log: (msg: string) => void,
  who: { subject: string; onExplicitPort: string; onFallbackPort: string },
): Promise<TakeoverOutcome> {
  const { port, portWasExplicit } = args;
  const { subject } = who;
  const yielded = acked
    && await deps.waitForExit(port, EXIT_WAIT_MS)
    && await deps.waitForBindable(port, BINDABLE_WAIT_MS);
  if (yielded) {
    log(`${subject} yielded port ${port}. Starting CLI daemon…`);
    return 'proceed';
  }

  // The incumbent yielded but the PORT did not come back, and that is often not
  // its doing: a WiFi device that has gone to sleep with bytes still queued
  // leaves its socket in LAST_ACK on this port, and TCP holds that until it
  // exhausts retransmits — minutes, sometimes. Network.framework exposes no
  // SO_LINGER, so the app cannot RST out of it (measured 2026-08-06: two
  // sleeping ESP32 boards, 11901 and 4 bytes queued, were the only things left
  // on 9120).
  //
  // Carry on rather than exiting. The daemon binds a fallback port and writes
  // it to daemon.json, which is what every client resolves through and what the
  // app itself re-reads when its yield window ends — so the deck keeps working.
  // What must NOT happen is this being silent, which is how the canonical port
  // ended up owned by nobody with the CLI reporting success.
  log(`${subject} yielded port ${port} but the port has not been released `
    + `(usually a sleeping WiFi device holding a half-closed socket on it).`);
  if (portWasExplicit) {
    // The port was ASKED for, not defaulted to. Quietly binding a different one
    // would answer a question the user did not ask; an explicit choice fails
    // loudly instead.
    log(who.onExplicitPort);
    return 'refuse';
  }
  log(`Starting on a fallback port instead — clients resolve it from daemon.json. ${who.onFallbackPort}`);
  return 'proceed';
}
