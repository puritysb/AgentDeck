#!/usr/bin/env node
// Generate Swift/Kotlin mirrors of the Codex snapshot-freshness SSOT
// (shared/src/format-utils.ts: CODEX_SNAPSHOT_STALE_MS + the age-label bands).
//
//   pnpm generate-codex-freshness-rules            regenerate the mirrors
//   pnpm generate-codex-freshness-rules --check    exit 1 if any mirror drifted
//
// Requires shared to be built first (`pnpm --filter @agentdeck/shared build`
// or `pnpm build`) — the CLI imports the constant from shared/dist. The vitest
// sync test imports the emitters below directly with the TS source, so drift is
// caught in CI even if this CLI is never run.
//
// WHY THIS IS GENERATED, not hand-mirrored: Codex usage is a passive read of
// local rollout files, so "how old is this reading" is the only thing that
// separates a live percentage from a frozen one — and every surface (menubar,
// dashboard rail, D200H tiles, Android e-ink) must answer it identically. A
// threshold that drifts by platform means one screen calls a number live while
// the next calls it stale. Same shape as generate-session-weight-rules.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const HEADER =
  'GENERATED FILE — DO NOT EDIT.\n' +
  'Source of truth: shared/src/format-utils.ts (CODEX_SNAPSHOT_STALE_MS, codexUsageFootnote,\n' +
  'codexSnapshotMatchesAccountPlan, codexSnapshotOutranks, isModelScopedCodexLimit,\n' +
  'CHATGPT_PLAN_DISPLAY_NAMES)\n' +
  'Regenerate: pnpm generate-codex-freshness-rules (drift gated by shared/src/__tests__/codex-freshness-rules.test.ts)';

function comment(prefix) {
  return HEADER.split('\n').map((l) => `${prefix} ${l}`).join('\n');
}

export function emitSwift(rules) {
  return `${comment('//')}

import Foundation

/// Freshness of a passively-read Codex usage snapshot.
///
/// Two axes, deliberately separate — never fold one into the other:
///   • \`stale\` (on the window)  the window has ENDED; slot-based consumers
///     (Pixoo renderers, ESP32 firmware) drop the gauge entirely on it.
///   • \`capturedAt\` (here)      when the value was measured. An old reading of
///     a still-live window keeps rendering, dimmed, with its age shown.
///
/// Derived against the local clock at paint time, never from a producer-set
/// boolean — such a flag freezes between pushes exactly like the percentage it
/// is meant to qualify.
enum CodexUsageFreshness {
    /// How old a snapshot may get before its numbers stop reading as live.
    /// ABSOLUTE on purpose: a fraction of the window length would scale to 8h+
    /// on the weekly window and never fire, which is the hole this closes.
    static let snapshotStaleInterval: TimeInterval = ${rules.staleMs / 1000}

    /// Parse styles are Sendable values built once: gauges call this on every
    /// paint tick, and allocating two \`ISO8601DateFormatter\`s per call was the
    /// hottest path in the macOS Session Island's per-second refresh.
    private static let fractionalStamp = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    private static let plainStamp = Date.ISO8601FormatStyle()

    /// Age of a snapshot in seconds, or nil when unknown/unparseable.
    static func snapshotAge(_ capturedAt: String?, now: Date = Date()) -> TimeInterval? {
        guard let capturedAt, !capturedAt.isEmpty else { return nil }
        guard let date = (try? fractionalStamp.parse(capturedAt)) ?? (try? plainStamp.parse(capturedAt))
        else { return nil }
        return max(0, now.timeIntervalSince(date))
    }

    /// True when the snapshot is too old to present as live. A missing stamp is
    /// "unknown", NOT "old" — a producer that sends none must not leave every
    /// Codex gauge permanently dimmed.
    static func isSnapshotAged(
        _ capturedAt: String?,
        now: Date = Date(),
        maxAge: TimeInterval = snapshotStaleInterval
    ) -> Bool {
        guard let age = snapshotAge(capturedAt, now: now) else { return false }
        return age > maxAge
    }

    /// Compact "when was this measured" label: "34m ago", "3h ago", "2d ago".
    /// Rounds DOWN so it never overstates freshness.
    static func formatSnapshotAge(_ capturedAt: String?, now: Date = Date()) -> String? {
        guard let age = snapshotAge(capturedAt, now: now) else { return nil }
        return formatAge(age)
    }

    private static func formatAge(_ age: TimeInterval) -> String {
        let minutes = Int(age / 60)
        if minutes < 1 { return "now" }
        if minutes < 60 { return "\\(minutes)m ago" }
        let hours = minutes / 60
        if hours < 24 { return "\\(hours)h ago" }
        return "\\(hours / 24)d ago"
    }

    /// The one footnote a Codex gauge prints under its percentage. Three states,
    /// resolved identically on every surface:
    ///
    ///   • window ended (\`stale\`) → "stale",  dim — the number no longer applies
    ///   • snapshot aged          → "3h ago", dim — last true reading, not live
    ///   • live                   → nil            — caller prints its countdown
    ///
    /// \`stale\` wins over age: an ended window is a stronger statement than an old read.
    static func footnote(stale: Bool, capturedAt: String?, now: Date = Date()) -> String? {
        if stale { return "stale" }
        // One parse: an aged stamp is by definition parseable, so its age labels it.
        guard let age = snapshotAge(capturedAt, now: now), age > snapshotStaleInterval else { return nil }
        return formatAge(age)
    }
}

/// Which plan a passively-read Codex usage snapshot belongs to.
///
/// A THIRD axis, independent of the two above: freshness asks "how current is
/// this number", this asks "is it still this account's number at all". Codex
/// stamps \`plan_type\` into every \`rate_limits\` snapshot it writes, and the live
/// tier is read separately from \`auth.json\`. When they disagree the snapshot was
/// minted under a plan the account no longer holds, and neither freshness axis
/// can retire it — \`stale\` waits for \`resetsAt\` (a retired weekly window stays
/// future-dated for up to 7 days) and \`capturedAt\` only dims, because an aged
/// reading of a LIVE window is still that window's last true value.
///
/// Mirrored on the Swift daemon only: both daemons PRODUCE the wire snapshot, so
/// both must void it identically. Pure consumers (Android, firmware) already
/// hide-if-absent and need no copy.
enum CodexPlanRules {
    /// True when the ChatGPT tier carries no paid Codex subscription.
    static func isFreePlan(_ plan: String?) -> Bool {
        return planKey(plan) == "free"
    }

    /// True when the snapshot still belongs to the plan the account holds.
    /// Unknown on either side matches: absence is "no information", never a
    /// licence to void real data (an API-key install reports no account tier, a
    /// pre-\`plan_type\` rollout reports no snapshot tier).
    ///
    /// The emptiness test MUST stay ahead of the equality test: \`planKey\` strips
    /// separators, so two separator-only values both reduce to "" and, reordered,
    /// would compare equal and report a positive plan MATCH where the answer is
    /// "neither side named a tier".
    static func snapshotMatchesAccountPlan(snapshot: String?, account: String?) -> Bool {
        let snap = planKey(snapshot)
        let acct = planKey(account)
        if snap.isEmpty || acct.isEmpty { return true }
        return snap == acct
    }

    /// Rank one snapshot against another for the live account tier.
    ///
    /// Recency alone is the wrong ordering: a snapshot that will be VOIDED a step
    /// later must not first win the selection. Codex stamps \`plan_type\` from the
    /// auth token the WRITING PROCESS started with, so a session opened before a
    /// plan change keeps appending old-plan snapshots for as long as it stays
    /// open — and, being the busiest session, keeps minting the newest timestamps
    /// too. A newest-wins picker hands the void rule a mismatched snapshot on
    /// every build and every gauge goes blank, while a valid same-plan snapshot
    /// sits unread in another rollout.
    ///
    /// Plan agreement is the PRIMARY key, age only the tie-break; exact ties keep
    /// the incumbent. This orders snapshots, it never rescues one — a mismatched
    /// snapshot that wins for lack of a peer is still voided downstream.
    ///
    /// Capture stamps are seconds-since-epoch so "unknown" can be \`-.infinity\`
    /// and order without a second date parse.
    static func snapshotOutranks(
        candidatePlan: String?,
        candidateCapturedAt: TimeInterval,
        incumbentPlan: String?,
        incumbentCapturedAt: TimeInterval,
        account: String?
    ) -> Bool {
        let candidateMatches = snapshotMatchesAccountPlan(snapshot: candidatePlan, account: account)
        let incumbentMatches = snapshotMatchesAccountPlan(snapshot: incumbentPlan, account: account)
        if candidateMatches != incumbentMatches { return candidateMatches }
        return candidateCapturedAt > incumbentCapturedAt
    }

    /// The one comparison form for a raw \`chatgpt_plan_type\`: trimmed,
    /// lowercased, separators stripped. \`prolite\`, \`pro_lite\` and \`pro lite\` are
    /// one plan, so they must key the display table AND compare equal — the two
    /// sides of the plan check come from different producers (the auth token for
    /// the account tier, the rollout stamp for the snapshot), and normalizing
    /// only one path would land every candidate in the "mismatch" class for a
    /// spelling the table exists to absorb. A value that is nothing but
    /// separators normalizes to "", which reads as unknown, not as void.
    /// True when a \`rate_limits\` snapshot meters ONE MODEL rather than the
    /// account. Codex writes several limit families and the rollout carries
    /// whichever the last request was metered against; measured across 823
    /// rollout files (2026-08-22), the account-wide families (\`codex\`,
    /// \`premium\`) report a null \`limit_name\` while a scoped one names its model
    /// ("GPT-5.3-Codex-Spark"). Neither freshness nor plan can catch this — the
    /// scoped snapshot is current and on the right plan, it is simply a
    /// different quantity, and rendering it as the account's reports 0% while
    /// the account sits at 13%.
    ///
    /// An allow-list of the UNNAMED on purpose (AGENTS.md unknown-value rule): a
    /// scoped family this build predates is excluded automatically, whereas a
    /// deny-list of known ids would render it AS the account's number — a wrong
    /// reading rather than a missing one.
    static func isModelScoped(limitName: String?) -> Bool {
        return !(limitName ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    static func planKey(_ value: String?) -> String {
        return (value ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
            .filter { !$0.isWhitespace && $0 != "_" && $0 != "-" }
    }
}

/// Display name for a raw \`chatgpt_plan_type\`.
///
/// Generated so the daemons cannot disagree about what an account is called. The
/// mapping had already drifted into three hand-written Swift call sites once,
/// each passing an unrecognised plan through verbatim; keeping it hand-mirrored
/// against the TS copy repeated that at the platform level — OpenAI mints tiers
/// on its own schedule (\`prolite\` arrived unannounced) and whichever copy was
/// not updated renders the fallback capitalisation for the same account.
///
/// Keys carry no separators: \`prolite\`, \`pro_lite\` and \`pro lite\` are one plan.
/// An unrecognised tier is capitalised, never dropped and never shown raw.
enum ChatGPTPlan {
    static func displayName(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        switch CodexPlanRules.planKey(trimmed) {
${Object.entries(rules.planNames)
        .map(([key, name]) => `        case "${key}": return "${name}"`)
        .join('\n')}
        default: return "ChatGPT " + trimmed.prefix(1).uppercased() + trimmed.dropFirst()
        }
    }
}
`;
}

export function emitKotlin(rules) {
  return `${comment('//')}
package dev.agentdeck.util

import java.time.OffsetDateTime

/**
 * Freshness of a passively-read Codex usage snapshot.
 *
 * Two axes, deliberately separate — never fold one into the other:
 *  - \`stale\` (on the window): the window has ENDED; slot-based consumers
 *    (Pixoo renderers, ESP32 firmware) drop the gauge entirely on it.
 *  - \`capturedAt\` (here): when the value was measured. An old reading of a
 *    still-live window keeps rendering, dimmed, with its age shown.
 *
 * Derived against the local clock at paint time, never from a producer-set
 * boolean — such a flag freezes between pushes exactly like the percentage it
 * is meant to qualify.
 */
object CodexFreshnessRules {
    /**
     * How old a snapshot may get before its numbers stop reading as live.
     * ABSOLUTE on purpose: a fraction of the window length would scale to 8h+
     * on the weekly window and never fire, which is the hole this closes.
     */
    const val SNAPSHOT_STALE_MS: Long = ${rules.staleMs}L

    /** Age of a snapshot in ms, or null when unknown/unparseable. */
    fun snapshotAgeMs(capturedAt: String?, nowMs: Long = System.currentTimeMillis()): Long? {
        if (capturedAt.isNullOrEmpty()) return null
        val t = try {
            // OffsetDateTime handles both "Z" and "+09:00", with or without fraction.
            OffsetDateTime.parse(capturedAt).toInstant().toEpochMilli()
        } catch (_: Exception) {
            return null
        }
        return (nowMs - t).coerceAtLeast(0L)
    }

    /**
     * Compact "when was this measured" label: "34m ago", "3h ago", "2d ago".
     * Rounds DOWN so it never overstates freshness.
     */
    fun formatSnapshotAge(capturedAt: String?, nowMs: Long = System.currentTimeMillis()): String? {
        val age = snapshotAgeMs(capturedAt, nowMs) ?: return null
        val minutes = age / 60_000L
        if (minutes < 1) return "now"
        if (minutes < 60) return "\${minutes}m ago"
        val hours = minutes / 60
        if (hours < 24) return "\${hours}h ago"
        return "\${hours / 24}d ago"
    }

    /**
     * The one footnote a Codex gauge prints under its percentage:
     *  - window ended (\`stale\`) -> "stale"  (the number no longer applies)
     *  - snapshot aged          -> "3h ago" (last true reading, not live)
     *  - live                   -> null     (caller prints its countdown)
     *
     * A missing stamp is "unknown", NOT "old" — a producer that sends none must
     * not leave every Codex gauge permanently dimmed.
     */
    fun footnote(
        stale: Boolean,
        capturedAt: String?,
        nowMs: Long = System.currentTimeMillis(),
    ): String? {
        if (stale) return "stale"
        val age = snapshotAgeMs(capturedAt, nowMs) ?: return null
        if (age <= SNAPSHOT_STALE_MS) return null
        return formatSnapshotAge(capturedAt, nowMs) ?: "stale"
    }
}

/**
 * Display name for a raw \`chatgpt_plan_type\`.
 *
 * Android is a pure consumer of the wire for the SNAPSHOT, but not for this:
 * the Codex row subtitle formats \`codexPlanType\` itself rather than reading the
 * pre-formatted \`subscriptions[].name\`, so a hand copy here renders the fallback
 * capitalisation for any tier it predates while every other surface shows the
 * real name (\`prolite\` -> "ChatGPT Prolite" vs "ChatGPT Pro Lite", 2026-08-22).
 *
 * Keys carry no separators: \`prolite\`, \`pro_lite\` and \`pro lite\` are one plan.
 * An unrecognised tier is capitalised, never dropped and never shown raw.
 */
object ChatGPTPlan {
    fun displayName(raw: String): String {
        val trimmed = raw.trim()
        val key = trimmed.lowercase().filterNot { it.isWhitespace() || it == '_' || it == '-' }
        return when (key) {
${Object.entries(rules.planNames)
        .map(([key, name]) => `            "${key}" -> "${name}"`)
        .join('\n')}
            else -> "ChatGPT " + trimmed.replaceFirstChar { it.uppercase() }
        }
    }
}
`;
}

export const OUTPUTS = [
  ['apple/AgentDeck/Model/CodexFreshnessRules.generated.swift', emitSwift],
  ['android/app/src/main/kotlin/dev/agentdeck/util/CodexFreshnessRules.generated.kt', emitKotlin],
];

async function main() {
  let staleMs;
  let planNames;
  try {
    ({ CODEX_SNAPSHOT_STALE_MS: staleMs, CHATGPT_PLAN_DISPLAY_NAMES: planNames } = await import(
      '../shared/dist/format-utils.js'
    ));
  } catch {
    console.error('shared/dist not found — run `pnpm --filter @agentdeck/shared build` first');
    process.exit(1);
  }
  // A STALE dist imports fine and then blows up inside the emitters with an
  // opaque TypeError. Same cause as a missing dist, so give it the same message
  // instead of a stack trace: every export this generator reads is checked here.
  if (staleMs == null || planNames == null) {
    console.error(
      'shared/dist predates this generator (missing CODEX_SNAPSHOT_STALE_MS or '
        + 'CHATGPT_PLAN_DISPLAY_NAMES) — run `pnpm --filter @agentdeck/shared build` first',
    );
    process.exit(1);
  }
  const rules = { staleMs, planNames };
  const check = process.argv.includes('--check');
  let drifted = false;
  for (const [rel, emit] of OUTPUTS) {
    const abs = path.join(projectDir, rel);
    const next = emit(rules);
    const prev = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null;
    if (check) {
      if (prev !== next) {
        console.error(`DRIFT: ${rel}`);
        drifted = true;
      }
    } else if (prev !== next) {
      fs.writeFileSync(abs, next);
      console.log(`wrote ${rel}`);
    } else {
      console.log(`up-to-date ${rel}`);
    }
  }
  if (check) {
    console.log(drifted ? 'codex freshness rules mirrors DRIFTED' : 'codex freshness rules mirrors in sync');
    process.exit(drifted ? 1 : 0);
  }
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) await main();
