import { Panel } from './live/panel.js';
import { Presence } from './live/presence.js';
import { LiveLoop } from './live/loop.js';
import { localReview } from './live/review.js';
import { BoardDesk, boardMode } from './live/boards.js';
import { TaskCiChecks } from './task-ci.js';
import { ExternalTaskRegistry } from './external-task-registry.js';
import { listenForTaskReports } from './external-task-socket.js';
import { AssistantRegistry } from './assistant-registry.js';
import { DAEMON_HANDOVER } from '@agentdeck/shared';
import { isolateDaemonProbes } from './mac-probes.js';
import { nodeHealthSigner, isCurrentUserTCPPeer, nodeHookSocketPath, nodeOwnerSocketPaths } from './local-peer.js';
import { DeviceSecurityReplica } from './device-security-replica.js';
import { DeviceSecurityManager } from './device-security-manager.js';
import { ClaudeAttentionLifecycle } from '@agentdeck/shared';
import { DaemonConfigurationStore, readPixooConfiguration, writePixooConfiguration, pixooRevision } from './daemon-configuration.js';
import { configuredRecovery, selectRecovery, disconnectRecovery, recoveryConsent } from './daemon-recovery.js';
import { parsePixooConfiguration, parseDaemonConfiguration, rawSessionId as configurationRawId, DAEMON_CONFIGURATION_POLICY } from '@agentdeck/shared';
import { loadHandoverTimeline } from './daemon-timeline-handover.js';
import { DaemonCheckpointStore } from './daemon-checkpoint.js';
import { DAEMON_CHECKPOINT_POLICY } from '@agentdeck/shared';
import { dotSurfaceSnapshot, TASK_DASHBOARD_CLIENTS, TASK_DISPLAY_CLIENTS, readOnlyTask } from '@agentdeck/shared';
import { readDotAppearance } from './dot-appearance.js';
import { startConfiguredDotHost, dotResultModule, readDotConfiguration } from './dot-host.js';
import { CiWaitProcesses } from './ci-wait-process.js';
import { probeCiWait } from './ci-wait-probe.js';
import { CiWaitTracker, ciWaitLabel, CI_WAIT_LIFECYCLE } from '@agentdeck/shared';
import { BackgroundWorkTracker, applyBackgroundWorkHookOp, backgroundWorkHookOp, isBackgroundWorkHookEvent } from '@agentdeck/shared';
import { resolveZaiApiKey } from './zai-usage.js';
import { updateDaemonSetting } from './daemon-settings.js';
import { DeckVoiceQueue, startPersonalVoiceTurn, startGatewayVoiceTurn } from './personal-voice-turn.js';
import { transcribeDeviceAudio, type VoiceTranscriptionSettings } from './device-transcription.js';
/**
 * AgentDeck Daemon — the hub every dashboard and device connects to.
 *
 * Owns no PTY and handles no `utility` command (managed session bridges do).
 * Provides, among others:
 * - WS server for display clients, hook ingestion for observed sessions
 * - mDNS advertisement
 * - OpenClaw Gateway proxy
 * - Usage relay (sibling HTTP → WS → direct API)
 * - Device voice transcription and host push-to-talk
 * - Daemon relay hub/worker (daemon-relay.ts)
 * - Pixoo + ADB + Serial device modules
 *
 * Exports `startDaemon()` called by cli.ts.
 */

import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'http';
import { PromptDecisions } from './prompt-decisions.js';
import { createHash, randomUUID } from 'crypto';
import WebSocket from 'ws';
import { trackDaemonSockets } from './daemon-socket-drain.js';
import { BridgeCore } from './bridge-core.js';
import { displaySky, type Observation } from './display-atmosphere.js';
import { buildDisplayStateEvent } from './display-dim.js';
import { SERIAL_FORWARDED_EVENTS } from '@agentdeck/shared/protocol';
import { prepareForSerial } from './esp32-serial.js';
import { boardTimelineSeed } from './board-timeline-entry.js';
import { wireSessionTimelineReplies } from './session-timeline-reply.js';
import { deliverOrientation, OrientationRequestError, parseEsp32Layout } from './esp32-orientation.js';
import { OpenClawAdapter } from './adapters/openclaw.js';
import { BridgeLogStream } from './log-stream.js';
import { getAgentDeckVersion } from './version-check.js';
import { distBuildId } from './daemon-build-identity.js';
import { LocalSessionOrigins, trustedOriginRequest, webSessionOrigin } from './local-session-origin.js';
import { PassiveSessionObserver, antigravityBackgroundTasks, codexRolloutSummaryForSession, collectProcessInfo, type ProcInfo } from './passive-observer.js';
import { AntigravityBackgroundFeed } from './antigravity-background.js';
import { claudeBackgroundRoleForHook, isClaudeSpareHook, isParkedClaudeSession, parkedClaudeSessionId } from './claude-spare-hooks.js';
import { CodexExecChildren, type CodexExecChild, type ExecChildPeer } from './codex-exec-children.js';
import { ClaudeBackgroundTasks } from './claude-background-tasks.js';
import { CodexBackgroundTerminals } from './codex-background-terminals.js';
import { HookClaudeSessions } from './hook-claude-sessions.js';
import { SessionTimelineRelay } from './session-timeline-relay.js';
import { SessionFocusRelay } from './session-focus-relay.js';
import { SubagentTimelineTracker, type SubagentTimelineResult } from './subagent-timeline.js';
import { CoordinationTracker, type RelationObservation } from './coordination-evidence.js';
import { HookOpenCodeSessions } from './hook-opencode-sessions.js';
import {
  getRemoteSession,
  getRemoteSender,
  listRemoteEnriched,
} from './remote-sessions.js';
import { createPushChannelHandler } from './session-push-channel.js';
import { RelayHub, RelayUplink } from './daemon-relay.js';
import { loadRelayConfig } from './relay-config.js';
import {
  setAwaitingOverlay,
  setPermissionNotificationOverlay,
  setPermissionRequestOverlay,
  setAskUserQuestionOverlay,
  advanceAskUserQuestionOverlay,
  getAskUserQuestionAnswers,
  clearAwaitingOverlay,
  clearAskUserQuestionOverlay,
  getAwaitingOverlay,
  isPermissionNotification,
  applyAwaitingOverlayToObserved,
} from './awaiting-overlay.js';
import { askEchoMatches, askGateDecision, askPressVerdict } from './ask-gate.js';
import {
  registerPending, resolvePending, resolvePendingWithReason,
  sweepStalePending, drainAllPending, isPendingRequest, passPending,
} from './permission-resolver.js';
import {
  CODEX_APPROVAL_HOLD_HEADER, codexApprovalNeedsHuman, codexApprovalDecisionBody, codexApprovalHoldMs, codexHoldDecision, codexHoldReleasedBy,
} from '@agentdeck/shared';
import { CodexApprovalHolds } from './codex-approval-hold.js';
import { CodexApprovalProbes, codexApprovalTurnId } from './codex-approval-probe.js';
import {
  shouldHoldPreToolUse, beginAskGate, gateReleased, buildGateQuestion, buildAskAnswerReason,
  consumeStop, requestStop, clearStop, STOP_DENY_REASON,
  queueDirective, takeDirectiveForStop, clearOnUserPrompt, clearSession as clearSteeringSession,
} from './observed-steering.js';
import {
  notePermissionPromptShown, noteToolEnd, steeringSnapshot,
} from './observed-steering.js';
import { resolveSessionIdPrefix } from './session-id-resolve.js';
import {
  SessionOrderStore, resolveSessionOrderTarget, parseSessionOrderWeight,
} from './session-order-store.js';
import { injectObservedSelection, injectObservedText, type InjectResult } from './observed-inject.js';
import { ClaudeInbox, type InboxResult } from './claude-inbox.js';
import {
  setSerialCommandSink, setSerialVoiceSink, setSerialQuiesceCheck, sendSerialJson,
  serialPortConnected, serialPortCapabilities, serialPortBoard,
  liveSerialPortForBoard, serialBoardsAttached,
} from './esp32-serial.js';
import { parsePeripheralMappings, resolvePeripheralAction, commandForAction } from './peripheral-mapping.js';
import { DeviceVoiceCollector, reviewAudio } from './device-voice.js';
import { DevicePhotoCollector } from './device-photo.js';
import {
  callFoundationModelsHelper, stopFoundationModelsHelper, synthesizeWavWithHelper,
  recordWithHelper, stopHelperRecording, speakWithHelper,
} from './foundation-models-helper.js';
import { enqueueOpenCodeCommand, pollOpenCodeCommands, requeueOpenCodeCommands, isOpenCodeSteerable, observeOpenCodeSteerability } from './opencode-steering.js';
import { runSessionReview, reviewSnapshot } from './review-runner.js';

/** Device approval holds, including the opt-in human Codex handler. Claude's
 *  speculative PreToolUse permission gate stays passive in the shared rules. */
const OBSERVED_APPROVAL_ENABLED = process.env.AGENTDECK_OBSERVED_APPROVAL !== '0';
/** How long a held gate waits for a device decision before releasing the tool
 *  call to Claude's own permission flow. Must stay well under the hook curl's
 *  --max-time 60 so the release reaches Claude before curl gives up. */
/**
 * How long a board gets to answer `auth_provision` before the daemon assumes
 * its firmware predates the message and falls back to the legacy WiFi provision
 * path. Generous relative to a serial round-trip (a board acks in ms) but short
 * enough that a locked-out fleet heals within one connect.
 */
const LEGACY_REARM_GRACE_MS = 3_000;

const OBSERVED_APPROVAL_HOLD_MS = Math.min(
  50_000,
  Math.max(5_000, Number(process.env.AGENTDECK_APPROVAL_HOLD_MS) || 25_000),
);
/** AskUserQuestion ask-gate (PreToolUse hold so a device can answer the
 *  question). Only ever engaged when this daemon has no way to type the answer
 *  into the session's terminal, so it costs the terminal user nothing whenever
 *  injection is available. Kill switch for field issues. */
const ASK_GATE_ENABLED = process.env.AGENTDECK_ASK_GATE !== '0';
/** Hold budget for an ask-gate. Longer than the permission gate because the
 *  user may answer several question groups in one call, and still under the
 *  hook curl's --max-time 60 so the release reaches Claude. */
const ASK_GATE_HOLD_MS = Math.min(
  50_000,
  Math.max(5_000, Number(process.env.AGENTDECK_ASK_GATE_HOLD_MS) || 45_000),
);
/** Inactivity after which an unclosed APME run is treated as abandoned and
 *  finalized. Deliberately generous: an orphan stays reapable forever, so
 *  closing it late costs nothing, while reaping a live run corrupts the unit
 *  being measured. Session bridges own their own collector state and are
 *  invisible to this daemon, so only elapsed silence protects them (runs this
 *  daemon still holds are skipped via `collector.isLiveRun`). */
const APME_ABANDONED_RUN_STALE_SEC = Math.max(
  600,
  Number(process.env.AGENTDECK_APME_ABANDON_SEC) || 7200,
);
/** How long a Codex session must be absent from every roster before its APME
 *  run is closed. The agent idle gap, not a shorter grace: after a Stop the
 *  hook row lives 60 s and presence then rests on the observer alone, which
 *  cannot see a TUI's rollout on Windows or through a slow `lsof` — closing
 *  sooner split a live session's run at every turn. At the idle gap the
 *  collector would have closed the task anyway, so the run follows it. */
const CODEX_RUN_VANISH_GRACE_MS = AGENT_IDLE_GAP_MS;
/** Backlog tasks handed to the judge per eval tick when it is idle — see the drain. */
const APME_TASK_JUDGE_DRAIN_PER_TICK = 1;
/** How many backlog candidates the drain looks at to find one it may feed.
 *  Much larger than the per-tick budget on purpose — see the drain for why.
 *  Reading rows is free (one indexed SELECT); only the judge call is serial.
 *  Sized so a run of consecutive poison tasks at the head cannot fill the whole
 *  window and starve the older backlog behind them the way one task did. */
const APME_TASK_JUDGE_DRAIN_WINDOW = 200;
/** How often a judge backend that last probed unavailable is probed again.
 *  The probe used to run once, at startup; a local MLX server busy with
 *  someone else's inference at that moment answered nothing inside the
 *  probe's 8 s, and the backlog drain — gated on that one answer — stayed
 *  off for the life of the process (2026-09-03, 289 tasks pending). */
const APME_JUDGE_REPROBE_MS = 5 * 60_000;
import { VoiceManager } from './voice.js';
import { VoiceAssistantManager } from './voice-assistant.js';
import {
  listActive as listActiveSessions,
  findAvailablePort,
  findExistingDaemon,
  probeDaemonHealth,
  requestDaemonShutdown,
  requestDaemonStandDown,
  scanDaemonPortWindow,
  shouldConcedePortToOccupant,
  waitForDaemonExit,
  waitForPortBindable,
  writeDaemonInfo,
  ensureDaemonInfo,
  removeDaemonInfo,
  readDaemonInfo,
  removeDaemonSession,
  getCandidateDataDirs,
  getDataDir,
  getOwnTimelineFile,
  probeHealthAt,
} from './session-registry.js';
import { startedBySupervisor } from './daemon-supervisor.js';
import { isForeignDaemon } from './daemon-takeover.js';
import { loadDaemonSettings } from './daemon-settings.js';
import { dashboardProviders } from './dashboard-providers.js';
import { listenOnce, listenWithReclaim } from './daemon-listen.js';
import {
  resolveDaemonPort,
  describeDaemonPortSource,
  preferredPortReclaimBudgetMs,
  type DaemonPortSource,
} from './daemon-port.js';
import { enableClaudeUsageRecovery, fetchUsageFromApi, getUsageNetworkFetchCount, hasOAuthToken, resetConsecutiveFailures, type ApiUsageData, type UsageFetchResult } from './usage-api.js';
import { CLAUDE_STATUSLINE_ROUTE, parseClaudeStatusline } from '@agentdeck/shared';
import { TASK_JUDGE_DRAIN_WINDOW_MS } from './apme/runner.js';
import { stopClaudeUsageRecoveryChildren } from './claude-usage-recovery.js';
import { AGENT_IDLE_GAP_MS, canonicalBoardId, resolveGatewayHealth } from '@agentdeck/shared';
import { getOrCreateToken, getPairingRetirement, getPairingGeneration, rotateToken, isLocalConnection, localTrustOf, logLocalTrustRefusal, validateToken } from './auth.js';
import { buildPublicHealth, gateHttpRequest, isAuthorizedHttpRequest } from './http-auth-gate.js';
import {
  closePairingWindow,
  getPairingWindowStatus,
  openPairingWindow,
  pairingWindowOpen,
  redeemPairingCode,
} from './pairing-window.js';
import {
  approvePeer,
  dismissKnock,
  isApprovedPeer,
  pairingApprovals,
  pairingKnocks,
  recordKnock,
  revokePeer,
} from './pairing-knocks.js';
import { setMatrixSky, broadcastMatrix, getLastFrame, renderPreviewFrame, onFrameRendered, offFrameRendered } from './pixoo/pixoo-bridge.js';
import { loadIDotMatrixDevices } from './idotmatrix/idotmatrix-settings.js';
import { handlePixooWake } from './pixoo/pixoo-client.js';
import { triggerMdnsRecovery } from './mdns.js';
import { rgbToBmp, pixooLiveHtml } from './pixoo/pixoo-preview.js';
import { prepareDaemonData, repairLegacyHistory } from './daemon-private-data.js';
import { enableDebugLog, debug, debugThrottled } from './logger.js';
import { LegacyRearmLedger } from './legacy-rearm-ledger.js';
import { CodexOtelTracker, CODEX_OTEL_TRACES_PATH, spanNameSummary } from './codex-otel.js';
import { CodexDesktopApprovals } from './codex-desktop-status.js';
import { CodexHookReplayGuard } from './codex-hook-replay.js';
import { CODEX_TERMINAL_EVENTS, HookCodexSessions, buildCodexPermissionQuestion } from './hook-codex-sessions.js';
import { HubStateDriverTracker, resolveHubFrameIdentity, shapeHubFrame } from './hub-state-identity.js';
import { CodexAmbientSessions, isCodexBackgroundCwd } from './codex-ambient-hooks.js';
import { HermesSessions, isHermesAttentionEvent } from './hermes-sessions.js';
import { ObservedTurnWatchdogs } from './observed-turn-watchdogs.js';
import {
  getApmeInitFailure,
  initApme,
  isTimelineProjectionEnabled,
  loadApmeConfig,
  type ApmeModule,
} from './apme/index.js';
import { taskGradeability, retractUngradeableVerdicts } from './apme/task-gradeability.js';
import { resolveStopResponse } from './hook-response-source.js';
import { scheduleDeferredReplyRead } from './deferred-reply-read.js';
import { FallbackTaskTimeline } from './fallback-task-timeline.js';
import { handleApmeRequest } from './apme/http.js';
import { readModelFromTranscript } from './apme/claude-transcript-reader.js';
import {
  transcriptTimelineForSession, lastAssistantTextFromTranscript,
  lastAssistantTextForSession,
} from './session-transcript-timeline.js';
import { kiroTimelineForSession } from './kiro-transcript-timeline.js';
import { KiroTimelineFeed } from './kiro-timeline-feed.js';
import {
  DeviceVoiceReplyRouter, speakableReply, spokenDigest, pcmFromWav, type ReplySink,
} from './device-voice-reply.js';
import { rawSessionId, isSessionSettingsRequestId, isSessionSettingsTargetKey, isSessionSettingKey, isSessionSettingValue, type AgentType, type SessionSettingsEvent, type StateSnapshot } from '@agentdeck/shared';
import { codexHandoverPrompt, observedTurnUsage, codexApprovalReviewerForHook, codexTurnOutcomeFromRollout, codexTurnOutcomeFromRolloutPath, lastAgentMessageFromCodexRollout } from './codex-rollout-response.js';
import {
  initModules,
  stopModules,
  createDefaultModules,
  type DeviceModule,
} from './modules/index.js';
import { SerialModule } from './modules/serial-module.js';
import {
  bindHostFor,
  daemonModuleConfigs,
  describeDaemonPosture,
  resolveDaemonPosture,
} from './network-posture.js';
import { describeWifiProvisionAck, esp32ConnectionCount, esp32SerialRunning, getESP32DeviceInfo, onESP32Message, parseWifiProvisionAck, provisionSerialBoards, sendAuthProvisionToAll, sendLegacyRearmProvision, sendWifiProvisionToAll, handleESP32Wake, getESP32Ports, getSerialConnectionStatus, getSerialLastError, getSerialReachableBoards, releaseESP32SerialPorts, holdESP32SerialBoard, releaseESP32SerialHold, sanitizeRssiDbm, wifiSetupBoards } from './esp32-serial.js';
import { buildWifiProvision } from './esp32-wifi-cred.js';
import { applyWifiSetup, parseWifiSetupBody, readWifiSetupBody, wifiSetupAuthorized, wifiSetupRefusal, wifiSetupStatus, type WifiSetupDeps } from './esp32-wifi-setup.js';
import { clampLeaseSeconds, clearLease, readLease, writeLease } from './esp32-flash-lease.js';
import { loadWifiConfig, saveWifiConfig } from './wifi-config.js';
import { getAdbDeviceCountCached, getCachedAdbDevices } from './adb-reverse.js';
import { getPixooDeviceDetails, getPixooModuleHealth, pixooDeviceCount } from './pixoo/pixoo-bridge.js';
import { loadTimeboxDevices } from './timebox/timebox-settings.js';
import { getLanIp, stripUnsafeText, cleanRawText, prepareMarkdownDetail, normalizeCommandPrompt, formatDurationSec, type TimelineEntry, PluginCommand } from '@agentdeck/shared';
import { injectOpenClawSession, OPENCLAW_SESSION_ID } from './openclaw-session.js';
import {
  GatewayFlapTracker,
  GATEWAY_FLAP_WINDOW_MS,
  diagnoseGatewayLog,
  formatGatewayInstability,
  readGatewayLogTail,
  type GatewayInstability,
} from './openclaw-gateway-stability.js';
import {
  buildCardFeed, buildGlance, projectPortableReaderGlance, applyOutboxDecisions, FeedPullTracker, formatFeedPull,
  applyPullOtaBootstrap,
  OutboxIdempotencyLedger,
  normalizeClientIp, parsePullTelemetry,
} from './card-feed.js';
import { threadModule } from './card-modules.js';
import {
  AutonomousPocketEngine,
  createAutonomousPocketModules,
  parsePocketAutonomyConfig,
} from './pocket-autonomy.js';
import { NATIVE_AQUARIUM_LAYOUT } from '@agentdeck/shared';
import { WeatherProvider, parseWeatherSettings, aquariumConditions } from './weather.js';
import { fenceCredentialResponse } from './credential-response-fence.js';
import { PAIRING_CREDENTIALS } from '@agentdeck/shared';
import { CalendarProvider, parseCalendarSettings } from './calendar.js';
import { loadLearningPack, matchesLearningPackRequest, type SurfaceLearningPack } from './learning-pack.js';
import { loadFontPack, matchesFontPackRequest, type SurfaceFontPack } from './font-pack.js';
import { renderGlanceFrame, GLANCE_FRAME_BOARDS } from './glance-frame.js';
import {
  isPortableReaderProfile,
  negotiateSurface,
  parseHttpSurfaceIdentity,
  pullOtaResponseStatus,
  surfaceErrorBody,
  surfaceAllowsEvent,
  surfaceHasCapability,
  CLAUDE_TOOL_EVENTS_CAPABILITY,
  SurfaceProtocolError,
  validateSurfaceOtaIdentity,
  validateSurfaceQueryTuple,
  usesPortableReaderProjection,
  type SurfaceNegotiation,
  type SurfaceOtaIdentity,
} from './surface-protocol.js';
import { claudeHookTimelineEntry } from './claude-hook-timeline.js';
import type { UsageEvent } from './types.js';
import { resolveRelayedUsageEvent, syncRelayedClaudeUsage } from './relayed-usage.js';
import { CARD_FEED_PATH, CARD_OUTBOX_PATH, FONT_PACK_PATH, GLANCE_FRAME_PATH, LEARNING_PACK_PATH, type CardFeedResponse, type SessionInfo, type OutboxPushRequest } from '@agentdeck/shared';
import { readFileSync, statSync, writeFileSync, appendFileSync } from 'fs';
import { readFile, rm } from 'fs/promises';
import { sampleEventLoopDelay } from './event-loop-telemetry.js';
import { tmpdir, networkInterfaces, type NetworkInterfaceInfo } from 'os';
import { basename, join } from 'path';
import { homedir, hostname } from 'os';
import {
  BRIDGE_WS_PORT,
  OPENCLAW_CAPABILITIES,
  State,
  type BridgeEvent,
  type AdapterEvent,
  type ModelCatalogEntry,
} from './types.js';

import { hookPayloadProjectName, resolveProjectNameFromCwdCached } from './utils/project-name.js';
import { buildSetupStatusPayload, claudeHookPresence, withinBudget } from './setup-status.js';

function exitProcessNow(code = 0): void {
  if (code === 0) {
    try {
      process.kill(process.pid, 'SIGKILL');
      return;
    } catch {
      // fall through
    }
  }
  process.exit(code);
}

// WiFi ESP32 boards (TRMNL 7.5") that announced device_info over the plugin WS.
// Keyed board:ip; entries age out after an hour so a re-IP'd board doesn't
// leave ghosts in `agentdeck devices`.
interface WifiEsp32Device {
  board: string;
  productId?: string;
  productName?: string;
  surfaceProfile?: string;
  surfaceProtocol?: number;
  updateChannel?: string;
  version?: string;
  buildHash?: string;
  buildEpoch?: number;
  ip?: string;
  protocolRevision?: number;
  uptimeSec?: number;
  resetReason?: string;
  resetReasonCode?: number;
  /** Internal-heap level and failed allocations (protocol.ts DeviceInfoMessage). */
  freeHeapKb?: number;
  minFreeHeapKb?: number;
  largestFreeBlockKb?: number;
  allocFailures?: number;
  allocFailLastBytes?: number;
  allocFailLastCaps?: number;
  internalReserveKb?: number;
  internalReserveFreeKb?: number;
  internalReserveMinKb?: number;
  heapIntTotalKb?: number;
  heapIntFreeKb?: number;
  heapIntMinKb?: number;
  heapIntLargestKb?: number;
  heapDmaFreeKb?: number;
  heapDmaMinKb?: number;
  heapDmaLargestKb?: number;
  heapPsramTotalKb?: number;
  heapPsramFreeKb?: number;
  heapPsramMinKb?: number;
  heapPsramLargestKb?: number;
  allocFailInternal?: number;
  allocFailDma?: number;
  allocFailPsram?: number;
  allocFailPlain?: number;
  otaSupported?: boolean;
  otaSlotCount?: number;
  otaSlotSize?: number;
  otaFreeSketchSpace?: number;
  otaReason?: string;
  /** T-Display-S3-Pro running layout and persisted setting. */
  layout?: 'portrait' | 'landscape';
  layoutSetting?: 'auto' | 'portrait' | 'landscape';
  /** Peripheral telemetry/diag from capability-advertising boards. */
  capabilities?: string[];
  batteryPercent?: number;
  batteryVoltageMv?: number;
  batteryCharging?: boolean;
  usbPowered?: boolean;
  batteryDiag?: number;
  touchReady?: boolean;
  touchDownSamples?: number;
  touchGestures?: number;
  alsReady?: boolean;
  repaintCount?: number;
  fullRefreshCount?: number;
  usageCodex5H?: number;
  usageCodex7D?: number;
  rssiDbm?: number;
  lastSeenMs: number;
}
const wifiEsp32Devices = new Map<string, WifiEsp32Device>();
const wifiEsp32Sockets = new Map<string, WebSocket>();
/** What each ESP32 socket reported about itself, independent of whether the
 *  single-path dedup kept it in the registry above. */
const wsSelfBoard = new Map<WebSocket, string>();
const wsSelfCaps = new Map<WebSocket, string[]>();
const surfaceNegotiations = new Map<WebSocket, SurfaceNegotiation>();

interface OtaWaiter {
  expiresAt: number;
  stage: string;
  seq?: number;
  resolve: (msg: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const otaWaiters = new Map<string, OtaWaiter>();
let otaOwnerGeneration = 0;
const otaAborts = new Map<string, () => void>();

/** Owner loss cancels the protocol, not just the socket. Old ACKs are retired. */
export function abortWifiEsp32Ota(): void {
  otaOwnerGeneration++;
  for (const abort of otaAborts.values()) { try { abort(); } catch { /* best effort */ } }
  otaAborts.clear();
  for (const waiter of otaWaiters.values()) {
    clearTimeout(waiter.timer); waiter.reject(new Error('ota_owner_stopped'));
  }
  otaWaiters.clear();
}

function listWifiEsp32Devices(): Array<WifiEsp32Device & { stale: boolean; serialActive: boolean }> {
  const now = Date.now();
  const serialBoards = getSerialReachableBoards();
  const out: Array<WifiEsp32Device & { stale: boolean; serialActive: boolean }> = [];
  for (const [key, d] of wifiEsp32Devices) {
    if (now - d.lastSeenMs > 60 * 60 * 1000) {
      wifiEsp32Devices.delete(key);
      wifiEsp32Sockets.delete(key);
      continue;
    }
    // serialActive: this WiFi board is also live on USB serial, so its WiFi path
    // is a hot standby — display events are driven over serial (single path).
    const serialActive = isWifiTransportRedundant({ board: d.board, ip: d.ip }, serialBoards);
    out.push({ ...d, stale: now - d.lastSeenMs > 90_000, serialActive });
  }
  return out;
}

/** Card-feed pull log. Daemon-lifetime only: it answers "is the wake cadence
 *  working right now", which is exactly the M6 power-ladder check that has no
 *  other observable — a battery client with an empty outbox never identifies
 *  itself and never opens a socket. */
const feedPulls = new FeedPullTracker();
const outboxIdempotency = new OutboxIdempotencyLedger();

/** Daemon-owned personal feed. It persists aggregate bandit state only — no
 *  card copy, session names, calendar titles or weather locations. */
const pocketAutonomy = new AutonomousPocketEngine({ onError: (message) => log(`[agentdeck] ${message}`) });
const pocketCardModules = [threadModule, ...createAutonomousPocketModules(pocketAutonomy)];
// THREAD is a live AgentDeck session digest. It remains available to legacy
// feed consumers, while the dedicated Pocket surface receives only portable,
// daemon-authored reading cards.
const pocketReaderModules = pocketCardModules.filter((module) => module.id !== 'thread');

/** Glance weather for the card-feed sleep dashboard. Config is read from
 *  settings.json per pull (cheap; honors edits without a restart); the
 *  provider caches the upstream fetch itself. */
const glanceWeather = new WeatherProvider(
  fetch,
  (message) => log(`[agentdeck] ${message}`),
  join(getDataDir(), 'weather-cache-v1.json'),
);

/** Glance schedule (today's ICS events) — same config/caching contract as
 *  weather: settings.json `calendar: {ics}`, 30 min cache, never throws. */
const glanceCalendar = new CalendarProvider();

// ===== Pull OTA (feed-carried) — staged firmware per board =====
//
// WS OTA can only reach a board holding a live socket, which a wake-sync-sleep
// battery client (XTeink X3/X4) never does. Staging flips the direction: the
// daemon remembers one firmware per board (`esp32-ota <board> --firmware …
// --stage`), every `GET /feed` response adverts it as `fw: {size, md5}`, and
// the device downloads `GET /esp32/fw` + flashes itself on its next pull.
// Persisted across daemon restarts; a device that already took an md5 skips it
// (its applied-marker), so a stale staging is harmless.
interface StagedFw {
  firmwarePath: string;
  md5: string;
  size: number;
  stagedAt: number;
  /** Build identity embedded by CrossPoint/Pocket Daily, when discoverable. */
  firmwareVersion?: string;
}
interface PersistedStagedFwV2 {
  version: 2;
  identities: Array<StagedFw & SurfaceOtaIdentity>;
  legacy: Record<string, StagedFw>;
}
// Legacy firmware does only six GETs per awake pass, so its previous 128 KiB
// response cap made at most 768 KiB progress before sleeping. 256 KiB was
// measured to complete in 1–2 seconds on X3 and halves those reconnects. New
// cooperative clients explicitly ask for a smaller `limit` when they need a
// tighter UI-yield budget.
const PULL_OTA_SEGMENT_BYTES = 256 * 1024;
const PULL_OTA_MIN_SEGMENT_BYTES = 32 * 1024;
const PULL_OTA_MAX_SEGMENT_BYTES = 512 * 1024;

function pullOtaSegment(firmware: Buffer, requestedFrom: number, requestedLimit?: number): { from: number; body: Buffer } {
  const from = Number.isFinite(requestedFrom) && requestedFrom > 0
    ? Math.min(Math.floor(requestedFrom), firmware.length) : 0;
  const limit = Number.isFinite(requestedLimit) && requestedLimit! > 0
    ? Math.max(PULL_OTA_MIN_SEGMENT_BYTES, Math.min(Math.floor(requestedLimit!), PULL_OTA_MAX_SEGMENT_BYTES))
    : PULL_OTA_SEGMENT_BYTES;
  return { from, body: firmware.subarray(from, Math.min(from + limit, firmware.length)) };
}

/** The route above keeps dual-homed hosts on the device-side Wi-Fi interface.
 * Once there, hand the bounded remainder to Node directly: timer-paced 1 KiB
 * writes stretched a 1.6 MB transfer past the device's 60-second read timeout.
 * TCP backpressure still governs the socket; res.end does not retain another
 * firmware copy because `body` is a view over the already-loaded image. */
function sendPullOtaBody(res: ServerResponse, body: Buffer): void {
  res.socket?.setNoDelay(true);
  res.end(body);
}

function ipv4Number(address: string): number | undefined {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return undefined;
  return (((parts[0]! << 24) >>> 0) + (parts[1]! << 16) + (parts[2]! << 8) + parts[3]!) >>> 0;
}

/** Pick the host's Wi-Fi address only when it shares the device subnet. This
 * avoids the measured Ethernet→AP return-path loss on dual-homed Macs without
 * changing global routes or affecting non-OTA traffic. */
function preferredPullOtaIp(
  remoteAddress: string,
  localAddress: string,
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): string | undefined {
  const remote = ipv4Number(normalizeClientIp(remoteAddress));
  const local = normalizeClientIp(localAddress);
  if (remote === undefined) return undefined;
  const candidates: Array<{ name: string; address: string }> = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.internal || entry.family !== 'IPv4') continue;
      const address = ipv4Number(entry.address);
      const mask = ipv4Number(entry.netmask);
      if (address === undefined || mask === undefined || (address & mask) !== (remote & mask)) continue;
      candidates.push({ name, address: entry.address });
    }
  }
  if (candidates.length < 2) return undefined;
  candidates.sort((a, b) => {
    const wireless = (name: string): number => /^(en1|wlan)|wi-?fi/i.test(name) ? 0 : 1;
    return wireless(a.name) - wireless(b.name) || a.name.localeCompare(b.name);
  });
  const preferred = candidates[0]?.address;
  return preferred && preferred !== local ? preferred : undefined;
}
const legacyStagedFwByBoard = new Map<string, StagedFw>();
const stagedFwByIdentity = new Map<string, StagedFw & SurfaceOtaIdentity>();
const stagedFwStatePath = (): string => join(getDataDir(), 'staged-fw.json');

function otaIdentityKey(identity: SurfaceOtaIdentity): string {
  return JSON.stringify([identity.productId, identity.board, identity.updateChannel]);
}

/** Read the NUL-terminated build identity already present in Pocket images.
 * This avoids inventing another manifest field and also repairs older persisted
 * stages that predate firmwareVersion. */
function embeddedFirmwareVersion(firmware: Buffer): string | undefined {
  const marker = Buffer.from('CrossPoint version: ', 'ascii');
  const start = firmware.indexOf(marker);
  if (start < 0) return undefined;
  const valueStart = start + marker.length;
  let end = valueStart;
  while (end < firmware.length && end - valueStart < 96) {
    const byte = firmware[end]!;
    if (byte === 0 || byte === 0x0a || byte === 0x0d) break;
    if (byte < 0x20 || byte > 0x7e) return undefined;
    end++;
  }
  if (end === valueStart || end - valueStart >= 96) return undefined;
  return firmware.subarray(valueStart, end).toString('ascii');
}

function loadStagedFw(): void {
  try {
    const raw = JSON.parse(readFileSync(stagedFwStatePath(), 'utf8')) as PersistedStagedFwV2 | Record<string, StagedFw>;
    if ('version' in raw && raw.version === 2 && Array.isArray(raw.identities)) {
      for (const candidate of raw.identities) {
        try {
          const identity = validateSurfaceOtaIdentity(candidate);
          if (typeof candidate.firmwarePath === 'string' && typeof candidate.md5 === 'string' && typeof candidate.size === 'number') {
            stagedFwByIdentity.set(otaIdentityKey(identity), { ...candidate, ...identity });
          }
        } catch { /* invalid/stale registration: do not widen its namespace */ }
      }
      for (const [board, s] of Object.entries(raw.legacy ?? {})) {
        if (s && typeof s.firmwarePath === 'string' && typeof s.md5 === 'string' && typeof s.size === 'number') {
          legacyStagedFwByBoard.set(board, s);
        }
      }
      return;
    }
    // Version 1 was a board-keyed object. Preserve it only in the legacy
    // namespace; product-aware requests must never inherit those images.
    for (const [board, s] of Object.entries(raw)) {
      if (s && typeof s.firmwarePath === 'string' && typeof s.md5 === 'string' && typeof s.size === 'number') {
        legacyStagedFwByBoard.set(board, s);
      }
    }
  } catch { /* no staging file — nothing staged */ }
}
loadStagedFw();

function saveStagedFw(): void {
  try {
    const state: PersistedStagedFwV2 = {
      version: 2,
      identities: [...stagedFwByIdentity.values()],
      legacy: Object.fromEntries(legacyStagedFwByBoard),
    };
    writeFileSync(stagedFwStatePath(), JSON.stringify(state, null, 2));
  } catch (err) {
    log(`[agentdeck] staged-fw persist failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Resolve a stage target (canonical board, registry key, or IP) to the board
 *  string the advert is keyed on.
 *
 *  This map is read back by `stagedFwAdvert(device_info.board)`, so anything
 *  else stored as the key is an advert that can never fire. Staging with an IP
 *  is not a misuse to reject — it is the documented way to name one unit when
 *  two share a `board` string (see esp32-ota's ambiguity error) — so normalize
 *  it here instead. Consequence worth stating: the feed pull carries only a
 *  board, so a stage aimed at one unit adverts to every unit of that board.
 *  They run the same image, so that is correct rather than merely tolerable.
 *
 *  Unlike `findWifiOtaTarget` this must NOT require an open socket: a
 *  wake-sync-sleep board holds none by design, which is the entire reason
 *  staging exists. An unrecognized target is kept verbatim — staging for a
 *  board this daemon has not met yet is legitimate. */
function resolveStagedFwBoard(target: string): string {
  for (const [key, device] of wifiEsp32Devices) {
    if (key === target || canonicalBoardId(device.board) === canonicalBoardId(target) || device.ip === target) return device.board;
  }
  // A pull-sync client ages out of the WS roster between wakes; the feed
  // tracker keeps its IP→board memory precisely for that gap.
  const puller = feedPulls.clients().find((c) => c.client === target || c.board === target);
  return puller?.board ?? target;
}

/** Stage a build for a board. Reads the file once to fingerprint it. The Feed
 *  advert path re-fingerprints a rebuild at the same path before advertising,
 *  and the download path re-reads the bytes that are actually served.
 *
 *  `pullSeen` reports whether this daemon has actually observed a feed pull
 *  from the board, because "staged" proves neither transfer nor install and a
 *  bare success reads as if it did. Only pull-sync firmware fetches a staged
 *  image; a board that holds a live WS never asks, so its stage sits forever
 *  while the CLI says it is handled. It is daemon-lifetime state, so `false`
 *  means "not seen since this daemon started" — not "cannot pull". */
function stageEsp32Fw(
  target: string,
  firmwarePath: string,
  offeredIdentity?: SurfaceOtaIdentity,
): { board: string; bytes: number; md5: string; pullSeen: boolean; productId?: string; updateChannel?: string } {
  const board = resolveStagedFwBoard(target);
  const identity = offeredIdentity ? validateSurfaceOtaIdentity(offeredIdentity) : undefined;
  if (identity && identity.board !== board) {
    throw new SurfaceProtocolError(409, 'surface_stage_target_mismatch', 'Stage target does not match OTA identity board');
  }
  const firmware = readFileSync(firmwarePath);
  const md5 = createHash('md5').update(firmware).digest('hex');
  const staged = {
    firmwarePath,
    md5,
    size: firmware.length,
    stagedAt: Date.now(),
    firmwareVersion: embeddedFirmwareVersion(firmware),
  };
  if (identity) stagedFwByIdentity.set(otaIdentityKey(identity), { ...staged, ...identity });
  else legacyStagedFwByBoard.set(board, staged);
  saveStagedFw();
  const pullSeen = feedPulls.clients().some((c) => c.board === board
    && (!identity || c.productId === identity.productId));
  const namespace = identity ? `${identity.productId}/${board}/${identity.updateChannel}` : `legacy/${board}`;
  log(`[agentdeck] staged firmware for ${namespace}: ${firmware.length} bytes md5=${md5} — ${
    pullSeen ? 'installs on its next feed pull' : 'NO feed pull seen from this board since daemon start'}`);
  return { board, bytes: firmware.length, md5, pullSeen,
    ...(identity ? { productId: identity.productId, updateChannel: identity.updateChannel } : {}) };
}

/** The staged advert for a feed response, re-validated against the file on
 *  disk so a rebuilt-in-place binary never adverts a stale md5. */
function stagedFwAdvert(
  board: string | undefined,
  identity?: SurfaceOtaIdentity,
  clientVersion?: string,
): ({ size: number; md5: string } & Partial<SurfaceOtaIdentity>) | undefined {
  if (!board) return undefined;
  const validatedIdentity = identity ? validateSurfaceOtaIdentity(identity) : undefined;
  const staged = validatedIdentity
    ? stagedFwByIdentity.get(otaIdentityKey(validatedIdentity))
    : legacyStagedFwByBoard.get(board);
  if (!staged) return undefined;
  try {
    const firmware = readFileSync(staged.firmwarePath);
    const md5 = createHash('md5').update(firmware).digest('hex');
    const firmwareVersion = embeddedFirmwareVersion(firmware);
    if (md5 !== staged.md5 || firmware.length !== staged.size || firmwareVersion !== staged.firmwareVersion) {
      if (validatedIdentity) stagedFwByIdentity.set(otaIdentityKey(validatedIdentity), {
        ...staged, ...validatedIdentity, md5, size: firmware.length, firmwareVersion,
      });
      else legacyStagedFwByBoard.set(board, { ...staged, md5, size: firmware.length, firmwareVersion });
      saveStagedFw();
      return { size: firmware.length, md5, ...(validatedIdentity ?? {}) };
    }
    if (clientVersion && firmwareVersion && clientVersion === firmwareVersion) {
      if (validatedIdentity) stagedFwByIdentity.delete(otaIdentityKey(validatedIdentity));
      else legacyStagedFwByBoard.delete(board);
      saveStagedFw();
      log(`[agentdeck] staged firmware acknowledged by ${validatedIdentity?.productId ?? 'legacy'}/${board}: v${clientVersion}`);
      return undefined;
    }
    return { size: staged.size, md5: staged.md5, ...(validatedIdentity ?? {}) };
  } catch {
    return undefined;  // file gone — advert nothing rather than a dead download
  }
}

/** Name a pulling client from the WiFi WS roster. A board that has been
 *  deep-sleeping may have aged out of that roster, which is why the tracker
 *  keeps its own IP→board memory once it has learned one. */
function boardForClientIp(ip: string): string | undefined {
  const want = normalizeClientIp(ip);
  if (!want) return undefined;
  for (const d of wifiEsp32Devices.values()) {
    if (d.ip && normalizeClientIp(d.ip) === want) return d.board;
  }
  return undefined;
}

function wifiEsp32Key(d: { board?: unknown; ip?: unknown }): string {
  const board = typeof d.board === 'string' && d.board ? d.board : 'unknown';
  const ip = typeof d.ip === 'string' && d.ip ? d.ip : 'no-ip';
  return `${board}:${ip}`;
}

/**
 * Single-path transport dedup. A physical ESP32 can be reachable over BOTH a
 * USB serial connection and a WiFi WebSocket at once (e.g. trmnl_75/ttgo/tc001
 * plugged in for flashing while still joined to the AP). Serial is the more
 * reliable, lower-latency path, so when a board is live on serial we drive it
 * over serial only and suppress the redundant WiFi copy — no board receives the
 * same event twice.
 *
 * Match is by board id, confirmed by the board's WiFi IP when both sides report
 * one. If the serial side reports no IP (radio parked / pre-DHCP) the board id
 * is the only shared key and we still prefer serial. Pure + exported for tests.
 */
export function isWifiTransportRedundant(
  wifi: { board?: string; ip?: string } | null,
  serialBoards: Array<{ board: string; ip?: string }>,
): boolean {
  if (!wifi || !wifi.board || wifi.board === 'unknown') return false;
  for (const s of serialBoards) {
    if (s.board !== wifi.board) continue;
    // Same board type on serial: dedup unless both report IPs that differ
    // (two distinct physical units of the same board model).
    if (!s.ip || !wifi.ip || s.ip === wifi.ip) return true;
  }
  return false;
}

/** Reverse-lookup a WiFi ESP32 socket to its registered {board, ip} identity. */
function wifiEsp32IdentityForSocket(ws: WebSocket): { board?: string; ip?: string } | null {
  for (const [key, registeredWs] of wifiEsp32Sockets) {
    if (registeredWs !== ws) continue;
    const d = wifiEsp32Devices.get(key);
    return d ? { board: d.board, ip: d.ip } : null;
  }
  return null;
}

/** True when this WiFi ESP32 socket's board is also live on USB serial, so its
 *  WiFi event copy should be suppressed in favour of the serial path. */
function isWifiEsp32RedundantWithSerial(ws: WebSocket): boolean {
  return isWifiTransportRedundant(wifiEsp32IdentityForSocket(ws), getSerialReachableBoards());
}

function registerWifiEsp32(d: Record<string, unknown>, ws: WebSocket): void {
  const key = wifiEsp32Key(d);
  const previous = wifiEsp32Devices.get(key);
  const uptimeSec = typeof d.uptimeSec === 'number' ? d.uptimeSec : undefined;
  const resetReason = typeof d.resetReason === 'string' ? d.resetReason : undefined;
  const resetReasonCode = typeof d.resetReasonCode === 'number' ? d.resetReasonCode : undefined;
  wifiEsp32Devices.set(key, {
    board: typeof d.board === 'string' ? d.board : 'unknown',
    productId: typeof d.productId === 'string' ? d.productId : undefined,
    productName: typeof d.productName === 'string' ? d.productName : undefined,
    surfaceProfile: typeof d.surfaceProfile === 'string' ? d.surfaceProfile : undefined,
    surfaceProtocol: typeof d.surfaceProtocol === 'number' ? d.surfaceProtocol : undefined,
    updateChannel: typeof d.updateChannel === 'string' ? d.updateChannel : undefined,
    version: typeof d.version === 'string' ? d.version : undefined,
    buildHash: typeof d.buildHash === 'string' ? d.buildHash : undefined,
    buildEpoch: typeof d.buildEpoch === 'number' ? d.buildEpoch : undefined,
    ip: typeof d.ip === 'string' ? d.ip : undefined,
    protocolRevision: typeof d.protocolRevision === 'number' ? d.protocolRevision : undefined,
    uptimeSec,
    resetReason,
    resetReasonCode,
    // The serial registry always carried these; a WiFi-only board's never
    // reached /devices.
    freeHeapKb: typeof d.freeHeapKb === 'number' ? d.freeHeapKb : undefined,
    minFreeHeapKb: typeof d.minFreeHeapKb === 'number' ? d.minFreeHeapKb : undefined,
    largestFreeBlockKb: typeof d.largestFreeBlockKb === 'number' ? d.largestFreeBlockKb : undefined,
    allocFailures: typeof d.allocFailures === 'number' ? d.allocFailures : undefined,
    allocFailLastBytes: typeof d.allocFailLastBytes === 'number' ? d.allocFailLastBytes : undefined,
    allocFailLastCaps: typeof d.allocFailLastCaps === 'number' ? d.allocFailLastCaps : undefined,
    internalReserveKb: typeof d.internalReserveKb === 'number' ? d.internalReserveKb : undefined,
    internalReserveFreeKb: typeof d.internalReserveFreeKb === 'number' ? d.internalReserveFreeKb : undefined,
    internalReserveMinKb: typeof d.internalReserveMinKb === 'number' ? d.internalReserveMinKb : undefined,
    heapIntTotalKb: typeof d.heapIntTotalKb === 'number' ? d.heapIntTotalKb : undefined,
    heapIntFreeKb: typeof d.heapIntFreeKb === 'number' ? d.heapIntFreeKb : undefined,
    heapIntMinKb: typeof d.heapIntMinKb === 'number' ? d.heapIntMinKb : undefined,
    heapIntLargestKb: typeof d.heapIntLargestKb === 'number' ? d.heapIntLargestKb : undefined,
    heapDmaFreeKb: typeof d.heapDmaFreeKb === 'number' ? d.heapDmaFreeKb : undefined,
    heapDmaMinKb: typeof d.heapDmaMinKb === 'number' ? d.heapDmaMinKb : undefined,
    heapDmaLargestKb: typeof d.heapDmaLargestKb === 'number' ? d.heapDmaLargestKb : undefined,
    heapPsramTotalKb: typeof d.heapPsramTotalKb === 'number' ? d.heapPsramTotalKb : undefined,
    heapPsramFreeKb: typeof d.heapPsramFreeKb === 'number' ? d.heapPsramFreeKb : undefined,
    heapPsramMinKb: typeof d.heapPsramMinKb === 'number' ? d.heapPsramMinKb : undefined,
    heapPsramLargestKb: typeof d.heapPsramLargestKb === 'number' ? d.heapPsramLargestKb : undefined,
    allocFailInternal: typeof d.allocFailInternal === 'number' ? d.allocFailInternal : undefined,
    allocFailDma: typeof d.allocFailDma === 'number' ? d.allocFailDma : undefined,
    allocFailPsram: typeof d.allocFailPsram === 'number' ? d.allocFailPsram : undefined,
    allocFailPlain: typeof d.allocFailPlain === 'number' ? d.allocFailPlain : undefined,
    otaSupported: typeof d.otaSupported === 'boolean' ? d.otaSupported : undefined,
    otaSlotCount: typeof d.otaSlotCount === 'number' ? d.otaSlotCount : undefined,
    otaSlotSize: typeof d.otaSlotSize === 'number' ? d.otaSlotSize : undefined,
    otaFreeSketchSpace: typeof d.otaFreeSketchSpace === 'number' ? d.otaFreeSketchSpace : undefined,
    otaReason: typeof d.otaReason === 'string' ? d.otaReason : undefined,
    layout: d.layout === 'portrait' || d.layout === 'landscape' ? d.layout : undefined,
    layoutSetting: d.layoutSetting === 'auto' || d.layoutSetting === 'portrait' || d.layoutSetting === 'landscape'
      ? d.layoutSetting : undefined,
    // Peripheral telemetry/diag — without these the /devices view silently
    // drops what capability-advertising boards report (the t_embed battery
    // fields were invisible here for a day for exactly this reason).
    capabilities: Array.isArray(d.capabilities) ? d.capabilities as string[] : undefined,
    batteryPercent: typeof d.batteryPercent === 'number' ? d.batteryPercent : undefined,
    batteryVoltageMv: typeof d.batteryVoltageMv === 'number' ? d.batteryVoltageMv : undefined,
    batteryCharging: typeof d.batteryCharging === 'boolean' ? d.batteryCharging : undefined,
    usbPowered: typeof d.usbPowered === 'boolean' ? d.usbPowered : undefined,
    batteryDiag: typeof d.batteryDiag === 'number' ? d.batteryDiag : undefined,
    touchReady: typeof d.touchReady === 'boolean' ? d.touchReady : undefined,
    touchDownSamples: typeof d.touchDownSamples === 'number' ? d.touchDownSamples : undefined,
    touchGestures: typeof d.touchGestures === 'number' ? d.touchGestures : undefined,
    alsReady: typeof d.alsReady === 'boolean' ? d.alsReady : undefined,
    usageCodex5H: typeof d.usageCodex5H === 'number' ? d.usageCodex5H : undefined,
    usageCodex7D: typeof d.usageCodex7D === 'number' ? d.usageCodex7D : undefined,
    repaintCount: typeof d.repaintCount === 'number' ? d.repaintCount : undefined,
    fullRefreshCount: typeof d.fullRefreshCount === 'number' ? d.fullRefreshCount : undefined,
    rssiDbm: sanitizeRssiDbm(d.rssiDbm),
    lastSeenMs: Date.now(),
  });
  wifiEsp32Sockets.set(key, ws);
  if (previous?.uptimeSec != null && uptimeSec != null && uptimeSec + 10 < previous.uptimeSec) {
    log(`[agentdeck] ESP32 reboot observed: ${key} uptime ${previous.uptimeSec}s -> ${uptimeSec}s reset=${resetReason ?? 'unknown'} code=${resetReasonCode ?? 'unknown'}`);
  }
  // Plain-log a board APPEARING on WS (absent or stale before) — a sleeping
  // battery board's brief interactive window is exactly when a WS OTA can
  // land, and this line is the only wake signal an operator/script can tail.
  if (!previous || Date.now() - previous.lastSeenMs > 90_000) {
    log(`[agentdeck] ESP32 WiFi registered: ${key}`);
  }
  debug('daemon', `WiFi ESP32 registered: ${key} v${String(d.version ?? '')} build=${String(d.buildHash ?? '')} uptime=${String(uptimeSec ?? '')} reset=${String(resetReason ?? '')}`);
}

function touchWifiEsp32Socket(ws: WebSocket): void {
  const now = Date.now();
  for (const [key, registeredWs] of wifiEsp32Sockets) {
    if (registeredWs !== ws) continue;
    const device = wifiEsp32Devices.get(key);
    if (device) device.lastSeenMs = now;
    return;
  }
}

function unregisterWifiEsp32Socket(ws: WebSocket): void {
  for (const [key, registeredWs] of wifiEsp32Sockets) {
    if (registeredWs !== ws) continue;
    wifiEsp32Sockets.delete(key);
    // Keep the last device_info snapshot until normal age-out. A reconnect after
    // a board reboot must compare the new uptime against the previous one; if we
    // delete here every crash looks like a fresh device.
    debug('daemon', `WiFi ESP32 disconnected: ${key}`);
  }
}

function handleEsp32OtaReply(msg: Record<string, unknown>): boolean {
  if (msg.type !== 'esp32_ota_ack' && msg.type !== 'esp32_ota_error') return false;
  const otaId = typeof msg.otaId === 'string' ? msg.otaId : '';
  const waiter = otaId ? otaWaiters.get(otaId) : undefined;
  if (!waiter) return true;
  if (Date.now() >= waiter.expiresAt) {
    clearTimeout(waiter.timer); otaWaiters.delete(otaId);
    waiter.reject(new Error(`OTA ${waiter.stage} timed out`)); return true;
  }

  if (msg.type === 'esp32_ota_error') {
    clearTimeout(waiter.timer);
    otaWaiters.delete(otaId);
    waiter.reject(new Error(typeof msg.error === 'string' ? msg.error : 'esp32_ota_error'));
    return true;
  }

  const stage = typeof msg.stage === 'string' ? msg.stage : '';
  const seq = typeof msg.seq === 'number' ? msg.seq : undefined;
  if (stage !== waiter.stage) return true;
  if (waiter.seq != null && seq !== waiter.seq) return true;

  clearTimeout(waiter.timer);
  otaWaiters.delete(otaId);
  waiter.resolve(msg);
  return true;
}

function waitForOtaAck(otaId: string, stage: string, seq: number | undefined, timeoutMs: number): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      otaWaiters.delete(otaId);
      reject(new Error(`OTA ${stage}${seq != null ? ` #${seq}` : ''} timed out`));
    }, timeoutMs);
    otaWaiters.set(otaId, { stage, seq, resolve, reject, timer, expiresAt: Date.now() + timeoutMs });
  });
}

function findWifiOtaTarget(target: string): { key: string; device: WifiEsp32Device; ws: WebSocket } {
  const matches: Array<{ key: string; device: WifiEsp32Device; ws: WebSocket }> = [];
  // A board renamed in the SSOT keeps reporting its OLD id until it takes the
  // very OTA being targeted here, so both sides are compared canonically —
  // otherwise the deployed unit is the one board the rename can never reach.
  const canonicalTarget = canonicalBoardId(target);
  for (const [key, device] of wifiEsp32Devices) {
    const ws = wifiEsp32Sockets.get(key);
    if (!ws || ws.readyState !== WebSocket.OPEN) continue;
    if (key === target || canonicalBoardId(device.board) === canonicalTarget || device.ip === target) {
      matches.push({ key, device, ws });
    }
  }
  if (matches.length === 0) throw new Error(`No online WiFi ESP32 target matches "${target}"`);
  if (matches.length > 1) throw new Error(`Target "${target}" is ambiguous: ${matches.map(m => m.key).join(', ')}`);
  return matches[0];
}

async function readJsonBody(req: import('http').IncomingMessage, maxBytes = 64 * 1024): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) throw new Error('request_body_too_large');
    chunks.push(buf);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
}

// WiFi OTA ack timeouts. The transport is a WebSocket over TCP, so a chunk/ack
// is never lost while the connection is alive — a "timeout" means the board is
// slow (a classic ESP32 like TTGO/TC001 can stall past several seconds on a
// flash-sector erase or a brief WiFi-stack starvation) or the WiFi link briefly
// blipped and TCP is retransmitting. Both recover if we wait, so the timeouts
// are generous: a healthy board still acks in milliseconds, and these only cap
// how long we ride out a stall before declaring the transfer dead. Resending on
// the SAME live socket would be wrong — it desyncs the firmware's strict
// seq/offset cursor (handleOtaChunk → "unexpected_offset"); a timeout followed
// by a board RECONNECT is the one case where resend is correct (see
// performWifiEsp32Ota — the board never processed the lost chunk, and its otaRx
// cursor persisted across the reconnect). `let` (not const) so tests can shrink
// them via __setOtaTimeoutsForTest; production never mutates them.
let OTA_BEGIN_ACK_TIMEOUT_MS = 15_000; // erasing/preparing the target OTA slot
let OTA_CHUNK_ACK_TIMEOUT_MS = 30_000; // slow classic-ESP32 flash write / WiFi stall
let OTA_END_ACK_TIMEOUT_MS = 30_000;   // whole-image MD5 verify + set-boot-partition

// How long to wait for a board to re-register a live WS after it drops its
// socket mid-OTA, and the cap on such reconnect-driven resends per transfer.
// Serial-backtrace diagnosis of the TTGO 2.5MB WiFi OTA showed the board does
// NOT reset/brownout/watchdog mid-transfer — it survives, prints "[WS]
// Disconnected", and re-registers under the SAME board:ip key with a NEW socket
// ~3-4s later (classic single-core ESP32 WiFi-flash coexistence briefly starves
// the TCP task → the connection drops, not the board). The old code captured the
// socket once and kept sending into the dead one, so the transfer stalled at the
// disconnect and failed 30s later on the chunk-ack timeout. Following the board
// to its reconnected socket lets the transfer resume where it stalled, because
// acks route by otaId (socket-independent) and the firmware keeps its otaRx
// cursor across the reconnect.
let OTA_RECONNECT_WAIT_MS = 20_000;
const OTA_MAX_RECONNECT_RESENDS = 12;

// ── Test-only seams for the WiFi-OTA reconnect-follow path ───────────────────
// The reconnect-follow bug is a socket-lifecycle race that hardware reproduces
// only probabilistically (a WiFi-flash coexistence drop). These exports let a
// deterministic unit test register/replace a board's socket mid-transfer and
// drive acks by otaId, with the ack timeouts shrunk so the drop→timeout→resend
// cycle runs in milliseconds. Not used by production code.
/** @internal */
export function __setOtaTimeoutsForTest(t: { begin?: number; chunk?: number; end?: number; reconnectWait?: number; serialWakeWait?: number }): void {
  if (t.begin != null) OTA_BEGIN_ACK_TIMEOUT_MS = t.begin;
  if (t.chunk != null) OTA_CHUNK_ACK_TIMEOUT_MS = t.chunk;
  if (t.end != null) OTA_END_ACK_TIMEOUT_MS = t.end;
  if (t.reconnectWait != null) OTA_RECONNECT_WAIT_MS = t.reconnectWait;
  if (t.serialWakeWait != null) OTA_SERIAL_WAKE_WAIT_MS = t.serialWakeWait;
}
/** @internal */
export function __resetWifiEsp32OtaState(): void {
  abortWifiEsp32Ota();
  for (const [, w] of otaWaiters) clearTimeout(w.timer);
  otaWaiters.clear();
  wifiEsp32Devices.clear();
  wifiEsp32Sockets.clear();
  OTA_BEGIN_ACK_TIMEOUT_MS = 15_000;
  OTA_CHUNK_ACK_TIMEOUT_MS = 30_000;
  OTA_END_ACK_TIMEOUT_MS = 30_000;
  OTA_RECONNECT_WAIT_MS = 20_000;
  OTA_SERIAL_WAKE_WAIT_MS = 120_000;
}
/** @internal */
export const __wifiOtaTestApi = {
  registerWifiEsp32,
  unregisterWifiEsp32Socket,
  listWifiEsp32Devices,
  handleEsp32OtaReply,
  performWifiEsp32Ota,
  resolveStagedFwBoard,
  stageEsp32Fw,
  stagedFwAdvert,
  embeddedFirmwareVersion,
  pullOtaSegment,
  preferredPullOtaIp,
  feedPulls,
  getStagedFw: (identity: SurfaceOtaIdentity): StagedFw | undefined => stagedFwByIdentity.get(otaIdentityKey(identity)),
  clearStagedFwForTest: (): void => { legacyStagedFwByBoard.clear(); stagedFwByIdentity.clear(); },
};

// A board the daemon drives over USB parks its WiFi radio, so a WiFi OTA to it
// finds no live socket. The daemon closes just that board's serial port; the
// board restores WiFi once it has heard no serial JSON for SERIAL_TIMEOUT_MS
// (30 s, esp32/src/net/serial_client.cpp), then associates, resolves the
// daemon over mDNS and opens its WebSocket. The hold outlasts the transfer —
// a port reopened mid-OTA would re-park the radio under it.
let OTA_SERIAL_WAKE_WAIT_MS = 120_000;
const OTA_SERIAL_HOLD_MS = 30 * 60_000;

function hasLiveWifiOtaTarget(target: string): boolean {
  try {
    findWifiOtaTarget(target);
    return true;
  } catch {
    return false;
  }
}

/** Returns the held serial port when the target had to be woken off USB. */
async function wakeSerialParkedOtaTarget(target: string, generation = otaOwnerGeneration): Promise<string | null> {
  if (hasLiveWifiOtaTarget(target)) return null;
  const canonicalTarget = canonicalBoardId(target);
  const port = holdESP32SerialBoard(
    (board) => canonicalBoardId(board) === canonicalTarget,
    OTA_SERIAL_HOLD_MS,
    `WiFi OTA to ${target}`,
  );
  if (!port) return null;
  log(`[ESP32 OTA] ${target} is on USB serial with its WiFi radio parked — released ${port}, waiting for it to join WiFi`);
  const deadline = Date.now() + OTA_SERIAL_WAKE_WAIT_MS;
  while (Date.now() < deadline) {
    if (generation !== otaOwnerGeneration) {
      releaseESP32SerialHold(port);
      throw new Error('ota_owner_stopped');
    }
    if (hasLiveWifiOtaTarget(target)) return port;
    await new Promise((r) => setTimeout(r, 500));
  }
  releaseESP32SerialHold(port);
  throw new Error(
    `${target} did not join WiFi within ${Math.round(OTA_SERIAL_WAKE_WAIT_MS / 1000)}s after its USB serial port was released` +
      ' (is WiFi provisioned on the board?)',
  );
}

async function performWifiEsp32Ota(core: BridgeCore, target: string, firmwarePath: string): Promise<Record<string, unknown>> {
  const generation = otaOwnerGeneration;
  const heldPort = await wakeSerialParkedOtaTarget(target, generation);
  try {
    if (generation !== otaOwnerGeneration) throw new Error('ota_owner_stopped');
    return await performLiveWifiEsp32Ota(core, target, firmwarePath, generation);
  } finally {
    if (heldPort) releaseESP32SerialHold(heldPort);
  }
}

async function performLiveWifiEsp32Ota(core: BridgeCore, target: string, firmwarePath: string, generation: number): Promise<Record<string, unknown>> {
  const checkOwner = () => { if (generation !== otaOwnerGeneration) throw new Error('ota_owner_stopped'); };
  const { key, device } = findWifiOtaTarget(target);
  if (device.otaSupported !== true) {
    throw new Error(`Target ${key} does not report OTA support${device.otaReason ? ` (${device.otaReason})` : ''}`);
  }

  const firmware = readFileSync(firmwarePath);
  if (device.otaSlotSize && firmware.length > device.otaSlotSize) {
    throw new Error(`Firmware is ${firmware.length} bytes, OTA slot is ${device.otaSlotSize} bytes`);
  }

  const otaId = randomUUID();
  const md5 = createHash('md5').update(firmware).digest('hex');

  // Always resolve the board's CURRENTLY-registered socket, never a captured
  // reference — the board re-registers a fresh socket on a mid-OTA reconnect.
  const liveSocket = (): WebSocket | undefined => {
    const s = wifiEsp32Sockets.get(key);
    return s && s.readyState === WebSocket.OPEN ? s : undefined;
  };
  // Wait up to ms for a live socket (rides out the ~3-4s reconnect gap).
  const awaitLiveSocket = async (ms: number): Promise<WebSocket | undefined> => {
    const deadline = Date.now() + ms;
    let s = liveSocket();
    while (!s && Date.now() < deadline) {
      checkOwner();
      await new Promise((r) => setTimeout(r, 200));
      s = liveSocket();
    }
    return s;
  };
  const sendVia = (sock: WebSocket, evt: BridgeEvent) => core.wsServer.sendTo(sock, evt);
  otaAborts.set(otaId, () => {
    const socket = liveSocket();
    if (socket) sendVia(socket, { type: 'esp32_ota_abort', otaId } as BridgeEvent);
  });

  let reconnectResends = 0;
  // Send one OTA frame and wait for its ack, following the board to a fresh
  // socket if it reconnects mid-flight. On an ack timeout, if a NEW live socket
  // has appeared (the board reconnected), the frame was lost to the dead socket
  // — resend the same seq on the new socket once. The firmware's otaRx cursor
  // persists across the reconnect, so a resend of the not-yet-processed seq is
  // accepted; a genuinely-gone board still fails after OTA_RECONNECT_WAIT_MS.
  const sendAndAck = async (evt: BridgeEvent, stage: string, seq: number | undefined, timeoutMs: number): Promise<void> => {
    let sock = await awaitLiveSocket(OTA_RECONNECT_WAIT_MS);
    checkOwner();
    if (!sock) throw new Error(`OTA ${stage}${seq != null ? ` #${seq}` : ''}: board ${key} offline (no live WS)`);
    sendVia(sock, evt);
    try {
      await waitForOtaAck(otaId, stage, seq, timeoutMs);
    } catch (ackErr) {
      checkOwner();
      const fresh = await awaitLiveSocket(OTA_RECONNECT_WAIT_MS);
      if (fresh && fresh !== sock && reconnectResends < OTA_MAX_RECONNECT_RESENDS) {
        checkOwner();
        reconnectResends++;
        debug('daemon', `OTA ${key}: ${stage}${seq != null ? ` #${seq}` : ''} ack lost on dropped socket — resending on reconnected WS (resend ${reconnectResends})`);
        sendVia(fresh, evt);
        await waitForOtaAck(otaId, stage, seq, timeoutMs);
        return;
      }
      throw ackErr;
    }
  };

  try {
    await sendAndAck({ type: 'esp32_ota_begin', otaId, size: firmware.length, md5 } as BridgeEvent, 'begin', undefined, OTA_BEGIN_ACK_TIMEOUT_MS);

    const chunkSize = 1024;
    let offset = 0;
    let seq = 0;
    while (offset < firmware.length) {
      const chunk = firmware.subarray(offset, Math.min(offset + chunkSize, firmware.length));
      await sendAndAck({
        type: 'esp32_ota_chunk',
        otaId,
        seq,
        offset,
        data: chunk.toString('base64'),
      } as BridgeEvent, 'chunk', seq, OTA_CHUNK_ACK_TIMEOUT_MS);
      offset += chunk.length;
      seq++;
    }
    await sendAndAck({ type: 'esp32_ota_end', otaId } as BridgeEvent, 'end', undefined, OTA_END_ACK_TIMEOUT_MS);
    checkOwner();
    wifiEsp32Sockets.delete(key);
    wifiEsp32Devices.delete(key);

    return {
      ok: true,
      target: key,
      board: device.board,
      bytes: firmware.length,
      chunks: seq,
      reconnectResends,
      md5,
    };
  } catch (err) {
    const sock = liveSocket();
    if (sock && generation === otaOwnerGeneration) { try { sendVia(sock, { type: 'esp32_ota_abort', otaId } as BridgeEvent); } catch { /* best effort */ } }
    throw err;
  } finally {
    otaAborts.delete(otaId);
  }
}

function latestTimelinePath(): string | null {
  let best: { path: string; mtime: number } | null = null;
  for (const dir of getCandidateDataDirs()) {
    try {
      const path = join(dir, 'timeline.json');
      const mtime = statSync(path).mtimeMs;
      if (!best || mtime > best.mtime) best = { path, mtime };
    } catch {
      // Missing or unreadable — skip this candidate.
    }
  }
  return best?.path ?? null;
}

// Observed-session attention history: the held PreToolUse device-approval gate
// was removed on 2026-06-27 and stays removed — PreToolUse fires even for tools
// Claude auto-approves, so gating on it produced false attention + a fabricated
// Allow/Deny that never matched Claude's real prompt. The *display-only*
// Notification overlay was restored on 2026-07-05: `notification_type:
// "permission_prompt"` fires only when a permission prompt is actually shown to
// the user, so it is a genuine awaiting signal. Observed sessions surface
// awaiting + question with NO requestId (respond-in-terminal UX); steering with
// real options still exists only on PTY-managed sessions (`agentdeck claude`).

function log(msg: string): void {
  // Timestamped like logger.ts — daemon stderr lands in a long-lived log file,
  // and un-datable restart/incident lines repeatedly blocked root-cause work.
  process.stderr.write(`${new Date().toISOString()} ${msg}\n`);
}

// ===== Usage relay (3-tier) =====

interface RelayedUsage {
  usage: ApiUsageData;
  fetchedAt: number;
}

async function fetchUsageViaHttp(siblings: { port: number }[]): Promise<RelayedUsage | null> {
  for (const sibling of siblings) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 2000);
      const res = await fetch(`http://127.0.0.1:${sibling.port}/usage`, { signal: controller.signal });
      clearTimeout(timeout);
      if (!res.ok) continue;
      const data = await res.json() as { status: string; usage: ApiUsageData | null; fetchedAt: number };
      if (!data.usage) continue;
      const age = Date.now() - data.fetchedAt;
      if (!Number.isFinite(data.fetchedAt) || data.fetchedAt <= 0 || age < 0 || age > 5 * 60 * 1000) continue;
      return { usage: data.usage, fetchedAt: data.fetchedAt };
    } catch { /* try next */ }
  }
  return null;
}

async function fetchUsageViaWs(siblings: { port: number }[]): Promise<ApiUsageData | null> {
  for (const sibling of siblings) {
    try {
      const usage = await new Promise<ApiUsageData | null>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${sibling.port}`);
        const timer = setTimeout(() => { ws.close(); reject(new Error('timeout')); }, 3000);
        ws.on('message', (raw: Buffer | string) => {
          try {
            const evt = JSON.parse(raw.toString());
            if (evt.type === 'usage_update' && evt.fiveHourPercent != null) {
              clearTimeout(timer);
              ws.close();
              resolve({
                fiveHourPercent: evt.fiveHourPercent ?? null,
                fiveHourResetsAt: evt.fiveHourResetsAt ?? null,
                sevenDayPercent: evt.sevenDayPercent ?? null,
                sevenDayResetsAt: evt.sevenDayResetsAt ?? null,
                extraUsageEnabled: evt.extraUsageEnabled ?? false,
                extraUsageMonthlyLimit: evt.extraUsageMonthlyLimit ?? null,
                extraUsageUsedCredits: evt.extraUsageUsedCredits ?? null,
                extraUsageUtilization: evt.extraUsageUtilization ?? null,
                scopedLimits: Array.isArray(evt.scopedLimits) ? evt.scopedLimits : [],
                inferredBillingType: null,
              });
            }
          } catch { /* ignore */ }
        });
        ws.on('error', () => { clearTimeout(timer); reject(new Error('ws error')); });
        ws.on('close', () => { clearTimeout(timer); reject(new Error('ws closed')); });
      });
      if (usage) return usage;
    } catch { /* try next */ }
  }
  return null;
}

/** @internal Exported for the relay-fallback regression test. */
export async function fetchUsageRelayed(selfPort: number): Promise<UsageFetchResult | null> {
  const sessions = listActiveSessions();
  const siblings = sessions.filter(s => s.port !== selfPort && s.agentType !== 'daemon');

  // A sibling's reading is a real successful one, not a failure fallback, so it
  // is `fresh` — its age contract is the 5-minute gate inside fetchUsageViaHttp.
  if (siblings.length > 0) {
    const httpResult = await fetchUsageViaHttp(siblings);
    if (httpResult) return { data: httpResult.usage, fresh: true, fetchedAt: httpResult.fetchedAt };
    const wsResult = await fetchUsageViaWs(siblings);
    // Legacy usage_update frames carry no observation stamp. Keep their age
    // unknown; they cannot displace a fresh statusline or defer OAuth polling.

    // Relay is only an optimization to avoid multiple API pollers. A PTY session
    // bridge only refreshes usage when it has *direct* inbound WS clients, but
    // dashboards/Stream Deck connect to the daemon (sole entry point) — so a
    // sibling with no direct clients never populates its /usage and the relay
    // yields null forever, freezing the daemon's usage at its startup value.
    // Fall back to the direct API; the shared usage-cache.json (120s TTL) dedupes
    // so this can't cause a 429 storm even if a sibling is also actively fetching.
    debug('daemon', 'Siblings exist but relay yielded nothing fresh — falling back to direct API (shared file cache dedupes)');
    const direct = await fetchUsageFromApi().catch(() => null);
    if (direct?.fresh) return direct;
    return wsResult ? { data: wsResult, fresh: false } : direct;
  }

  debug('daemon', 'No siblings, using direct API');
  return fetchUsageFromApi();
}

/**
 * Stamp OpenClaw origin onto a timeline entry emitted by the Gateway adapter.
 *
 * The adapter emits bare entries (no agentType/projectName); without this the
 * BridgeCore attributor falls back to the daemon's hardcoded projectName
 * ('AgentDeck') and leaves agentType null, so OpenClaw cron activity gets
 * mis-grouped under AgentDeck and never renders as OpenClaw. `?? ` fallbacks
 * preserve any value the adapter did set, and the downstream attributor's own
 * `?? ` keeps these in turn.
 */
export function enrichGatewayTimelineEntry<T extends { agentType?: string; projectName?: string; sessionId?: string }>(
  entry: T,
): T {
  return {
    ...entry,
    agentType: entry.agentType ?? 'openclaw',
    projectName: entry.projectName ?? 'OpenClaw',
    // Devices and the voice-reply router address the gateway session as
    // 'openclaw-gateway'; without this stamp its chat_response rows carry no
    // sessionId, so a board armed for a spoken reply never matches the turn
    // completion and the reply silently never plays (observed 2026-07-31).
    sessionId: entry.sessionId ?? 'openclaw-gateway',
  };
}

/**
 * Classify a `/hooks/<eventName>` POST for the observed-session pipeline.
 *
 * Claude hooks arrive as PascalCase names (already snake_cased by the
 * caller's eventMap → `mapped`); Codex lifecycle hooks (installed into
 * `~/.codex/config.toml`) arrive as `codex_*`; the AgentDeck OpenCode
 * observer plugin posts `opencode_*`. All three share one pipeline —
 * APME run/turn management, the chat_start row, and the stop-completion
 * row — keyed off the returned agent-neutral `boundary`, so a direct
 * `codex` or standalone `opencode` run gets the same prompt → response
 * turn shape on the timeline as a direct `claude` run. (The Swift daemon
 * has carried Codex parity since its observation pass —
 * DaemonServer.swift appendCodexChatStart/End; this closes the same gap
 * on the Node daemon.)
 *
 * Codex notify's `turn_complete` maps to `stop`: it closes a turn the
 * same way, and the caller's open-turn guard collapses a stop +
 * turn_complete pair into a single completion row.
 *
 * `antigravity_*` is accepted for forward-compatibility. AgentDeck observes
 * Antigravity through PassiveSessionObserver and has no hook installer for it.
 */
export function classifyObservedHookEvent(
  eventName: string,
  mapped: string,
): { boundary: string; agentType: 'claude-code' | 'codex-cli' | 'opencode' | 'antigravity' | 'kiro-cli' | 'kiro-ide' | 'hermes' } {
  if (eventName === 'codex_subagent_start' || eventName === 'codex_subagent_stop') {
    return { boundary: eventName, agentType: 'codex-cli' };
  }
  // OpenCode's Task tool runs a child session (`parentID`); the observer
  // plugin reports it as the parent's subagent, never as a session.
  if (eventName === 'opencode_subagent_start' || eventName === 'opencode_subagent_stop') {
    return { boundary: eventName, agentType: 'opencode' };
  }
  const prefixed = /^(codex|opencode|antigravity|kiro|kiro_ide|hermes)_(agent_spawn|session_start|session_end|user_prompt_submit|tool_start|tool_end|stop|turn_complete|interrupt|notification|permission_request|permission_asked|permission_replied|question_asked|question_replied|question_rejected|question_unavailable)$/
    .exec(eventName);
  if (!prefixed) return { boundary: mapped, agentType: 'claude-code' };
  return {
    // `interrupt` (Codex Ctrl+C) is a turn END with no Stop coming, so it
    // rides the stop boundary; the caller stamps `interrupted` on the payload
    // so the collector records `end_source='interrupted'`.
    boundary: prefixed[2] === 'turn_complete' || prefixed[2] === 'interrupt' ? 'stop'
      : prefixed[2] === 'agent_spawn' ? 'session_start'
      : prefixed[2],
    agentType: prefixed[1] === 'codex' ? 'codex-cli'
      : prefixed[1] === 'opencode' ? 'opencode'
      : prefixed[1] === 'antigravity' ? 'antigravity'
      : prefixed[1] === 'hermes' ? 'hermes'
      : prefixed[1] === 'kiro_ide' ? 'kiro-ide'
      : 'kiro-cli',
  };
}

// ===== Daemon options =====

export interface DaemonOptions {
  /** The preferred port — already resolved by the caller when present. */
  port?: number;
  /**
   * Where `port` came from. Carried so the fallback log can name the real
   * source: the CLI resolves the port itself (so the parent's singleton guard
   * and the forked child cannot aim at different ports), which would otherwise
   * make every port look like it was typed as `--port`.
   */
  portSource?: DaemonPortSource;
  debug?: boolean;
  wakeWord?: boolean;
  /** `--local`: every device module off, USB serial included. */
  local?: boolean;
  /** `--loopback`: bind 127.0.0.1 and emit nothing onto the LAN. */
  loopback?: boolean;
}

function buildNodeModuleHealth(startedModules: DeviceModule[]): Record<string, unknown> {
  const started = new Set(startedModules.map((m) => m.name));
  const modules: Record<string, unknown> = {};

  if (started.has('adb')) {
    // Cache, never a live spawn: this feeds /health itself, and a synchronous
    // `adb devices` here (the pre-#327 shape) put a 5 s event-loop block on
    // every health poll — under host load that is 5–15 s, exactly the latency
    // the macOS app reads as "daemon gone" before promoting a fallback on
    // 9121 and opening the same serial devices twice. The 30 s adb poll keeps
    // the cache warm.
    const { devices } = getCachedAdbDevices();
    modules.adb = {
      available: true,
      devices,
      classifiedDevices: [],
      reverseReadyCount: devices.length,
      lastError: null,
    };
  }

  if (started.has('pixoo') || pixooDeviceCount() > 0) {
    modules.pixoo = getPixooModuleHealth();
  }

  const timebox = startedModules.find((m) => m.name === 'timebox') as DeviceModule & {
    statusSnapshot?: () => Record<string, unknown>;
  };
  const configuredTimebox = loadTimeboxDevices();
  if (timebox?.statusSnapshot) {
    modules.timebox = timebox.statusSnapshot();
  } else if (configuredTimebox.length > 0) {
    // Configured but the module never started — say so explicitly. An omitted
    // `connected` reads as "no information" to retain-on-absent clients, and a
    // panel nobody is driving must not inherit a stale connected:true.
    modules.timebox = {
      configuredDeviceCount: configuredTimebox.length,
      connected: false,
      statusReason: 'sync module not started',
      displayDimmed: false,
      hasFrame: false,
      lastError: null,
      devices: configuredTimebox.map((d) => ({
        address: d.address,
        name: d.name ?? 'Timebox Mini',
        brightness: d.brightness ?? 100,
      })),
    };
  }

  const idotmatrix = startedModules.find((m) => m.name === 'idotmatrix') as DeviceModule & {
    statusSnapshot?: () => Record<string, unknown>;
  };
  const configuredIDotMatrix = loadIDotMatrixDevices();
  if (idotmatrix?.statusSnapshot) {
    modules.idotmatrix = idotmatrix.statusSnapshot();
  } else if (configuredIDotMatrix.length > 0) {
    // Configured but the module never started — see the Timebox note above.
    modules.idotmatrix = {
      configuredDeviceCount: configuredIDotMatrix.length,
      connected: false,
      statusReason: 'sync module not started',
      displayDimmed: false,
      hasFrame: false,
      lastError: null,
      devices: configuredIDotMatrix.map((d) => ({
        address: d.address,
        name: d.name ?? 'iDotMatrix',
        brightness: d.brightness ?? 100,
      })),
    };
  }

  if (started.has('serial')) {
    const connectionStatus = getSerialConnectionStatus();
    const connections = connectionStatus.map((status) => ({
      port: status.port,
      connected: status.connected,
      transportOpen: status.transportOpen,
      deviceInfoFresh: status.deviceInfoFresh,
      deviceInfo: status.board ? {
        board: status.board,
        version: status.version,
        buildHash: status.buildHash,
        buildEpoch: status.buildEpoch,
        wifiConfigured: status.wifiConfigured,
        wifiConnected: status.wifiConnected,
        wifiRadioParked: status.wifiRadioParked,
        uptimeSec: status.uptimeSec,
        otaSupported: status.otaSupported,
        otaSlotCount: status.otaSlotCount,
        otaSlotSize: status.otaSlotSize,
        otaFreeSketchSpace: status.otaFreeSketchSpace,
        otaReason: status.otaReason,
        timelineCount: status.timelineCount,
        sessionCount: status.sessionCount,
        usageFiveH: status.usageFiveH,
        usageCodex5H: status.usageCodex5H,
        usageCodex7D: status.usageCodex7D,
        processingCount: status.processingCount,
        repaintCount: status.repaintCount,
        fullRefreshCount: status.fullRefreshCount,
        rssiDbm: status.rssiDbm,
        deviceInfoFresh: status.deviceInfoFresh,
      } : null,
      lastReadAt: status.lastReadAt,
      lastWriteAt: status.lastWriteAt,
      lastReadSecondsAgo: status.lastReadSecondsAgo,
      lastWriteSecondsAgo: status.lastWriteSecondsAgo,
      stale: status.stale,
    }));
    modules.serial = {
      connectedPorts: connections.filter((c) => c.connected).map((c) => c.port),
      connections,
      lastError: getSerialLastError(),
      connectionCount: connections.filter((c) => c.connected).length,
    };
  }

  return modules;
}

// ===== startDaemon =====

/**
 * The build this daemon process started with — the answer `/health` gives for
 * as long as it runs. Captured once in `startDaemon`, never refreshed: a
 * daemon that recomputed it would start reporting the newest build on disk the
 * moment someone rebuilt, which is precisely the state a caller asks about.
 */
let startupBuildId: string | null = null;

/** Runtime settings boundary used by the actual device command path. Wire
 * types are not validators: omitted values must never turn into JSON null. */
export async function handleSessionSettingsRequest(
  command: unknown,
  adapter: Pick<OpenClawAdapter, 'isAlive' | 'querySessionSettings' | 'setSessionSetting'> | null,
  reply: (event: SessionSettingsEvent) => void,
): Promise<void> {
  if (!command || typeof command !== 'object' || Array.isArray(command)) return;
  const cmd = command as Record<string, unknown>;
  if (!isSessionSettingsRequestId(cmd.requestId) || !isSessionSettingsTargetKey(cmd.sessionId)) return;
  const requestId = cmd.requestId, sessionId = cmd.sessionId;
  const targetSessionKey = isSessionSettingsTargetKey(cmd.targetSessionKey) ? cmd.targetSessionKey : undefined;
  const respond = (settings: SessionSettingsEvent['settings'], error?: string, target = targetSessionKey): void => reply({
    type: 'session_settings', sessionId, requestId, settings,
    ...(target ? { targetSessionKey: target } : {}), ...(error ? { error } : {}),
  });
  const isSet = cmd.type === 'set_session_setting';
  if (!isSet && cmd.type !== 'query_session_settings') { respond([], 'Invalid settings command'); return; }
  if (isSet) {
    if (!targetSessionKey) { respond([], 'Invalid settings target'); return; }
    if (!isSessionSettingKey(cmd.key)) { respond([], 'Unknown session setting'); return; }
    if (!Object.hasOwn(cmd, 'value') || !isSessionSettingValue(cmd.value)) { respond([], 'Invalid session setting value'); return; }
  }
  if (sessionId !== 'openclaw-gateway' || !adapter?.isAlive()) {
    respond([], isSet ? 'Session settings are unavailable for this session' : undefined);
    return;
  }
  try {
    if (isSet) await adapter.setSessionSetting(targetSessionKey!, cmd.key as 'model' | 'effort', cmd.value as string | null);
    const read = await adapter.querySessionSettings(isSet ? targetSessionKey : undefined);
    respond(read.settings, undefined, read.targetSessionKey);
  } catch (err) {
    respond([], err instanceof Error ? err.message : 'Session settings request failed');
  }
}

/** Request-scoped WS delivery used by the daemon, excluding board/serial paths. */
export async function handleSessionSettingsSocketRequest(
  command: unknown,
  sender: WebSocket | undefined,
  adapter: Pick<OpenClawAdapter, 'isAlive' | 'querySessionSettings' | 'setSessionSetting'> | null,
  server: Pick<BridgeCore['wsServer'], 'isEsp32Client' | 'sendTo'>,
): Promise<void> {
  if (!sender || server.isEsp32Client(sender)) return;
  await handleSessionSettingsRequest(command, adapter, event => server.sendTo(sender, event));
}

export async function startDaemon(opts: DaemonOptions): Promise<void> {
  const HOST_SPEAKER_KEY = 'host-speaker';
  const liveDesk = new BoardDesk(getDataDir());
  // A fixed mode for this daemon lifetime. Changing the setting while an
  // utterance is in flight must never switch from read-only to agent dispatch.
  const liveVoice = loadDaemonSettings().voice as {
    liveReviewUrl?: string; liveWake?: 'desk' | 'shadow'; liveWakeTranscription?: VoiceTranscriptionSettings;
  } | undefined;
  const livePresence = boardMode(liveVoice) === 'daily' ? new Presence(getDataDir()) : undefined;
  const liveLoop = livePresence || boardMode(liveVoice, HOST_SPEAKER_KEY) === 'daily'
    ? new LiveLoop(getDataDir()) : undefined;
  const livePanel = livePresence && new Panel(getESP32DeviceInfo, sendSerialJson);
  const observedBoards = () => [...getSerialReachableBoards(), ...listWifiEsp32Devices().filter(d => !d.stale)].map(d => d.board);
  let observation: Observation = {};
  let weatherKey = '';
  let nextWeather = 0;
  const deviceDisplayState = () => {
    const now = new Date();
    return { ...buildDisplayStateEvent(core.displayMonitor.isDisplayOn(), now),
      aquariumSky: displaySky(now, observation) };
  };
  function updateSky(): void {
    const config = parseWeatherSettings(loadDaemonSettings());
    const key = JSON.stringify([config?.lat, config?.lon, config?.timeZone, config?.provider]);
    if (key !== weatherKey || Date.now() >= nextWeather) {
      if (key !== weatherKey) observation = aquariumConditions(config);
      weatherKey = key;
      nextWeather = Date.now() + NATIVE_AQUARIUM_LAYOUT.atmosphere.refreshMs;
      if (config && config.provider !== 'open-meteo') {
        void glanceWeather.get(config).then(snapshot => {
          if (key === weatherKey) observation = aquariumConditions(config, snapshot);
        });
      }
    }
    setMatrixSky(displaySky(new Date(), observation));
  }

  let dotHost: Awaited<ReturnType<typeof startConfiguredDotHost>>;
  const profile = getDataDir();
  prepareDaemonData(profile);
  void repairLegacyHistory(profile).then(failures => {
    if (failures) log('[agentdeck] Could not secure ' + failures + ' legacy history entries. Check profile ownership and links.');
  }).catch(() => log('[agentdeck] Could not finish checking legacy history permissions.'));
  startupBuildId = distBuildId();
  const packageVersion = getAgentDeckVersion();
  if (opts.debug) {
    enableDebugLog();
    log('[agentdeck] Debug logging enabled');
  }

  // CLI --wake-word flag OR settings.json wakeWord: true
  const settings = loadDaemonSettings();
  const wakeWordEnabled = opts.wakeWord || settings.wakeWord === true;

  // Network posture (bind address + which device modules may run). Resolved once
  // here so the bind, the module set, and the startup log cannot disagree about
  // what this daemon is allowed to do.
  const posture = resolveDaemonPosture({ local: opts.local, loopback: opts.loopback });

  // Evict an app-owned Swift in-process daemon so this CLI daemon can take over.
  //
  // `/stand-down` first, `/shutdown` only as the fallback for app builds that
  // predate the endpoint — and the difference is not politeness. `/stand-down`
  // TELLS the app which port to become a client of (its canonical one, the one
  // we are about to bind); `/shutdown` leaves the app resolving that port from
  // a registry that is empty at exactly this moment — our daemon.json row is
  // being torn down and the incoming daemon has not bound yet. That resolution
  // failing is what left the macOS app daemonless and clientless for 23 hours
  // (#305, measured 2026-09-09; same signature 09-07 and 09-10). The app side
  // is fixed too, but this path was ALSO asking the wrong question of it.
  //
  // One helper rather than the four copies this rule used to have here: the
  // CLI's own takeover (`negotiateIncumbentDaemon`) has preferred stand-down
  // since it was written, and these four sites — the ones that actually run
  // inside `daemon start --foreground` — never learned it.
  const evictSwiftDaemon = async (port: number, where: string): Promise<void> => {
    log(`[agentdeck] Swift daemon detected ${where}. Requesting stand-down to take over...`);
    if (!(await requestDaemonStandDown(port))) {
      log(`[agentdeck] Stand-down was not acknowledged — falling back to /shutdown.`);
      await requestDaemonShutdown(port);
    }
    await waitForDaemonExit(port);
  };

  // ===== Singleton guard + port allocation =====
  // 1. Check daemon.json and sessions.json for existing daemon
  const existingInfo = readDaemonInfo();
  if (existingInfo) {
    const probePort = existingInfo.httpPort ?? existingInfo.port;
    const health = await probeDaemonHealth(probePort);
    if (health?.mode === 'daemon') {
      if (health.isSwift) {
        await evictSwiftDaemon(probePort, `on port ${probePort}`);
        // …and until the socket is actually released. NWListener.cancel()
        // returns before the port is free, so "stopped answering" alone would
        // let the bind below land on a fallback port.
        await waitForPortBindable(probePort);
        removeDaemonInfo();
      } else {
        log(`[agentdeck] Daemon already running on port ${existingInfo.port} (PID ${existingInfo.pid}).`);
        process.exit(0);
      }
    } else {
      log(`[agentdeck] Ignoring stale daemon entry on port ${existingInfo.port} (PID ${existingInfo.pid}; /health did not respond).`);
      removeDaemonInfo();
    }
  }
  const existingSession = findExistingDaemon();
  if (existingSession) {
    const health = await probeDaemonHealth(existingSession.port);
    if (health?.mode === 'daemon') {
      if (health.isSwift) {
        await evictSwiftDaemon(existingSession.port, `on port ${existingSession.port}`);
        removeDaemonSession(existingSession);
      } else {
        log(`[agentdeck] Daemon already running on port ${existingSession.port} (PID ${existingSession.pid}).`);
        process.exit(0);
      }
    } else {
      log(`[agentdeck] Ignoring stale daemon session on port ${existingSession.port} (PID ${existingSession.pid}; /health did not respond).`);
      removeDaemonSession(existingSession);
    }
  }

  // 2. Determine the preferred port — the one this daemon intends to serve.
  // `opts.port` is already resolved by the CLI (flag › AGENTDECK_DAEMON_PORT ›
  // settings.json `daemonPort` › 9120); resolving again here covers the
  // library entry point, and both paths read the same sources.
  const preferred = opts.port !== undefined
    ? { port: opts.port, source: opts.portSource ?? 'flag' }
    : resolveDaemonPort();
  const requestedPort = preferred.port;
  let port = requestedPort;

  // Probe the preferred port before binding it. This used to run only for the
  // built-in 9120, which made every other preferred port skip the Swift-daemon
  // eviction and the occupied-port check — a persisted `daemonPort: 9200` would
  // have been a second-class port on the same machine. The port a daemon
  // intends to serve gets the same treatment wherever the intent came from.
  const preferredOccupant = await probeDaemonHealth(requestedPort);
  if (preferredOccupant) {
    if (preferredOccupant.mode === 'daemon' && isForeignDaemon(preferredOccupant)) {
      // Another OS user's daemon. Neither evict it nor concede to it — this
      // user still gets a daemon, on a port of their own.
      log(`[agentdeck] Port ${requestedPort} is held by another user's daemon — leaving it alone and taking a free port.`);
      port = await findAvailablePort();
    } else if (preferredOccupant.mode === 'daemon') {
      if (preferredOccupant.isSwift) {
        await evictSwiftDaemon(requestedPort, `on port ${requestedPort} via /health`);
        await waitForPortBindable(requestedPort);
      } else {
        // Daemon alive but not in our registry — race condition or stale state
        log(`[agentdeck] Daemon already running on port ${requestedPort} (detected via /health).`);
        process.exit(0);
      }
    } else {
      // Port occupied by non-daemon (e.g. session bridge) — find alternative
      log(`[agentdeck] Port ${requestedPort} occupied (${preferredOccupant.mode ?? 'unknown'}), finding alternative...`);
      port = await findAvailablePort();
    }
  }

  // 3. Cross-implementation sweep of the daemon port window. File discovery
  // has two blind spots that the checks above never cover: the App Store
  // Swift daemon writes daemon.json into its private sandbox container (this
  // process cannot read it), and transient 9120 contention can leave a daemon
  // sitting on a fallback port (9121+). Missing it here means two live
  // daemons: double mDNS advertising, duplicate Gateway/timeline relay, and
  // adb-reverse flapping. Swift occupants are evicted (same policy as above);
  // a live Node daemon wins and we exit.
  const strayDaemons = await scanDaemonPortWindow(new Set([requestedPort]));
  for (const stray of strayDaemons) {
    if (isForeignDaemon(stray.health)) {
      // Not a stray — someone else's daemon, doing its job for its own user.
      // This sweep runs on every start, so without this check one user
      // starting a CLI daemon shuts down every colleague's macOS app on the
      // box (docs/ENTERPRISE-ROADMAP.md §1.3).
      log(`[agentdeck] Port ${stray.port} is held by another user's daemon — not touching it.`);
      continue;
    }
    if (stray.health.isSwift) {
      await evictSwiftDaemon(stray.port, `on fallback port ${stray.port}`);
    } else if (shouldConcedePortToOccupant(stray.health, process.pid)) {
      log(`[agentdeck] Daemon already running on port ${stray.port} (detected via port scan).`);
      process.exit(0);
    }
  }

  log(`[agentdeck] Starting daemon on port ${port}...`);
  const sessionOrder = new SessionOrderStore().load();
  const configurationStore = new DaemonConfigurationStore(getDataDir(), sessionOrder);
  let recovery = configuredRecovery(getDataDir());
  let checkpointStore = new DaemonCheckpointStore(getDataDir(), pocketAutonomy, outboxIdempotency, configurationStore, recovery);
  let ownerStopping = false;
  const checkpointPeers = new Map<WebSocket, number>();
  const configurationPeers = new Set<WebSocket>();
  const assertConfigurationWritable = () => {
    if (ownerStopping || [...checkpointPeers.keys()].some(p => p.readyState === WebSocket.OPEN && !configurationPeers.has(p))) {
      throw new Error('configuration_replica_unavailable');
    }
    configurationStore.snapshot();
  };
  let reloadPixooConfiguration = async (): Promise<void> => {};

  const checkpointWaiters = new Set<() => void>();
  let publishCheckpoint = async (sealed = false): Promise<void> => { checkpointStore.capture(sealed); };

  // ===== APME (lazy — may be null if better-sqlite3 isn't installed) =====
  let apme: ApmeModule | null = null;
  // Fallback task-row emitter, created only when initApme() returns null —
  // keeps task_start/task_end rows on the timeline without the collector.
  let fallbackTasks: FallbackTaskTimeline | null = null;
  // Sessions that posted any hook since this daemon started — the delayed
  // orphan-chat reaper must never force-close a turn belonging to a session
  // that is provably alive (agentic turns regularly outlive any fixed age
  // threshold). Declared before the HTTP handlers that populate it.
  const hookSessionsSeen = new Set<string>();
  /**
   * When each session last posted a hook.
   *
   * `hookSessionsSeen` answers "has this session EVER been heard from", which
   * is the wrong question for the turn watchdog: the very prompt hook that
   * opens a chat_start also adds the session to that set, so the row it
   * created was permanently immune to the reaper meant to close it. A
   * timestamp lets the watchdog ask the answerable question instead — has
   * anything arrived SINCE this turn opened.
   */
  const hookSessionLastSeenAt = new Map<string, number>();

  /**
   * Missed-Stop recovery for observed Claude sessions (plain `claude` in the
   * user's own terminal — no PTY, hooks only).
   *
   * The Stop hook is the sole authority that closes a Claude turn, and its
   * curl is fire-and-forget with a tight budget, so it drops. `agentdeck
   * claude` has recovered from that since 1.0.20; observed sessions had
   * nothing, which is the majority of real usage. Recovery re-enters this
   * daemon's own `/hooks/Stop` over loopback rather than reimplementing that
   * branch — see the class doc for why the same path matters.
   *
   * Declared before the HTTP server (hooks arrive the moment the port binds)
   * and, like every other route, trusted purely because it is loopback: the
   * auth gate treats same-machine as fully authorized, so no token is
   * involved and none is minted.
   */
  const observedStopWatchdogs = new ObservedTurnWatchdogs({
    onMissedStop: ({ sessionId, transcriptPath, reason, cwd, projectName }) => {
      const url = `http://127.0.0.1:${port}/hooks/Stop`;
      const controller = new AbortController();
      // Bounded like every other peer await, loopback or not: a daemon
      // mid-shutdown accepts the socket and never answers, and an unbounded
      // wait there would pin the recovery forever.
      const timer = setTimeout(() => controller.abort(), 2_000);
      void fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          session_id: sessionId,
          transcript_path: transcriptPath,
          // Tags the APME turn `end_source='synthetic_stop'`, which is the
          // standing measurement of how often the real hook drops — unless
          // the user cancelled, in which case no Stop was ever due and the
          // turn must not be charged to that rate.
          synthetic_stop: true,
          ...(reason === 'interrupted' ? { interrupted: true } : {}),
          // Same for a client abort (usage limit, auth, API error): Claude
          // Code fires no Stop for it, so nothing was lost to recover.
          ...(reason === 'aborted' ? { aborted: true } : {}),
          ...(cwd ? { cwd } : {}),
          ...(projectName ? { project_name: projectName } : {}),
        }),
      }).catch(() => { /* daemon shutting down or port moved — next turn retries */ })
        .finally(() => clearTimeout(timer));
    },
  });

  // Codex OTel span state. Declared before the HTTP server because the
  // `/otel/v1/traces` handler closes over it — Codex's exporter can POST before
  // the rest of daemon startup finishes.
  const codexOtel = new CodexOtelTracker();
  const desktopApprovals = new CodexDesktopApprovals(() => core.maybeBroadcastSessionsList());
  // Codex sessions known only from `codex_*` hooks — the backstop for when the
  // process scan can't see one (lsof timeout, no rollout held open).
  const hookCodexSessions = new HookCodexSessions();
  const hermesSessions = new HermesSessions();
  // Headless `codex exec` runs folded under the session that launched them —
  // see bridge/src/codex-exec-children.ts. Hooks consult it before any parent
  // pipeline; the observer feeds it from process ancestry on every scan.
  const codexExecChildren = new CodexExecChildren({
    locateRollout: codexRolloutSummaryForSession,
    lastMessage: lastAgentMessageFromCodexRollout,
  });
  // Codex sessions this daemon opened (or re-adopted) an APME run for. Codex
  // has no SessionEnd hook, so a codex run's only close used to be the
  // abandoned-run reaper — which skips every run the collector still holds.
  // 6 runs from 9/29–9/30 sat open 26 h after their sessions exited
  // (2026-10-01). A run whose session has left every roster for
  // CODEX_RUN_VANISH_GRACE_MS is closed by `sweepVanishedCodexRuns`.
  const observationStartedAt = Date.now();
  const codexApmeSessions = new Set<string>();
  const codexRosterAbsentSince = new Map<string, number>();
  const hookClaudeSessions = new HookClaudeSessions();
  const claudeAttentionLifecycle = new ClaudeAttentionLifecycle();
  // Who last moved the hub's global state machine — see hub-state-identity.ts.
  const hubDriver = new HubStateDriverTracker();
  // Codex Desktop ambient-suggestions threads — see codex-ambient-hooks.ts.
  const codexAmbientSessions = new CodexAmbientSessions();
  const codexHookReplay = new CodexHookReplayGuard();
  // Open Codex device-approval holds — shared/src/codex-approval-hold.ts.
  const codexApprovalHolds = new CodexApprovalHolds();
  const codexApprovalProbes = new CodexApprovalProbes();
  const hookOpenCodeSessions = new HookOpenCodeSessions();
  // Declared before the HTTP server: the PreToolUse route reads it to decide
  // whether this daemon can type into a session's terminal, and hooks start
  // arriving the moment the port binds — several hundred milliseconds before
  // the rest of startup finishes. A later `const` would leave that window
  // throwing on the temporal dead zone.
  isolateDaemonProbes();
  const passiveSessionObserver = new PassiveSessionObserver();
  const localOrigins = new LocalSessionOrigins();
  const claudeInbox = new ClaudeInbox();
  let observedDeliveryStopped = false;
  const voiceDeliveryGenerations = new Map<string, string>();
  async function deliverObservedPrompt(sessionId: string, obs: {tty?: string; appName?: string; pid?: number} | undefined, text: string, update?: (value: InboxResult) => void): Promise<InjectResult | InboxResult> {
    if (observedDeliveryStopped) return {ok:false,reason:'daemon stopped'};
    const voice = loadDaemonSettings().voice as {claudeDelivery?: unknown} | undefined;
    if (sessionId.startsWith('observed:claude:') && voice?.claudeDelivery !== 'terminal') {
      const inbox = await claudeInbox.deliver(sessionId.slice('observed:claude:'.length), obs?.pid, text, update);
      if (observedDeliveryStopped) return {ok:false,reason:'daemon stopped'};
      if (inbox.written) return inbox; // Ambiguous, held or refused is never a retry license.
    }
    return injectObservedText({tty:obs?.tty,appName:obs?.appName,pid:obs?.pid},text);
  }
  // Daemon-persisted sort pins for observed sessions (#273 session-ordering
  // gate — the daemon-first replacement for launch-time `--weight`). Declared
  // before the HTTP server for the same TDZ reason as the observer: the
  // /sessions/order route and the sessions enricher both close over it.
  /** Observed-session ids from the last enricher pass — the id set the deck
   *  actually rendered, kept so the /sessions/order route can resolve a
   *  user-supplied prefix/uuid against exactly what sessions_list shows. */
  let lastObservedRosterIds: string[] = [];
  /** Produces live timeline rows for observed Kiro sessions — see the class
   *  doc for why Kiro needs a producer when hook agents do not. */
  const kiroTimelineFeed = new KiroTimelineFeed();
  /** Kiro has no CLI hooks, so transcript rows also feed APME. These maps are
   *  bounded by the observer's current live set and discarded on disappearance. */
  const kiroApmeSessions = new Set<string>();
  const kiroApmeResponseBySession = new Map<string, string>();

  /** Observed Claude sessions whose AskUserQuestion PreToolUse is held open for
   *  a device answer, keyed by the bare Claude session UUID. Its presence is
   *  what makes the session's options pressable (`liveAnswerable`) and what
   *  routes a `select_option` press to the gate instead of terminal injection. */
  const decisionHistory = new WeakMap<WebSocket, PromptDecisions>();
  const pendingAskGateBySession = new Map<string, { promptInstanceId: string; requestId: string; toolUseId?: string }>();
  /** Per session UUID: the timestamp until which `select_option` presses are
   *  swallowed because a terminal injection is typing (or has just finished).
   *  A second press landing mid-injection would aim its arrow keys at a picker
   *  that is about to advance to the next question, selecting the wrong option
   *  there — so the guard spans the keystrokes plus a short settle window. */
  const injectionGuardUntil = new Map<string, number>();
  /** Per session UUID: when the next ask-gate press will be accepted. An
   *  answer is irreversible (it resolves the agent's hook), and a grouped
   *  prompt advances on each one, so two frames from a bouncing key would
   *  answer two different questions with the same index. */
  const askPressGuardUntil = new Map<string, number>();
  const ASK_PRESS_DEBOUNCE_MS = 400;
  /** Upper bound for one injection attempt (host ladder + paced keystrokes). */
  const INJECTION_GUARD_MAX_MS = 60_000;
  /** Settle window after the keys land, covering the TUI's own redraw. */
  const INJECTION_SETTLE_MS = 1_200;

  // Declare early — HTTP /health handler references this in its closure.
  // Must be declared before the HTTP server so it's initialized (not in TDZ)
  // when the first /health request arrives.
  let gatewayAdapter: OpenClawAdapter | null = null;
  let gatewayConnecting = false;
  // Backoff for adapters that die before their handshake completes (Gateway
  // still booting, auth refused). The probe retries on every tick while the
  // port is open, so without this a refusing Gateway is dialled every 5 s.
  let gatewayFailedAttempts = 0;
  let gatewayRetryAtMs = 0;
  let moduleHealthProvider: () => Record<string, unknown> = () => ({});

  // Gateway-local activity state for the virtual `openclaw-gateway` session row.
  // Driven ONLY by the OpenClaw adapter's own parser events — NOT the global
  // `core.stateMachine`, which every observed Claude session hook also feeds
  // (daemon-server.ts:1181-1188). Borrowing `snap.state` there painted OpenClaw
  // as "processing" whenever any unrelated Claude/opencode turn was in flight,
  // even though the Gateway itself was idle. Mirror of Swift DaemonServer's
  // `gatewaySessionState` / `gatewayModelName` dedicated fields.
  let gatewaySessionState = 'idle';
  let gatewayModelName: string | undefined;

  // Restart-storm detector for the Gateway link. Each disconnect is a flap;
  // three inside ten minutes is an instability, and the reason is read off
  // OpenClaw's own log tail because nothing on this side can know it. The
  // finding rides `/status` + `/health` (`gateway.instability`) and one
  // `error` timeline row per escalation, so a link that keeps "recovering"
  // cannot pass for healthy on any surface. Cleared once the window drains.
  const gatewayFlaps = new GatewayFlapTracker();
  let gatewayInstability: GatewayInstability | null = null;
  let gatewayInstabilityAssessing = false;

  async function assessGatewayInstability(nowMs: number): Promise<void> {
    if (gatewayInstabilityAssessing) return;
    const a = gatewayFlaps.assess(nowMs);
    if (!a.unstable) return;
    // Escalate only when the count grows; a stable count is old news.
    if (gatewayInstability && gatewayInstability.flapsInWindow >= a.flapsInWindow) return;
    gatewayInstabilityAssessing = true;
    try {
      const diagnosis = diagnoseGatewayLog(await readGatewayLogTail());
      gatewayInstability = {
        flapsInWindow: a.flapsInWindow,
        windowMs: GATEWAY_FLAP_WINDOW_MS,
        since: a.since ?? nowMs,
        lastFlapAt: nowMs,
        diagnosis,
      };
      const line = formatGatewayInstability(gatewayInstability);
      log(`[agentdeck] ${line}${diagnosis ? ` — ${diagnosis.hint}` : ''}`);
      core.bridgeTimeline.addEntry({
        ts: nowMs, type: 'error',
        raw: line.slice(0, 197),
        detail: diagnosis ? `${diagnosis.hint}\n\n${diagnosis.line}` : undefined,
        sessionId: OPENCLAW_SESSION_ID,
        agentType: 'openclaw',
      } as TimelineEntry);
      core.stateMachine.emit('state_changed', core.stateMachine.getSnapshot());
    } finally {
      gatewayInstabilityAssessing = false;
    }
  }

  function settleGatewayInstability(nowMs: number): void {
    if (gatewayInstability && !gatewayFlaps.assess(nowMs).unstable) {
      log('[agentdeck] OpenClaw Gateway stable again — instability cleared');
      gatewayInstability = null;
    }
  }

  /**
   * Snapshot for an `openclaw` state event: the global machine with the
   * Gateway-local model pinned back on.
   *
   * The Gateway's `model_info` no longer writes `core.stateMachine` (see the
   * parser branch): that machine is fed by every observed Claude/Codex/OpenCode
   * hook, and the hub stamps its broadcasts with the user's focused session —
   * so a model written there by a *different* agent is read as the focused
   * session's own. That is how `GLM-5.2 (1M)` appeared as the model of a Claude
   * session on both decks. Keeping the model out of the shared slot means the
   * Gateway's own events have to carry it explicitly, which is what this does.
   */
  // Wi-Fi WebSocket e-ink panels (XTeink X3/X4 CrossPoint fork) self-register
  // their device roster via `client_register{clientType:"eink-device"}` — the
  // same volunteer model as the Stream Deck plugin. This handler lived ONLY in
  // the Swift daemon, so when the dashboard talked to the Node daemon (the
  // common case) these devices never surfaced on the Downstream E-ink rail.
  // Keyed by socket; a registration drops the moment its socket closes
  // (filtered lazily in `collectEinkDevices` on readyState), so no separate
  // TTL sweep is needed.
  const einkRegistrations = new Map<WebSocket, { devices: unknown[]; updatedAt: number }>();
  const collectEinkDevices = (): unknown[] => {
    const out: unknown[] = [];
    for (const [ws, reg] of einkRegistrations) {
      if (ws.readyState !== WebSocket.OPEN) { einkRegistrations.delete(ws); continue; }
      for (const d of reg.devices) out.push(d);
    }
    return out;
  };
  // Android dashboard apps (tablet / e-ink launcher) over Wi-Fi WS —
  // `client_register{clientType:"android-dashboard"}`, same volunteer model.
  const androidDashboardRegistrations = new Map<WebSocket, { devices: unknown[]; updatedAt: number }>();
  const collectAndroidDashboards = (): unknown[] => {
    const out: unknown[] = [];
    for (const [ws, reg] of androidDashboardRegistrations) {
      if (ws.readyState !== WebSocket.OPEN) { androidDashboardRegistrations.delete(ws); continue; }
      for (const d of reg.devices) out.push(d);
    }
    return out;
  };
  // Elgato Stream Deck plugin — `client_register{clientType:"streamdeck-plugin"}`
  // with the physical device roster. The Swift daemon has handled this since the
  // Stream Deck topology row shipped; the Node daemon silently dropped it, so on
  // the external-CLI tier the dashboard never showed a Stream Deck row at all.
  const assistantRegistry = new AssistantRegistry<WebSocket>();
  const taskRegistry = new ExternalTaskRegistry<WebSocket>();
  // Until registration a local WebSocket could still be a public Surface,
  // a relay or the native reporter itself. Never send it private work.
  const taskReaders = new WeakSet<WebSocket>();
  // A reconnect supersedes the relay's row in RelayHub before the old
  // socket necessarily closes. Keep its restriction for that socket's life.
  const taskRestrictions = new WeakMap<WebSocket, 'display' | 'relay'>();
  const removeIntegrations = (client: WebSocket) => {
    const removed = assistantRegistry.remove(client);
    if (taskRegistry.remove(client) || removed) announceAssistants();
  };
  const announceAssistants = () => {
    core.broadcastSessionsList().catch(err => debug('daemon', 'Assistant snapshot failed: ' + err));
  };
  const streamDeckRegistrations = new Map<WebSocket, { devices: unknown[]; updatedAt: number }>();
  const collectStreamDeckDevices = (): unknown[] => {
    const out: unknown[] = [];
    for (const [ws, reg] of streamDeckRegistrations) {
      if (ws.readyState !== WebSocket.OPEN) { streamDeckRegistrations.delete(ws); continue; }
      for (const d of reg.devices) out.push(d);
    }
    return out;
  };

  /**
   * Debug hook behind `POST /voice/speak` — synthesize arbitrary text straight
   * to a board's amplifier, bypassing the arming that the real voice loop needs.
   * Without it the only way to hear the speaker is to hold a board's mic button
   * and wait for an agent turn, which is useless for verifying a flash.
   *
   * Assigned late, once the reply router and its sinks exist: those live far
   * below the HTTP server, which is already listening by then, so the route must
   * read this binding at request time rather than close over one in its TDZ.
   */
  let speakToBoard:
    | ((board: string, text: string, opts: { force?: boolean; locale?: string })
        => Promise<{ ok: boolean; detail: string }>)
    | null = null;
  // Assigned after BridgeCore exists. The HTTP handler reads it only after
  // startup; nullable keeps the tiny listen→core initialization window safe.
  let subagentTimeline: SubagentTimelineTracker | null = null;
  // Cross-session coordination (spawned workers, peer messages, background
  // jobs) — the second census axis beside `subagents`. See coordination-evidence.ts.
  const coordination = new CoordinationTracker();
  // Background work every agent keeps running after its turn, keyed by the
  // bare session id (shared/src/background-work.ts). Claude's Stop snapshots,
  // Codex's rollout and the generic `<agent>_background_*` hooks all feed it.
  const backgroundWork = new BackgroundWorkTracker();
  const claudeBackgroundTasks = new ClaudeBackgroundTasks(backgroundWork);
  // Codex's hooks carry no task list, so its background terminals are read
  // from the rollout after each turn and polled until they finish. `core` is
  // assigned below; a poll fires seconds after startup at the earliest.
  const codexBackgroundTerminals = new CodexBackgroundTerminals({
    onChange: () => core.maybeBroadcastSessionsList(),
  }, backgroundWork);
  const ciWaits = new CiWaitTracker();
  const ciWaitOwners = new Map<string, number>();
  const ciWaitProcesses = new CiWaitProcesses();

  // The learning pack is immutable for one daemon lifetime. Package upgrades
  // arrive with a new AgentDeck build; validating once keeps every sleeping
  // reader pull cheap while a corrupt/mislicensed bundle fails closed.
  let surfaceLearningPack: SurfaceLearningPack | null = null;
  try {
    surfaceLearningPack = loadLearningPack();
    log(`[agentdeck] Surface learning pack ready: ${surfaceLearningPack.advert.id}`
      + ` v${surfaceLearningPack.advert.version} (${surfaceLearningPack.advert.size} bytes,`
      + ` ${surfaceLearningPack.advert.licenseSpdx})`);
  } catch (err) {
    log(`[agentdeck] Surface learning pack disabled: ${err instanceof Error ? err.message : String(err)}`);
  }
  let surfaceFontPack: SurfaceFontPack | null = null;
  try {
    surfaceFontPack = loadFontPack();
    log(`[agentdeck] Surface font pack ready: ${surfaceFontPack.advert.id}`
      + ` v${surfaceFontPack.advert.version} (${surfaceFontPack.advert.size} bytes,`
      + ` ${surfaceFontPack.advert.licenseSpdx})`);
  } catch (err) {
    log(`[agentdeck] Surface font pack disabled: ${err instanceof Error ? err.message : String(err)}`);
  }

  // ===== HTTP server =====
  // Daemon relay (#273): observed sessions published by a worker machine's
  // daemon. Hub side always listens (the WS auth gate already decides who may
  // speak); the worker side starts only on an explicit relay.json opt-in.
  const relayInstanceId = randomUUID();
  // What this daemon shows itself, refreshed by every roster build. A relayed
  // row may never capture a local session's or local prompt's presses — any
  // authenticated peer can say relay_hello.
  let localRosterIds = new Set<string>();
  let localRequestIds = new Set<string>();
  const relayHub = new RelayHub({
    instanceId: relayInstanceId,
    // `core` is created further down; the callback only runs once frames
    // arrive. Debounced like every other roster change: a relay must not be
    // able to drive full-roster broadcasts to every device faster than that.
    onChange: () => { core.maybeBroadcastSessionsList(); },
    isLocalSession: (id) => localRosterIds.has(id),
    isLocalRequest: (rid) => localRequestIds.has(rid) || isPendingRequest(rid),
  });
  let relayUplink: RelayUplink | null = null;

  // GET/POST /esp32/wifi. Resolved per request: the port is settled only once
  // the bind succeeds, and the token can change under a running daemon.
  const esp32WifiSetupDeps = (): WifiSetupDeps => ({
    loadConfig: loadWifiConfig,
    saveConfig: saveWifiConfig,
    serialRunning: esp32SerialRunning,
    boards: wifiSetupBoards,
    provision: provisionSerialBoards,
    authToken: getOrCreateToken,
    bridgeIp: getLanIp,
    bridgePort: port,
  });

  const taskCi = new TaskCiChecks(
    session => apme ? apme.collector.getActiveTaskId(session) : fallbackTasks?.getActiveTaskId(session),
    entry => core.bridgeTimeline.addEntry(entry),
  );
  const deviceSecurityReplica = new DeviceSecurityReplica();
  let deviceSecurity: DeviceSecurityManager | null = null;
  let signHealth: ReturnType<typeof nodeHealthSigner> | undefined;
  const httpServer = createServer((req, res) => {
    if (!isLocalConnection(req.socket.remoteAddress ?? '') || localTrustOf(req) !== 'trusted') {
      handleDaemonRequest(req, res, false);
      return;
    }
    // Installed POSIX hooks allow curl 300 ms to discover a live port.
    // Under load macOS lsof can take longer than that. A slow unauthenticated
    // curl probe gets public health only. The subsequent POST must prove
    // ownership independently. Never race a credential-bearing response.
    const probe = process.platform === 'darwin' && req.method === 'GET' && req.url === '/health'
      && req.headers['user-agent']?.startsWith('curl/') && req.headers.authorization === undefined;
    const deadline = probe ? setTimeout(() => {
      if (!res.destroyed && !res.headersSent) handleDaemonRequest(req, res, false);
    }, 150) : undefined;
    void isCurrentUserTCPPeer(req.socket).then(owned => {
      clearTimeout(deadline);
      if (!res.destroyed && !res.headersSent) handleDaemonRequest(req, res, owned);
    }).catch(error => {
      clearTimeout(deadline);
      debug('daemon', `HTTP request failed: ${String(error)}`);
      res.destroy();
    });
  });
  function handleDaemonRequest(req: IncomingMessage, res: ServerResponse, localOwner: boolean, ownerSocket = false) {
    const credentialGeneration = getPairingGeneration();
    let permitsCredentialChange = false;
    fenceCredentialResponse(res, () => permitsCredentialChange || credentialGeneration === getPairingGeneration());
    // LAN default-deny (issue #145): a request that is neither from a local
    // program nor token-bearing reaches exactly one route — a minimal GET
    // /health with no pairingToken, no module/device inventory, no session
    // state. A web page on this machine is not a local program here.
    // Everything else 401s here, before any route dispatch. The per-route
    // token checks further down remain as defense in depth.
    {
      const gatePathname = (() => {
        try { return new URL(req.url ?? '/', 'http://localhost').pathname; } catch { return '/'; }
      })();
      const authorized = ownerSocket || isAuthorizedHttpRequest(req, localOwner);
      const decision = gateHttpRequest(
        req.method ?? 'GET',
        gatePathname,
        authorized,
        pairingWindowOpen(),
      );
      if (!authorized && isLocalConnection(req.socket.remoteAddress ?? '')) {
        const verdict = localTrustOf(req);
        if (verdict !== 'trusted') logLocalTrustRefusal('HTTP', verdict, req);
      }
      if (decision === 'public-health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(buildPublicHealth(port)));
        return;
      }
      if (decision === 'pair-redeem') {
        // The one path by which an unauthenticated LAN peer can obtain the
        // pairing token, and only while the operator is holding a window open.
        // Body: { code: "482913", name?: string, kind?: string }
        void (async () => {
          const peerIp = req.socket.remoteAddress ?? '';
          let body: Record<string, unknown> = {};
          try {
            body = await readJsonBody(req, 4096);
          } catch {
            // A body we cannot parse is a malformed submission, not a guess —
            // fall through with an empty object so it burns no attempt.
          }
          const result = redeemPairingCode(
            body.code,
            { ip: peerIp, name: body.name, kind: body.kind },
            // Live read, not core.authToken: a token handover (adoptPeerToken)
            // must reach a device pairing right now, exactly as it reaches the
            // serial fleet.
            getOrCreateToken,
          );
          res.writeHead(result.status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          if (result.outcome === 'accepted' && result.token) {
            res.end(JSON.stringify({ token: result.token, port }));
          } else {
            res.end(JSON.stringify({
              error: result.outcome,
              attemptsRemaining: result.attemptsRemaining,
            }));
          }
        })().catch(() => {
          try {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'pairing failed' }));
          } catch { /* client gone */ }
        });
        return;
      }
      if (decision === 'deny') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized — pairing token required for LAN access' }));
        return;
      }
    }
    if (ownerStopping && !['GET', 'HEAD', 'OPTIONS'].includes(req.method ?? 'GET')) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'daemon_stopping' })); return;
    }
    if ((req.url ?? '').startsWith('/device-security/')) {
      if (deviceSecurity?.handle(req, res, localOwner)) return;
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'daemon_initializing' })); return;
    }
    // APME routes: auth-gated (task prompts, project paths, hook payloads are sensitive).
    if ((req.url ?? '').startsWith('/apme')) {
      const ip = req.socket.remoteAddress ?? '';
      if (!isLocalConnection(ip)) {
        const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
        const token = url.searchParams.get('token') ?? '';
        if (!validateToken(token)) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Unauthorized — token required for APME routes' }));
          return;
        }
      }
      void handleApmeRequest(req, res, apme).catch((err) => {
        try {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: String(err) }));
        } catch { /* ignore */ }
      });
      return;
    }
    const parsedUrl = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const pathname = parsedUrl.pathname;

    if (req.method === 'POST' && pathname === '/local/live') {
      if (!localOwner || !(ownerSocket || trustedOriginRequest(req))) {
        res.writeHead(403); res.end(); return;
      }
      void (async () => {
        const body = await readJsonBody(req, 1024);
        if (body.action === 'wake' && livePanel && !ownerStopping &&
            (body.enabled === undefined || typeof body.enabled === 'boolean')) {
          const wake = await livePanel.configure(body.enabled);
          res.writeHead(wake ? 200 : 503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({ wake: wake ?? null }));
          return;
        }
        const rows = await withinBudget(core.buildSessionsSnapshot(), 2000);
        if (!rows || ownerStopping) { res.writeHead(503); res.end(); return; }
        const roster = rows.filter(r => r.alive).map(({ id, agentType, state, requestId }) =>
          ({ id, agentType, state, alive: true, ...(requestId ? { requestId: 'pending' } : {}) }));
        const photo = liveDesk.pending();
        let reply: unknown;
        if (body.action === 'roster') {
          reply = { roster, adaptation: liveLoop?.status(), presence: livePresence?.status(observedBoards()),
            wakePolicy: livePresence ? (liveVoice?.liveWake === 'desk' ? 'desk' : 'shadow') : undefined,
            reviewConfigured: !!liveVoice?.liveReviewUrl, boards: boardMode(liveVoice) ?? 'off', hostPtt: boardMode(liveVoice, HOST_SPEAKER_KEY) ?? 'off' };
        } else if (body.action === 'preview') {
          reply = { photo: photo ?? null };
        } else if (body.action === 'consume' && photo && body.id === photo.id &&
            photo.target === body.target && roster.some(r => r.id === photo.target)) {
          reply = { photo: liveDesk.consume(photo.id, photo.target) ?? null };
        } else {
          res.writeHead(409); res.end(); return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(reply));
      })().catch(() => { if (!res.headersSent) res.writeHead(400); res.end(); });
      return;
    }

    if (req.method === 'GET' && pathname === '/local/session-origin') {
      if (!localOwner || !trustedOriginRequest(req)) {
        res.writeHead(403); res.end(); return;
      }
      const id = parsedUrl.searchParams.get('id') ?? '';
      const web = webSessionOrigin(id, {
        gatewayConnected: core.cachedGatewayConnected,
        gatewayUrl: gatewayAdapter?.endpoint,
        gatewaySessionKey: gatewayAdapter?.getPendingApproval()?.sessionKey ?? gatewayAdapter?.deckConversationKey,
        hermes: (rowId) => hermesSessions.origin(rowId),
      });
      void (web ? Promise.resolve(web) : localOrigins.lookup(id)).catch(() => undefined).then(origin => {
        if (res.destroyed) return;
        res.writeHead(origin ? 200 : 404, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(origin ?? {}));
      });
      return;
    }

    // Full health — only reachable same-machine or with a valid pairing token
    // (the LAN gate above serves unauthenticated peers buildPublicHealth
    // instead). pairingToken stays here for local consumers: sibling bridges,
    // the TUI, and the macOS companion's file-less fallback.
    if (req.method === 'POST' && pathname === '/pair/rotate') {
      // An old paired LAN token must never authorize rotation. Only a trusted
      // same-machine program may retire the active owner's credential.
      if (!localOwner) {
        res.writeHead(403); res.end(); return;
      }
      void (async () => {
        try {
          const body = await readJsonBody(req, 4096);
          if (body.confirm !== true || typeof body.minimumRevision !== 'number') throw new Error('invalid rotation request');
          rotateToken(body.minimumRevision);
          closePairingWindow();
          permitsCredentialChange = true;
          core.wsServer.reauthenticateClients();
          res.once('finish', () => httpServer.closeAllConnections());
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({ rotated: true, scope: PAIRING_CREDENTIALS.rotationScope, globalRevocation: PAIRING_CREDENTIALS.globalRevocation, pairingRetirement: getPairingRetirement() }));
        } catch {
          res.writeHead(409, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Pairing rotation was not confirmed; read owner state before retrying' }));
        }
      })();
      return;
    }
    if (req.method === 'GET' && pathname === '/health') {
      const snap = core.stateMachine.getSnapshot();
      const body = JSON.stringify({
        status: 'ok', mode: 'daemon', state: snap.state, isSwift: false,
        hermesObserver: 1,
        hermesAttention: 1,
        hermesAttentionSnapshot: 1,
        gateway: gatewayAdapter?.isAlive() ? 'connected' : 'disconnected',
        // A link that keeps reconnecting reads `connected` at every sample.
        // This is the field that says the samples were lying (null = stable).
        gatewayInstability,
        uptime: process.uptime(), port, pid: process.pid,
        // Loop-blocked vs process-gone, on the route that decides it (#327):
        // a 5–15 s /health with a live listener was only attributable after
        // the fact, by native sampling. Rolling window, reset per read.
        eventLoopDelayMs: sampleEventLoopDelay(),
        // Which build is SERVING this port. Captured when this process started
        // (see daemon-build-identity.ts) and never recomputed, so a rebuild
        // underneath a running daemon reads as a mismatch instead of being
        // absorbed — `dist/cli.js` is overwritten in place, and nothing else
        // here distinguishes the code on disk from the code in memory.
        build: startupBuildId, packageVersion,
        broadcastMetrics: core.wsServer.getBroadcastMetrics(),
        ...(localOwner ? { pairingToken: core.authToken, pairingRetirement: getPairingRetirement() } : {}),
        calendar: glanceCalendar.diagnostics(),
        pairingRotation: true,
        deviceSecurity: deviceSecurity?.status() ?? { version: 1, state: 'initializing' },
        // Capability: this daemon drives remote sessions down their own push
        // socket (session_focus_down / session_command_down / session_event_up).
        // Workers require this flag before remote-attaching; the Swift daemon
        // does not advertise it and is therefore never selected as a remote hub.
        sameSocketControl: true,
        // Capability: this daemon accepts observed sessions relayed by a
        // worker daemon (#273, daemon-relay.ts). Workers refuse a hub without it.
        daemonRelay: true,
        relay: {
          ...(relayUplink ? { uplink: relayUplink.status() } : {}),
          workers: relayHub.summary(),
        },
        // Which source feeds the Claude gauge, and whether the OAuth poll is
        // standing down behind a fresh status-line reading (decision 2026-10-16).
        claudeUsage: { ...core.claudeUsageDiagnostics(), oauthNetworkFetches: getUsageNetworkFetchCount() },
        // Report the configured recognition path, not inferred engine readiness.
        // This lets device diagnostics detect a runtime that predates the local backend.
        voice: {
          transcriber: (loadDaemonSettings().voice as VoiceTranscriptionSettings | undefined)?.transcriber ?? 'apple',
          locale: (loadDaemonSettings().voice as VoiceTranscriptionSettings | undefined)?.locale ?? 'auto',
          personalRoute: 'openclaw-personal',
        },
        // Network posture, so `agentdeck daemon restart` can carry the running
        // daemon's posture across the restart instead of silently downgrading
        // an enterprise install back to "advertise everything". Local-only
        // payload; it is diagnostic, not a credential.
        posture,
        modules: moduleHealthProvider(),
        apme: apme
          ? {
              enabled: true,
              dbPath: apme.store.dbPath,
              judgeBackend: apme.runner.lastBackendProbe ?? { status: 'unknown', backend: loadApmeConfig().judge.backend },
            }
          : {
              enabled: false,
              error: getApmeInitFailure() ?? 'unknown init failure',
            },
      });
      const nonce = req.headers[DAEMON_HANDOVER.healthProofHeader];
      if (localOwner && !ownerSocket && typeof nonce === 'string' && req.socket.remotePort) {
        const proof = signHealth?.(nonce, req.socket.remotePort, body);
        if (proof) res.setHeader(DAEMON_HANDOVER.healthProofHeader, proof);
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(body);
      return;
    }
    // Setup status — the ONE route a browser page may read cross-origin, and
    // therefore the one route that must carry no secret. The Ulanzi Studio
    // Property Inspector is a webview whose origin is not this daemon, so a
    // plain fetch of /health is blocked by CORS and its setup stepper cannot
    // tell "daemon down" from "daemon unreadable". `Access-Control-Allow-Origin`
    // could NOT be added to /health to fix that: /health carries pairingToken,
    // and ACAO there would hand the pairing token to any web page the user
    // happens to visit (the request comes from their own machine, so it passes
    // the local check). This payload is deliberately the public-health fields
    // plus the session state word, the session COUNT and whether Claude hooks
    // are installed — no token, no modules, no session inventory. Shape pinned
    // for both daemons by shared/setup-status-contract.json (setup-status.ts).
    if (req.method === 'GET' && pathname === '/setup-status') {
      void (async () => {
        const snap = core.stateMachine.getSnapshot();
        // The roster is the same pipeline sessions_list uses; bounded so a slow
        // observer scan costs the panel a field, not an answer.
        const roster = await withinBudget(core.buildSessionsSnapshot(), 1_000);
        const cached = (core.getLastSessionsListEvent() as { sessions?: unknown[] } | null)?.sessions;
        const sessions = roster ? roster.length : (Array.isArray(cached) ? cached.length : null);
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
          'Access-Control-Allow-Origin': '*',
        });
        res.end(JSON.stringify(buildSetupStatusPayload({
          port, state: snap.state, sessions, claudeHooks: claudeHookPresence(),
        })));
      })();
      return;
    }
    // ── Pairing window, operator side ─────────────────────────────────────
    // Past the LAN gate, so these three are same-machine or token-bearing only:
    // the CLI runs beside the daemon, and the macOS app is either this process's
    // host or a local peer. A remote peer opening its own window would be a peer
    // granting itself a credential.
    //
    // POST /pair/open  { ttlMs?, redemptions? } → { code, expiresAt, redemptions }
    // GET  /pair/status                        → who redeemed, who guessed wrong
    // POST /pair/close                         → cancel early
    if (req.method === 'POST' && pathname === '/pair/open') {
      void (async () => {
        let body: Record<string, unknown> = {};
        try { body = await readJsonBody(req, 4096); } catch { /* defaults */ }
        const ttlMs = typeof body.ttlMs === 'number' ? body.ttlMs : undefined;
        const redemptions = typeof body.redemptions === 'number' ? body.redemptions : undefined;
        // Operator-named ESP32 peers for a cable-free re-arm. A board cannot type
        // a code, so the address the operator read off the refusal log is what
        // authorizes it — see pairing-window.ts `mayAdoptEsp32`.
        const adoptEsp32Ips = Array.isArray(body.adoptEsp32Ips)
          ? body.adoptEsp32Ips.filter((x): x is string => typeof x === 'string')
          : undefined;
        const opened = openPairingWindow({ ttlMs, redemptions, adoptEsp32Ips });
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(opened));
      })().catch(() => {
        try {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'could not open pairing window' }));
        } catch { /* client gone */ }
      });
      return;
    }
    if (req.method === 'GET' && pathname === '/pair/status') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(getPairingWindowStatus()));
      return;
    }
    if (req.method === 'POST' && pathname === '/pair/close') {
      closePairingWindow();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ open: false }));
      return;
    }
    // The operator-approval half of the credential path. A code asks the DEVICE
    // to prove something; these ask the OPERATOR, and only the second one a
    // camera-less reader can complete. Like the window routes above they sit
    // BEHIND the normal auth gate — a remote peer able to approve itself would
    // be granting itself a credential.
    //
    // GET  /pair/knocks             → { knocks, approvals }
    // POST /pair/approve  { key }   → { approved: true }
    // POST /pair/revoke   { key }   → { revoked: bool }
    // POST /pair/dismiss  { key }   → { dismissed: bool }
    // The wire shape is the Swift daemon's, field for field: the Mac app in
    // CLIENT mode calls these routes against whichever daemon holds 9120, so a
    // shape of our own would break its approval UI on exactly the machines that
    // run both. `deviceId` is "" rather than null when a row is address-scoped
    // (the client maps "" back to nil), and every timestamp is epoch ms.
    if (req.method === 'GET' && pathname === '/pair/knocks') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({
        knocks: pairingKnocks().map((k) => ({
          key: k.key,
          ip: k.ip,
          deviceId: k.deviceId ?? '',
          attempts: k.attempts,
          firstSeen: k.firstSeen,
          lastSeen: k.lastSeen,
          staleToken: k.staleToken,
        })),
        approved: pairingApprovals(getPairingGeneration()).map((a) => ({
          key: a.key,
          deviceId: a.deviceId ?? '',
          lastIP: a.lastIP,
          approvedAt: a.approvedAt,
        })),
      }));
      return;
    }
    if (req.method === 'POST' && (pathname === '/pair/approve'
      || pathname === '/pair/revoke' || pathname === '/pair/dismiss')) {
      void (async () => {
        let body: Record<string, unknown> = {};
        try { body = await readJsonBody(req, 4096); } catch { /* defaults */ }
        const key = typeof body.key === 'string' ? body.key : '';
        if (!key) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'key required' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        if (pathname === '/pair/approve') {
          approvePeer(key, Date.now(), credentialGeneration);
          log(`[agentdeck] Operator approved peer ${key}`);
          res.end(JSON.stringify({ approved: key }));
        } else if (pathname === '/pair/revoke') {
          revokePeer(key);
          log(`[agentdeck] Operator revoked peer ${key}`);
          res.end(JSON.stringify({ revoked: key }));
        } else {
          // Dismiss is silent, as in Swift — it is not an operator decision
          // about trust, just a row cleared off a list.
          dismissKnock(key);
          res.end(JSON.stringify({ dismissed: key }));
        }
      })().catch(() => {
        try {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'could not update approvals' }));
        } catch { /* client gone */ }
      });
      return;
    }
    // Provider credentials never traverse LAN and are never returned.
    if (pathname === '/integrations/zai' && ['GET', 'POST', 'DELETE'].includes(req.method ?? '')) {
      const ip = req.socket.remoteAddress ?? '';
      const bearer = typeof req.headers.authorization === 'string'
        ? req.headers.authorization.replace(/^Bearer /, '') : '';
      if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(ip) || !validateToken(bearer)) {
        res.writeHead(403); res.end('Local authenticated access required'); return;
      }
      void (async () => {
        try {
          let verified: boolean | null = null;
          if (req.method !== 'GET') {
            if (resolveZaiApiKey()?.source === 'env') {
              res.writeHead(409); res.end('The key is managed by the daemon environment.'); return;
            }
            if (req.method === 'POST') {
              req.setTimeout(10_000, () => req.destroy());
              const body = await readJsonBody(req, 8192);
              req.setTimeout(0);
              const key = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
              if (!key || key.length > 2048 || /[\s\x00-\x1f\x7f]/.test(key)) {
                res.writeHead(400); res.end('Enter a valid coding-plan API key.'); return;
              }
              updateDaemonSetting('zaiApiKey', key);
            } else updateDaemonSetting('zaiApiKey', undefined);
            verified = await core.refreshZaiUsage();
          }
          const source = resolveZaiApiKey();
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({ configured: source !== null, source: source?.source ?? 'none',
            editable: source?.source !== 'env', authFailed: core.cachedZaiQuota?.authFailed === true, verified }));
        } catch {
          res.writeHead(500); res.end('Could not update z.ai credentials.');
        }
      })();
      return;
    }

    // Standard HTTP auth has already run. A dashboard is not a reader feed pull.
    if (req.method === 'GET' && pathname === NATIVE_AQUARIUM_LAYOUT.atmosphere.path) {
      void (async () => {
        const config = parseWeatherSettings(loadDaemonSettings());
        const snapshot = config && config.provider !== 'open-meteo' ? await glanceWeather.get(config) : undefined;
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(aquariumConditions(config, snapshot)));
      })().catch(() => {
        if (!res.headersSent) res.writeHead(503);
        res.end();
      });
      return;
    }

    // Display preference only: never changes provider observation or credentials.
    if (pathname === '/dashboard/providers' && (req.method === 'GET' || req.method === 'POST')) {
      void (async () => {
        try {
          // The additive join (#351) is gated on CONFIRMED providers — ids the
          // daemon can currently see live — so a never-offered id joins the
          // saved list only when it actually has something to show.
          const confirmed = [
            ...(core.oauthConnected ? ['claude'] : []),
            ...(core.lastBuiltCodexRateLimits ? ['codex'] : []),
            ...(core.cachedZaiQuota?.primary || core.cachedZaiQuota?.secondary ? ['zai'] : []),
            ...(core.cachedGatewayConnected ? ['openclaw'] : []),
            ...((core.cachedMlxModels?.length ?? 0) > 0 ? ['mlx'] : []),
            ...(core.cachedOllamaStatus ? ['ollama'] : []),
            ...(core.cachedAntigravityStatus?.planName ? ['antigravity'] : []),
          ];
          const providers = dashboardProviders(
            req.method === 'POST' ? await readJsonBody(req, 4096) : undefined,
            confirmed,
          );
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({ providers: Array.isArray(providers) ? providers : null }));
        } catch (error) {
          res.writeHead(error instanceof TypeError ? 400 : 500); res.end('Unable to save provider display preferences');
        }
      })();
      return;
    }

    if (req.method === 'GET' && pathname === '/status') {
      const snap = core.stateMachine.getSnapshot();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        status: 'ok',
        state: snap.state,
        daemon: { port, pid: process.pid },
        gateway: {
          available: core.cachedGatewayAvailable,
          connected: core.cachedGatewayConnected,
          hasError: core.cachedGatewayHasError,
          instability: gatewayInstability,
        },
        clients: core.wsServer.getClientCount(),
        modules: moduleHealthProvider(),
      }));
      return;
    }

    // Daemon-persisted sort pins for observed sessions (#273 session-ordering
    // gate). GET lists every pin; POST { sessionId, weight } sets one and POST
    // { sessionId, clear: true } (or weight 0/null) removes it. Authenticated
    // by the LAN gate above like every other route — the CLI (`agentdeck
    // order …`) is the intended same-machine client, a remote peer needs the
    // pairing token. `sessionId` accepts the exact sessions_list id, a device
    // truncated echo, or the bare uuid; a prefix must match exactly one live
    // observed session. After a mutation the sessions list is rebroadcast so
    // every surface re-sorts within one frame.
    if (pathname === '/configuration/recovery' && req.method === 'POST') {
      if (!localOwner) {
        res.writeHead(403); res.end(); return;
      }
      void (async () => {
        try {
          assertConfigurationWritable();
          const body = await readJsonBody(req, 4096);
          assertConfigurationWritable();
          if (typeof body.enabled !== 'boolean' || (body.enabled && typeof body.path !== 'string')) {
            res.writeHead(400); res.end(); return;
          }
          if (body.enabled) {
            const path = body.path as string;
            const next = selectRecovery(getDataDir(), path);
            const store = new DaemonCheckpointStore(getDataDir(), pocketAutonomy, outboxIdempotency, configurationStore, next);
            recovery = next; checkpointStore = store;
            recoveryConsent(path, true);
          } else {
            if (recovery) recoveryConsent(recovery.store.directory, false);
            disconnectRecovery(getDataDir()); recovery = undefined;
            checkpointStore = new DaemonCheckpointStore(getDataDir(), pocketAutonomy, outboxIdempotency, configurationStore);
          }
          for (const peer of checkpointPeers.keys()) checkpointPeers.set(peer, -1);
          await publishCheckpoint(); await reloadPixooConfiguration(); core.maybeBroadcastSessionsList();
          res.writeHead(200, {'Content-Type':'application/json'}); res.end(JSON.stringify({enabled:!!recovery}));
        } catch { res.writeHead(503, {'Content-Type':'application/json'}); res.end(JSON.stringify({error:'recovery_unavailable'})); }
      })(); return;
    }
    if (pathname === '/configuration/pixoo' && (req.method === 'GET' || req.method === 'POST')) {
      void (async () => {
        try {
          if (req.method === 'POST') {
            assertConfigurationWritable();
            const body = await readJsonBody(req, DAEMON_CONFIGURATION_POLICY.maxBodyBytes);
            assertConfigurationWritable();
            const current = readPixooConfiguration(getDataDir());
            if (body.revision !== pixooRevision(current)) {
              res.writeHead(409, {'Content-Type':'application/json'}); res.end(JSON.stringify({error:'configuration_changed'})); return;
            }
            const value = parsePixooConfiguration(body.configuration);
            if (!value) { res.writeHead(400, {'Content-Type':'application/json'}); res.end(JSON.stringify({error:'invalid_pixoo_configuration'})); return; }
            writePixooConfiguration(getDataDir(), value);
            await publishCheckpoint();
            if (!ownerStopping) await reloadPixooConfiguration();
          }
          const configuration = readPixooConfiguration(getDataDir());
          res.writeHead(200, {'Content-Type':'application/json','Cache-Control':'no-store'});
          res.end(JSON.stringify({configuration,revision:pixooRevision(configuration)}));
        } catch { res.writeHead(503, {'Content-Type':'application/json'}); res.end(JSON.stringify({error:'configuration_unavailable'})); }
      })(); return;
    }
    if (pathname === '/sessions/order' && (req.method === 'GET' || req.method === 'POST')) {
      void (async () => {
        try {
          if (req.method === 'GET') {
            res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify({ pins: sessionOrder.list() }));
            return;
          }
          assertConfigurationWritable();
          const body = await readJsonBody(req, 4096);
          assertConfigurationWritable();
          const rawId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
          if (!rawId) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'sessionId required' }));
            return;
          }
          // Byte-compatible with the Swift route: any valid zero spelling
          // (number or numeric string) means "remove the pin" — 0 is the
          // default sort band, so pinning it is a no-op spelled as a clear.
          const wantsClear = body.clear === true || body.weight === null
            || parseSessionOrderWeight(body.weight) === 0;
          let weight: number | undefined;
          if (!wantsClear) {
            weight = parseSessionOrderWeight(body.weight);
            if (weight === undefined) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({
                error: 'weight must be an integer between -9999 and 9999 (or clear it with weight 0)',
              }));
              return;
            }
          }
          const target = resolveSessionOrderTarget(rawId, lastObservedRosterIds);
          if (target.status === 'ambiguous') {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
              error: `session id prefix is ambiguous — it matches ${target.candidates.length} live sessions`,
              matches: target.candidates,
            }));
            return;
          }
          if (!parseDaemonConfiguration({version:1,pins:[{id:configurationRawId(target.id),weight:1,updatedAt:0,lastSeenAt:0}],pixoo:{devices:[],autoDiscover:false}})) {
            res.writeHead(400, {'Content-Type':'application/json'}); res.end(JSON.stringify({error:'sessionId invalid'})); return;
          }
          if (wantsClear) {
            const had = sessionOrder.clear(target.id);
            sessionOrder.persistNow();
            await publishCheckpoint();
            core.maybeBroadcastSessionsList();
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ cleared: true, hadPin: had, sessionId: target.id }));
            return;
          }
          const applied = sessionOrder.set(target.id, weight ?? 0);
          sessionOrder.persistNow();
          await publishCheckpoint();
          core.maybeBroadcastSessionsList();
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ sessionId: target.id, weight: applied }));
        } catch (err) {
          const status = err instanceof SyntaxError ? 400 : 503;
          res.writeHead(status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: status === 400 ? 'bad body' : 'configuration_unavailable' }));
        }
      })();
      return;
    }
    if (req.method === 'GET' && pathname === '/devices') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      // Direct-HID D200H control was retired; the D200H is driven exclusively by
      // the Ulanzi Studio plugin over WebSocket. Report it connected iff that
      // plugin is attached.
      const ulanziPluginConnected = core.wsServer.getUlanziClientCount() > 0;
      res.end(JSON.stringify({
        devices: [
          { type: 'websocket', count: core.wsServer.getClientCount() },
          { type: 'tui', devices: core.wsServer.getTuiClients() },
          { type: 'esp32', count: esp32ConnectionCount(), ports: getESP32Ports(), devices: getESP32DeviceInfo() },
          { type: 'esp32-wifi', devices: listWifiEsp32Devices() },
          // Pull-sync clients (M6). Separate from esp32-wifi on purpose: a
          // battery board that wakes, syncs over HTTP and sleeps is never in
          // the WS roster while it matters.
          { type: 'card-feed', clients: feedPulls.clients(), recent: feedPulls.recent(8) },
          { type: 'pixoo', details: getPixooDeviceDetails() },
          { type: 'timebox', devices: loadTimeboxDevices() },
          { type: 'idotmatrix', devices: loadIDotMatrixDevices() },
          { type: 'adb', count: getAdbDeviceCountCached() },
          {
            type: 'd200h',
            connected: ulanziPluginConnected,
            ulanziPluginConnected,
          },
        ],
        modules: moduleHealthProvider(),
      }));
      return;
    }
    // Device photo upload — a whole JPEG as one request body. The chunked
    // WS/serial path is loss-prone on this hardware (HWCDC drops 64-byte
    // blocks; the board's WS TX jammed after the first binary frame), and a
    // partial JPEG is worthless, so a board with WiFi posts the image over
    // plain TCP and lets the kernel handle ordering and retransmit.
    if (req.method === 'POST' && pathname === '/esp32/photo') {
      const ip = req.socket.remoteAddress ?? '';
      if (!isLocalConnection(ip)) {
        const token = parsedUrl.searchParams.get('token') ?? '';
        if (!validateToken(token)) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Unauthorized' }));
          return;
        }
      }
      (async () => {
        const chunks: Buffer[] = [];
        let total = 0;
        for await (const chunk of req) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          total += buf.length;
          if (total > 8 * 1024 * 1024) throw new Error('photo_too_large');
          chunks.push(buf);
        }
        if (total === 0) throw new Error('empty_body');
        const jpeg = Buffer.concat(chunks);
        const board = parsedUrl.searchParams.get('board') ?? 'esp32';
        const saved = devicePhoto.saveDirect(jpeg, {
          board,
          sessionId: parsedUrl.searchParams.get('sessionId') ?? '',
          width: Number(parsedUrl.searchParams.get('w') ?? 0) || 0,
          height: Number(parsedUrl.searchParams.get('h') ?? 0) || 0,
        });
        // Reply on the board's own transport (serial when it is cabled), the
        // same way the chunked path did — the HTTP response only confirms
        // receipt of the bytes.
        await finishPhotoCapture(saved, boardResultSinkFor(board));
        return { ok: true, bytes: saved.bytes, path: saved.path };
      })().then((result) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
      }).catch((err) => {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
      });
      return;
    }
    // Device voice upload — a whole utterance of raw PCM16LE as one request
    // body. Live streaming lost audio on both of the ips10's transports
    // (115200-baud serial ceiling; hosted-C6 WS stalls overflowing the DRAM
    // ring), and transcription only starts once the utterance is complete, so
    // buffering on-device and letting TCP handle delivery loses nothing.
    // Mirrors /esp32/photo, including replying on the board's own transport.
    if (req.method === 'POST' && pathname === '/esp32/voice') {
      const ip = req.socket.remoteAddress ?? '';
      if (!isLocalConnection(ip)) {
        const token = parsedUrl.searchParams.get('token') ?? '';
        if (!validateToken(token)) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Unauthorized' }));
          return;
        }
      }
      (async () => {
        const chunks: Buffer[] = [];
        let total = 0;
        for await (const chunk of req) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          total += buf.length;
          // 16 kHz mono PCM16 for the firmware's 30 s runaway cap is 960 KB.
          if (total > 2 * 1024 * 1024) throw new Error('utterance_too_large');
          chunks.push(buf);
        }
        if (total === 0) throw new Error('empty_body');
        const board = parsedUrl.searchParams.get('board') ?? 'esp32';
        const saved = deviceVoice.saveDirect(Buffer.concat(chunks), {
          board,
          sessionId: parsedUrl.searchParams.get('sessionId') ?? '',
          sampleRate: Number(parsedUrl.searchParams.get('rate') ?? 0) || 16000,
          durationMs: Number(parsedUrl.searchParams.get('ms') ?? 0) || 0,
        });
        // The HTTP response only confirms receipt of the bytes; the
        // transcript/outcome goes to the board as a voice_result frame.
        const id = Number(parsedUrl.searchParams.get('requestId'));
        void finishVoiceCapture({ ...saved, requestId: Number.isInteger(id) && id > 0 && id <= 0xffffffff ? id : undefined }, boardResultSinkFor(board));
        return { ok: true, bytes: total };
      })().then((result) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
      }).catch((err) => {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
      });
      return;
    }
    // Staged spoken reply for an `audio_http_pull` board — raw PCM16LE body.
    // The board fetches at its own pace (TCP flow control), which is what
    // keeps the hosted-C6 RX path from being burst-fed and asserting.
    if (req.method === 'GET' && pathname === '/esp32/voice-reply') {
      const ip = req.socket.remoteAddress ?? '';
      if (!isLocalConnection(ip)) {
        const token = parsedUrl.searchParams.get('token') ?? '';
        if (!validateToken(token)) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Unauthorized' }));
          return;
        }
      }
      const board = parsedUrl.searchParams.get('board') ?? '';
      const staged = board ? stagedVoiceReplies.get(board) : undefined;
      if (!staged) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'no_staged_reply' }));
        return;
      }
      staged.fetched = true;
      const fetchStarted = performance.now();
      log(`[agentdeck] voice latency: replyFetchDelayMs=${Date.now() - staged.ts}`
        + ` requestId=${staged.requestId ?? 'none'} board=${board}`);
      res.once('finish', () => log(`[agentdeck] voice latency: replyTransferMs=${Math.round(performance.now() - fetchStarted)}`
        + ` bytes=${staged.pcm.length} requestId=${staged.requestId ?? 'none'} board=${board}`));
      res.once('close', () => {
        if (!res.writableFinished) log(`[agentdeck] voice: reply download disconnected board=${board} requestId=${staged.requestId ?? 'none'}`);
      });
      // Kept until TTL rather than deleted here: an aborted download may retry.
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': staged.pcm.length,
        'X-Sample-Rate': String(staged.sampleRate),
      });
      // Paced writes, NOT res.end(pcm): a single end() hands the whole body
      // to the kernel, which blasts a TCP-initial-window-sized segment burst.
      // TCP flow control lives in lwIP — it cannot protect the hosted C6→P4
      // handoff underneath it, whose RX pool exhausted and ASSERTED the board
      // one second into the first pull (`sdio_rx_get_buffer (*buf)`,
      // 2026-07-31 12:06). 2 KB per 15 ms ≈ 133 KB/s keeps at most a couple
      // of segments in flight while still beating playback rate 4x.
      {
        // IPS10 still has internal lwIP/SDIO pressure despite the PSRAM pool:
        // an 8 KB burst drove its minimum heap to 2 KB in repeated voice tests.
        // 1 KB / 20 ms stays ahead of 16 kHz PCM playback (32 KB/s). Firmware
        // streams after a short prebuffer, so it need not wait for a full reply.
        const CHUNK = board === 'ips_10' ? 1024 : 8192;
        const GAP_MS = board === 'ips_10' ? 20 : 10;
        let off = 0;
        const writeNext = (): void => {
          if (res.destroyed) return;
          if (off >= staged.pcm.length) { res.end(); return; }
          const end = Math.min(off + CHUNK, staged.pcm.length);
          // End with the final paced chunk: the board closes as soon as it
          // receives Content-Length bytes, before another timer could fire.
          if (end === staged.pcm.length) { res.end(staged.pcm.subarray(off, end)); return; }
          res.write(staged.pcm.subarray(off, end));
          off = end;
          setTimeout(writeNext, GAP_MS).unref?.();
        };
        writeNext();
      }
      return;
    }
    // ===== Serial suspend / resume (USB flashing) =====
    // Both sit BEHIND the normal auth gate — `isAuthorizedHttpRequest()` treats
    // same-machine as authenticated, which is exactly the audience here, so
    // this adds no standing unauthenticated route. The one always-on pre-auth
    // route is still `GET /health`.
    //
    // `agentdeck esp32 flash` calls suspend, flashes, and calls resume in a
    // `finally`. Neither call is load-bearing on its own: expiry is enforced
    // when the lease is READ, so a CLI that is killed mid-flash recovers with
    // nothing running.
    if (req.method === 'POST' && pathname === '/esp32/serial/suspend') {
      (async () => {
        const body = await readJsonBody(req);
        const seconds = clampLeaseSeconds(body.seconds ?? 120);
        const lease = writeLease({
          until: Date.now() + seconds * 1000,
          reason: typeof body.reason === 'string' ? body.reason : 'usb flash',
          pid: typeof body.pid === 'number' ? body.pid : undefined,
          board: typeof body.board === 'string' ? body.board : undefined,
        });
        // The lease file is the authority and it is already on disk, so the
        // ack does NOT wait for the release: every poll cycle checks the
        // lease before opening, so no port can be re-opened in the gap. The
        // #327 phase-4 run measured a suspend call starved past its whole
        // 10 s budget under host load ~400 with the ack queued BEHIND the
        // release work — the flasher timed out, the release landed anyway,
        // and the ports sat released with nobody tracking a resume. Ack
        // first, release on the next tick.
        const released = esp32ConnectionCount();
        setImmediate(() => {
          releaseESP32SerialPorts(`flash lease (${lease.board ?? 'usb flash'})`);
        });
        return { ok: true, until: lease.until, seconds, released };
      })().then((result) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
      }).catch((err) => {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
      });
      return;
    }
    if (req.method === 'POST' && pathname === '/esp32/serial/resume') {
      // Idempotent by contract: resuming when nothing is suspended is a
      // success. The CLI calls this from a `finally`, where it may well run
      // after the lease has already expired on its own.
      const was = readLease();
      clearLease();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, wasSuspended: was !== null }));
      return;
    }
    // ===== ESP32 WiFi credentials =====
    // Loopback plus the token as a bearer, like /integrations/zai: the WiFi
    // password never crosses the LAN. The macOS app's Wi-Fi sheet and
    // `agentdeck wifi-setup` call this on whichever daemon holds the port; the
    // Swift daemon answers in the same shape (esp32-wifi-setup.ts).
    if (pathname === '/esp32/wifi' && (req.method === 'GET' || req.method === 'POST')) {
      const respond = (result: { status: number; body: Record<string, unknown> }) => {
        res.writeHead(result.status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(result.body));
      };
      if (!wifiSetupAuthorized(req.socket.remoteAddress, req.headers.authorization, validateToken)) {
        respond(wifiSetupRefusal());
        return;
      }
      if (req.method === 'GET') {
        respond(wifiSetupStatus(esp32WifiSetupDeps()));
        return;
      }
      req.setTimeout(10_000, () => req.destroy());
      readWifiSetupBody(req).then((bytes) => {
        req.setTimeout(0);
        const body = parseWifiSetupBody(bytes);
        if (!body.ok) {
          respond({ status: 400, body: { ok: false, error: 'invalid-body' } });
          return;
        }
        const result = applyWifiSetup(body.value, esp32WifiSetupDeps());
        if (result.status === 200) {
          const boards = (result.body.boards as Array<{ sent: boolean }>);
          log(`[agentdeck] ESP32 WiFi credentials updated; provision sent to ${boards.filter((b) => b.sent).length} of ${boards.length} serial board(s)`);
        }
        respond(result);
      }).catch(() => {
        // Dropped by the timeout or the drain bound: there is no one to answer.
        if (!res.headersSent && !res.destroyed) respond({ status: 400, body: { ok: false, error: 'invalid-body' } });
      });
      return;
    }
    if (req.method === 'GET' && pathname === '/esp32/serial/status') {
      const lease = readLease();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        suspended: lease !== null,
        until: lease?.until,
        board: lease?.board,
        ports: getESP32Ports(),
      }));
      return;
    }
    // Persisted layout switch (T-Display-S3-Pro portrait Pocket ↔ landscape
    // strip). Same-machine is authenticated; LAN callers need the token.
    if (req.method === 'POST' && pathname === '/esp32/orientation') {
      (async () => {
        const body = await readJsonBody(req);
        const target = typeof body.target === 'string' ? body.target : '';
        const layout = parseEsp32Layout(body.layout);
        return deliverOrientation(target, layout, {
          serialPortFor: (t) => {
            const matches = getESP32DeviceInfo().filter((d) =>
              d.port === t || (d.board && canonicalBoardId(d.board) === canonicalBoardId(t)));
            if (matches.length > 1) {
              throw new OrientationRequestError(`Target "${t}" is ambiguous: ${matches.map((m) => m.port).join(', ')}`);
            }
            return matches[0]?.port;
          },
          sendSerial: (port, event) => sendSerialJson(port, event as unknown as Record<string, unknown>),
          sendWifi: (t, event) => {
            const { key, ws } = findWifiOtaTarget(t);
            core.wsServer.sendTo(ws, event);
            return key;
          },
        });
      })().then((result) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
      }).catch((err) => {
        const status = err instanceof OrientationRequestError || err instanceof SyntaxError ? 400 : 404;
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
      });
      return;
    }
    if (req.method === 'POST' && pathname === '/esp32/ota') {
      // A remote bearer does not authorize reads from the daemon's filesystem.
      if (!localOwner) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'local_operator_required' }));
        return;
      }
      (async () => {
        const body = await readJsonBody(req);
        if (ownerStopping) throw new SurfaceProtocolError(503, 'daemon_stopping', 'Daemon stopping');
        const target = typeof body.target === 'string' ? body.target : '';
        const firmwarePath = typeof body.firmwarePath === 'string' ? body.firmwarePath : '';
        if (!target || !firmwarePath) {
          throw new Error('target and firmwarePath are required');
        }
        // Pull-OTA staging: remember the build; the board installs it on its
        // next feed pull (no live WS needed). Product-aware stages live in an
        // exact productId + board + updateChannel namespace.
        if (body.stage === true) {
          const tupleValues = [body.productId, body.board, body.updateChannel];
          const tuplePresent = tupleValues.filter((value) => typeof value === 'string' && value.length > 0).length;
          if (tuplePresent !== 0 && tuplePresent !== 3) {
            throw new SurfaceProtocolError(400, 'surface_stage_identity_incomplete', 'productId, board, and updateChannel are required together');
          }
          if (tuplePresent === 0 && (target === 'xteink_x3' || target === 'xteink_x4')) {
            throw new SurfaceProtocolError(400, 'surface_stage_identity_required', 'XTeink pull OTA requires productId, board, and updateChannel');
          }
          const identity = tuplePresent === 3 ? {
            productId: String(body.productId), board: String(body.board), updateChannel: String(body.updateChannel),
          } : undefined;
          return { ok: true, staged: true, ...stageEsp32Fw(target, firmwarePath, identity) };
        }
        return performWifiEsp32Ota(core, target, firmwarePath);
      })().then((result) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
      }).catch((err) => {
        debug('HTTP', `Request failed: ${String(err)}`);
        const status = err instanceof SurfaceProtocolError ? err.status : 500;
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(err instanceof SurfaceProtocolError
          ? { ok: false, ...surfaceErrorBody(err) }
          : { ok: false, error: 'Firmware update failed' }));
      });
      return;
    }
    // ===== Pull OTA (feed-carried) — staged firmware download =====
    // The board saw `fw: {size, md5}` on its feed pull and fetches the image
    // here. Auth mirrors the feed routes (LAN needs the pairing token).
    if (req.method === 'GET' && pathname === '/esp32/fw') {
      const ip = req.socket.remoteAddress ?? '';
      if (!isLocalConnection(ip)) {
        const token = parsedUrl.searchParams.get('token') ?? '';
        if (!validateToken(token)) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Unauthorized — token required for firmware download' }));
          return;
        }
      }
      let surfaceIdentity;
      try {
        surfaceIdentity = parseHttpSurfaceIdentity(req.headers, 'ota.feed');
        if (surfaceIdentity) validateSurfaceQueryTuple(surfaceIdentity, parsedUrl.searchParams);
      } catch (err) {
        if (err instanceof SurfaceProtocolError) {
          res.writeHead(err.status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(surfaceErrorBody(err)));
          return;
        }
        throw err;
      }
      const preferredIp = preferredPullOtaIp(ip, req.socket.localAddress ?? '');
      if (preferredIp) {
        const port = req.socket.localPort ?? 9120;
        const redirectBoard = surfaceIdentity?.board ?? parsedUrl.searchParams.get('board') ?? 'unknown';
        log(`[agentdeck] pull-OTA path redirect: ${redirectBoard} (${ip}) via ${preferredIp}`);
        res.writeHead(307, {
          Location: `http://${preferredIp}:${port}${parsedUrl.pathname}${parsedUrl.search}`,
          'Cache-Control': 'no-store',
        });
        res.end();
        return;
      }
      const board = surfaceIdentity?.board ?? parsedUrl.searchParams.get('board') ?? '';
      const hasProductQuery = parsedUrl.searchParams.has('productId') || parsedUrl.searchParams.has('updateChannel');
      if (!surfaceIdentity && hasProductQuery) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'surface_identity_required', message: 'Product-aware OTA requires all Surface identity headers' }));
        return;
      }
      const otaIdentity = surfaceIdentity ? {
        productId: surfaceIdentity.productId,
        board: surfaceIdentity.board,
        updateChannel: surfaceIdentity.updateChannel,
      } : undefined;
      const staged = otaIdentity
        ? stagedFwByIdentity.get(otaIdentityKey(otaIdentity))
        : legacyStagedFwByBoard.get(board);
      if (!staged) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'firmware_not_staged', message: otaIdentity
          ? `Nothing staged for ${otaIdentity.productId}/${board}/${otaIdentity.updateChannel}`
          : `Nothing staged for legacy board "${board}"` }));
        return;
      }
      try {
        const firmware = readFileSync(staged.firmwarePath);
        // Resumable download: `?from=<offset>` serves the remainder. A 5 MB
        // image over a marginal link never survives one connection (this
        // bridge host's two-NICs-on-one-subnet setup black-holes full-MTU
        // segments in one direction, and a restart-from-zero download can
        // never converge there). The device appends whatever arrives and
        // re-asks from where it stopped, so partial transfers accumulate.
        const fromRaw = Number(parsedUrl.searchParams.get('from') ?? 0);
        const limitRaw = parsedUrl.searchParams.has('limit')
          ? Number(parsedUrl.searchParams.get('limit')) : undefined;
        const { from, body } = pullOtaSegment(firmware, fromRaw, limitRaw);
        log(`[agentdeck] pull-OTA download: ${board} (${ip}) ← ${body.length} bytes`
          + (from > 0 ? ` (resume from ${from}/${firmware.length})` : ''));
        // Early Pocket Daily builds persisted partial bodies but treated 206
        // as an error. Keep their private `?from=` resume convergent with a
        // 200 response; clients that explicitly negotiate ota.resume-206 get
        // the standards-shaped partial response. This is capability-gated,
        // not version-sniffed, so independent reader implementations have an
        // unambiguous migration path.
        const partialStatus = pullOtaResponseStatus(from, surfaceIdentity);
        res.writeHead(partialStatus, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(body.length),
          ...(from > 0
            ? { 'Content-Range': body.length > 0
              ? `bytes ${from}-${from + body.length - 1}/${firmware.length}`
              : `bytes */${firmware.length}` }
            : {}),
          'X-FW-MD5': staged.md5,
          'Cache-Control': 'no-store',
        });
        sendPullOtaBody(res, body);
      } catch (err) {
        debug('HTTP', `Request failed: ${String(err)}`);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Firmware download failed' }));
      }
      return;
    }
    // ===== Licensed learning-pack delivery — portable-reader/v1 =====
    if (req.method === 'GET' && pathname === LEARNING_PACK_PATH) {
      const ip = req.socket.remoteAddress ?? '';
      let surfaceIdentity;
      try {
        surfaceIdentity = parseHttpSurfaceIdentity(req.headers, 'learning.pack.read');
        if (!surfaceIdentity) {
          throw new SurfaceProtocolError(400, 'surface_identity_required',
            'Learning-pack delivery requires all Surface identity headers');
        }
        validateSurfaceQueryTuple(surfaceIdentity, parsedUrl.searchParams);
        if (surfaceIdentity.productId !== 'io.pocketdaily.reader') {
          throw new SurfaceProtocolError(409, 'surface_learning_product_mismatch',
            'This learning pack is registered for Pocket Daily Reader');
        }
      } catch (err) {
        if (err instanceof SurfaceProtocolError) {
          res.writeHead(err.status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(surfaceErrorBody(err)));
          return;
        }
        throw err;
      }
      if (!surfaceLearningPack) {
        res.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ error: 'learning_pack_unavailable' }));
        return;
      }
      if (!matchesLearningPackRequest(surfaceLearningPack,
        parsedUrl.searchParams.get('id'), parsedUrl.searchParams.get('version'))) {
        res.writeHead(404, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ error: 'learning_pack_not_found' }));
        return;
      }
      const preferredIp = preferredPullOtaIp(ip, req.socket.localAddress ?? '');
      if (preferredIp) {
        const routePort = req.socket.localPort ?? 9120;
        log(`[agentdeck] Surface path redirect: learning-pack ${surfaceIdentity.board} (${ip}) via ${preferredIp}`);
        res.writeHead(307, {
          Location: `http://${preferredIp}:${routePort}${parsedUrl.pathname}${parsedUrl.search}`,
          'Cache-Control': 'no-store',
          'Connection': 'close',
        });
        res.end();
        return;
      }
      log(`[agentdeck] learning-pack download: ${surfaceIdentity.board} (${ip})`
        + ` ← ${surfaceLearningPack.advert.id} v${surfaceLearningPack.advert.version}`);
      const requestedFrom = Number(parsedUrl.searchParams.get('from') ?? '0');
      const requestedLimitRaw = parsedUrl.searchParams.get('limit');
      const requestedLimit = requestedLimitRaw == null ? undefined : Number(requestedLimitRaw);
      const { from, body } = pullOtaSegment(surfaceLearningPack.bytes, requestedFrom, requestedLimit);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.pocketdaily.learning-pack',
        'Content-Length': String(body.length),
        ...(from > 0
          ? { 'Content-Range': body.length > 0
            ? `bytes ${from}-${from + body.length - 1}/${surfaceLearningPack.bytes.length}`
            : `bytes */${surfaceLearningPack.bytes.length}` }
          : {}),
        'X-Learning-Pack-MD5': surfaceLearningPack.advert.md5,
        'X-Learning-Pack-License': surfaceLearningPack.advert.licenseSpdx,
        'Cache-Control': 'no-store',
        'Connection': 'close',
      });
      res.end(body);
      return;
    }
    // ===== Licensed automatic font-pack delivery — portable-reader/v1 =====
    if (req.method === 'GET' && pathname === FONT_PACK_PATH) {
      const ip = req.socket.remoteAddress ?? '';
      let surfaceIdentity;
      try {
        surfaceIdentity = parseHttpSurfaceIdentity(req.headers, 'font.pack.read');
        if (!surfaceIdentity) {
          throw new SurfaceProtocolError(400, 'surface_identity_required',
            'Font-pack delivery requires all Surface identity headers');
        }
        validateSurfaceQueryTuple(surfaceIdentity, parsedUrl.searchParams);
        if (surfaceIdentity.productId !== 'io.pocketdaily.reader') {
          throw new SurfaceProtocolError(409, 'surface_font_product_mismatch',
            'This font pack is registered for Pocket Daily Reader');
        }
      } catch (err) {
        if (err instanceof SurfaceProtocolError) {
          res.writeHead(err.status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(surfaceErrorBody(err)));
          return;
        }
        throw err;
      }
      if (!surfaceFontPack) {
        res.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ error: 'font_pack_unavailable' }));
        return;
      }
      if (!matchesFontPackRequest(surfaceFontPack,
        parsedUrl.searchParams.get('id'), parsedUrl.searchParams.get('version'))) {
        res.writeHead(404, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ error: 'font_pack_not_found' }));
        return;
      }
      const preferredIp = preferredPullOtaIp(ip, req.socket.localAddress ?? '');
      if (preferredIp) {
        const routePort = req.socket.localPort ?? 9120;
        log(`[agentdeck] Surface path redirect: font-pack ${surfaceIdentity.board} (${ip}) via ${preferredIp}`);
        res.writeHead(307, {
          Location: `http://${preferredIp}:${routePort}${parsedUrl.pathname}${parsedUrl.search}`,
          'Cache-Control': 'no-store',
          'Connection': 'close',
        });
        res.end();
        return;
      }
      log(`[agentdeck] font-pack download: ${surfaceIdentity.board} (${ip})`
        + ` ← ${surfaceFontPack.advert.id} v${surfaceFontPack.advert.version}`);
      const requestedFrom = Number(parsedUrl.searchParams.get('from') ?? '0');
      const requestedLimitRaw = parsedUrl.searchParams.get('limit');
      const requestedLimit = requestedLimitRaw == null ? undefined : Number(requestedLimitRaw);
      const { from, body } = pullOtaSegment(surfaceFontPack.bytes, requestedFrom, requestedLimit);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.pocketdaily.cpfont',
        'Content-Length': String(body.length),
        ...(from > 0
          ? { 'Content-Range': body.length > 0
            ? `bytes ${from}-${from + body.length - 1}/${surfaceFontPack.bytes.length}`
            : `bytes */${surfaceFontPack.bytes.length}` }
          : {}),
        'X-Font-Pack-MD5': surfaceFontPack.advert.md5,
        'X-Font-Pack-License': surfaceFontPack.advert.licenseSpdx,
        'Cache-Control': 'no-store',
        'Connection': 'close',
      });
      res.end(body);
      return;
    }

    // ===== Card Feed pull sync (M6) — wake-sync-sleep battery clients =====
    // Auth mirrors /apme: local connections are free; anything else needs the
    // pairing token (?token=). Devices hold it from provisioning — since
    // issue #145 the daemon no longer hands it to unauthenticated LAN peers.
    // ===== Glance Frame (M8) — daemon-rendered pixels of the glance =====
    // The device-side glance renderer is the offline fallback; this is the
    // rich face. `?format=png` returns the exact dithered panel pixels, so a
    // browser preview IS the production frame (protocol.ts § Glance Frame).
    if (req.method === 'GET' && pathname === GLANCE_FRAME_PATH) {
      const ip = req.socket.remoteAddress ?? '';
      if (!isLocalConnection(ip)) {
        const token = parsedUrl.searchParams.get('token') ?? '';
        if (!validateToken(token)) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Unauthorized — token required for glance frame' }));
          return;
        }
      }
      let surfaceIdentity;
      try {
        surfaceIdentity = parseHttpSurfaceIdentity(req.headers, 'glance.read');
        if (surfaceIdentity) validateSurfaceQueryTuple(surfaceIdentity, parsedUrl.searchParams);
      } catch (err) {
        if (err instanceof SurfaceProtocolError) {
          res.writeHead(err.status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(surfaceErrorBody(err)));
          return;
        }
        throw err;
      }
      if (surfaceIdentity) {
        const preferredIp = preferredPullOtaIp(ip, req.socket.localAddress ?? '');
        if (preferredIp) {
          const port = req.socket.localPort ?? 9120;
          log(`[agentdeck] Surface path redirect: glance-frame ${surfaceIdentity.board} (${ip}) via ${preferredIp}`);
          res.writeHead(307, {
            Location: `http://${preferredIp}:${port}${parsedUrl.pathname}${parsedUrl.search}`,
            'Cache-Control': 'no-store',
            'Connection': 'close',
          });
          res.end();
          return;
        }
      }
      (async () => {
        const board = surfaceIdentity?.board ?? parsedUrl.searchParams.get('board') ?? 'xteink_x3';
        const preset = GLANCE_FRAME_BOARDS[canonicalBoardId(board)];
        const w = Number(parsedUrl.searchParams.get('w'));
        const h = Number(parsedUrl.searchParams.get('h'));
        const geometry = Number.isFinite(w) && Number.isFinite(h) && w >= 128 && h >= 128 && w <= 1600 && h <= 1600
          ? { width: Math.round(w), height: Math.round(h), landscape: w > h }
          : preset ?? GLANCE_FRAME_BOARDS.xteink_x3;
        const sessions = await core.buildSessionsSnapshot();
        const glance = buildGlance({
          sessions: sessions as unknown as SessionInfo[],
          usage: core.buildUsage() as UsageEvent,
          weather: await glanceWeather.get(parseWeatherSettings(loadDaemonSettings())),
          events: await glanceCalendar.get(parseCalendarSettings(loadDaemonSettings())),
        });
        const d = new Date();
        const serverHm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
        const frame = await renderGlanceFrame({ glance, serverHm, geometry });
        const headers = {
          'X-Frame-Width': String(frame.width),
          'X-Frame-Height': String(frame.height),
          'X-Frame-Sig': frame.sig,
          'Cache-Control': 'no-store',
        };
        // Conditional fetch, one layer down from the feed's deckSig: matching
        // sig → 304, no body, the panel keeps holding the frame it has.
        if (parsedUrl.searchParams.get('sig') === frame.sig) {
          res.writeHead(304, headers);
          res.end();
          return;
        }
        if (parsedUrl.searchParams.get('format') === 'png') {
          res.writeHead(200, { ...headers, 'Content-Type': 'image/png' });
          res.end(await frame.png());
          return;
        }
        res.writeHead(200, { ...headers, 'Content-Type': 'application/octet-stream' });
        res.end(frame.packed);
      })().catch((err) => {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
      });
      return;
    }
    if ((req.method === 'GET' && pathname === CARD_FEED_PATH)
      || (req.method === 'POST' && pathname === CARD_OUTBOX_PATH)) {
      const ip = req.socket.remoteAddress ?? '';
      if (!isLocalConnection(ip)) {
        const token = parsedUrl.searchParams.get('token') ?? '';
        if (!validateToken(token)) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Unauthorized — token required for card feed routes' }));
          return;
        }
      }
      let surfaceIdentity;
      try {
        surfaceIdentity = parseHttpSurfaceIdentity(req.headers,
          req.method === 'GET' ? 'feed.pull' : 'outbox.push');
        if (surfaceIdentity) validateSurfaceQueryTuple(surfaceIdentity, parsedUrl.searchParams);
      } catch (err) {
        if (err instanceof SurfaceProtocolError) {
          res.writeHead(err.status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(surfaceErrorBody(err)));
          return;
        }
        throw err;
      }
      // Redirect bodyless Feed GETs only. Pocket builds predating the explicit
      // POST replay support cannot follow a 307 Outbox response and stall the
      // whole Sync before Feed/OTA. Outbox is tiny and idempotency-keyed, so
      // serving it on the accepted local interface is both compatible and
      // safe; current clients still learn/promote the Wi-Fi origin from Feed.
      if (surfaceIdentity && req.method === 'GET') {
        const preferredIp = preferredPullOtaIp(ip, req.socket.localAddress ?? '');
        if (preferredIp) {
          const port = req.socket.localPort ?? 9120;
          log(`[agentdeck] Surface path redirect: ${pathname.slice(1)} ${surfaceIdentity.board} (${ip}) via ${preferredIp}`);
          res.writeHead(307, {
            Location: `http://${preferredIp}:${port}${parsedUrl.pathname}${parsedUrl.search}`,
            'Cache-Control': 'no-store',
            'Connection': 'close',
          });
          res.end();
          return;
        }
      }
      (async () => {
        if (req.method === 'GET') {
          const sessions = await core.buildSessionsSnapshot();
          const settings = loadDaemonSettings();
          pocketAutonomy.configure(parsePocketAutonomyConfig(settings));
          // Sleep-dashboard glance: provider quota + work wrap-up + weather.
          // Weather resolves from cache almost always (30 min window) and is
          // bounded by its own fetch timeout, so the pull stays fast.
          const glance = buildGlance({
            sessions: sessions as unknown as SessionInfo[],
            usage: core.buildUsage() as UsageEvent,
            weather: await glanceWeather.get(parseWeatherSettings(settings)),
            events: await glanceCalendar.get(parseCalendarSettings(settings)),
          });
          const now = Date.now();
          const pocketReader = usesPortableReaderProjection(surfaceIdentity, parsedUrl.searchParams);
          const includeWeatherOutlook = surfaceIdentity?.capabilities.includes('weather.snapshot.read') === true;
          const feedGlance = pocketReader ? projectPortableReaderGlance(glance, includeWeatherOutlook) : glance;
          const feed = buildCardFeed(sessions as unknown as SessionInfo[], now,
            [...(pocketReader ? pocketReaderModules : pocketCardModules), ...(dotHost ? [dotResultModule(dotHost.reports)] : [])], {
            glance: feedGlance,
            echoSig: parsedUrl.searchParams.get('sig') ?? undefined,
            includeSessions: !pocketReader,
          }) as CardFeedResponse & { fw?: { size: number; md5: string } & Partial<SurfaceOtaIdentity> };
          // Pull-OTA advert: rides full AND `unchanged` responses, so a
          // sleeping board learns about a staged build on any pull. Board
          // identity from the query (newer firmware) or the IP memory.
          const pullBoard = surfaceIdentity?.board ?? parsedUrl.searchParams.get('board') ?? boardForClientIp(ip);
          const otaIdentity = surfaceIdentity ? {
            productId: surfaceIdentity.productId,
            board: surfaceIdentity.board,
            updateChannel: surfaceIdentity.updateChannel,
          } : undefined;
          const fwAdvert = stagedFwAdvert(pullBoard ?? undefined, otaIdentity, surfaceIdentity?.clientVersion);
          if (fwAdvert) feed.fw = fwAdvert;
          if (!fwAdvert && surfaceLearningPack
            && surfaceIdentity?.productId === 'io.pocketdaily.reader'
            && surfaceIdentity.capabilities.includes('learning.pack.update')) {
            // The advert deliberately rides unchanged responses. It is omitted
            // during OTA-first bootstrap so the device installs firmware before
            // spending its battery/link budget on content bytes.
            feed.learningPack = surfaceLearningPack.advert;
          }
          if (!fwAdvert && surfaceFontPack
            && surfaceIdentity?.productId === 'io.pocketdaily.reader'
            && surfaceIdentity.capabilities.includes('font.pack.update')) {
            feed.fontPack = surfaceFontPack.advert;
          }
          const telemetry = parsePullTelemetry(parsedUrl.searchParams);
          if (applyPullOtaBootstrap(feed, fwAdvert !== undefined)) {
            // Do not make a weak-link X3 receive and parse a full content deck
            // before it can discover the resumable image. `unchanged` tells it
            // to retain the durable cards already on SD; after the update its
            // next ordinary pull receives the complete current deck.
            log(`[agentdeck] OTA-first Feed bootstrap: ${pullBoard ?? 'unknown'} (${ip})${telemetry.rssiDbm !== undefined ? ` rssi ${telemetry.rssiDbm}dBm` : ''}`);
          }
          if (ownerStopping) throw new SurfaceProtocolError(503, 'daemon_stopping', 'Daemon stopping');
          if (!feed.unchanged) pocketAutonomy.observeDelivery(feed.cards, now, pullBoard ?? undefined);
          await publishCheckpoint();
          // A sleeping client's whole visit is this one request: no body, no
          // board id, nothing pushed. Record it, because the gap between two
          // pulls is the only evidence that the timer wake fired at all.
          feedPulls.noteBoard(ip, pullBoard);
          if (surfaceIdentity) feedPulls.noteIdentity(ip, surfaceIdentity);
          log(`[agentdeck] ${formatFeedPull(feedPulls.record(ip, {
            cards: feed.cards.length,
            nextPullSec: feed.nextPullSec,
            unchanged: feed.unchanged === true,
            telemetry,
          }))}`);
          return feed;
        }
        const body = await readJsonBody(req);
        const board = typeof body.board === 'string' ? body.board : 'unknown';
        if (surfaceIdentity && board !== surfaceIdentity.board) {
          throw new SurfaceProtocolError(409, 'surface_outbox_board_mismatch', 'Outbox board does not match Surface identity');
        }
        // An outbox push is the one request that names the board — bind it to
        // the IP so the (anonymous) feed pulls that follow are attributable.
        if (board !== 'unknown') feedPulls.noteBoard(ip, board);
        if (surfaceIdentity) feedPulls.noteIdentity(ip, surfaceIdentity);
        const sessions = await core.buildSessionsSnapshot();
        if (ownerStopping) throw new SurfaceProtocolError(503, 'daemon_stopping', 'Daemon stopping');
        const result = applyOutboxDecisions(body as unknown as OutboxPushRequest, {
          sessions: sessions as unknown as SessionInfo[],
          isPendingRequest,
          dispatch: (cmd) => handleDeviceCommand(cmd as unknown as PluginCommand),
          modules: pocketCardModules,
          idempotency: outboxIdempotency,
        });
        pocketAutonomy.flush();
        await publishCheckpoint();
        const applied = result.results.filter((r) => r.status === 'applied').length;
        if (result.results.length > 0) {
          log(`[agentdeck] outbox push from ${board}: ${applied}/${result.results.length} applied`);
        }
        return result;
      })().then((payload) => {
        const body = JSON.stringify(payload);
        // A fixed length lets esp_http_client prove completion without relying
        // on a keep-alive chunk terminator. This is especially important when
        // the daemon host has Ethernet and Wi-Fi on the same LAN: the request
        // may arrive while a later return segment is lost on the competing
        // route. Portable-reader projection above normally keeps this body in
        // one TCP payload; Content-Length makes any short read fail explicitly.
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Content-Length': String(Buffer.byteLength(body)),
          'Cache-Control': 'no-store',
          'Connection': 'close',
        });
        res.end(body);
      }).catch((err) => {
        debug('HTTP', `Request failed: ${String(err)}`);
        const status = err instanceof SurfaceProtocolError ? err.status : 500;
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(err instanceof SurfaceProtocolError
          ? surfaceErrorBody(err)
          : { error: 'Device feed unavailable' }));
      });
      return;
    }
    if (req.method === 'GET' && pathname === '/display-state') {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(JSON.stringify(deviceDisplayState()));
      return;
    }
    if (req.method === 'GET' && pathname === '/diag') {
      void desktopApprovals.diagnostics().then(codexSharedAppServer => {
        const snap = core.stateMachine.getSnapshot();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          timestamp: new Date().toISOString(),
          sessionInfo: {
            state: snap.state,
            permissionMode: snap.permissionMode,
            suggestedPrompt: snap.suggestedPrompt,
            lastValidSuggestedPrompt: core.stateMachine.getLastValidSuggestedPrompt(),
            projectName: snap.projectName,
            modelName: snap.modelName,
            billingType: snap.billingType,
          },
          wsClients: core.wsServer.getClientCount(),
          // Codex observation backstops — which sessions each source believes in.
          // A session present here but absent from sessions_list means the ps
          // observer found it too and won, which is the expected steady state.
          passiveObserver: passiveSessionObserver.diagnostics(),
          apmeHistoryReader: apme?.historyReader?.diagnostics() ?? null,
          hookCodexSessions: hookCodexSessions.snapshot(),
          codexOtelThreads: codexOtel.snapshot(),
          codexSharedAppServer,
          pocketAutonomy: pocketAutonomy.diagnostics(),
          recentJournal: [],
          ptyTail: '',
          journalDir: join(homedir(), '.agentdeck'),
        }));
      }).catch(() => {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
      return;
    }
    if (req.method === 'GET' && pathname === '/pixoo/stream') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        'Access-Control-Allow-Origin': '*',
      });
      res.on('error', () => {}); // Prevent unhandled stream error on client disconnect

      const listener = (frame: Uint8Array) => {
        const bmp = rgbToBmp(frame, 64, 64);
        const b64 = bmp.toString('base64');
        try { res.write(`event: frame\ndata: ${b64}\n\n`); } catch { /* client gone */ }
      };
      onFrameRendered(listener);

      // Send current frame immediately
      const current = getLastFrame() ?? renderPreviewFrame();
      listener(current);

      // Heartbeat
      const heartbeat = setInterval(() => {
        try { res.write(':heartbeat\n\n'); } catch { /* */ }
      }, 30_000);

      req.on('close', () => {
        offFrameRendered(listener);
        clearInterval(heartbeat);
      });
      return;
    }
    if (req.method === 'GET' && pathname === '/pixoo/frame') {
      const sizeParam = parsedUrl.searchParams.get('size');
      const size: 11 | 32 | 64 = sizeParam === '11' ? 11 : sizeParam === '32' ? 32 : 64;
      const layout = parsedUrl.searchParams.get('layout') === 'micro' ? 'micro' : 'standard';
      // The frame cache holds the standard terrarium, so render micro fresh.
      const rgb = layout === 'micro'
        ? renderPreviewFrame(size, 'micro')
        : (getLastFrame(size) ?? renderPreviewFrame(size));
      const bmp = rgbToBmp(rgb, size, size);
      res.writeHead(200, {
        'Content-Type': 'image/bmp',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(bmp);
      return;
    }
    if (req.method === 'GET' && pathname === '/pixoo') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(pixooLiveHtml({ projectName: 'AgentDeck' }));
      return;
    }
    if (req.method === 'GET' && pathname === '/sse') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' });
      res.on('error', () => {}); // Prevent unhandled stream error on client disconnect
      res.write(`event: connected\ndata: {}\n\n`);
      req.on('close', () => {});
      return;
    }
    // Claude Code status-line relay — the installed status line POSTs Claude's
    // whole status document here and the daemon keeps only the subscription
    // windows (shared/src/claude-statusline.ts). Same-machine only: the
    // document names the session's cwd and transcript path, and no remote peer
    // has a reason to feed this daemon a quota reading.
    if (req.method === 'POST' && pathname === CLAUDE_STATUSLINE_ROUTE) {
      if (!localOwner) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized — same-machine only' }));
        return;
      }
      let body = '';
      req.on('data', (c: Buffer) => { body += c; if (body.length > 256_000) req.destroy(); });
      req.on('end', () => {
        let payload: unknown = null;
        try { payload = body ? JSON.parse(body) : null; } catch { /* malformed → no reading */ }
        const reading = parseClaudeStatusline(payload, Date.now());
        const outcome = reading ? core.applyClaudeStatusline(reading) : null;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ received: true, applied: outcome?.applied ?? false, broadcast: outcome?.broadcast ?? false }));
      });
      return;
    }
    // Hook endpoint — receives Claude Code hook POSTs at /hooks/:eventName.
    // Routes through APME collector the same way session bridge's hook-server does.
    if (req.method === 'POST' && pathname.startsWith('/hooks/')) {
      let eventName = pathname.slice('/hooks/'.length);
      const hermesAttention = isHermesAttentionEvent(eventName);
      if (hermesAttention && !localOwner) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Hermes attention requires a trusted local producer' }));
        return;
      }
      let body = '';
      req.on('data', (c: Buffer) => { body += c; if (body.length > 1_000_000) req.destroy(); });
      req.on('end', async () => {
        if (ownerStopping) { res.writeHead(503); res.end(''); return; }
        let approvalProbe: ReturnType<CodexApprovalProbes['begin']> | undefined;
        try {
        let json: Record<string, unknown> = {};
        try { json = body ? JSON.parse(body) : {}; } catch { /* ignore */ }
        if (hermesAttention) {
          // Keep display updates outside harness attribution, turn accounting
          // and control admission. The session tracker schedules the roster.
          const received = json !== null && typeof json === 'object' && !Array.isArray(json)
            && hermesSessions.note(eventName, json);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ received }));
          return;
        }
        // The hook shell's parent pid (`X-AgentDeck-Pid: $PPID` in the
        // installed snippet) — the only consent-free session→process link.
        // Carried inside the payload as `agentdeck_pid` so every consumer
        // downstream sees one shape; a payload that already names one wins.
        const pidHeader = req.headers['x-agentdeck-pid'];
        const headerPid = Number(Array.isArray(pidHeader) ? pidHeader[0] : pidHeader);
        if (Number.isInteger(headerPid) && headerPid > 1 && json.agentdeck_pid == null) {
          json.agentdeck_pid = headerPid;
        }
        // Codex device approval (opt-in): the hold handler's twin of the
        // notification, answered by the hold alone. The notification handler
        // owns ingestion; this payload carries no tool_use_id the replay guard
        // could pair, so ingesting it would record every approval twice.
        const holdHeader = req.headers[CODEX_APPROVAL_HOLD_HEADER];
        if (eventName === 'codex_permission_request' && holdHeader !== undefined) {
          await holdCodexApproval(json, Array.isArray(holdHeader) ? holdHeader[0] : holdHeader, res);
          return;
        }
        // Harness identity comes from the payload, not the endpoint (#490): a
        // Codex payload under an unprefixed name (`/hooks/Stop`) is the
        // `codex_*` event it is, and one Codex event instance delivered by two
        // hook commands is ingested once. Never let it reach the Claude path —
        // that minted a second `chat_response` under the Claude icon.
        const genericEventName = eventName;
        const harness = codexHookReplay.admit(eventName, json);
        if (harness.kind === 'drop') {
          debugThrottled('hooks', `codex-${harness.reason}`, 60_000,
            `Codex payload on /hooks/${genericEventName} not ingested (${harness.reason})`);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(genericEventName.startsWith('codex_') ? JSON.stringify({ received: true }) : '');
          return;
        }
        if (harness.rerouted) {
          // A Claude-shaped command that Codex ran echoes this body back to
          // Codex as hook output: every exit below answers it with nothing,
          // never with Claude's ack or a Claude steering decision.
          const endEmpty = res.end.bind(res) as (chunk: string) => typeof res;
          (res as unknown as { end: () => typeof res }).end = () => endEmpty('');
        }
        eventName = harness.eventName;
        if (eventName.startsWith('codex_') && typeof json.session_id === 'string') {
          const sid = json.session_id;
          const turn = codexApprovalTurnId(json);
          if (eventName === 'codex_permission_request') {
            if (codexApprovalProbes.isClosed(sid, turn)) {
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ received: true }));
              return;
            }
            approvalProbe = codexApprovalProbes.begin(sid);
          } else if (CODEX_TERMINAL_EVENTS.has(eventName)) {
            codexApprovalProbes.close(sid, turn);
          } else {
            codexApprovalProbes.invalidate(sid, codexHoldReleasedBy(eventName) || eventName === 'codex_session_start');
          }
        }
        // Generic `<agent>_background_*` hooks (and each agent's session-reset
        // and child-stop events) feed the shared background-work tracker. The
        // three background events mean nothing else, so they stop here.
        const backgroundOp = backgroundWorkHookOp(eventName, json);
        if (backgroundOp && applyBackgroundWorkHookOp(backgroundWork, backgroundOp, Date.now())) {
          core.maybeBroadcastSessionsList();
        }
        if (isBackgroundWorkHookEvent(eventName)) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ received: true }));
          return;
        }
        // Map PascalCase event names to snake_case for state machine + APME
        const eventMap: Record<string, string> = {
          SessionStart: 'session_start', SessionEnd: 'session_end',
          PreToolUse: 'tool_start', PostToolUse: 'tool_end',
          PostToolUseFailure: 'tool_failure',
          Stop: 'stop', UserPromptSubmit: 'user_prompt_submit',
          Notification: 'notification', PermissionRequest: 'permission_request',
        };
        const mapped = eventMap[eventName] ?? eventName;
        // Agent-prefixed lifecycle hooks (codex_* / opencode_*) reuse the
        // same observed-session pipeline as Claude's PascalCase hooks —
        // `boundary` is the agent-neutral semantic every block below keys
        // off. State-machine calls stay Claude-only (`mapped`): observed
        // codex/opencode *state* is owned by the passive observer's turn
        // semantics, not these hooks.
        // Reject unsupported/stale Hermes events before generic attribution. Older
        // Hermes callbacks must never invent Claude rows or resurrect a closed chat.
        if (eventName.startsWith('hermes_') && !hermesSessions.note(eventName, json)) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ received: false }));
          return;
        }
        const { boundary, agentType: hookAgentType } = classifyObservedHookEvent(eventName, mapped);
        if (localOwner && (ownerSocket || trustedOriginRequest(req))) {
          localOrigins.note(hookAgentType, json.session_id, boundary, headerPid, req.headers['x-agentdeck-iterm-session']);
        }
        if (hookAgentType === 'claude-code' && localOwner) {
          claudeInbox.note(json.session_id, Number(json.agentdeck_pid), req.headers['x-agentdeck-inbox'], json.transcript_path, boundary === 'session_end');
        }
        // A Codex/OpenCode Interrupt is the user's Ctrl+C: the turn ended with
        // no Stop, and the collector must not read it as a normal stop.
        if (/_interrupt$/.test(eventName)) json.interrupted = true;
        if (eventName === 'opencode_stop') {
          if (json.execution_outcome === 'interrupted') json.interrupted = true;
          if (json.execution_outcome === 'failed') json.aborted = true;
        }
        // Codex Desktop ambient-suggestions threads fire the user-global hooks
        // for prompts the user never typed. Drop them before any pipeline sees
        // them, and retract what the thread's `codex_session_start` (~90 ms
        // earlier, not yet identifiable) already created.
        const ambient = codexAmbientSessions.classify(eventName, json);
        if (ambient.ambient) {
          if (ambient.firstSeen && ambient.sessionId) {
            const sid = ambient.sessionId;
            log(`[agentdeck] Codex ${ambient.reason ?? 'background'} thread ${sid.slice(0, 8)}: not the user's work, its hooks are not recorded`);
            retractCodexThread(sid, 'ambient thread');
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ received: true, background: true }));
          return;
        }
        // A Claude Code background-job spare's startup SessionStart is a pool
        // process warming up, not a conversation: no row, no timeline, no run.
        const claudeBgRole = await claudeBackgroundRoleForHook(
          eventName, json, passiveSessionObserver.processes(), collectProcessInfo,
        );
        if (isClaudeSpareHook(json, claudeBgRole)) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ received: true, background: true }));
          return;
        }
        // A headless `codex exec` launched by another observed session is
        // that session's child, not a session: its hooks drive the parent's
        // subagent census (through the registry's lifecycle) and nothing
        // else. While its parent is still unresolved the hooks are held out
        // rather than let through — a row minted now would have to be
        // retracted in five seconds.
        if (eventName.startsWith('codex_')) {
          let verdict = codexExecChildren.noteHook(
            eventName, json, passiveSessionObserver.processes(), execChildPeers(),
          );
          // The table the observer holds is up to a scan old and a run that
          // started since is not in it. One fresh `ps` (tens of ms, once per
          // session) attaches the child before its first hook mints a row.
          if (verdict.wantsFreshTable) {
            const fresh = await collectProcessInfo().catch(() => [] as ProcInfo[]);
            if (fresh.length > 0) {
              verdict = codexExecChildren.noteHook(eventName, json, fresh, execChildPeers());
            }
          }
          if (verdict.childOnly) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ received: true, child: true }));
            return;
          }
        }
        const earlyHookSid = typeof json.session_id === 'string' && json.session_id
          ? json.session_id : 'daemon-hook';
        const earlyHookCwd = (typeof json.cwd === 'string' ? json.cwd
          : (typeof json.project_path === 'string' ? json.project_path : '')) || '';
        const earlyHookProject = hookPayloadProjectName(json, earlyHookCwd);
        if (claudeBackgroundTasks.note(eventName, json)) core.maybeBroadcastSessionsList();
        if (eventName.startsWith('codex_') && codexBackgroundTerminals.note(eventName, json)) {
          core.maybeBroadcastSessionsList();
        }
        const childResult = subagentTimeline?.handle({
          eventName,
          payload: json,
          sessionId: earlyHookSid,
          agentType: hookAgentType,
          projectName: earlyHookProject,
        });
        // A child starting or stopping is the ONLY thing that moves a parent's
        // `subagents` block, and it moves nothing else — the parent's own state
        // is untouched by design. Without this rebroadcast the census would sit
        // stale until some unrelated event happened to refresh the list, which
        // for an idle parent waiting on eight children is never.
        if (childResult?.censusChangedFor) {
          core.broadcastSessionsList().catch(() => {});
        }
        if (childResult?.sampleEvent) {
          apme?.collector.noteSubagentLifecycle(earlyHookSid, childResult.sampleEvent);
        }
        if (childResult?.infoEvent) {
          apme?.collector.noteInfo(earlyHookSid, childResult.infoEvent);
        }
        const childHook = childResult?.childOnly === true;
        if (childHook) {
          // Child activity is observation-only. Never let child PreToolUse
          // reach the parent's approval, STOP, state, or APME paths.
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(eventName === 'PreToolUse' || eventName === 'Stop'
            ? ''
            : JSON.stringify({ received: true }));
          return;
        }
        if (typeof json.session_id === 'string' && !eventName.includes('_')
          && !claudeAttentionLifecycle.admit(eventName === 'Notification'
            && isPermissionNotification(typeof json.notification_type === 'string' ? json.notification_type : undefined,
              typeof json.message === 'string' ? json.message : '') ? 'PermissionNotification' : eventName, json.session_id)) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(eventName === 'PreToolUse' || eventName === 'Stop' ? '' : JSON.stringify({ received: true }));
          return;
        }
        // After child-only filtering and before any state-machine broadcast.
        if (hookClaudeSessions.note(eventName, json)) core.maybeBroadcastSessionsList();
        const hookTimelineEntry = claudeHookTimelineEntry(eventName, json);
        if (hookTimelineEntry) core.bridgeTimeline.addEntry(hookTimelineEntry);
        // Hook-derived Codex session rows. Placed after the child-hook return so
        // subagent lifecycle never drives the parent row, and kept independent
        // of the state machine: this only decides whether a Codex the process
        // scan can't see still has a session. See bridge/src/hook-codex-sessions.ts.
        if (eventName.startsWith('codex_')) {
          hookCodexSessions.note(eventName, {
            sessionId: typeof json.session_id === 'string' ? json.session_id : undefined,
            cwd: earlyHookCwd || undefined,
            projectName: earlyHookProject,
            toolName: typeof json.tool_name === 'string' ? json.tool_name : undefined,
          });
          // Codex PermissionRequest precedes reviewer routing: an explicit
          // user setting is required to claim a human wait. Automatic or
          // unknown reviewers get no prompt; confirmed human prompts use the
          // terminal. Any later lifecycle hook on the session ends the wait:
          // an approval runs the tool (tool_start/tool_end), a denial or
          // Ctrl+C ends the turn (stop/interrupt), a new prompt supersedes it.
          const codexSid = typeof json.session_id === 'string' ? json.session_id : '';
          const reviewer = eventName === 'codex_permission_request' ? await codexApprovalReviewerForHook(json) : undefined;
          const heldRequestId = codexSid ? codexApprovalHolds.requestIdFor(codexSid) : undefined;
          if (eventName === 'codex_permission_request' && !approvalProbe?.current()) {
            // A later lifecycle hook overtook the read. Never resurrect its wait.
          } else if (codexSid && heldRequestId) {
            // A held device approval owns the prompt until it is released: a
            // parallel call's notification or tool hooks must not swap the
            // question under its button. Only the end of the turn it waits
            // in releases it early (the hook is likely gone with the turn).
            if (codexHoldReleasedBy(eventName)) {
              codexApprovalHolds.end(codexSid);
              passPending(heldRequestId);
            }
          } else if (codexSid) {
            if (eventName === 'codex_permission_request' && codexApprovalNeedsHuman(reviewer)) {
              // `sticky`: the transcript-recency drop is a Claude ESC heuristic;
              // a Codex rollout may be appended while the approval waits, and
              // the explicit hook clears below already end this wait.
              setAwaitingOverlay(codexSid, buildCodexPermissionQuestion(json), undefined, { sticky: true });
              core.broadcastSessionsList().catch(() => {});
            } else if (getAwaitingOverlay(codexSid)?.kind === 'permission') {
              if (clearAwaitingOverlay(codexSid)) core.broadcastSessionsList().catch(() => {});
            }
          }
        }
        // OpenCode observed rows: the process scan keys them by PID and knows
        // nothing about turns or permissions; the observer plugin's hooks key
        // by OpenCode session id and carry both. See hook-opencode-sessions.ts.
        if (eventName.startsWith('opencode_')) {
          hookOpenCodeSessions.note(eventName, {
            pid: typeof json.agentdeck_pid === 'number' ? json.agentdeck_pid : undefined,
            sessionId: typeof json.session_id === 'string' ? json.session_id : undefined,
            cwd: earlyHookCwd || undefined,
            projectName: earlyHookProject,
            toolName: typeof json.tool_name === 'string' ? json.tool_name : undefined,
            permissionId: typeof json.permission_id === 'string' ? json.permission_id : undefined,
            observerOnly: json.observer_only === true,
            questionId: typeof json.question_id === 'string' ? json.question_id : undefined,
            questions: json.questions,
            questionAnswerable: json.question_answerable === true,
            replyFailed: json.reply_failed === true,
            title: typeof json.title === 'string' ? json.title : undefined,
          });
        }
        // State machine. The hub's global frame is stamped by whoever moved the
        // machine (hub-state-identity.ts): an observed session's hook labels
        // the broadcasts it causes with that session, never with the Gateway.
        const drivesMachine = mapped === 'session_start' || mapped === 'session_end'
          || mapped === 'user_prompt_submit' || mapped === 'stop'
          || mapped === 'tool_start' || mapped === 'tool_end';
        if (drivesMachine) {
          hubDriver.noteHook({
            sessionId: earlyHookSid === 'daemon-hook' ? undefined : earlyHookSid,
            agentType: hookAgentType,
            projectName: earlyHookProject,
          });
        }
        if (mapped === 'session_start') core.stateMachine.handleHookEvent('SessionStart', json);
        else if (mapped === 'session_end') {
          // One session ending is not the hub losing every session (#545).
          const endedSid = earlyHookSid === 'daemon-hook' ? undefined : earlyHookSid;
          if (!hubDriver.hasOtherLiveHookSession(endedSid)) core.stateMachine.handleHookEvent('SessionEnd', json);
        } else if (mapped === 'user_prompt_submit') core.stateMachine.handleHookEvent('UserPromptSubmit', json);
        else if (mapped === 'stop') core.stateMachine.handleHookEvent('Stop', json);
        else if (mapped === 'tool_start') {
          core.stateMachine.handleHookEvent('PreToolUse', json);
        } else if (mapped === 'tool_end') {
          core.stateMachine.handleHookEvent('PostToolUse', json);
        }
        // The ended session's identity must not ride on later broadcasts.
        if (mapped === 'session_end' && earlyHookSid !== 'daemon-hook') hubDriver.noteSessionEnd(earlyHookSid);
        // Per-session awaiting overlay for observed/direct-`claude` sessions.
        // Permission prompts are Notification-driven and display-only.
        // The legacy PreToolUse permission gate stays passive.
        // AskUserQuestion is different: its PreToolUse payload already carries
        // question/options/tool_use_id, so preserve that structured lifecycle
        // as awaiting_option until the matching PostToolUse/Failure. This avoids
        // both the generic "Claude needs your permission" downgrade and the
        // transcript-mtime false resolution that affected a live 17-minute
        // choice wait. No requestId is fabricated: observed surfaces remain
        // respond-in-terminal only.
        const claudeSid = typeof json.session_id === 'string' ? json.session_id : undefined;
        if (claudeSid) {
          const toolName = typeof json.tool_name === 'string' ? json.tool_name : '';
          const toolUseId = typeof json.tool_use_id === 'string' ? json.tool_use_id : undefined;
          const toolInput = (json.tool_input && typeof json.tool_input === 'object')
            ? json.tool_input as Record<string, unknown> : undefined;
          if (mapped === 'permission_request') {
            // Observation only: this event also precedes automatic hook/SDK
            // decisions and headless denials. Notification confirms a human wait.
            if (setPermissionRequestOverlay(claudeSid, buildGateQuestion(toolName, toolInput), isPendingRequest)) {
              core.broadcastSessionsList().catch(() => {});
            }
          } else if (mapped === 'notification') {
            const message = typeof json.message === 'string' ? json.message : '';
            const notificationType = typeof json.notification_type === 'string' ? json.notification_type : undefined;
            if (isPermissionNotification(notificationType, message)) {
              // A genuine terminal prompt appeared — recent undecided gate
              // releases were real prompts, so nothing gets learned as
              // auto-approved (observed-steering learner).
              notePermissionPromptShown(claudeSid);
              // AskUserQuestion emits this generic permission notification
              // several seconds after its structured PreToolUse, a held gate
              // owns its requestId, and PermissionRequest already showed this
              // prompt with its tool. Never replace any of them.
              if (setPermissionNotificationOverlay(claudeSid, message, isPendingRequest)) {
                // Broadcast immediately rather than waiting for the 2s debounce
                // or the 5s observer tick, so the prompt surfaces within one frame.
                core.broadcastSessionsList().catch(() => {});
              }
            }
          } else if (mapped === 'tool_start' && toolName === 'AskUserQuestion') {
            if (setAskUserQuestionOverlay(claudeSid, toolUseId, toolInput)) {
              debug('daemon', `AskUserQuestion awaiting_option set: sid=${claudeSid} tool=${toolUseId ?? 'unknown'}`);
              core.broadcastSessionsList().catch(() => {});
            }
          } else if (
            mapped === 'tool_start' || mapped === 'tool_end' || mapped === 'tool_failure' ||
            mapped === 'user_prompt_submit' || mapped === 'stop' ||
            mapped === 'session_start' || mapped === 'session_end'
          ) {
            // Steering lifecycle: a PostToolUse right after an undecided gate
            // release (no permission_prompt Notification in between) means
            // Claude auto-approved the call — learn the signature so it is
            // never held again this session. User prompt / session end clear
            // pending STOP + queued directives (the user took over).
            if (mapped === 'tool_end') {
              noteToolEnd(claudeSid, toolName || undefined, toolUseId);
            } else if (mapped === 'user_prompt_submit') {
              if (clearOnUserPrompt(claudeSid)) core.broadcastSessionsList().catch(() => {});
            } else if (mapped === 'session_end') {
              clearSteeringSession(claudeSid);
              pendingAskGateBySession.delete(claudeSid);
              injectionGuardUntil.delete(claudeSid);
              askPressGuardUntil.delete(claudeSid);
            }

            const currentOverlay = getAwaitingOverlay(claudeSid);
            let cleared = false;
            if (
              (mapped === 'tool_end' || mapped === 'tool_failure') &&
              toolName === 'AskUserQuestion'
            ) {
              cleared = clearAskUserQuestionOverlay(claudeSid, toolUseId);
              if (cleared) {
                debug('daemon', `AskUserQuestion awaiting_option cleared by ${eventName}: sid=${claudeSid} tool=${toolUseId ?? 'unknown'}`);
              }
            } else if (
              mapped === 'user_prompt_submit' || mapped === 'stop' ||
              mapped === 'session_start' || mapped === 'session_end'
            ) {
              // Authoritative turn/session boundary supersedes every overlay.
              cleared = clearAwaitingOverlay(claudeSid);
            } else if (currentOverlay?.kind !== 'option') {
              // Permission overlay: any subsequent tool hook means the prompt
              // was answered. Held gates are owned by their resolver and must
              // survive unrelated parallel tool hooks.
              const gateStillPending = Boolean(
                currentOverlay?.requestId && isPendingRequest(currentOverlay.requestId)
              );
              if (!gateStillPending) cleared = clearAwaitingOverlay(claudeSid);
            }
            if (cleared) {
              core.broadcastSessionsList().catch(() => {});
            }
          }
        }
        // Observed-session activity log. Managed sessions relay their timeline
        // from the session bridge (AGENTDECK_PORT routes their hooks there),
        // but direct `claude`/`codex` runs only reach the daemon through these
        // hooks — without emitting here the daemon timeline (device ticker,
        // Android/Apple lists) goes silent whenever no managed session runs.
        //
        // Task GROUPING is fully hook-driven and TTY-independent: the boundary
        // state machine keys only off `user_prompt_submit` / `session_end` /
        // `/clear`, so it never depends on parsing the agent's terminal output
        // and stays stable across agent CLI UI changes. Per-tool rows are still
        // suppressed here (they drowned the glance surfaces); the `task_start` /
        // `task_end` headers + taskId-tagged `chat_start` rows now carry the
        // work-unit structure.
        //
        // Real per-session id shared by the collector, fallback, and the
        // chat_start row. Concurrent direct `claude`/`codex` runs must NOT
        // collapse onto one bucket: a shared id interleaves their turns into a
        // single task and lets one session's `session_end` tear down another's
        // run mapping. Falls back to a stable id only when a hook omits it.
        const hookSid = typeof json.session_id === 'string' && json.session_id
          ? json.session_id : 'daemon-hook';
        // Liveness marker for the delayed orphan-chat reaper: a session that
        // posts ANY hook after daemon startup is alive, and its open turn
        // (even one persisted before the restart) must not be force-closed.
        hookSessionsSeen.add(hookSid);
        hookSessionLastSeenAt.set(hookSid, Date.now());
        if (typeof json.agentdeck_pid === 'number' && Number.isSafeInteger(json.agentdeck_pid) && json.agentdeck_pid > 0) {
          ciWaitOwners.set(hookSid, json.agentdeck_pid);
        }

        if (ciWaits.note(hookSid, eventName.endsWith('interrupt') ? 'interrupt' : boundary, json, Date.now())) {
          const wait = ciWaits.snapshot(hookSid, Date.now());
          core.bridgeTimeline.addEntry({ ts: Date.now(), type: 'scheduled',
            raw: wait ? 'CI wait requested' : 'CI wait ended · result unconfirmed',
            sessionId: hookSid, agentType: hookAgentType, summaryKind: 'none' });
          core.broadcastSessionsList().catch(() => {});
        }

        // Missed-Stop recovery for observed Claude sessions. Fed the raw
        // PascalCase event name — the watchdog's vocabulary is Claude's, and
        // its transcript probe reads Claude's JSONL, so only Claude sessions
        // are admitted (Codex/OpenCode carry their own turn-end signals).
        // A synthetic Stop re-enters here as a normal hook and disarms the
        // watchdog exactly like the real one would.
        if (hookAgentType === 'claude-code') {
          observedStopWatchdogs.noteHookEvent(hookSid, eventName, json);
        }
        // Claude hooks carry `cwd` (the worktree dir), not project_name/path —
        // capture it so APME runs are attributable to a specific worktree.
        const hookCwd = (typeof json.cwd === 'string' ? json.cwd
          : (typeof json.project_path === 'string' ? json.project_path : '')) || '';
        const hookProject = hookPayloadProjectName(json, hookCwd);
        const hookMessage = json.message as Record<string, unknown> | undefined;
        // Prompt shapes: Claude `{prompt}` / `{message:{content}}`; some Codex
        // builds send `{user_prompt}` (same fallback chain as codex-hook.ts).
        // Command XML envelopes (`<command-name>/merge</command-name>` …)
        // collapse to their "/merge args" form so a slash-command turn reads
        // as the command the user typed, not an XML blob.
        const hookPromptText = normalizeCommandPrompt(
          typeof json.prompt === 'string' ? json.prompt
            : (typeof hookMessage?.content === 'string' ? hookMessage.content
              : (typeof json.user_prompt === 'string' ? json.user_prompt : '')));
        const isClearBoundary = boundary === 'user_prompt_submit' && /^\s*\/clear\s*$/i.test(hookPromptText);

        // Session ended with a turn still open (the user interrupted the turn
        // then exited, or the process was torn down before its Stop could
        // fire): close the row honestly so dashboards stop the spinner instead
        // of showing "in progress" forever. Runs BEFORE the collector so the
        // interrupted chat_end sorts above the session_end task_end row.
        // Mirrors the Swift daemon's session_end force-close (`hasOpenTurn`
        // → interrupted chat_end).
        if (boundary === 'session_end') {
          // Every child the session had ends with it — a lost SubagentStop
          // must not pin "+N" on a row that no longer exists.
          subagentTimeline?.forget(hookSid);
          coordination.forget(hookSid);
          const rows = core.bridgeTimeline.getChatRowsForSession(hookSid);
          let lastStart: TimelineEntry | undefined;
          let lastCompletionTs = 0;
          for (const row of rows) {
            if (row.type === 'chat_start') lastStart = row;
            else if (row.type === 'chat_response' || row.type === 'chat_end') {
              lastCompletionTs = Math.max(lastCompletionTs, row.ts);
            }
          }
          if (lastStart && lastStart.ts > lastCompletionTs) {
            const now = Date.now();
            const durS = Math.max(0, Math.round((now - (lastStart.startedAt ?? lastStart.ts)) / 1000));
            core.bridgeTimeline.addEntry({
              ts: now, type: 'chat_end',
              raw: `Interrupted · ${formatDurationSec(durS)}`,
              summaryKind: 'none',
              sessionId: hookSid,
              agentType: hookAgentType,
              startedAt: lastStart.startedAt ?? lastStart.ts,
              endedAt: now,
              ...(lastStart.taskId ? { taskId: lastStart.taskId } : {}),
              ...(hookProject ? { projectName: hookProject } : {}),
            } as TimelineEntry);
          }
        }

        // ── APME collector (task/turn segmentation) ──
        if (apme) {
          if (isClearBoundary) {
            // `/clear` closes the active task + run and opens a fresh run, so
            // the next prompt starts a new task 0 — the work-unit boundary.
            apme.collector.splitRun(hookSid, hookCwd || undefined);
          } else {
            // Lazy openRun: open a run when a turn-STARTING hook arrives with no
            // active run — either a normal `session_start`, or (crucially) the
            // first `user_prompt_submit` when `session_start` was missed/late.
            // Without this, `ingestHook` no-ops for want of a run, which is
            // exactly why direct-`claude` timelines showed zero task headers
            // (every follow-up looked like a new top-level chat). Gating on
            // start/prompt avoids two hazards: a stray post-`session_end` tool /
            // stop hook won't spawn a phantom run, and a late `session_start`
            // arriving after a lazy open won't double-open (the run already
            // exists → skip).
            // A window whose conversation moved to a background job never
            // posts SessionEnd; the job's start is that identity's close (the
            // observer hides the parked row from the session file's
            // `parkedJobId`). Finished, not abandoned — the reaper would say so.
            // Only on the window's own record: a fork alone may leave the
            // original working, and closing that run would drop its turn.
            const parkedSid = parkedClaudeSessionId(json, claudeBgRole);
            if (parkedSid && apme.collector.getRunId(parkedSid) && isParkedClaudeSession(parkedSid) === true) {
              apme.collector.ingestHook(parkedSid, 'session_end', { session_id: parkedSid, reason: 'moved_to_background' });
              apme.collector.closeRun(parkedSid);
            }
            const recovered = boundary === 'stop' && hookAgentType === 'codex-cli'
              && !apme.collector.getRunId(hookSid) && json.synthetic_stop !== true
              ? codexHandoverPrompt(hookSid, observationStartedAt) : undefined;
            if (!apme.collector.getRunId(hookSid)
                && (recovered || boundary === 'session_start' || boundary === 'user_prompt_submit')) {
              apme.collector.openRun({
                sessionId: hookSid,
                agentType: hookAgentType,
                projectName: hookProject,
                projectPath: hookCwd || undefined,
              });
            }
            if (recovered) {
              apme.collector.ingestHook(hookSid, 'user_prompt_submit', { prompt: recovered.prompt }, recovered.startedAt);
            }
            // Feed the agent-neutral boundary name: the collector's
            // normalizeHookEventName only understands the Claude-shaped
            // vocabulary (user_prompt_submit / tool_start / …), so raw
            // codex_* / opencode_* names would silently skip turn management.
            apme.collector.ingestHook(hookSid, boundary, json);
            if (hookAgentType === 'codex-cli' && apme.collector.getRunId(hookSid)) {
              codexApmeSessions.add(hookSid);
              codexRosterAbsentSince.delete(hookSid);
            }
          }
          // Coordination evidence carried BY the hook itself: a received
          // cross-session envelope, a SendMessage call, a `claude -p` launch.
          // After ingestHook so a prompt's turn is open before the relation
          // is attached to it. Process-table evidence (ancestry, background
          // jobs) arrives on the observer tick instead.
          if (typeof json.agentdeck_pid === 'number') {
            coordination.registerPid(hookSid, json.agentdeck_pid, passiveSessionObserver.processes());
          }
          if (boundary === 'user_prompt_submit' && hookPromptText) {
            persistRelation(coordination.noteMessageIn(hookSid, hookPromptText));
          } else if (eventName === 'PostToolUse' || boundary === 'tool_end') {
            persistRelation(coordination.noteToolCall(hookSid, json.tool_name, json.tool_input));
          }
          // Direct `claude` runs reach the daemon only via these hooks, which
          // never carry the model — so every such run persisted model_id=NULL.
          // Recover it from the transcript Claude writes. Must run before
          // closeRun tears down the session→run mapping.
          if (boundary === 'stop' || boundary === 'session_end') {
            // Codex states its model on the hook itself (`model`); Claude's
            // transcript holds it. `transcript_path` on a Codex hook is its
            // ROLLOUT, which the Claude reader cannot parse — so every Codex
            // run persisted model_id=NULL while the payload said `gpt-5.6`.
            // The OpenCode observer (v5) sends `model` plus the endpoint it
            // came from as `model_provider`.
            const inlineModel = typeof json.model === 'string' ? json.model.trim() : '';
            const inlineProvider = typeof json.model_provider === 'string' ? json.model_provider.trim() : '';
            const tp = json.transcript_path;
            if (inlineModel) {
              apme.collector.updateModel(hookSid, inlineModel, inlineProvider || undefined);
            } else if (hookAgentType === 'claude-code' && typeof tp === 'string' && tp) {
              const model = readModelFromTranscript(tp);
              if (model) apme.collector.updateModel(hookSid, model);
            }
          }
          if (boundary === 'session_end') {
            apme.collector.closeRun(hookSid);
          }
        } else if (fallbackTasks) {
          // APME is down — keep the timeline's task hierarchy alive from the
          // same boundary hooks (open on first prompt, close on /clear +
          // session_end), keyed by the real session id.
          fallbackTasks.ingestHook(hookSid, boundary, json);
        }

        // Timeline `chat_start`, emitted AFTER the collector so the active task
        // id is known — tag the row with it so the prompt nests under the
        // (possibly deferred) task_start header instead of reading as its own
        // top-level task. `/clear` is a boundary command, not a turn: no row.
        if (boundary === 'user_prompt_submit' && !isClearBoundary
            && hookPromptText.trim()
            // Codex's OTel turnStarted pseudo-prompt is a turn marker, not a
            // user prompt (same filter as the Swift daemon's chat_start path).
            && hookPromptText.trim() !== 'Codex turn started') {
          const taskId = (apme
            ? apme.collector.getActiveTaskId(hookSid)
            : fallbackTasks?.getActiveTaskId(hookSid)) ?? undefined;
          const promptText = stripUnsafeText(hookPromptText.trim());
          const now = Date.now();
          core.bridgeTimeline.addEntry({
            ts: now, type: 'chat_start',
            raw: promptText.slice(0, 160),
            // Long prompts keep their body reachable via the detail pane —
            // the 160-char raw alone read as clipped on the dashboards.
            ...(promptText.length > 160 ? { detail: promptText.slice(0, 1000) } : {}),
            sessionId: hookSid,
            agentType: hookAgentType,
            startedAt: now,
            ...(taskId ? { taskId } : {}),
            ...(hookProject ? { projectName: hookProject } : {}),
          } as TimelineEntry);
        }

        // Timeline turn completion. Managed sessions relay chat_response from
        // their session bridge, but hook-observed (direct `claude` / `codex` /
        // standalone `opencode`) sessions only reach the daemon here — without
        // a completion row their chat_start rows spin as "running" forever on
        // every dashboard surface. Claude's Stop carries `transcript_path`
        // (the transcript tail's last assistant text is the turn's response —
        // same source the model reader uses above); Codex/OpenCode carry the
        // response inline (`last_assistant_message` / `response` / `output` /
        // `result`, the Swift daemon's field chain). Only emit while a turn is
        // actually open (a chat_start newer than the session's last
        // completion) so a duplicate/late Stop or an interrupted turn doesn't
        // re-emit the previous response. The session's chat rows are read
        // whole: a window over all its rows let a long turn's own tool rows
        // push its chat_start out of view.
        if (boundary === 'stop') {
          const rows = core.bridgeTimeline.getChatRowsForSession(hookSid);
          let lastStart: TimelineEntry | undefined;
          let lastResponse: TimelineEntry | undefined;
          let lastCompletionTs = 0;
          for (const row of rows) {
            if (row.type === 'chat_start') lastStart = row;
            else if (row.type === 'chat_response' || row.type === 'chat_end') {
              if (row.type === 'chat_response') lastResponse = row;
              lastCompletionTs = Math.max(lastCompletionTs, row.ts);
            }
          }
          const turnOpen = Boolean(lastStart && lastStart.ts > lastCompletionTs);
          const tp = typeof json.transcript_path === 'string' ? json.transcript_path : '';
          const inlineResponse = [
            json.last_assistant_message,
            json.assistant_response,
            json.response,
            json.output,
            json.result,
          ]
            .find((v): v is string => typeof v === 'string' && v.trim().length > 0) ?? '';
          // Where the reply comes from is decided per AGENT, and inline text
          // wins wherever it exists — it is the hook's own statement of what
          // the agent said. Otherwise Claude's transcript is read by the
          // Claude reader and Codex's rollout by the Codex reader. The old
          // rule was "transcript_path ⇒ Claude reader", and a Codex hook
          // carries a transcript_path too — its rollout — so every Codex turn
          // read '' while `last_assistant_message` sat in the same payload
          // (3 of 128 codex stop-turns held a response in one week, measured
          // 2026-09-03; the judge scored the rest against silence).
          const resolved = resolveStopResponse(
            { agentType: hookAgentType, sessionId: hookSid, inlineResponse, transcriptPath: tp },
            {
              readClaudeTranscript: lastAssistantTextFromTranscript,
              readCodexRolloutPath: codexTurnOutcomeFromRolloutPath,
              readCodexRolloutById: codexTurnOutcomeFromRollout,
            },
          );
          const rolloutOutcome = resolved.rollout;
          const responseText = stripUnsafeText(resolved.text);
          // An empty transcript read AT the Stop is not an answer — Claude is
          // still writing the record the hook refers to. Re-read shortly and
          // hand it to the last-closed turn (see deferred-reply-read.ts).
          if (!responseText && apme && hookAgentType === 'claude-code' && tp) {
            scheduleDeferredReplyRead(
              () => stripUnsafeText(lastAssistantTextFromTranscript(tp)),
              (text) => {
                apme?.collector.setLastClosedTurnResponse(hookSid, text);
                debug('APME', `deferred transcript read recovered ${text.length} chars for ${hookSid.slice(0, 8)}`);
              },
            );
          }
          const respRaw = responseText.length > 0
            ? cleanRawText(responseText.length > 200 ? responseText.slice(0, 197) + '...' : responseText)
            : '';
          // This label describes the execution, never verification of the task.
          // Keep chat_response.raw as the clean assistant text so Dashboard
          // detail-redundancy, lead-promotion, and progress-response filters
          // behave identically to Claude/Codex; abnormal OpenCode terminations
          // emit a trailing chat_end close row alongside any partial output.
          const openCodeEnd = hookAgentType !== 'opencode' ? undefined
            : json.interrupted === true ? 'Interrupted'
            : json.aborted === true ? 'Execution failed'
            : json.execution_outcome === 'succeeded' ? 'Turn ended (OpenCode reported success)'
            : 'Turn ended';
          const openCodeAbnormalEnd = openCodeEnd === 'Interrupted' || openCodeEnd === 'Execution failed';
          // APME: the text below is the assistant half of the turn — hand it to
          // the collector on the SAME branch that decides the timeline row.
          // `setTurnResponse` was reachable only from the PTY session bridge
          // (bridge/src/index.ts), which hook-observed sessions (direct
          // `claude` / `codex` / standalone `opencode`) never go through, so
          // every such turn archived a prompt and its tool calls but no reply:
          // `turns.response` stayed NULL and no `assistant_message` trajectory
          // event was ever written. The dashboard therefore could not replay a
          // conversation the timeline shows in full, and the judge scored those
          // turns against silence. Empty text is still worth recording — it
          // tags `response_kind` tool_only/empty so the runner skips judging.
          if (apme) {
            // Which turn the reply belongs to is the COLLECTOR's question, not
            // `turnOpen`'s: the timeline drops `<task-notification>` prompts, so
            // it reads a turn one of them opened as closed (see
            // `recordStopReply`).
            const opened = apme.collector.activeTurnStartedAt(hookSid);
            if (opened != null) {
              const usage = observedTurnUsage(hookAgentType, hookSid, tp, opened);
              if (usage) apme.collector.addUsageIncrement(hookSid, usage);
            }
            apme.collector.recordStopReply(hookSid, responseText);
            // Close the APME turn on the Stop that ended it, tagged with which
            // Stop that was. Runs AFTER the response capture above (the
            // trajectory event wants the still-active turn) and is a no-op when
            // no turn is open, so a duplicate/late stop cannot re-attribute an
            // already-closed turn. `turnOpen` above is a TIMELINE predicate —
            // it says nothing about the collector's turn, which is why this is
            // unconditional rather than nested under it.
            apme.collector.noteTurnStop(hookSid, {
              synthetic: json.synthetic_stop === true,
              interrupted: json.interrupted === true,
              aborted: json.aborted === true,
            });
          }
          if (turnOpen && lastStart) {
            const now = Date.now();
            const startMs = lastStart.startedAt ?? lastStart.ts;
            const anchorFloor = Math.max(startMs, lastStart.ts);
            const taskId = (apme
              ? apme.collector.getActiveTaskId(hookSid)
              : fallbackTasks?.getActiveTaskId(hookSid)) ?? lastStart.taskId ?? undefined;
            const base = {
              sessionId: hookSid,
              agentType: hookAgentType,
              startedAt: startMs,
              ...(taskId ? { taskId } : {}),
              ...(hookProject ? { projectName: hookProject } : {}),
            };
            const respTs = openCodeAbnormalEnd ? Math.max(now - 1, anchorFloor) : Math.max(now, anchorFloor);
            if (responseText.length > 0) {
              core.bridgeTimeline.addEntry({
                ts: respTs, type: 'chat_response',
                raw: respRaw,
                detail: prepareMarkdownDetail(responseText.slice(0, 3000)) || undefined,
                endedAt: Math.max(now, respTs),
                ...base,
              } as TimelineEntry);
            }
            if (responseText.length === 0 || openCodeAbnormalEnd) {
              // No readable response (interrupted / tool-only turn / failure),
              // or an abnormal OpenCode stop after partial/progress output —
              // always emit the close row so spinners stop and failures stay
              // visible even when progress-shaped partial text is folded away.
              const endTs = responseText.length > 0 ? Math.max(now, respTs + 1) : Math.max(now, anchorFloor);
              const durS = Math.max(0, Math.round((endTs - startMs) / 1000));
              // A turn that failed says so, in the words Codex used. The text
              // is on disk in the rollout and used to be dropped, so a quota
              // refusal read as an ordinary quiet turn.
              if (rolloutOutcome.error) {
                core.bridgeTimeline.addEntry({
                  ts: endTs, type: 'error',
                  raw: cleanRawText(rolloutOutcome.error.slice(0, 197)),
                  detail: prepareMarkdownDetail(rolloutOutcome.error) || undefined,
                  endedAt: endTs,
                  ...base,
                } as TimelineEntry);
              }
              core.bridgeTimeline.addEntry({
                ts: endTs, type: 'chat_end',
                raw: `${openCodeEnd ?? (json.interrupted === true ? 'Interrupted'
                  : rolloutOutcome.error || json.aborted === true ? 'Failed'
                  : 'Completed')} · ${formatDurationSec(durS)}`,
                summaryKind: 'none',
                endedAt: endTs,
                ...base,
              } as TimelineEntry);
            }
          } else if (!openCodeAbnormalEnd && respRaw && lastResponse?.raw !== respRaw) {
            // Response-only close (Swift daemon parity): the turn's prompt
            // hook was missed — notify-only Codex configs emit just
            // turn_complete, and an OpenCode prompt can surface empty — so
            // there is no open chat_start to anchor on, but the response
            // text is still the turn's result and worth a row. The
            // raw-equality guard keeps a duplicate/late stop from
            // re-emitting the same response.
            const now = Date.now();
            const taskId = (apme
              ? apme.collector.getActiveTaskId(hookSid)
              : fallbackTasks?.getActiveTaskId(hookSid)) ?? undefined;
            core.bridgeTimeline.addEntry({
              ts: now, type: 'chat_response',
              raw: respRaw,
              detail: prepareMarkdownDetail(responseText.slice(0, 3000)) || undefined,
              sessionId: hookSid,
              agentType: hookAgentType,
              endedAt: now,
              ...(taskId ? { taskId } : {}),
              ...(hookProject ? { projectName: hookProject } : {}),
            } as TimelineEntry);
          }
        }

        // ── Response ──
        // PreToolUse and Stop are request-response steering channels (the hook
        // script echoes our body to Claude's stdout); everything else acks.
        if (eventName === 'PreToolUse') {
          const toolName = typeof json.tool_name === 'string' ? json.tool_name : '';
          const toolInput = (json.tool_input && typeof json.tool_input === 'object')
            ? json.tool_input as Record<string, unknown> : undefined;
          // 1. Soft STOP: the user pressed STOP on a device — deny this tool
          //    call with a halt instruction. One-shot (flag consumed).
          if (claudeSid && consumeStop(claudeSid)) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
              hookSpecificOutput: {
                hookEventName: 'PreToolUse',
                permissionDecision: 'deny',
                permissionDecisionReason: STOP_DENY_REASON,
              },
            }));
            core.broadcastSessionsList().catch(() => {});
            return;
          }
          // 2. AskUserQuestion ask-gate: the structured overlay was set from
          //    this same hook above, so devices are already showing the real
          //    choices. Hold the call so a device press can answer it — the
          //    only delivery channel a sandboxed daemon has, since it cannot
          //    type into the user's terminal. Skipped whenever injection IS
          //    available: answering the live picker costs the person sitting at
          //    that terminal nothing, whereas a hold makes them wait for it to
          //    appear. Timeout releases with an empty body, so an unanswered
          //    question just shows up in the terminal as usual.
          if (claudeSid && toolName === 'AskUserQuestion') {
            const askOverlay = getAwaitingOverlay(claudeSid);
            if (askOverlay?.kind === 'option') {
              const obs = passiveSessionObserver.collect([])
                .find((s) => s.id === `observed:claude:${claudeSid}`) as
                  { tty?: string; appName?: string } | undefined;
              const worthHolding = askGateDecision({
                enabled: ASK_GATE_ENABLED,
                clientCount: core.wsServer.getClientCount(),
                observed: obs,
              });
              const gate = worthHolding.hold
                ? beginAskGate({
                  sessionId: claudeSid,
                  clientCount: core.wsServer.getClientCount(),
                  enabled: ASK_GATE_ENABLED,
                })
                : { hold: false, requestId: undefined, reason: worthHolding.reason };
              if (gate.hold && gate.requestId) {
                const requestId = gate.requestId;
                const askToolUseId = typeof json.tool_use_id === 'string' ? json.tool_use_id : undefined;
                debug('daemon', `AskUserQuestion gate held: req=${requestId} sid=${claudeSid.slice(0, 8)}`);
                pendingAskGateBySession.set(claudeSid, { promptInstanceId: randomUUID(), requestId, toolUseId: askToolUseId });
                core.broadcastSessionsList().catch(() => {}); // liveAnswerable → true
                registerPending(requestId, res, {
                  sessionId: claudeSid,
                  tool: toolName,
                  timeoutMs: ASK_GATE_HOLD_MS,
                  onResolved: (decision) => {
                    pendingAskGateBySession.delete(claudeSid);
                    // `undecided: false` always: an unanswered question says
                    // nothing about what Claude auto-approves, so it must not
                    // feed the auto-approval learner.
                    gateReleased(claudeSid, requestId, {
                      undecided: false, tool: toolName, toolInput,
                    });
                    // Answered → the tool call is denied and never runs, so no
                    // PostToolUse will ever arrive to clear the overlay; clear
                    // it here. Timed out → the picker is now on the user's own
                    // screen, so the overlay stays as a display-only prompt and
                    // liveAnswerable falls back to false.
                    if (decision === 'deny') clearAskUserQuestionOverlay(claudeSid, askToolUseId);
                    core.broadcastSessionsList().catch(() => {});
                  },
                });
                releaseHoldOnHookClose(requestId, res);
                return; // response held open — resolved by device / timeout
              }
              debug('daemon', `AskUserQuestion not held: ${gate.reason} (${claudeSid.slice(0, 8)})`);
            }
          }
          // 3. Legacy permission-gate compatibility path. The shared predictor
          //    is always passive; PreToolUse cannot prove a human wait.
          if (claudeSid) {
            const gate = shouldHoldPreToolUse({
              sessionId: claudeSid,
              tool: toolName,
              toolInput,
              permissionMode: typeof json.permission_mode === 'string' ? json.permission_mode : undefined,
              cwd: hookCwd || undefined,
              clientCount: core.wsServer.getClientCount(),
              enabled: OBSERVED_APPROVAL_ENABLED,
            });
            if (gate.hold && gate.requestId) {
              const requestId = gate.requestId;
              debug('daemon', `PreToolUse gate held: ${toolName} (${gate.reason}) req=${requestId}`);
              setAwaitingOverlay(claudeSid, buildGateQuestion(toolName, toolInput), requestId);
              core.broadcastSessionsList().catch(() => {});
              registerPending(requestId, res, {
                sessionId: claudeSid,
                tool: toolName,
                timeoutMs: OBSERVED_APPROVAL_HOLD_MS,
                onResolved: (decision) => {
                  // `pass` (timeout) arms the auto-approval learner: if the
                  // tool then runs with no permission_prompt Notification,
                  // the signature is suppressed for this session.
                  gateReleased(claudeSid, requestId, {
                    undecided: decision === 'pass', tool: toolName, toolInput,
                    toolUseId: typeof json.tool_use_id === 'string' ? json.tool_use_id : undefined,
                  });
                  clearAwaitingOverlay(claudeSid);
                  core.broadcastSessionsList().catch(() => {});
                },
              });
              releaseHoldOnHookClose(requestId, res);
              return; // response held open — resolved by device / timeout
            }
          }
          // Pass-through: empty body → Claude's normal permission flow runs
          // untouched (zero added latency, no daemon-side gate).
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end('');
        } else if (eventName === 'Stop') {
          // Turn-end directive queue: deliver at most one queued deck command
          // by blocking the stop with the directive as the continuation
          // reason. Empty queue (the overwhelmingly common case) → empty body,
          // Claude ends the turn normally — no stop_hook_active loop possible.
          //
          // `takeDirectiveForStop` refuses a synthetic Stop (missed-Stop
          // watchdog): nothing is listening on that response, so draining the
          // queue there would silently eat the user's queued follow-up.
          // `clearStop` still runs either way — the transcript proved the turn
          // ended, so a pending soft-stop is moot however we learned it.
          const directive = claudeSid ? takeDirectiveForStop(claudeSid, json) : undefined;
          if (claudeSid) clearStop(claudeSid); // turn ended — a pending soft-stop is moot
          res.writeHead(200, { 'Content-Type': 'application/json' });
          if (directive) {
            debug('daemon', `Stop hook delivering queued directive for ${claudeSid}: "${directive.slice(0, 60)}"`);
            res.end(JSON.stringify({
              decision: 'block',
              reason: `The user sent this follow-up from their AgentDeck controller: "${directive}". Carry out this instruction now.`,
            }));
            core.broadcastSessionsList().catch(() => {});
          } else {
            res.end('');
          }
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ received: true }));
        }
        } finally { approvalProbe?.dispose(); }
      });
      return;
    }

    // Codex OTel exporter target. Codex (CLI and the ChatGPT.app desktop app)
    // POSTs OTLP/HTTP JSON spans here when `[otel.trace_exporter.otlp-http]`
    // points at the daemon. Only the Swift daemon used to implement this, so a
    // Node-daemon host answered 404 and dropped every span. Always 200: an OTel
    // exporter that sees errors backs off, and nothing here is worth telling
    // Codex about. See bridge/src/codex-otel.ts.
    if (req.method === 'POST' && (pathname === CODEX_OTEL_TRACES_PATH || pathname === '/v1/traces')) {
      let body = '';
      req.on('data', (c: Buffer) => { body += c; if (body.length > 8_000_000) req.destroy(); });
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{}');
        try {
          const json: unknown = body ? JSON.parse(body) : {};
          // Dev capture. Codex's span vocabulary is not a stable API, so when it
          // shifts the only way to re-derive the dispatch table is to look at
          // real batches: `AGENTDECK_CODEX_OTEL_DUMP=/tmp/otel.jsonl agentdeck
          // daemon start`. Bodies are pretty-printed and large — point it at a
          // scratch path and delete it afterwards.
          if (process.env.AGENTDECK_CODEX_OTEL_DUMP) {
            try { appendFileSync(process.env.AGENTDECK_CODEX_OTEL_DUMP, `${body}\n`); } catch { /* dev only */ }
          }
          if (codexOtel.ingest(json) === 0) {
            debugThrottled('codex-otel', 'no-recognized-spans', 60_000,
              `no recognized spans; len=${body.length} names=${spanNameSummary(json)}`);
          }
        } catch {
          debugThrottled('codex-otel', 'unparsable-body', 60_000, `unparsable body len=${body.length}`);
        }
      });
      return;
    }

    // OpenCode observer-plugin steering: the plugin long-polls here and
    // executes returned commands via its in-process SDK client (abort /
    // prompt). See bridge/src/opencode-steering.ts.
    if (req.method === 'GET' && pathname === '/opencode/commands') {
      const sid = parsedUrl.searchParams.get('sid') ?? '';
      if (!sid) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'sid required' }));
        return;
      }
      const waitMs = Math.round(Number(parsedUrl.searchParams.get('wait') ?? '25') * 1000);
      // A plugin that restarts or drops its connection leaves this poll
      // behind; withdraw it so a later STOP / prompt / approval reaches the
      // poller that replaced it (#617).
      const pollClosed = new AbortController();
      res.on('close', () => { if (!res.writableEnded) pollClosed.abort(); });
      pollOpenCodeCommands(sid, waitMs, pollClosed.signal).then((commands) => {
        if (res.destroyed || res.writableEnded) {
          requeueOpenCodeCommands(sid, commands);
          return;
        }
        try {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ commands }));
        } catch {
          requeueOpenCodeCommands(sid, commands);
        }
      });
      return;
    }

    if (req.method === 'POST' && pathname === '/shutdown') {
      if (!localOwner) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'local_operator_required' }));
        return;
      }
      const expected = req.headers['x-agentdeck-update-target'];
      if (expected !== undefined && (!startupBuildId || expected !== `${process.pid}/${startupBuildId}/${port}`)) {
        res.writeHead(409).end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'shutting_down' }), () => { void core.shutdown(); });
      const hardExitTimer = setTimeout(() => {
        log('[agentdeck] Shutdown route timeout — forcing exit.');
        exitProcessNow(0);
      }, 5000);
      return;
    }

    if (req.method === 'POST' && pathname === '/task/ci') {
      if (!localOwner || !trustedOriginRequest(req)) {
        res.writeHead(403).end();
        return;
      }
      void readJsonBody(req, 8192).then(body => taskCi.handle(body)).then(result => {
        res.writeHead('error' in result ? 409 : 200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(result));
      }).catch(() => res.writeHead(400).end());
      return;
    }

    // Manual task-close endpoint — drives `closeTaskExternal` on the APME
    // collector. Used by the CLI (`agentdeck task done` / `task cancel`)
    // and the macOS detail-pane "Mark task complete" button. Body:
    //   { sessionId: string, signal?: 'manual', outcome?: 'success'|'fail'|'abandoned' }
    // sessionId defaults to the active session derived from the daemon's
    // registry; supplying it explicitly is the contract the CLI uses.
    if (req.method === 'POST' && pathname === '/task/close') {
      if (!apme) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'APME not initialized' }));
        return;
      }
      let body = '';
      req.on('data', (chunk) => { body += chunk; if (body.length > 4096) req.destroy(); });
      req.on('end', () => {
        try {
          const parsed = body ? JSON.parse(body) as Record<string, unknown> : {};
          const sessionId = typeof parsed.sessionId === 'string' && parsed.sessionId
            ? parsed.sessionId
            : (openclawApmeSessionId ?? '');
          if (!sessionId) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'sessionId required (no active session to default to)' }));
            return;
          }
          const signalRaw = typeof parsed.signal === 'string' ? parsed.signal : 'manual';
          const outcomeRaw = typeof parsed.outcome === 'string' ? parsed.outcome : undefined;
          const outcome = (outcomeRaw === 'success' || outcomeRaw === 'fail' || outcomeRaw === 'partial' || outcomeRaw === 'abandoned')
            ? outcomeRaw
            : undefined;
          // closeTaskExternal accepts TaskBoundarySignal (open union with
          // string fallback). Narrow only the well-known signals; pass
          // unknown strings through as-is (the runner labels them
          // generically).
          const apmeRef = apme;
          if (!apmeRef) {
            res.writeHead(503, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'APME not initialized' }));
            return;
          }
          const closed = apmeRef.collector.closeTaskExternal(sessionId, signalRaw as Parameters<typeof apmeRef.collector.closeTaskExternal>[1], outcome);
          res.writeHead(closed ? 200 : 404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ closed, sessionId, signal: signalRaw, outcome: outcome ?? null }));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: `bad body: ${String(err)}` }));
        }
      });
      return;
    }

    // Speak arbitrary text on a board's amplifier — the bench test for the
    // playback half of the voice loop, which otherwise only fires when a
    // dictation happens to arm a board and its session finishes a turn. Body:
    //   { board: string, text: string, force?: boolean, locale?: string }
    // `board` is the name `agentdeck devices` prints (e.g. "t_embed"); serial is
    // preferred over WiFi, matching the reply router's routing policy.
    if (req.method === 'POST' && pathname === '/voice/speak') {
      let body = '';
      req.on('data', (chunk) => { body += chunk; if (body.length > 8192) req.destroy(); });
      req.on('end', () => {
        let board = '', text = '', force = false, locale: string | undefined;
        try {
          const parsed = body ? JSON.parse(body) as Record<string, unknown> : {};
          board = typeof parsed.board === 'string' ? parsed.board : '';
          text = typeof parsed.text === 'string' ? parsed.text : '';
          force = parsed.force === true;
          locale = typeof parsed.locale === 'string' && parsed.locale ? parsed.locale : undefined;
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: `bad body: ${String(err)}` }));
          return;
        }
        if (!board || !text) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'board and text required' }));
          return;
        }
        if (!speakToBoard) {
          // Only reachable in the window between listen() and the voice wiring.
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'voice not initialized yet' }));
          return;
        }
        speakToBoard(board, text, { force, locale })
          .then(({ ok, detail }) => {
            res.writeHead(ok ? 200 : 409, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ spoke: ok, board, detail }));
          })
          .catch((err) => {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: `speak failed: ${String(err)}` }));
          });
      });
      return;
    }

    // On-device Apple Intelligence (FoundationModels) text generation via the
    // daemon-managed *persistent* helper. Keeping it warm in the daemon avoids
    // the ~7s per-process cold start callers would otherwise pay each time
    // (e.g. wtcp branch naming). localhost only; lazily spawns the helper.
    if (req.method === 'POST' && pathname === '/generate') {
      let body = '';
      req.on('data', (chunk) => { body += chunk; if (body.length > 16384) req.destroy(); });
      req.on('end', () => {
        let prompt = '', instructions: string | undefined;
        try {
          const parsed = body ? JSON.parse(body) as Record<string, unknown> : {};
          prompt = typeof parsed.prompt === 'string' ? parsed.prompt : '';
          instructions = typeof parsed.instructions === 'string' ? parsed.instructions : undefined;
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'bad JSON' }));
          return;
        }
        if (!prompt) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'prompt required' }));
          return;
        }
        callFoundationModelsHelper(prompt, instructions)
          .then((text) => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ text }));
          })
          .catch((err) => {
            res.writeHead(503, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: `generate failed: ${String(err)}` }));
          });
      });
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  }

  const drainDaemonSockets = trackDaemonSockets(httpServer);

  // Catch HTTP-level client errors (malformed requests, abrupt disconnects during upgrade)
  httpServer.on('clientError', (err, socket) => {
    debug('daemon', `HTTP client error: ${(err as Error).message}`);
    if (!socket.destroyed) socket.destroy();
  });

  // All-interfaces bind is deliberate — companion apps, ESP32 boards, and
  // pull-sync e-ink clients live on the LAN — and the security boundary is the
  // pairing token (http-auth-gate.ts default-denies unauthenticated LAN
  // requests; the WS server has always token-gated non-local peers). Users
  // with no LAN devices can opt into a loopback-only posture (issue #145),
  // which also silences everything the daemon emits (see network-posture.ts).
  const bindHost = bindHostFor(posture);
  if (port === requestedPort) {
    const budgetMs = preferredPortReclaimBudgetMs();
    const result = await listenWithReclaim(httpServer, {
      port, host: bindHost, budgetMs,
      onConflict: async () => {
        const occupant = await probeDaemonHealth(requestedPort);
        // Ownership is checked on every discovery, including a peer that
        // appears while startup is waiting. Never evict a peer here.
        if (occupant?.mode === 'daemon' && isForeignDaemon(occupant)) {
          log(`[agentdeck] Port ${requestedPort} is held by another user's daemon — leaving it alone.`);
          return 'fallback';
        }
        if (shouldConcedePortToOccupant(occupant, process.pid)) {
          log(`[agentdeck] Lost startup race for port ${requestedPort}; another daemon is serving. Exiting.`);
          return 'concede';
        }
        // An answering non-daemon or stale daemon is not a silent handoff.
        return occupant ? 'fallback' : 'retry';
      },
      onWaiting: () => log(`[agentdeck] Port ${requestedPort} cannot bind and /health did not respond. `
        + `Retrying the listener for up to ${Math.round(budgetMs / 1000)}s; the cause is unknown.`),
    });
    if (result === 'concede') {
      process.exit(0);
    }
    if (result === 'fallback') {
      port = await findAvailablePort();
      log(`[agentdeck] Preferred port ${requestedPort} (${describeDaemonPortSource(preferred.source)}) `
        + `remains unavailable; binding fallback ${port}. `
        + `Clients resolve daemon.json; 'agentdeck daemon restart' retries the preferred port.`);
      await listenOnce(httpServer, port, bindHost);
    }
  } else {
    await listenOnce(httpServer, port, bindHost);
  }

  signHealth = process.platform === 'darwin' && !process.env.AGENTDECK_DATA_DIR
    ? nodeHealthSigner(port) : undefined;
  let dotConfigured = false;
  try { dotConfigured = readDotConfiguration(getDataDir())?.enabled === true; } catch { /* Unknown configuration cannot assert presence. */ }

  dotHost = await startConfiguredDotHost(getDataDir(), posture.loopbackOnly).catch(() => {
    log("[agentdeck] Dot HTTPS startup failed; check private configuration and certificate. LAN daemon remains available.");
    return undefined;
  });
  log(describeDaemonPosture(posture, port));
  if (preferred.source === 'settings' || preferred.source === 'env') {
    // A persisted or environmental port is invisible in the command line that
    // started this daemon, so the log is the only place it can be discovered.
    log(`[agentdeck] Preferred port ${requestedPort} comes from ${describeDaemonPortSource(preferred.source)}.`);
  }

  // Write daemon.json for client discovery (must be after successful bind).
  // Keep the original startedAt stable when the self-heal timer rewrites it.
  //
  // `startedBy` is recorded HERE, past the bind, deliberately: it answers "does
  // the autostart unit own the daemon SERVING this port", and only a daemon
  // that won the port may claim it. One that loses the bind race to an
  // incumbent exits above this line and claims nothing — which is exactly why
  // the Windows launcher does not write the marker itself, since a conceding
  // daemon is alive for a second or two while it stands down (see
  // `startedBySupervisor` in daemon-supervisor.ts).
  const startedBy = startedBySupervisor();
  const daemonInfo = {
    port,
    pid: process.pid,
    startedAt: new Date().toISOString(),
    ...(startedBy ? { startedBy } : {}),
  };
  writeDaemonInfo(daemonInfo);
  enableClaudeUsageRecovery();

  // ===== BridgeCore =====
  const core = new BridgeCore({
    port,
    projectName: 'AgentDeck',
    httpServer,
    isDaemon: true,
  });
  deviceSecurity = new DeviceSecurityManager(getDataDir(), async () => ({
    sessions: await core.buildSessionsSnapshot(), usage: core.buildUsage(),
    display: deviceDisplayState(),
  }), posture.loopbackOnly ? '127.0.0.1' : '0.0.0.0');
  // lsof can exceed the entire hook budget under load. A private socket
  // proves the local account before the short-lived producer disappears.
  const hookPath = nodeHookSocketPath(port);
  if (hookPath) {
    const hooks = createServer((req, res) => {
      if (req.method !== 'POST' || req.headers.host !== `127.0.0.1:${port}`
          || req.headers.origin !== undefined || req.headers['sec-fetch-site'] !== undefined
          || !(req.url === CLAUDE_STATUSLINE_ROUTE || /^\/hooks\/[A-Za-z0-9_]+$/.test(req.url ?? ''))) {
        res.writeHead(403).end();
        return;
      }
      handleDaemonRequest(req, res, true, true);
    });
    hooks.on('error', error => debug('daemon', `Local hook listener unavailable: ${error.message}`));
    httpServer.once('close', () => hooks.close());
    hooks.listen(hookPath);
  }
  const updateExternalTask = (sender: WebSocket, msg: Record<string, unknown>) => {
    const accepted = taskRegistry.update(sender, msg);
    if (accepted) announceAssistants();
    if (sender.readyState === WebSocket.OPEN) sender.send(JSON.stringify({
      type: 'external_task_ack', version: 1, accepted, ...(accepted ? { revision: msg.revision } : {}),
    }));
  };
  const privateReporters = listenForTaskReports(httpServer, port, updateExternalTask, removeIntegrations,
    error => debug('daemon', `Private task listener unavailable: ${error.message}`));
  for (const socketPath of nodeOwnerSocketPaths(port)) {
    const ownerHealth = createServer((req, res) => {
      if (req.method !== 'GET' || req.url !== '/health') {
        res.writeHead(404);
        res.end();
        return;
      }
      handleDaemonRequest(req, res, true, true);
    });
    ownerHealth.on('error', error => debug('daemon', `Local handover listener unavailable: ${error.message}`));
    httpServer.once('close', () => ownerHealth.close());
    ownerHealth.listen(socketPath);
  }
  // Matrix state is a daemon display projection, independent of Pixoo64 hardware.
  broadcastMatrix({ type: 'connection', status: 'disconnected' } as BridgeEvent);
  core.wsServer.onBroadcast(broadcastMatrix);
  subagentTimeline = new SubagentTimelineTracker((entry, upsert) => {
    // A dispatch row is upserted as its burst grows (one row per fan-out, the
    // `task_start` folding pattern) — emitting a fresh row per child would
    // spend a 200-entry buffer shared by every session on one workflow.
    if (upsert) core.bridgeTimeline.upsertEntry(entry, { bypassSuppression: true });
    else core.bridgeTimeline.addEntry(entry, { bypassSuppression: true });
  });
  // Hooks resolve a fallback daemon port through daemon.json. Another process
  // can delete that file while this daemon remains healthy, which makes every
  // standalone Claude/Codex hook silently fall back to an empty :9120. Mirror
  // the Swift daemon's 10-second registry self-heal so timeline ingestion does
  // not stop merely because the discovery file disappeared.
  const daemonInfoHealTimer = setInterval(() => {
    if (ensureDaemonInfo(daemonInfo)) {
      debug('daemon', `Self-healed daemon.json for port ${port}`);
    }
  }, 10_000);
  daemonInfoHealTimer.unref?.();
  const esp32WifiEvents = new Set<string>([
    ...SERIAL_FORWARDED_EVENTS,
    'esp32_ota_begin',
    'esp32_ota_chunk',
    'esp32_ota_end',
    'esp32_ota_abort',
    'device_info_request',
  ]);
  // The transformer below strips tool rows from a finished history frame; the
  // connect burst drops them before its byte cap instead, so the budget buys
  // rows the client can read. Same predicate, one place each side.
  core.setConnectHistoryFilter((client, entries) =>
    surfaceHasCapability(surfaceNegotiations.get(client), CLAUDE_TOOL_EVENTS_CAPABILITY)
      ? entries
      : entries.filter((entry) => entry.toolEvent !== true));
  const taskClient = (client: WebSocket) => core.wsServer.isLocalProgramClient(client)
    && !taskRestrictions.has(client) && !core.wsServer.isEsp32Client(client)
    && !surfaceNegotiations.has(client) && !relayHub.isWorker(client);
  const setTaskReader = (client: WebSocket, enabled: boolean, refresh = false) => {
    if (!enabled || surfaceNegotiations.has(client) || taskRestrictions.get(client) === 'relay') {
      taskReaders.delete(client);
      return;
    }
    if (taskReaders.has(client) && !refresh) return;
    taskReaders.add(client);
    if (assistantRegistry.snapshot().length || taskRegistry.snapshot().items.length) core.sendSessionsList(client);
  };
  core.wsServer.setEventTransformer((incoming, client) => {
    let event = incoming.type === 'state_update' && incoming.daemonCheckpoint !== undefined
      && (!core.wsServer.isLocalProgramClient(client) || surfaceNegotiations.has(client) || core.wsServer.isEsp32Client(client))
      ? (() => { const clean = { ...incoming }; delete clean.daemonCheckpoint; return clean; })()
      : incoming;
    const surface = surfaceNegotiations.get(client);
    if (event.type === 'sessions_list' && (!taskReaders.has(client) || surface || relayHub.isWorker(client))
        && ('assistants' in event || 'externalTasks' in event)) {
      const { assistants: _private, externalTasks: _tasks, ...visible } = event;
      // Continue through portable-reader filtering, USB dedup and board frame sizing.
      event = visible as BridgeEvent;
    }
    if (event.type === 'sessions_list' && event.externalTasks && !taskClient(client)
        && !core.wsServer.isEsp32Client(client)) {
      return { ...event, externalTasks: { version: 1, items: event.externalTasks.items.map(readOnlyTask) } };
    }
    const historyEntries = event.type === 'timeline_history'
      ? (event as { entries?: Array<{ toolEvent?: boolean }> }).entries ?? []
      : [];
    const detailedTimeline = (event.type === 'timeline_event'
      && (event as { entry?: { toolEvent?: boolean } }).entry?.toolEvent === true)
      || (event.type === 'timeline_history' && historyEntries.some((entry) => entry.toolEvent === true));
    if (detailedTimeline && !surfaceHasCapability(surface, CLAUDE_TOOL_EVENTS_CAPABILITY)) {
      if (event.type === 'timeline_history') {
        return { ...event, entries: historyEntries.filter((entry) => entry.toolEvent !== true) } as BridgeEvent;
      }
      return null;
    }
    if (surface && isPortableReaderProfile(surface.profile)) {
      // portable-reader/v1 is pull-first. A negotiated socket gets only its
      // acknowledgement and bounded liveness/device probes; it never inherits
      // the daemon's private dashboard state burst or command plane.
      if (!surfaceAllowsEvent(surface.profile, event.type)) return null;
      return event;
    }
    if (!core.wsServer.isEsp32Client(client)) return event;
    if (!esp32WifiEvents.has(event.type)) return null;
    // Single-path guard: only the duplicated *display* payloads are deduped.
    // When the same board is live on USB serial, serial drives it and the WiFi
    // copy is redundant — drop it here. OTA control (esp32_ota_*, WiFi-only) and
    // device_info_request keep flowing so the standby WiFi socket stays live and
    // its lastSeen fresh. When serial disconnects, this flips false on the next
    // event and WiFi resumes automatically — no state migration needed.
    if (SERIAL_FORWARDED_EVENTS.has(event.type) && isWifiEsp32RedundantWithSerial(client)) return null;
    const identity = wifiEsp32IdentityForSocket(client);
    return prepareForSerial(event, identity?.board ? { deviceInfo: { board: identity.board } } : undefined);
  });

  // Timeline
  //
  // The daemon owns timeline persistence: every surface's entries flow through
  // it, so it is the only process positioned to hold the complete history and
  // the only one allowed to write the file. Reads still sweep every candidate
  // data dir (`latestTimelinePath`) so a Node daemon can pick up where a Swift
  // daemon left off, and vice versa — the two implementations share one
  // on-disk format.
  const bridgeLogStream = new BridgeLogStream();
  core.wireTimeline(bridgeLogStream);
  core.bridgeTimeline.loadPersistedEntries(loadHandoverTimeline());
  const timelinePath = latestTimelinePath();
  if (timelinePath) {
    const loaded = core.bridgeTimeline.loadPersistedFile(timelinePath);
    if (loaded > 0) log(`[agentdeck] Loaded ${loaded} persisted timeline entries`);
    // Close task_start rows orphaned by a previous daemon killed mid-task —
    // clients would otherwise spin their in-flight marker forever.
    const reaped = core.bridgeTimeline.reapOrphanTaskStarts();
    if (reaped > 0) log(`[agentdeck] Closed ${reaped} orphaned task_start rows as interrupted`);
    // Same for chat turns: a session killed mid-turn (no Stop / SessionEnd)
    // leaves its chat_start spinning "in progress" on every surface. Runs
    // DELAYED (5 min) so live sessions have posted a hook and registered in
    // `hookSessionsSeen` — only stale rows (30 min+) of sessions that stayed
    // silent since startup close; a live long-running turn is untouched and
    // its real Stop still lands normally.
    const chatReaperTimer = setTimeout(() => {
      const reapedTurns = core.bridgeTimeline.reapOrphanChatStarts(undefined, undefined, hookSessionsSeen);
      if (reapedTurns > 0) log(`[agentdeck] Closed ${reapedTurns} orphaned chat_start rows as interrupted`);
    }, 5 * 60_000);
    chatReaperTimer.unref?.();

    // Standing watchdog for turns that end without a closing signal.
    //
    // The startup pass above only ever runs once, so a turn that wedges an
    // hour later is never revisited. Codex makes that the common case rather
    // than the exception: it does NOT run its `Stop` hook when a request
    // fails, so a rejected prompt (quota exhausted, a model the plan may not
    // use) leaves its chat_start open with nothing on the way to close it, and
    // every surface spins on it indefinitely. This sweeps for such rows and
    // closes them, but only where the session has gone quiet SINCE the turn
    // opened — a long-running turn that is still posting tool hooks is alive
    // and must be left alone.
    const TURN_WATCHDOG_INTERVAL_MS = 60_000;
    const TURN_WATCHDOG_SILENCE_MS = 3 * 60_000;
    const turnWatchdog = setInterval(() => {
      const now = Date.now();
      // Drop per-session missed-Stop watchdogs whose session has gone cold.
      // Rides this existing tick rather than owning a timer: an observed
      // session that dies mid-turn never sends SessionEnd, so its watchdog
      // would otherwise poll for the life of the daemon.
      observedStopWatchdogs.sweep();
      const active = new Set<string>();
      for (const [sid, at] of hookSessionLastSeenAt) {
        if (now - at <= TURN_WATCHDOG_SILENCE_MS) active.add(sid);
        // A session that went silent this long is gone (SessionEnd has a
        // 1.5 s budget and is routinely lost) — its identity must not keep
        // labelling the hub frame. Unless it is the driver of a turn the
        // machine still holds open: a tool or think longer than three minutes
        // sends no hooks in between, and that open turn is proof of life.
        // Only PROCESSING counts — it is bounded (the machine's stuck timer
        // and the observed-stop watchdog both end it), whereas AWAITING_* has
        // no wall-clock backstop by design and would pin a dead session's
        // identity for as long as the desk stayed quiet.
        else {
          const driverSid = sid === 'daemon-hook' ? undefined : sid;
          const driver = hubDriver.current();
          const liveTurn = driver?.kind === 'hook' && driver.sessionId === driverSid
            && core.stateMachine.getSnapshot().state === State.PROCESSING;
          // Silent, not ended: it still holds the hub open for the 30-minute
          // window (#545 — a SessionEnd here let a sibling's end drop the hub).
          if (!liveTurn) hubDriver.noteDriverSilent(driverSid);
        }
      }
      // The last hook session went quiet past the liveness window without a
      // SessionEnd (crashed, or its SessionEnd was lost): nothing else will
      // take the hub off a state no session is in. The Gateway keeps its own
      // claim while connected.
      if (core.stateMachine.getSnapshot().state !== State.DISCONNECTED
          && !core.cachedGatewayConnected
          && hubDriver.current()?.kind !== 'gateway'
          && !hubDriver.hasLiveHookSession(now)) {
        core.stateMachine.handleHookEvent('SessionEnd', {});
      }
      const closed = core.bridgeTimeline.reapOrphanChatStarts(
        TURN_WATCHDOG_SILENCE_MS, now, active,
      );
      if (closed > 0) log(`[agentdeck] Turn watchdog closed ${closed} stalled chat_start row(s)`);
    }, TURN_WATCHDOG_INTERVAL_MS);
    turnWatchdog.unref?.();
  }
  // Enabled AFTER rehydration + reaping so the first write carries the restored
  // history instead of truncating the file to whatever this run has seen.
  core.bridgeTimeline.enablePersistence(getOwnTimelineFile());
  broadcastMatrix({ type: 'timeline_history', entries: core.bridgeTimeline.getHistory() } as BridgeEvent);
  core.wireDisplayMonitor();
  let lastStateEvent: BridgeEvent | null = null;
  let userFocusedSessionId: string | null = null;
  /**
   * Stamp the focused session onto a hub `state_update`.
   *
   * This field carries two jobs, and both are load-bearing, which is why it
   * cannot simply be narrowed:
   *  - attribution: `buildStateEvent` sets no `sessionId` at all, so a
   *    hook-observed session's AWAITING_PERMISSION options reach the decks
   *    attributed only by this field (see session-deck-awaiting tests).
   *  - focus ack: the Apple app toggles creature focus against it and needs it
   *    even for a session that emits nothing of its own.
   *
   * The consequence is a standing invariant on the payload: whatever rides along
   * here is read as the focused session's own. So nothing may write a *different*
   * agent's per-session field into `core.stateMachine` — the Gateway's model went
   * in and came out as a Claude session's model. Gateway-specific state lives in
   * `gatewaySessionState` / `gatewayModelName` and is re-attached by
   * `gatewaySnapshot()`.
   */
  const attachFocusedSessionId = <T extends BridgeEvent>(event: T): T => {
    if ((event as any).type !== 'state_update') return event;
    return {
      ...(event as any),
      focusedSessionId: userFocusedSessionId ?? '',
    } as T;
  };

  /**
   * The hub's own `state_update`: the global machine labelled by its DRIVER
   * (hub-state-identity.ts), not by whether the Gateway happens to be alive.
   * While the Gateway sat idle this frame used to read "OpenClaw · processing ·
   * Bash `cd …`" for every observed Claude turn, on every surface.
   */
  const buildHubStateEvent = (snapshot?: StateSnapshot): BridgeEvent => {
    const gwAlive = gatewayAdapter?.isAlive() ?? false;
    // A deck that focused the Gateway row reads this frame as that row's live
    // state (observed-sessions rule), so while OpenClaw is focused the frame
    // is Gateway-owned regardless of which hook session last moved the machine.
    const driver = gwAlive && userFocusedSessionId === OPENCLAW_SESSION_ID
      ? { kind: 'gateway' as const }
      : hubDriver.current();
    const identity = resolveHubFrameIdentity(driver, gwAlive, OPENCLAW_CAPABILITIES);
    const raw = core.buildStateEvent({
      agentType: identity.agentType as AgentType,
      agentCapabilities: identity.agentCapabilities,
      snapshot: snapshot ?? core.stateMachine.getSnapshot(),
    }) as unknown as Record<string, unknown>;
    const event = shapeHubFrame(raw, identity, { state: gatewaySessionState, modelName: gatewayModelName });
    return attachFocusedSessionId(event as unknown as BridgeEvent);
  };
  const broadcastFocusedState = () => {
    const stateEvent = buildHubStateEvent();
    lastStateEvent = stateEvent;
    core.wsServer.broadcast(stateEvent);
  };

  publishCheckpoint = async (sealed = false): Promise<void> => {
    const payload = checkpointStore.capture(sealed);
    const sequence = checkpointStore.sequence;
    const peers = [...checkpointPeers.keys()].filter(peer => peer.readyState === WebSocket.OPEN);
    const event = { ...buildHubStateEvent(), daemonCheckpoint: payload } as BridgeEvent;
    // This is process continuity, never a serial/matrix/device broadcast.
    const send = () => core.wsServer.sendToLocalPrograms(event);
    if (!peers.length) { send(); return; }
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => {
        clearTimeout(timer); checkpointWaiters.delete(check);
        if (error) reject(error); else resolve();
      };
      const check = () => {
        if (peers.some(peer => peer.readyState !== WebSocket.OPEN)) {
          finish(new SurfaceProtocolError(503, 'checkpoint_replica_unavailable', 'Local checkpoint replica disconnected'));
        } else if (peers.every(peer => (checkpointPeers.get(peer) ?? -1) >= sequence)) finish();
      };
      const timer = setTimeout(() => finish(new SurfaceProtocolError(503,
        'checkpoint_replica_unavailable', 'Local checkpoint replica did not confirm persistence')), DAEMON_CHECKPOINT_POLICY.ackTimeoutMs);
      checkpointWaiters.add(check); send(); check();
    });
  };

  // System wake recovery — re-publish mDNS, reconnect devices, refresh usage
  core.onSystemWake(() => {
    log('[daemon] System wake detected — recovering devices');
    triggerMdnsRecovery();
    if (esp32SerialRunning()) handleESP32Wake();
    handlePixooWake();
    // Reset backoff from pre-sleep failures and fetch fresh usage after network stabilizes
    resetConsecutiveFailures();
    setTimeout(() => {
      core.refreshClaudeUsageIfAllowed(() => fetchUsageRelayed(port));
    }, 4000);
  });

  // Subscribe to sibling session bridges' timelines + modelCatalog relay
  const timelineRelay = new SessionTimelineRelay(port, core.bridgeTimeline);
  timelineRelay.setOnModelCatalog((models) => {
    // Merge modelCatalog from sibling Claude Code sessions (daemon doesn't run PTY).
    // Gateway may also set catalog — merge both, dedup by key.
    const existing = core.cachedModelCatalog ?? [];
    const existingKeys = new Set(existing.map(m => m.key));
    const merged = [...existing];
    for (const m of models) {
      if (!existingKeys.has(m.key)) {
        merged.push(m);
        existingKeys.add(m.key);
      }
    }
    if (merged.length !== existing.length) {
      core.cachedModelCatalog = merged;
      debug('daemon', `Model catalog merged from sibling: ${merged.length} models total`);
      const snap = core.stateMachine.getSnapshot();
      const stateEvent = buildHubStateEvent(snap);
      lastStateEvent = stateEvent;
      core.broadcast(stateEvent);
      core.broadcastUsage();
    }
  });
  timelineRelay.start();

  // Session focus relay — allows SD plugin to interact with a specific session via daemon
  const focusRelay = new SessionFocusRelay();
  // Remote (cross-machine) sessions aren't in sessions.json. Their only
  // reverse path is same-socket: drive the session down the live push socket
  // it opened — no inbound dial, so NAT'd / SSH-only workers just work.
  focusRelay.setSameSocketResolver((sessionId) => getRemoteSender(sessionId) ?? null);
  // Push-channel frames from session bridges (register / state / reverse events).
  const handlePushChannelMessage = createPushChannelHandler({ core, focusRelay });
  focusRelay.setEventHandler((evt) => {
    if (evt.type === 'state_update') {
      const focusedId = focusRelay.getFocusedSessionId();
      if (focusedId) userFocusedSessionId = focusedId;
      // Merge daemon metadata into the session's state_update
      const merged: any = {
        ...evt,
        sessionId: focusedId,
        focusedSessionId: userFocusedSessionId ?? '',
        modelCatalog: (evt as any).modelCatalog ?? core.cachedModelCatalog,
        gatewayAvailable: core.cachedGatewayAvailable,
        gatewayConnected: core.cachedGatewayConnected,
        gatewayAuthStatus: core.cachedGatewayAuthStatus,
        ollamaStatus: core.cachedOllamaStatus,
        mlxModels: core.cachedMlxModels ?? [],
        mlxResidency: core.cachedMlxResidency,
        gatewayHasError: (evt as any).gatewayHasError ?? core.cachedGatewayHasError,
        moduleHealth: moduleHealthProvider(),
      };
      lastStateEvent = merged;
      core.wsServer.broadcast(merged);
    } else if (evt.type === 'usage_update') {
      // Sync daemon cache with relay's already-adjusted values (prevents oscillation)
      const u = evt as any;
      const preferOwnClaudeUsage = core.claudeStatuslineIsFresh();
      if (!preferOwnClaudeUsage && core.cachedApiUsage && syncRelayedClaudeUsage(core.cachedApiUsage, u)) {
        core.apiUsagePreAdjusted = true;
      }
      // WHICH half of the relayed event survives, and why, lives in
      // `resolveRelayedUsageEvent`. It was inlined here until issue #253: this is
      // the daemon's most flicker-sensitive path, its whole history is about not
      // clobbering the dashboard, and an inline branch had no test seam.
      core.wsServer.broadcast({ ...resolveRelayedUsageEvent({
        relayed: u,
        preferOwnClaudeUsage,
        ownCodexRateLimits: core.lastBuiltCodexRateLimits,
        ownLiveFamilyAuthorityExpiresAtMs: core.lastBuiltCodexLiveFamilyAuthorityExpiresAtMs,
        ownZaiRateLimits: core.zaiQuotaForWire() ?? undefined,
        buildOwnUsage: () => core.buildUsage() as UsageEvent,
      }), ollamaStatus: core.cachedOllamaStatus ?? undefined,
      mlxModels: core.cachedMlxModels ?? [], mlxResidency: core.cachedMlxResidency });
    } else {
      // prompt_options — relay as-is
      core.wsServer.broadcast(evt);
    }
  });

  // The reply to a `query_session_timeline`, for a WebSocket client (the raw
  // handler below) and a board on USB alike; registered before the serial
  // module can open a port. Tool rows go only to a surface that opted in.
  const sessionTimelineReply = wireSessionTimelineReplies({
    resolveSessionId: resolveDeviceSessionId,
    entriesFor: (sessionId, sinceMs, toolEvents) => {
      let entries = core.bridgeTimeline.getHistoryForSession(sessionId, sinceMs, undefined, { toolEvents });
      // Passively-observed sessions never push timeline rows (the relay only
      // covers managed + hook sessions), so the store comes back empty for
      // them. Reconstruct a recent-activity timeline from their transcript so
      // the device's Detail view isn't stuck on "No recent activity yet".
      if (entries.length === 0) {
        try {
          entries = transcriptTimelineForSession(sessionId, { since: sinceMs });
        } catch { /* read-only best effort */ }
      }
      // Kiro keeps its transcript in its OWN store, so the Claude reader
      // above can never find one — and no `kiro_*` hook has ever reached
      // this daemon (v2 has no global hook surface at all), so the timeline
      // store is empty for it too. Without this branch an observed Kiro
      // session's Detail view is empty whatever it does.
      if (entries.length === 0 && sessionId.startsWith('observed:kiro')) {
        try {
          entries = kiroTimelineForSession(sessionId, { since: sinceMs });
        } catch { /* read-only best effort */ }
      }
      return entries;
    },
  });

  // mDNS + device modules
  const deviceModules = createDefaultModules('daemon' as any);
  // AGENTDECK_DAEMON_NO_SERIAL=1 leaves the daemon fully functional over WiFi
  // (mDNS, WiFi WS, WiFi OTA) but never opens the USB serial ports. This frees
  // a board's /dev/cu.* for an exclusive external serial capture (e.g. reading a
  // panic backtrace during a WiFi OTA) that otherwise fights the daemon's serial
  // reader for bytes. Diagnostic gate only; normal daemons keep serial on.
  const serialMode = process.env.AGENTDECK_DAEMON_NO_SERIAL === '1' ? false : 'auto';
  // Note: the D200H has no device module — direct-HID control was retired. It is
  // driven exclusively by the Ulanzi Studio plugin (`ulanzi-plugin`) over WebSocket;
  // the daemon never opens it over HID. Its health is reported via the Ulanzi client
  // count in moduleHealthProvider below.
  const startedModules = await initModules(
    deviceModules,
    daemonModuleConfigs(posture, serialMode, loadDaemonSettings().udpDiscoveryEnabled === true),
    {
      port, authToken: core.authToken, projectName: 'AgentDeck', wsServer: core.wsServer,
      // AdbModule restricts `adb reverse` to USB transports under loopback —
      // a TCP/mDNS adb device would carry the tunnel over the LAN.
      loopbackOnly: posture.loopbackOnly,
    },
  );

  reloadPixooConfiguration = async () => {
    if (ownerStopping || daemonModuleConfigs(posture, serialMode).pixoo === false) return;
    const mod = deviceModules.find(m => m.name === 'pixoo');
    if (!mod) return;
    if (startedModules.includes(mod)) {
      const { reloadPixooDevices } = await import('./pixoo/pixoo-bridge.js');
      reloadPixooDevices(readPixooConfiguration(getDataDir()).devices);
    } else if (await mod.shouldActivate('auto') && !ownerStopping) {
      await mod.start({port,authToken:core.authToken,projectName:'AgentDeck',wsServer:core.wsServer,loopbackOnly:posture.loopbackOnly});
      startedModules.push(mod);
    }
  };

  moduleHealthProvider = () => {
    const modules = buildNodeModuleHealth(startedModules);
    const einkDevices = collectEinkDevices();
    if (einkDevices.length > 0) {
      modules.einkDevices = { available: true, devices: einkDevices };
    }
    const androidDashboards = collectAndroidDashboards();
    if (androidDashboards.length > 0) {
      modules.androidDashboards = { available: true, devices: androidDashboards };
    }
    const streamDeckDevices = collectStreamDeckDevices();
    if (streamDeckDevices.length > 0) {
      modules.streamDeck = { available: true, devices: streamDeckDevices };
    }
    // WiFi-WS ESP32 boards. Same data as /devices `esp32-wifi` — without this
    // the dashboards (macOS/iOS/Android) never learn a WiFi-only board exists,
    // since they read moduleHealth off state_update, not /devices.
    const wifiEsp32 = listWifiEsp32Devices();
    if (wifiEsp32.length > 0) {
      modules.esp32Wifi = {
        available: true,
        devices: wifiEsp32.map((d) => ({
          board: d.board,
          ip: d.ip ?? null,
          version: d.version ?? null,
          stale: d.stale,
          serialActive: d.serialActive,
          usageCodex5H: d.usageCodex5H ?? null,
          usageCodex7D: d.usageCodex7D ?? null,
          repaintCount: d.repaintCount ?? null,
          fullRefreshCount: d.fullRefreshCount ?? null,
          rssiDbm: d.rssiDbm ?? null,
        })),
      };
    }
    const tuiClients = core.wsServer.getTuiClients();
    if (tuiClients.length > 0) {
      modules.tuiDashboards = {
        available: true,
        devices: tuiClients.map((c) => ({ id: c.id, name: c.name, kind: 'tui' })),
      };
    }
    const ulanziPluginConnected = core.wsServer.getUlanziClientCount() > 0;
    if (ulanziPluginConnected) {
      modules.d200h = {
        connected: true,
        driver: 'ulanzi-plugin',
      };
    }
    return modules;
  };
  core.setModuleHealthProvider(moduleHealthProvider);
  core.setAssistantProvider(() => assistantRegistry.snapshot());
  core.setExternalTaskProvider(() => taskRegistry.snapshot());
  core.addInterval(setInterval(() => {
    if (taskRegistry.sweep()) announceAssistants();
  }, 10_000));
  core.setDotDeckProvider(() => { const dot = dotHost?.deckSnapshot() ?? (dotConfigured
    ? { configured: true, hosting: false, reportState: null, reportedAt: null, expiresAt: null } : null);
    return dot ? dotSurfaceSnapshot(dot, readDotAppearance(getDataDir()), dot.relation ?? null) : null;
  });

  // iDotMatrix BLE is now driven by IDotMatrixModule (registered in
  // createDefaultModules): the module owns spawning the Python sync client,
  // zero-config auto-discovery, and teardown — so the daemon doesn't start it
  // directly here anymore (avoids double-spawn).

  // Serial module state provider (heartbeat needs cached state)
  const serialModule = startedModules.find(m => m.name === 'serial') as SerialModule | undefined;
  if (serialModule) {
    serialModule.setStateProvider(() => lastStateEvent);
    serialModule.setUsageProvider(() => core.buildUsage());
    // Send full state (state + usage + sessions) when new ESP32 device connects
    serialModule.setInitialStateProvider(() => {
      const events: BridgeEvent[] = [];
      if (lastStateEvent) events.push(lastStateEvent);
      events.push(core.buildUsage());
      events.push(deviceDisplayState() as BridgeEvent);
      // Seed the last few timeline entries so a freshly (re)connected board's
      // ticker shows the real latest event instead of whatever its ring last
      // held. Kept to 6 entries — the whole line must stay well under the
      // small (4KB) serial RX buffers on non-TRMNL 7.5" boards; prepareForSerial
      // byte-caps each entry's raw/detail at send time. Claude's tool rows are
      // left out before the six are counted, since boards never receive them.
      const recent = boardTimelineSeed(core.bridgeTimeline.getHistory(), 6);
      if (recent.length > 0) {
        events.push({ type: 'timeline_history', entries: recent } as BridgeEvent);
      }
      // Sessions list (async enrichment runs synchronously from cache here)
      core.broadcastSessionsList().catch(() => {});
      return events;
    });
    // Heartbeat re-sync: display_state is otherwise edge-triggered, and a board
    // that misses the wake edge stays dark until power-cycled.
    serialModule.setDisplayStateProvider(
      () => deviceDisplayState() as BridgeEvent,
    );
    // Heartbeat re-sync: sessions_list is edge-triggered too, so a board that
    // reconnects across a daemon handoff during a quiet window would otherwise
    // stay on "no active sessions" until the next session change.
    serialModule.setSessionsListProvider(() => core.getLastSessionsListEvent());
    // Include ESP32 serial connections in client count for polling guards
    core.setExternalClientCountProvider(() => esp32ConnectionCount());
  }

  // Cable-free ESP32 re-arm (daemon only — a session bridge shares WsServer and
  // has no business provisioning boards). Reads the token live, like every other
  // provisioning path, so a handover reaches a board re-arming right now.
  core.wsServer.setEsp32AdoptionProvider(() => ({
    authToken: getOrCreateToken(),
    bridgeIp: getLanIp(),
    bridgePort: port,
  }));

  // Operator-approval authentication (daemon only, for the same reason). The
  // roster belongs to the process that serves the operator's approval routes;
  // a session bridge sharing WsServer must not answer "is this peer approved?"
  // from a second, unowned copy of it.
  core.wsServer.setPairingApprovalHooks({
    isApproved: (ip, deviceId) => isApprovedPeer(ip, deviceId, getPairingGeneration()),
    record: (ip, deviceId, staleToken) => recordKnock(ip, deviceId, staleToken, Date.now(), getPairingGeneration()),
  });

  // WS-path display_state re-sync: the 5s serial heartbeat above only covers
  // USB-attached boards. WiFi boards (TRMNL 7.5") receive display_state edge-
  // triggered over the plugin WS — a missed wake edge would leave an e-ink
  // panel showing the sleep card forever. Re-broadcast at a slow cadence so
  // any board that missed the edge self-heals within 15s.
  {
    updateSky();
    const displayResync = setInterval(() => {
      updateSky();
      if (core.wsServer.getClientCount() > 0) {
        core.wsServer.broadcast(deviceDisplayState() as BridgeEvent);
      }
    }, 15_000);
    displayResync.unref?.();

    // WiFi ESP32 diagnostics: boards only announce device_info on connect unless
    // asked. Poll slowly so /devices can show uptime/reset changes and distinguish
    // a real reboot from a display/WS redraw.
    liveLoop?.tick();
    const wifiDeviceInfoPoll = setInterval(() => {
      if (!ownerStopping) liveLoop?.tick();
      livePresence?.sample(observedBoards());
      if (core.wsServer.getClientCount() > 0) {
        core.wsServer.broadcast({ type: 'device_info_request' } as unknown as BridgeEvent);
      }
    }, 30_000);
    wifiDeviceInfoPoll.unref?.();

    // ONE serial message handler. `onESP32Message` REPLACES rather than adds,
    // so a second registration silently unhooks the first — which is why the
    // credential re-arm below shares this callback with WiFi auto-provisioning
    // instead of registering beside it. The WiFi config is read on each
    // device_info rather than once here, so credentials saved after startup
    // (POST /esp32/wifi, `agentdeck wifi-setup`, a hand edit) apply without a
    // restart.
    const lanIp = getLanIp();
    // Boards flashed before `auth_provision` existed cannot be re-armed by it —
    // they drop the unknown type silently, and the daemon has no way to tell
    // "understood" from "ignored" except by the ack not arriving. So a board
    // that stays quiet falls back to the one message its firmware does
    // understand. It is a FALLBACK because it costs a WiFi re-associate: it
    // fires once per board per token, only after the silence, and only when the
    // user has auto-provisioning on (it carries their WiFi credentials). A board
    // reporting `wifiCredId` is never sent it (`sendLegacyRearmProvision`).
    const legacyRearmTimers = new Map<string, NodeJS.Timeout>();
    // Bounds the fallback to once per board per token. The rule and the
    // measurement that forced it live in the module.
    const legacyRearm = new LegacyRearmLedger();
    const cancelLegacyRearm = (portPath: string): void => {
      const timer = legacyRearmTimers.get(portPath);
      if (!timer) return;
      clearTimeout(timer);
      legacyRearmTimers.delete(portPath);
    };
    onESP32Message((portPath, msg) => {
      if (msg.type === 'device_info') {
        livePresence?.info(msg);
        livePanel?.info(portPath, msg);
      }
      const wifiConfig = msg.type === 'device_info' ? loadWifiConfig() : null;
      // Keep every serial-attached board armed with the token this daemon is
      // actually serving. Deliberately not gated on auto-provision: a board
      // needs a valid credential whether or not this machine hands out WiFi
      // credentials, and it needs one most when its radio is already up — the
      // case `shouldSendWifiProvision` skips on purpose. Reads the token live
      // rather than through `core.authToken` so a handover adoption reaches
      // the fleet.
      if (msg.type === 'device_info') {
        const armed = sendAuthProvisionToAll({
          type: 'auth_provision',
          authToken: getOrCreateToken(),
          bridgeIp: lanIp,
          bridgePort: port,
        });
        if (armed.length > 0) log(`[agentdeck] Pairing token armed on ${armed.length} ESP32 device(s) after ${portPath}`);
        if (wifiConfig?.autoProvision) {
          const currentToken = getOrCreateToken();
          for (const armedPort of armed) {
            if (legacyRearmTimers.has(armedPort)) continue;
            if (!legacyRearm.needsRearm(armedPort, currentToken)) continue;
            const timer = setTimeout(() => {
              legacyRearmTimers.delete(armedPort);
              // Record BEFORE the send: a write that fails is still an attempt
              // this token made, and retrying it on the next device_info is the
              // loop this map exists to end. A board that stays unreachable is
              // re-armed again when the token next changes, or when the daemon
              // restarts — both of which are real events, unlike a 30s poll.
              legacyRearm.markRearmed(armedPort, currentToken);
              // The credentials as they are now, not as they were 1.5 s ago.
              const rearmConfig = loadWifiConfig() ?? wifiConfig;
              const sent = sendLegacyRearmProvision(armedPort, buildWifiProvision({
                ssid: rearmConfig.ssid,
                password: rearmConfig.password,
                bridgeIp: lanIp,
                bridgePort: port,
                authToken: getOrCreateToken(),
              }));
              if (sent) {
                log(`[agentdeck] ${armedPort}: firmware predates auth_provision — re-armed over the legacy WiFi provision path`);
              }
            }, LEGACY_REARM_GRACE_MS);
            timer.unref?.();
            legacyRearmTimers.set(armedPort, timer);
          }
        }
      } else if (msg.type === 'auth_provision_ack') {
        // The board understood `auth_provision`, so the legacy WiFi re-provision
        // is not needed for it at all. Mark the current token as handled so a
        // later device_info cannot schedule one behind the cancelled timer.
        cancelLegacyRearm(portPath);
        legacyRearm.markUnderstood(portPath, getOrCreateToken());
        if (msg.changed) log(`[agentdeck] ESP32 pairing token re-armed on ${portPath}`);
      }

      if (msg.type === 'wifi_provision_ack') {
        log(`[agentdeck] ESP32 ${describeWifiProvisionAck(parseWifiProvisionAck(msg, Date.now()))} (${portPath})`);
        return;
      }
      if (!wifiConfig?.autoProvision) return;
      const shouldRefreshIps10Endpoint = msg.type === 'device_info' &&
        msg.board === 'ips_10' &&
        msg.wifiConnected &&
        !msg.wifiRadioParked;
      if (msg.type === 'device_info' && (!msg.wifiConnected || shouldRefreshIps10Endpoint)) {
        // Built per send: the credential id each board is compared against is
        // derived from the token this very message carries.
        const sent = sendWifiProvisionToAll(buildWifiProvision({
          ssid: wifiConfig.ssid,
          password: wifiConfig.password,
          bridgeIp: lanIp,
          bridgePort: port,
          authToken: getOrCreateToken(),
        }));
        if (sent > 0) log(`[agentdeck] WiFi provision sent to ${sent} ESP32 device(s) after ${portPath}`);
      }
    });
  }

  log(`[agentdeck] WebSocket server ready on port ${port}`);
  log('[agentdeck] Pairing credential ready; run "agentdeck qr" to pair a device.');

  // Initialize APME store + collector so the daemon can serve /apme/* HTTP
  // routes. `setApme` on core is gated against the `daemon` meta-session so
  // register/deregister won't open a bogus run. Session bridges opening their
  // own connection to the same sqlite file is safe under WAL mode.
  // emitTimeline: forward task hierarchy entries (task_start / task_end) into
  // the daemon's bridgeTimeline so downstream dashboards see task headers.
  const daemonProjectTimeline = isTimelineProjectionEnabled();
  apme = await initApme(undefined, {
    emitTimeline: (entry) => core.bridgeTimeline.addEntry(entry),
    projectSampleTimeline: daemonProjectTimeline,
    emitProjectedTimeline: (entry) => core.bridgeTimeline.addEntry(entry, { bypassSuppression: true }),
  });
  if (apme) {
    core.setApme(apme);
    if (daemonProjectTimeline) {
      core.bridgeTimeline.setSuppressLocalChatTool(true);
      log('[agentdeck] APME timeline projection ENABLED — chat/tool rows derive from SessionSample');
    }
    log(`[agentdeck] APME enabled — store=${apme.store.dbPath} routes=/apme/*`);
    // Re-adopt the runs the previous daemon left open BEFORE any hook is
    // served: a session that carried on across the restart continues its run
    // instead of stranding it for the reaper (see `rehydrateOpenRuns`).
    // Rows the OLD reaper stamped `orphaned` on evidence that now reads
    // `idle_gap` — one idempotent pass, evidence-gated (see the store).
    try {
      const reclassified = apme.store.reclassifyReapedTasks();
      if (reclassified > 0) log(`[agentdeck] APME re-stamped ${reclassified} reaped task(s) as idle_gap — every turn had closed normally`);
    } catch { /* store logs it */ }
    // Verdicts the judge reached on tasks it would now decline — scored
    // against silence, or on a usage-limit notice — are withdrawn so they
    // stop ranking real work. Bounded to the same 30-day window the backlog
    // drain reads; idempotent after the first pass.
    try {
      // The drain's bound, not a second copy of it — an SSOT, not a fix. The
      // residual is real and stays: retraction runs once at daemon start
      // against its own clock, while the drain and `judge-health` evaluate the
      // boundary later against theirs, so a task readmitted at day 29.9 is past
      // the cutoff within hours. `readmitTask` clears its notGradeable stamp,
      // moving it out of `declined` (explicitly not a miss) into `agedOut`
      // (permanent). Narrowing the readmission window would trade that for
      // never readmitting a class of task at all, which is the worse loss.
      const r = retractUngradeableVerdicts(apme.store, Date.now() - TASK_JUDGE_DRAIN_WINDOW_MS);
      const n = r.no_reply + r.aborted_only + r.trivial + r.notification_only;
      if (n > 0) log(`[agentdeck] APME withdrew ${n} verdict(s) reached without the agent's work — no reply ${r.no_reply}, client-ended ${r.aborted_only}, trivial ${r.trivial}, notice-only ${r.notification_only}`);
      if (r.readmitted > 0) log(`[agentdeck] APME re-admitted ${r.readmitted} declined task(s) to the judge backlog — their tool trajectory is the agent's work`);
    } catch (err) {
      log(`[agentdeck] APME verdict retraction failed: ${String(err)}`);
    }
    try {
      const r = apme.collector.rehydrateOpenRuns();
      if (r.runs > 0) {
        log(`[agentdeck] APME resumed ${r.runs} open run(s) from the store — ${r.tasks} task(s), ${r.turns} open turn(s), ${r.armed} idle-gap timer(s) re-armed${r.recovered > 0 ? `, ${r.recovered} turn(s) closed from the agent's own record` : ''}`);
      }
    } catch (err) {
      log(`[agentdeck] APME rehydrate failed: ${String(err)}`);
    }
    // Fire-and-forget judge backend probe. Result is cached on
    // apme.runner.lastBackendProbe and surfaced on /health so users discover
    // misconfiguration (no MLX server running, missing API key, etc.) without
    // having to wait for the first eval to fail.
    void apme.runner.refreshBackendProbe(loadApmeConfig().judge).then(status => {
      if (status.status === 'ready') {
        log(`[agentdeck] APME judge ready: ${status.backend}${status.model ? ` (${status.model})` : ''}${status.latencyMs !== undefined ? ` ${status.latencyMs}ms` : ''}`);
      } else {
        log(`[agentdeck] APME judge ${status.backend} ${status.status} — ${status.reason ?? 'no reason'}. Deterministic layer (lint/build/test) keeps running.`);
      }
    });
  } else {
    // initApme() already logged the specific reason via logError. This second
    // line tells the user where to look + what's lost so the gap doesn't pass
    // for "everything's fine, just no /apme/ routes".
    log('[agentdeck] APME unavailable — no run/turn/task evals will be recorded for sessions on this daemon.');
    // Keep the timeline's task hierarchy alive without APME: emit fallback
    // task_start/task_end rows from the hook boundary signals so the device
    // timeline doesn't degrade to a flat chat/tool stream.
    fallbackTasks = new FallbackTaskTimeline(
      (entry) => core.bridgeTimeline.addEntry(entry),
      { agentType: 'claude-code' },
    );
  }

  // Register session
  core.registerSession('daemon' as any);
  // The observer scans in the background now (collect() returns the cache
  // immediately). When a scan lands fresh observations, push them out via
  // the debounced broadcast so clients don't wait for the next 10 s poll.
  // A relation lands on the session's active APME task; a change to any
  // census rebroadcasts the roster, because a background job starting or a
  // spawned worker exiting moves nothing else a client could notice.
  const persistRelation = (rel: RelationObservation | null): boolean => {
    if (!rel) return false;
    apme?.collector.noteRelation(rel.sessionId, rel);
    return true;
  };
  // Driven by its own timer, not by `onRefreshed`: that edge fires only when
  // the observed PROCESS SET changes, and a background job appearing or a
  // worker finishing changes the process table without changing that set —
  // the same trap the OpenClaw transcript feed fell into.
  let ciPollingStopped = false;
  const ciProbeAfter = new Map<string, number>();
  const ciResultsUntil = new Map<string, number>();
  const ciProbes = new Set<string>();
  const pollCiWaits = () => {
    if (ciPollingStopped) return;
    const now = Date.now();
    const entries = ciWaits.entries(now);
    for (const id of ciWaitProcesses.ended(entries.filter(([, wait]) => wait.agentWaiting), ciWaitOwners, passiveSessionObserver.processSnapshot())) {
      const previous = entries.find(([sid]) => sid === id)?.[1];
      if (previous) ciWaits.closeHead(id, previous.openedAt);
      core.bridgeTimeline.addEntry({ ts: now, type: 'scheduled', raw: 'CI watcher ended · result unconfirmed', sessionId: id, summaryKind: 'none' });
      core.broadcastSessionsList().catch(() => {});
    }
    const active = new Set(entries.map(([id]) => id));
    for (const id of ciProbeAfter.keys()) if (!active.has(id)) ciProbeAfter.delete(id);
    for (const id of ciResultsUntil.keys()) if (!active.has(id)) ciResultsUntil.delete(id);
    for (const [id, wait] of ciWaits.entries(now)) {
      if (wait.phase === 'passed' || wait.phase === 'failed') {
        const until = ciResultsUntil.get(id);
        if (until !== undefined && now >= until) {
          ciWaits.closeHead(id, wait.openedAt); ciResultsUntil.delete(id);
          core.broadcastSessionsList().catch(() => {});
        }
        continue;
      }
      ciResultsUntil.delete(id);
      if (!wait.repo || ciProbes.has(id) || ciProbes.size >= 4 || now < (ciProbeAfter.get(id) ?? 0)) continue;
      ciProbeAfter.set(id, now + 30_000);
      ciProbes.add(id);
      const token = ciWaits.tokenFor(id);
      void probeCiWait(wait).then(evidence => {
        const { phase } = evidence;
        if (ciPollingStopped || !ciWaits.applyEvidence(id, token, evidence)) return;
        if (phase === 'passed' || phase === 'failed') {
          ciResultsUntil.set(id, Date.now() + CI_WAIT_LIFECYCLE.resultAgeMs);
          core.bridgeTimeline.addEntry({ ts: Date.now(), type: 'scheduled',
            raw: `CI ${phase}`, sessionId: id, summaryKind: 'none' });
        }
        core.broadcastSessionsList().catch(() => {});
      }).finally(() => ciProbes.delete(id));
    }
  };
  const antigravityBackground = new AntigravityBackgroundFeed();
  const coordinationTick = () => {
    // A lost background finish must not hold a creature working forever.
    if (backgroundWork.reap(Date.now()).length > 0) core.maybeBroadcastSessionsList();
    // Antigravity background commands come from the transcript. Only sessions
    // the observer still lists may reassert them.
    const passiveSessions = passiveSessionObserver.collect([]);
    const antigravityIds = new Set(passiveSessions.filter(row => row.agentType === 'antigravity').map(row => rawSessionId(row.id)));
    const visibleTasks = new Map([...antigravityBackgroundTasks].filter(([id]) => antigravityIds.has(id)));
    const agNow = Date.now();
    const ag = antigravityBackground.sync(visibleTasks, backgroundWork, ciWaits, agNow);
    for (const id of ag.unconfirmed) {
      core.bridgeTimeline.addEntry({ ts: agNow, type: 'scheduled', raw: 'CI watcher ended · result unconfirmed', sessionId: id, summaryKind: 'none' });
    }
    if (ag.changed) core.broadcastSessionsList().catch(() => {});
    pollCiWaits();
    const peers = coordination.mergePeers(passiveSessions
      .filter((s) => typeof s.pid === 'number' && s.pid > 0)
      .map((s) => ({ sessionId: rawSessionId(s.id), pid: s.pid })));
    let changed = false;
    for (const rel of coordination.observe(passiveSessionObserver.processes(), peers)) {
      if (persistRelation(rel)) changed = true;
    }
    if (changed) core.broadcastSessionsList().catch(() => {});
    // Same cadence, same process table: attach headless `codex exec` runs to
    // their launcher (the observer's exact pid→rollout link, or a pending
    // hook-side run whose process is in this table now) and complete the
    // ones whose process is gone.
    codexExecChildren.reconcile(
      passiveSessionObserver.execChildren(), passiveSessionObserver.processes(), execChildPeers(),
    );
    sweepVanishedCodexRuns();
    sweepDepartedHermes();
  };
  const coordinationTimer = setInterval(coordinationTick, 5_000);
  coordinationTimer.unref?.();
  passiveSessionObserver.onRefreshed = () => {
    // Kiro pushes nothing: no `kiro_*` hook has ever reached this daemon, so
    // without a producer here its session shows in the HUD while the timeline
    // beside it stays empty. #218 taught the per-session QUERY to read Kiro's
    // own transcript; the main timeline is a STREAM, and this is what feeds it.
    try {
      const observedKiro = passiveSessionObserver.collect([])
        .filter((s) => typeof s.agentType === 'string' && s.agentType.startsWith('kiro'));
      const kiroIds = observedKiro.map((s) => s.id);
      const projectBySession = new Map(observedKiro.map((s) => [rawSessionId(s.id), s.projectName]));
      const currentSessions = new Set(kiroIds.map(rawSessionId));
      for (const sessionId of kiroApmeSessions) {
        if (currentSessions.has(sessionId)) continue;
        apme?.collector.closeRun(sessionId);
        kiroApmeSessions.delete(sessionId);
        kiroApmeResponseBySession.delete(sessionId);
      }
      for (const entry of kiroTimelineFeed.pump(kiroIds)) {
        core.bridgeTimeline.addEntry(entry);
        if (!apme || !entry.sessionId) continue;
        const sessionId = rawSessionId(entry.sessionId);
        if (entry.type === 'chat_start') {
          if (!apme.collector.getRunId(sessionId)) {
            apme.collector.openRun({
              sessionId,
              agentType: 'kiro-cli',
              projectName: projectBySession.get(sessionId) ?? undefined,
            });
          }
          kiroApmeSessions.add(sessionId);
          kiroApmeResponseBySession.delete(sessionId);
          apme.collector.ingestHook(sessionId, 'user_prompt_submit', {
            prompt: entry.detail || entry.raw,
            agent_type: 'kiro-cli',
            project_name: projectBySession.get(sessionId),
          });
        } else if (entry.type === 'chat_response' && apme.collector.getRunId(sessionId)) {
          const piece = entry.detail || entry.raw;
          const response = [kiroApmeResponseBySession.get(sessionId), piece].filter(Boolean).join('\n');
          kiroApmeResponseBySession.set(sessionId, response);
          apme.collector.setTurnResponse(sessionId, response);
          apme.collector.noteTurnStop(sessionId);
        }
      }
    } catch (err) {
      debug('daemon', `kiro timeline feed failed: ${String(err)}`);
    }

    // OpenClaw activity is driven directly by subscribed Gateway events.
    core.maybeBroadcastSessionsList();
  };
  // OTel turn boundaries arrive in milliseconds where the observer only re-reads
  // the rollout tail every scan interval, so a span that changed thread state is
  // worth a broadcast of its own.
  codexOtel.onChanged = () => core.maybeBroadcastSessionsList();
  codexOtel.isBackgroundThread = (threadId) => codexAmbientSessions.isAmbient(threadId);
  // A folded child is owned too: `codex exec` exports its OTel spans in one
  // batch at exit, which would otherwise synthesize a `codex-app` row for the
  // thread the roster just deliberately left out.
  codexOtel.isHookOwnedThread = (threadId) =>
    hookCodexSessions.knows(threadId) || codexExecChildren.knows(threadId);
  codexExecChildren.lifecycle = {
    onStart(child) {
      // Anything the child's first hooks minted before it was attached: its
      // own hook row, an APME run, a hub-driver identity. Evidence lives on
      // the parent from here.
      retractCodexThread(child.sessionId, 'headless child');
      // A prompt row its early hooks put on the strip would otherwise spin
      // until the turn watchdog's 3-minute silence rule closed it.
      core.bridgeTimeline.reapOrphanChatStarts(0, Date.now(), undefined, {
        onlySessionId: child.sessionId, label: 'Folded into parent',
      });
      log(`[agentdeck] codex exec ${child.sessionId.slice(0, 8)} is a child of ${child.parentAgentType} ${child.parentSessionId.slice(0, 8)}`
        + (child.cwd ? ` (${basename(child.cwd)})` : ''));
      applyExecChildResult(child, subagentTimeline?.handle({
        eventName: 'SubagentStart',
        payload: execChildPayload(child),
        sessionId: child.parentSessionId,
        agentType: child.parentAgentType,
        projectName: child.parentProjectName,
      }));
    },
    onStop(child, summary) {
      applyExecChildResult(child, subagentTimeline?.handle({
        eventName: 'SubagentStop',
        payload: { ...execChildPayload(child), ...(summary ? { last_assistant_message: summary } : {}) },
        sessionId: child.parentSessionId,
        agentType: child.parentAgentType,
        projectName: child.parentProjectName,
      }));
    },
  };
  function execChildPayload(child: CodexExecChild): Record<string, unknown> {
    return {
      agent_id: child.sessionId,
      agent_type: 'codex exec',
      // The topic directory is the one thing that tells twelve siblings
      // apart when the run said nothing.
      ...(child.cwd ? { task_subject: basename(child.cwd) } : {}),
    };
  }
  function applyExecChildResult(
    child: CodexExecChild,
    result: SubagentTimelineResult | undefined,
  ): void {
    if (!result) return;
    if (result.sampleEvent) apme?.collector.noteSubagentLifecycle(child.parentSessionId, result.sampleEvent);
    if (result.censusChangedFor) core.broadcastSessionsList().catch(() => {});
  }
  /** Observed sessions with a pid — the launchers a headless run may descend
   *  from. Bare ids, since that is how hooks and the census name them. */
  function execChildPeers(): ExecChildPeer[] {
    const peers: ExecChildPeer[] = [];
    for (const s of passiveSessionObserver.collect([])) {
      if (!(typeof s.pid === 'number' && s.pid > 0) || !s.agentType) continue;
      if (codexExecChildren.knows(rawSessionId(s.id))) continue;
      peers.push({ sessionId: rawSessionId(s.id), pid: s.pid, agentType: s.agentType, projectName: s.projectName });
    }
    return peers;
  }
  /** Whether any row shows this Codex session — observer, OTel or hook. */
  function codexSessionShown(sid: string): boolean {
    if (hookCodexSessions.snapshot().some((s) => s.sessionId === sid)) return true;
    return codexOtel.applyTo(passiveSessionObserver.collect([])).some((s) =>
      (s.agentType === 'codex-cli' || s.agentType === 'codex-app') && rawSessionId(s.id) === sid);
  }
  /** Answer a Codex hold request (shared/src/codex-approval-hold.ts): hold it for a
   *  device's Allow/Deny, or answer at once with nothing so Codex draws its own
   *  prompt. A held request shows the prompt with its button; a released one
   *  leaves the prompt as display-only, since Codex is drawing it now. */
  async function holdCodexApproval(json: Record<string, unknown>, header: string, res: import('http').ServerResponse): Promise<void> {
    const sid = typeof json.session_id === 'string' ? json.session_id : '';
    if (codexApprovalProbes.isClosed(sid, codexApprovalTurnId(json))) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('');
      return;
    }
    // Only confirmed human review belongs on a device. Unreadable evidence
    // passes without intercepting the agent's own approval flow.
    const probe = codexApprovalProbes.begin(sid, () => !res.destroyed);
    const readStarted = performance.now();
    const reviewer = await codexApprovalReviewerForHook(json);
    const current = probe.current();
    probe.dispose();
    if (!current || res.destroyed || !codexApprovalNeedsHuman(reviewer)) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('');
      return;
    }
    const question = buildCodexPermissionQuestion(json);
    const holdMs = codexApprovalHoldMs(header, OBSERVED_APPROVAL_HOLD_MS, performance.now() - readStarted);
    const background = sid !== '' && (codexAmbientSessions.isAmbient(sid) || isCodexBackgroundCwd(json.cwd));
    const execChild = sid !== '' && codexExecChildren.knows(sid);
    const verdict = holdMs === null
      ? { hold: false, reason: 'no-budget' }
      : codexHoldDecision({
        enabled: OBSERVED_APPROVAL_ENABLED,
        clientCount: core.wsServer.getClientCount(),
        sessionId: sid,
        background,
        execChild,
        visible: sid !== '' && codexSessionShown(sid),
        alreadyHeld: sid !== '' && codexApprovalHolds.requestIdFor(sid) !== undefined,
      });
    if (!verdict.hold || holdMs === null) {
      debug('daemon', `Codex approval not held: ${verdict.reason} (${sid.slice(0, 8) || 'no session'})`);
      // The display-only prompt still belongs on the row when Codex ran only
      // this handler (the notification one untrusted or removed).
      if (sid && !background && !execChild && !codexApprovalHolds.requestIdFor(sid) && !getAwaitingOverlay(sid)) {
        setAwaitingOverlay(sid, question, undefined, { sticky: true });
        core.broadcastSessionsList().catch(() => {});
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('');
      return;
    }
    const requestId = codexApprovalHolds.begin(sid);
    debug('daemon', `Codex approval held: req=${requestId} sid=${sid.slice(0, 8)} for ${holdMs} ms`);
    setAwaitingOverlay(sid, question, requestId, { sticky: true });
    core.broadcastSessionsList().catch(() => {});
    registerPending(requestId, res, {
      sessionId: sid,
      tool: typeof json.tool_name === 'string' ? json.tool_name : undefined,
      timeoutMs: holdMs,
      buildBody: codexApprovalDecisionBody,
      onResolved: (decision) => {
        const outcome = codexApprovalHolds.finish(sid, requestId, decision);
        const current = getAwaitingOverlay(sid);
        if (current?.requestId === requestId) {
          if (outcome === 'pass') setAwaitingOverlay(sid, current.question, undefined, { sticky: true });
          else clearAwaitingOverlay(sid);
        }
        core.broadcastSessionsList().catch(() => {});
      },
    });
    // Codex killed the hook (Ctrl+C, quit): nothing will read an answer now.
    releaseHoldOnHookClose(requestId, res);
  }
  /** A held hook whose HTTP client went away — the agent killed the hook,
   *  the hook's own timeout fired (the pre-fix Windows script gave up after
   *  2 s), the user quit — can no longer deliver a decision. Release it as
   *  `pass` at once instead of keeping its device prompt (and the session's
   *  one-hold slot) for the rest of the 25 s hold. */
  function releaseHoldOnHookClose(requestId: string, res: import('http').ServerResponse): void {
    res.on('close', () => {
      if (isPendingRequest(requestId)) passPending(requestId);
    });
  }
  /** A deck's Allow / Deny keys on a held Codex approval send an option press
   *  on the session (the Stream Deck: `select_option` 0 / 1 inside
   *  `session_command`), never `permission_decision`. Answer the hold through
   *  the resolution `permission_decision` uses. False = no hold is open on the
   *  session, and the caller routes the command as before. */
  function answerCodexApproval(sessionId: string, command: Record<string, unknown>): boolean {
    const sid = rawSessionId(sessionId);
    const press = codexApprovalHolds.press(sid, command, getAwaitingOverlay(sid));
    if (!press) return false;
    if (press.kind === 'answer') {
      debug('daemon', `Codex approval answered by a press: ${press.decision} (${sid.slice(0, 8)})`);
      resolvePending(press.requestId, press.decision);
    } else if (press.kind === 'stale') {
      debug('daemon', `Codex approval press dropped: answers a prompt the hold no longer shows (${sid.slice(0, 8)})`);
      core.broadcastSessionsList().catch(() => {});
    } else {
      debug('daemon', `Codex approval press ignored: not an Allow or a Deny (${sid.slice(0, 8)})`);
    }
    return true;
  }
  /** Undo everything a Codex thread's hooks created before it was classified
   *  as not-a-session (ambient suggestion thread, headless child). */
  function retractCodexThread(sid: string, reason: string): void {
    hookCodexSessions.forget(sid);
    codexOtel.forget(sid);
    subagentTimeline?.forget(sid);
    coordination.forget(sid);
    ciWaits.forget(sid);
    ciWaitOwners.delete(sid);
    hookSessionsSeen.delete(sid);
    hookSessionLastSeenAt.delete(sid);
    codexApmeSessions.delete(sid);
    codexRosterAbsentSince.delete(sid);
    const runId = apme?.collector.getRunId(sid);
    if (apme && runId) {
      apme.collector.releaseRun(runId);
      try { apme.store.deleteRun(runId); }
      catch (err) { debug('APME', `deleteRun for ${reason} ${sid.slice(0, 8)} failed: ${String(err)}`); }
    }
  }
  /** Close the APME run of a Codex session that has left every roster —
   *  observer rows, hook rows and OTel-synthesized rows — for the grace
   *  period. Codex has no SessionEnd hook, so this is a codex run's normal
   *  close; the grace absorbs one failed `lsof` scan and the 60 s a hook row
   *  outlives its Stop. */
  function sweepVanishedCodexRuns(now = Date.now()): void {
    if (!apme || codexApmeSessions.size === 0) return;
    const present = new Set<string>();
    for (const s of passiveSessionObserver.collect([])) {
      if (s.agentType === 'codex-cli' || s.agentType === 'codex-app') present.add(rawSessionId(s.id));
    }
    for (const s of hookCodexSessions.snapshot()) present.add(s.sessionId);
    for (const s of codexOtel.applyTo([], now)) present.add(rawSessionId(s.id));
    for (const sid of codexApmeSessions) {
      if (!apme.collector.getRunId(sid)) {
        codexApmeSessions.delete(sid);
        codexRosterAbsentSince.delete(sid);
        continue;
      }
      if (present.has(sid)) { codexRosterAbsentSince.delete(sid); continue; }
      const since = codexRosterAbsentSince.get(sid);
      if (since == null) { codexRosterAbsentSince.set(sid, now); continue; }
      if (now - since < CODEX_RUN_VANISH_GRACE_MS) continue;
      try { apme.collector.closeRun(sid); }
      catch (err) { debug('APME', `closeRun for vanished codex ${sid.slice(0, 8)} failed: ${String(err)}`); }
      codexApmeSessions.delete(sid);
      codexRosterAbsentSince.delete(sid);
      debug('APME', `closed codex run ${sid.slice(0, 8)}: its session left the roster ${Math.round((now - since) / 1000)}s ago`);
    }
  }
  /** Close Hermes conversations whose process has exited without a finalize
   *  (one-shot `hermes -z` hard-exits; kill/crash) — the row leaves and its
   *  APME run closes, the same close a finalize would have given it. */
  function sweepDepartedHermes(now = Date.now()): void {
    for (const sid of hermesSessions.sweepDeparted(undefined, now)) {
      ciWaits.forget(sid);
      if (apme?.collector.getRunId(sid)) {
        try { apme.collector.closeRun(sid); }
        catch (err) { debug('APME', `closeRun for departed hermes ${sid.slice(0, 15)} failed: ${String(err)}`); }
      }
      log(`[agentdeck] Hermes ${sid.slice(0, 15)}: its process exited without finalizing; conversation closed`);
    }
  }
  hookCodexSessions.onChanged = () => core.maybeBroadcastSessionsList();
  hermesSessions.onExpired = (sid) => {
    ciWaits.forget(sid);
    // Retiring the row must also release the collector's live-run ownership.
    // Otherwise a quiet Gateway chat remains exempt from the abandoned-run reaper.
    core.bridgeTimeline.reapOrphanChatStarts(0, Date.now(), undefined, { onlySessionId: sid });
    try { apme?.collector.closeRun(sid); }
    catch (err) { debug('APME', `closeRun for expired hermes ${sid.slice(0, 15)} failed: ${String(err)}`); }
    log(`[agentdeck] Hermes ${sid.slice(0, 15)}: silence TTL expired; conversation closed`);
  };
  hermesSessions.onChanged = () => core.maybeBroadcastSessionsList();
  hookOpenCodeSessions.onChanged = () => core.maybeBroadcastSessionsList();
  observeOpenCodeSteerability(() => core.maybeBroadcastSessionsList());

  // ===== Gateway adapter lifecycle =====
  // (gatewayAdapter + gatewayConnecting declared earlier, before HTTP server)

  // Inject OpenClaw virtual session only after Gateway authentication succeeds.
  // Reachability alone is a topology signal, not proof that commands can route.
  core.setSessionsEnricher((sessions) => {
    // Overlay hook-driven awaiting state onto observed (direct-`claude`)
    // sessions — display-only (no requestId, respond-in-terminal UX). Done here
    // in the synchronous enricher (runs on every broadcast) rather than inside
    // the 5s-throttled observer, so a Notification arriving mid-window still
    // surfaces within one frame. Key = the Claude session UUID embedded in
    // `observed:claude:<uuid>`.
    // Codex OTel spans overlay state/tool onto the matching ps-observed row and
    // synthesize a `codex-app` row for any thread the process scan missed —
    // Swift's only Codex-app source, here a second opinion on top of the
    // observer. See bridge/src/codex-otel.ts.
    // Claude hooks correct only existing row state/tool before awaiting wins.
    const passive = hookClaudeSessions.applyTo(passiveSessionObserver.collect(sessions));
    const voiceSettings = loadDaemonSettings().voice as {claudeDelivery?: unknown} | undefined;
    const desktopObserved = desktopApprovals.applyTo(hookCodexSessions.applyTo(codexOtel.applyTo(passive)));
    const observed = applyAwaitingOverlayToObserved(
      hermesSessions.applyTo(hookOpenCodeSessions.applyTo(desktopObserved)),
    )
      .map((s) => {
        // Steering feedback for observed Claude sessions: devices render
        // "stopping at next tool" / queued-directive badges from these.
        if (s.id.startsWith('observed:opencode:')) {
          const sid = s.id.slice('observed:opencode:'.length);
          const controllerInput = s.controllerInput !== false && isOpenCodeSteerable(sid);
          const wait = hookOpenCodeSessions.currentPrompt(sid);
          const liveAnswerable = controllerInput && s.liveAnswerable === true && !!wait && wait.question === s.question;
          return { ...s, controllerInput, liveAnswerable, promptInstanceId: liveAnswerable ? wait?.instance : undefined };
        }
        if (!s.id.startsWith('observed:claude:')) return { ...s, liveAnswerable: false };
        // Will a device press on this session's options reach the agent? Two
        // rungs qualify: this daemon can type into the session's live prompt
        // (a reachable terminal/app host), or it is holding the session's
        // AskUserQuestion open and will answer it with the device's choice.
        // Sent in both polarities — decks read it to decide whether an option
        // is a button or an inert mirror of the terminal.
        const uuid = s.id.slice('observed:claude:'.length);
        const liveAnswerable = Boolean(s.tty || s.appName) || pendingAskGateBySession.has(uuid);
        const snap = steeringSnapshot(uuid);
        return {
          ...s,
          voiceInputRoute: voiceSettings?.claudeDelivery !== 'terminal' && claudeInbox.hasTarget(uuid, s.pid)
            ? 'peer-first' as const : 'terminal' as const,
          liveAnswerable,
          promptInstanceId: pendingAskGateBySession.get(uuid)?.promptInstanceId,
          ...(snap.stopRequested ? { stopRequested: true } : {}),
          ...(snap.queuedDirectives > 0 ? { queuedDirectives: snap.queuedDirectives } : {}),
        };
      });
    // Sessions that attached from another machine over the push channel. They
    // aren't in this daemon's sessions.json, so inject them here (dedup against
    // any id already present from the local registry).
    const localIds = new Set(sessions.map((s) => s.id));
    const remote = listRemoteEnriched().filter((s) => !localIds.has(s.id));
    // Rows a worker daemon relayed (#273). A session this daemon also sees
    // itself keeps the local row — the local one carries this machine's
    // steering state and answers commands without a hop.
    const shownIds = new Set([...localIds, ...observed.map((s) => s.id), ...remote.map((s) => s.id)]);
    const relayed = relayHub.rows().filter((s) => !shownIds.has(s.id));
    const relayedIds = new Set(relayed.map((s) => s.id));
    // Derive per-session elapsed seconds from startedAt so NTP-less devices
    // (ESP32 IPS10 mosaic) render an elapsed value per cell without a wall clock.
    const now = Date.now();
    // Live child-agent census. Hooks key children by the BARE session uuid
    // while these rows are `observed:<agent>:<uuid>`, so normalize before the
    // lookup — the two id forms are the standing trap here.
    const subagentCensus = subagentTimeline?.summaries() ?? new Map();
    const coordinationCensus = coordination.summaries();
    const enrichedSessions = [...sessions, ...observed, ...remote, ...relayed].map((s) => {
      // Daemon-persisted sort pin (#273): observed rows without their own
      // weight inherit their stored slot; managed/remote rows retain --weight.
      const withOrder = sessionOrder.applyTo(s);
      // On-demand review badge (REVIEW tile verdict / REVIEWING state) —
      // applies to every session type, managed included.
      const review = reviewSnapshot(withOrder.id);
      const withReview = Object.keys(review).length > 0 ? { ...withOrder, ...review } : withOrder;
      // Emitted whenever this session has EVER had a child, zeros included: a
      // field that disappears when the last child exits latches "8 running" on
      // every client that merges retain-on-absent.
      const census = subagentCensus.get(rawSessionId(withReview.id));
      const withSubagents = census ? { ...withReview, subagents: census } : withReview;
      // Same emission rule for the coordination census: zeros once observed.
      const coord = coordinationCensus.get(rawSessionId(withReview.id));
      const waitingOn = s.controlMode === 'managed' || remote.some(r => r.id === s.id) || relayedIds.has(s.id)
        ? s.waitingOn : ciWaits.snapshot(rawSessionId(s.id), now);
      const ciLabel = !s.state?.startsWith('awaiting') ? ciWaitLabel(waitingOn) : null;
      const withBackground = backgroundWork.project(rawSessionId(s.id), withSubagents, now);
      const withCensus = { ...withBackground, ...(coord ? { coordination: coord } : {}),
        ...(waitingOn !== undefined ? { waitingOn } : {}), ...(ciLabel ? { activity: ciLabel } : {}) };
      if (withCensus.elapsedSec != null || !withCensus.startedAt) return withCensus;
      const sec = Math.round((now - Date.parse(withCensus.startedAt)) / 1000);
      return Number.isFinite(sec) && sec >= 0 ? { ...withCensus, elapsedSec: sec } : withCensus;
    });
    // Feed the pin store's liveness tracking (lastSeenAt → TTL GC) and the
    // /sessions/order prefix resolver with the observed ids this pass produced.
    localOrigins.update(observed, passiveSessionObserver.processSnapshot().capturedAt,
      new Set([...localIds, ...remote.map(s => s.id), ...relayedIds]));
    lastObservedRosterIds = observed.map((s) => s.id);
    sessionOrder.noteSeen(lastObservedRosterIds);
    // SSOT: inject iff Gateway is authenticated (gatewayConnected). Reachability
    // / adapter-liveness alone must not materialize a session — that kept a
    // phantom OpenClaw alive on devices after it was effectively off. Shared
    // injector with bridge/src/index.ts; mirror of Swift buildSessionsListEvent.
    //
    // State/project/model come from Gateway-LOCAL trackers, never the global
    // `core.stateMachine` snapshot: the daemon hub feeds that same snapshot from
    // every observed Claude/opencode hook, so borrowing it here reported OpenClaw
    // as active whenever any unrelated session was mid-turn. `projectName` is
    // pinned to 'OpenClaw' (Swift parity) rather than the global machine's
    // last-seen project for the same reason.
    const roster = injectOpenClawSession(enrichedSessions, {
      gatewayConnected: core.cachedGatewayConnected,
      state: gatewaySessionState,
      projectName: 'OpenClaw',
      modelName: gatewayModelName,
      controlMode: 'managed',
      // Read live from the adapter rather than cached alongside
      // `gatewaySessionState`: the two would drift, and a row that says
      // "awaiting_permission" while carrying no options is exactly the
      // dead end this fixes.
      approval: gatewayAdapter?.getPendingApproval() ?? null,
      promptInstanceId: gatewayAdapter?.getApprovalInstance(),
    });
    const localRows = roster.filter((r) => !relayedIds.has(r.id));
    localRosterIds = new Set(localRows.map((r) => r.id));
    localRequestIds = new Set(localRows.map((r) => r.requestId).filter((x): x is string => typeof x === 'string'));
    return roster;
  });

  // OpenClaw-specific APME session id. Distinct from `core.sessionId`
  // (the daemon meta-session, which doesn't open a run) and rotates on
  // every connect/disconnect cycle so each Gateway lifetime gets its own
  // APME run with its own task hierarchy. Captured here so both the
  // `connectGatewayAdapter` open + `disconnectGatewayAdapter` close paths
  // can reference the same id.
  let openclawApmeSessionId: string | null = null;
  /** Gateway session key → APME session id. One APME run per OpenClaw session
   *  key, opened on that key's first event and closed when the link drops.
   *
   *  Before this map the run was scoped to the Gateway CONNECTION, so a user
   *  chat, every cron job and every model-eval run (a suite opens a fresh key
   *  per run) shared one run, one `model_id` and one idle-gap boundary. */
  const openclawRunsBySessionKey = new Map<string, string>();

  /** Open (or return) the APME run for one Gateway session key.
   *
   *  `projectName` is the key itself rather than the bare literal "openclaw":
   *  that literal is what made an approval raised by a model-eval harness look
   *  like it came from a conversation the user could not find. */
  function openclawRunForSessionKey(sessionKey: string): string | null {
    const existing = openclawRunsBySessionKey.get(sessionKey);
    if (existing) return existing;
    if (!apme) return null;
    const sessionId = `openclaw:${sessionKey}`;
    try {
      apme.collector.openRun({
        sessionId,
        agentType: 'openclaw',
        projectName: sessionKey,
        // Seed with whatever the catalog last reported. Runs open lazily on a
        // key's first event, so a run opened AFTER `model_info` fired would
        // otherwise persist `model_id=NULL` — the defect that per-run
        // `updateModel` was added to fix, reintroduced by the lazy open.
        ...(gatewayModelName ? { modelId: gatewayModelName } : {}),
      });
    } catch (err) {
      debug('APME', `openRun for OpenClaw ${sessionKey} failed: ${String(err)}`);
      return null;
    }
    openclawRunsBySessionKey.set(sessionKey, sessionId);
    return sessionId;
  }

  function connectGatewayAdapter(): void {
    if (gatewayAdapter || gatewayConnecting) return;
    if (Date.now() < gatewayRetryAtMs) return;
    gatewayConnecting = true;
    log('[agentdeck] OpenClaw Gateway detected, connecting...');

    const adapter = new OpenClawAdapter({ autoReconnect: false });
    // Bind APME — without this OpenClaw never reaches the collector and
    // every chat session collapses to a single session_end task. The
    // adapter's idle-gap timer + chat.send/final ingestion needs an active
    // run to attach turns and task boundaries to.
    if (apme) {
      // The id is minted here (so `hasDirectApmeIngestion` answers from the
      // moment the adapter is wired), but the RUN ROW is opened on first use.
      // Opened eagerly, it was almost always empty: a Gateway restart mints a
      // new one, and 57 such rows over the week to 2026-09-09 held zero turns,
      // zero steps and zero events, each held to the 30-minute orphan reaper.
      // Frames carrying no session key are the only thing that lands in it,
      // and most connections never see one.
      openclawApmeSessionId = `openclaw-${randomUUID()}`;
      const fallbackSessionId = openclawApmeSessionId;
      let fallbackOpened = false;
      adapter.setApmeSession(fallbackSessionId, process.cwd(), () => {
        if (fallbackOpened) return fallbackSessionId;
        try {
          apme.collector.openRun({
            sessionId: fallbackSessionId,
            agentType: 'openclaw',
            projectName: 'openclaw',
            // Seeded for the same reason `openclawRunForSessionKey` seeds it:
            // a run opened AFTER `model_info` fired misses the `updateModel`
            // broadcast that names the catalog default, and persists
            // `model_id=NULL`. Read at OPEN time, so it carries whatever the
            // catalog last reported rather than what it said at connect.
            ...(gatewayModelName ? { modelId: gatewayModelName } : {}),
          });
        } catch (err) {
          debug('APME', `openRun for OpenClaw failed: ${String(err)}`);
          return null;
        }
        fallbackOpened = true;
        return fallbackSessionId;
      });
      adapter.setApmeRunResolver(openclawRunForSessionKey);
    }

    adapter.on('event', (evt: AdapterEvent) => {
      switch (evt.source) {
        case 'hook':
          hubDriver.noteGateway();
          if (evt.event === 'SessionStart') core.stateMachine.handleHookEvent('SessionStart', {});
          // The Gateway ending is not every hook session ending (#545): with
          // hook sessions still live, only its own turn closes.
          else if (evt.event === 'SessionEnd') {
            core.stateMachine.handleHookEvent(hubDriver.hasLiveHookSession() ? 'Stop' : 'SessionEnd', {});
          }
          break;
        case 'parser':
          // `model_info` is deliberately NOT forwarded: the global machine holds
          // one modelName for the whole hub, fed by every observed hook session,
          // and its broadcasts are stamped with the user's focused session — so a
          // model written here by the Gateway is read as that session's own
          // (GLM on a Claude row). It lives in `gatewayModelName` instead, and
          // `gatewaySnapshot()` puts it back on the Gateway's own events.
          if (evt.event !== 'model_info') {
            hubDriver.noteGateway();
            core.stateMachine.handleParserEvent(evt.event, evt.data);
          }
          // Gateway-local activity state for the virtual session row (mirror of
          // Swift `gatewaySessionState`). Kept separate from the global
          // `core.stateMachine` above so the OpenClaw row reflects only the
          // Gateway's own turn lifecycle, not unrelated observed sessions.
          if (evt.event === 'spinner_start') gatewaySessionState = 'processing';
          else if (evt.event === 'idle') gatewaySessionState = 'idle';
          else if (evt.event === 'permission_prompt') gatewaySessionState = 'awaiting_permission';
          // The virtual Gateway row carries the approval's question/options, so
          // a prompt appearing or clearing changes `sessions_list` — not just
          // the state event. Devices read their option cells from that list; a
          // state-only broadcast left them showing the previous prompt (or
          // none) until some unrelated event forced a refresh.
          if (evt.event === 'spinner_start' || evt.event === 'idle' || evt.event === 'permission_prompt') {
            core.broadcastSessionsList().catch(() => {});
          }
          // The OpenClaw adapter emits the real model via a model_info parser
          // event, but it only ever updated the display StateMachine — the APME
          // run was never told, so every openclaw run persisted model_id=NULL.
          if (evt.event === 'model_info') {
            const model = evt.data?.model as string | undefined;
            if (model) {
              gatewayModelName = model;
              // `model_info` rides the connection, not a session key — the
              // Gateway's `chat` frame reports no model, so this is the
              // catalog default rather than the model that answered any one
              // turn. Apply it to every open run as a FLOOR; a per-turn
              // `session_meta` span (which does name the model that answered)
              // overwrites it wherever one arrives.
              if (apme) {
                if (openclawApmeSessionId) apme.collector.updateModel(openclawApmeSessionId, model);
                for (const sessionId of openclawRunsBySessionKey.values()) {
                  apme.collector.updateModel(sessionId, model);
                }
              }
            }
          }
          break;
        case 'metadata':
          if (evt.event === 'model_catalog') {
            const models = evt.data?.models as ModelCatalogEntry[] | undefined;
            if (models) {
              core.cachedModelCatalog = models;
              // Catalog metadata is not Gateway activity: the frame keeps its
              // current driver, and the catalog rides it either way.
              const stateEvent = buildHubStateEvent();
              lastStateEvent = stateEvent;
              core.broadcast(stateEvent);
              core.broadcastUsage();
            }
          } else if (evt.event === 'gateway_health') {
            // Real-time health from the Gateway WS instead of polling
            // `openclaw doctor`. THREE answers, not two: this flag is what
            // turns the OpenClaw creature SICK and the topology LED red on
            // every surface, and `!(evt.data?.ok)` made a frame that simply
            // carried no `ok` indistinguishable from a failing one — the
            // creature then stayed sick until the next frame happened to
            // carry one, up to OpenClaw's 300 s health-monitor interval.
            // `resolveGatewayHealth` is the SSOT both daemons read (shared
            // vectors: shared/gateway-health-vectors.json); an unreadable
            // frame RETAINS the previous value rather than inventing one.
            const verdict = resolveGatewayHealth(evt.data?.payload ?? evt.data);
            if (verdict.known) {
              const changed = verdict.hasError !== core.cachedGatewayHasError;
              core.cachedGatewayHasError = verdict.hasError;
              if (changed) {
                // The one transition that makes a creature look broken was
                // unlogged, so a momentary sick crayfish left no trace and the
                // next report could only be guessed at. Say what decided it.
                log(`[agentdeck] OpenClaw gateway health: ${verdict.hasError ? 'ERROR' : 'ok'}`
                  + ` (via ${verdict.reason}${verdict.detail ? `: ${verdict.detail}` : ''})`);
                core.stateMachine.emit('state_changed', core.stateMachine.getSnapshot());
              }
            } else {
              debug('Gateway', `health frame carried no usable verdict (${verdict.reason}) — keeping hasError=${core.cachedGatewayHasError}`);
            }
          }
          break;
        case 'activity':
          core.stateMachine.onPtyActivity();
          break;
        case 'timeline':
          if (evt.entry) {
            // This handler is wired exclusively to the OpenClaw Gateway adapter
            // (see agentType:'openclaw' at the model_catalog case above), but the
            // adapter emits bare timeline entries without agentType/projectName.
            // Stamp the OpenClaw origin so the attributor doesn't default them to
            // 'AgentDeck'/null. See enrichGatewayTimelineEntry.
            const enriched = enrichGatewayTimelineEntry(evt.entry);
            if (evt.upsert) core.bridgeTimeline.upsertEntry(enriched);
            else core.bridgeTimeline.addEntry(enriched);
            if (enriched.type === 'tool_request') bridgeLogStream.trackToolRequest(enriched.raw);
            // Flip the matching `tool_request` row off `pending`. The resolution
            // has always been emitted as its own row, so the request row kept
            // `status: 'pending'` forever — an approval answered minutes ago
            // still read as outstanding in the timeline. `updateEntryStatus`
            // existed for exactly this and had no production caller.
            if (enriched.type === 'tool_resolved' && enriched.approvalId) {
              // Carry the resolution's own status onto the request row rather
              // than collapsing everything-not-approved into `denied`: an
              // abandoned approval (run cancelled / turn ended / expired) is a
              // non-decision, and flattening it here would undo the split at
              // the one place the two rows are reconciled.
              core.bridgeTimeline.updateEntryStatus(
                enriched.approvalId,
                enriched.status === 'approved' ? 'approved'
                  : enriched.status === 'abandoned' ? 'abandoned'
                    : 'denied',
              );
            }
          }
          break;
        case 'connection': {
          // Do NOT forward gateway adapter connection events as bridge connection
          // events — WS clients would interpret them as their own bridge disconnect
          // and show "disconnected" UI. Gateway status is conveyed via state_update
          // (agentType/gatewayAvailable) and sessions_list.
          if (evt.status === 'connected') {
            core.cachedGatewayAvailable = true;
            core.cachedGatewayConnected = true;
            core.cachedGatewayAuthStatus = 'connected';
            gatewaySessionState = 'idle';
            bridgeLogStream.start();
            gatewayFailedAttempts = 0;
            gatewayRetryAtMs = 0;
            log('[agentdeck] OpenClaw Gateway connected');
            settleGatewayInstability(Date.now());
            if (core.stateMachine.getSnapshot().state === 'disconnected') {
              core.stateMachine.handleHookEvent('SessionStart', {});
            }
            // Force full state broadcast — through the hub builder, so a
            // reconnect mid-Claude-turn announces the Gateway's own (idle)
            // state rather than the machine's `processing` + foreign tool.
            hubDriver.noteGateway();
            const gwStateEvent = buildHubStateEvent();
            lastStateEvent = gwStateEvent;
            core.wsServer.broadcast(gwStateEvent);
            core.broadcastUsage();
            core.broadcastSessionsList().catch(() => {});
          } else {
            core.cachedGatewayConnected = false;
            core.cachedGatewayAuthStatus = 'gateway_not_found';
            // Reset activity to idle; gatewayModelName is preserved across brief
            // disconnects (Swift parity) so a flap doesn't blank the model chip.
            gatewaySessionState = 'idle';
            hubDriver.noteGatewayGone();
            bridgeLogStream.stop();
            log('[agentdeck] OpenClaw Gateway disconnected');
            core.stateMachine.emit('state_changed', core.stateMachine.getSnapshot());
            core.broadcastSessionsList().catch(() => {});
            const flapAt = Date.now();
            gatewayFlaps.record(flapAt);
            assessGatewayInstability(flapAt).catch((err) => {
              debug('Gateway', `instability assessment failed: ${String(err)}`);
            });
          }
          break;
        }
      }
    });

    // The adapter runs without autoReconnect, so 'exit' (its socket closed) is
    // final: drop it so the next probe tick can dial a fresh one. Guarded by
    // identity — a late exit from a replaced adapter must not tear down its
    // successor.
    let everConnected = false;
    adapter.on('event', (evt: AdapterEvent) => {
      if (evt.source === 'connection' && evt.status === 'connected') everConnected = true;
    });
    adapter.on('exit', () => {
      if (!everConnected) {
        gatewayFailedAttempts += 1;
        const delayMs = Math.min(5000 * 2 ** (gatewayFailedAttempts - 1), 300_000);
        gatewayRetryAtMs = Date.now() + delayMs;
        log(`[agentdeck] OpenClaw Gateway handshake did not complete; retrying in ${Math.round(delayMs / 1000)}s`);
      }
      if (gatewayAdapter === adapter) disconnectGatewayAdapter();
    });

    adapter.start({ port, externalServer: httpServer } as any).then(() => {
      gatewayAdapter = adapter;
      gatewayConnecting = false;
    }).catch((err) => {
      log(`[agentdeck] Failed to connect to Gateway: ${err}`);
      gatewayConnecting = false;
      core.cachedGatewayConnected = false;
      core.cachedGatewayAuthStatus = 'gateway_not_found';
      core.stateMachine.emit('state_changed', core.stateMachine.getSnapshot());
    });
  }

  function disconnectGatewayAdapter(): void {
    if (!gatewayAdapter) return;
    log('[agentdeck] OpenClaw Gateway lost, cleaning up...');
    const wasAlive = gatewayAdapter.isAlive();
    gatewayAdapter.shutdown().catch(() => {});
    gatewayAdapter = null;
    // APME: close the OpenClaw run so the collector fires its
    // session_end boundary and the run becomes eligible for the layer-2
    // judge queue.
    if (apme) {
      // Every per-session-key run, not just the connection-scoped one. A run
      // left open is never finalized, and a task that never closes is never
      // evaluated — the failure the abandoned-run reaper exists to clean up
      // after, hours later and with `boundary_signal='orphaned'`.
      for (const sessionId of openclawRunsBySessionKey.values()) {
        try { apme.collector.closeRun(sessionId); }
        catch (err) { debug('APME', `closeRun for OpenClaw ${sessionId} failed: ${String(err)}`); }
      }
      openclawRunsBySessionKey.clear();
      if (openclawApmeSessionId) {
        try { apme.collector.closeRun(openclawApmeSessionId); }
        catch (err) { debug('APME', `closeRun for OpenClaw failed: ${String(err)}`); }
      }
    }
    openclawApmeSessionId = null;
    core.cachedGatewayConnected = false;
    core.cachedGatewayAuthStatus = 'gateway_not_found';
    core.cachedModelCatalog = null;
    gatewaySessionState = 'idle';
    const gatewayDrove = hubDriver.current()?.kind === 'gateway';
    hubDriver.noteGatewayGone();
    // A Gateway link flap must not take the hub from live hook sessions
    // (#545): close only a turn the Gateway itself was driving.
    if (wasAlive && !hubDriver.hasLiveHookSession()) core.stateMachine.handleHookEvent('SessionEnd', {});
    else if (wasAlive && gatewayDrove) core.stateMachine.handleHookEvent('Stop', {});
    else core.stateMachine.emit('state_changed', core.stateMachine.getSnapshot());
    // Do NOT broadcast connection:disconnected — that would make WS clients
    // think they lost their bridge connection. State change to 'daemon' agentType
    // and updated sessions_list convey the gateway loss.
    core.broadcastSessionsList().catch(() => {});
  }

  // ===== Voice assistant (wake word) =====
  let voiceAssistant: VoiceAssistantManager | null = null;
  let voiceManager: VoiceManager | null = null;
  let previousDaemonState = State.IDLE;

  if (wakeWordEnabled) {
    voiceManager = new VoiceManager();
    voiceManager.probeSpeechHelper().catch((err) => {
      debug('daemon', `speech helper probe failed: ${err}`);
    });

    voiceAssistant = new VoiceAssistantManager({
      sendPrompt: (text) => {
        if (gatewayAdapter?.isAlive() && gatewayAdapter.handleCommand({ type: 'send_prompt', text })) {
          core.stateMachine.handleUserAction('send_prompt');
        } else {
          debug('daemon', 'Wake word prompt but no active adapter');
        }
      },
      transcribeFile: (filePath) => voiceManager!.transcribeFile(filePath),
    });

    voiceAssistant.on('state_change', (info: { state: string; text?: string; responseText?: string }) => {
      // Broadcast dedicated event (for plugin FORWARDED_EVENTS)
      core.broadcast({
        type: 'voice_assistant_state',
        state: info.state,
        deviceId: 'mac-builtin',
        text: info.text,
        responseText: info.responseText,
      } as BridgeEvent);
      // Piggyback on state_update so all clients (Android/Apple/TUI) get it automatically
      core.updateVoiceAssistantState(
        info.state as import('@agentdeck/shared').VoiceAssistantState,
        info.text,
        info.responseText,
      );
    });

    voiceAssistant.on('wake_word_detected', (info: { deviceId: string; timestamp: number }) => {
      core.broadcast({
        type: 'wake_word_detected',
        deviceId: info.deviceId,
        timestamp: info.timestamp,
      } as BridgeEvent);
    });

    voiceAssistant.start().then((ok) => {
      if (ok) log('[agentdeck] Wake word voice assistant active ("오픈클로")');
      else log('[agentdeck] Wake word not available (missing model or access key)');
    }).catch((err) => {
      log(`[agentdeck] Wake word start failed: ${err}`);
    });
  }

  // ===== State changed → broadcast =====
  core.stateMachine.on('state_changed', (snapshot) => {
    const stateEvent = buildHubStateEvent(snapshot);
    lastStateEvent = stateEvent;
    core.wsServer.broadcast(stateEvent);
    core.maybeBroadcastSessionsList();
    core.broadcastUsage();

    // Voice assistant: reset timeout on any activity during processing
    if (snapshot.state === State.PROCESSING && voiceAssistant?.getState() === 'processing') {
      voiceAssistant.resetResponseTimeout();
    }

    // Voice assistant: PROCESSING→IDLE triggers TTS response
    const wasActive = previousDaemonState === State.PROCESSING;
    previousDaemonState = snapshot.state;
    if (wasActive && snapshot.state === State.IDLE && voiceAssistant?.getState() === 'processing') {
      const lastEntry = core.bridgeTimeline.getLastEntry('chat_end');
      const responseText = lastEntry?.detail ?? lastEntry?.raw ?? '';
      voiceAssistant.handleResponse(responseText || '완료했습니다.').catch((err) => {
        debug('daemon', `Voice assistant TTS error: ${err}`);
      });
    }
  });

  // ===== Commands from WS clients =====
  // ===== Internal WS: session push channel =====
  core.wsServer.onRawMessage((msg, sender) => {
    // Private local protocol. Consume even rejected frames before command routing.
    if (msg.type === 'external_task_update' || msg.type === 'external_task_focus') {
      if (!taskClient(sender)) return true;
      if (msg.type === 'external_task_update') {
        updateExternalTask(sender, msg);
      } else if (taskReaders.has(sender)) {
        const target = taskRegistry.target(msg);
        if (target && (taskClient(target.client) || privateReporters?.has(target.client))
            && target.client.readyState === WebSocket.OPEN) {
          target.client.send(JSON.stringify(target.frame));
        }
      }
      return true;
    }
    if (msg.type === 'client_register') {
      const { clientType, assistants, surface } = msg as {
        clientType?: unknown; assistants?: unknown; surface?: unknown;
      };
      const display = typeof clientType === 'string' && TASK_DISPLAY_CLIENTS.includes(clientType);
      const dashboard = typeof clientType === 'string' && TASK_DASHBOARD_CLIENTS.includes(clientType);
      const wasInteractive = taskClient(sender);
      if (display && !taskRestrictions.has(sender)) taskRestrictions.set(sender, 'display');
      setTaskReader(sender, surface === undefined && (display || dashboard), wasInteractive && display);
      // Retire the previous role before any display-specific early return.
      if (surface === undefined && taskClient(sender)
          && (clientType === 'streamdeck-plugin' || clientType === 'ulanzi-plugin')) {
        const detached = taskRegistry.remove(sender);
        if (assistantRegistry.register(sender, assistants) || detached) announceAssistants();
      } else removeIntegrations(sender);
    }
    if (msg.type === 'client_register' && (msg as { surface?: unknown }).surface !== undefined) {
      try {
        const negotiation = negotiateSurface((msg as { surface: Record<string, unknown> }).surface);
        surfaceNegotiations.set(sender, negotiation);
        core.wsServer.sendTo(sender, negotiation.welcome as unknown as BridgeEvent);
        debug('daemon', `Surface negotiated ${negotiation.profile} client=${negotiation.clientId} product=${negotiation.productId}`);
      } catch (err) {
        if (err instanceof SurfaceProtocolError) {
          try { sender.send(JSON.stringify({ type: 'surface_error', ...surfaceErrorBody(err) })); } catch { /* gone */ }
          try { sender.close(1008, err.code.slice(0, 120)); } catch { /* gone */ }
          return true;
        }
        throw err;
      }
    }
    // WiFi ESP32 boards announce device_info over WS on connect. Capture the
    // sender here so OTA can address the exact socket instead of broadcasting.
    if (msg.type === 'device_info') {
      livePresence?.info(msg);
      const wasInteractive = taskClient(sender);
      core.wsServer.markEsp32Client(sender);
      removeIntegrations(sender);
      // Remember what this socket said about itself BEFORE registration, which
      // is deliberately skipped when the same board is also live on USB serial
      // (single-path dedup). Anything keyed off the WiFi registry would then see
      // a board with no board string and no capabilities — that is what made a
      // dictation from a USB-attached board fail to arm its spoken reply.
      const selfBoard = typeof msg.board === 'string' ? msg.board : '';
      if (selfBoard) wsSelfBoard.set(sender, selfBoard);
      if (Array.isArray((msg as { capabilities?: unknown }).capabilities)) {
        wsSelfCaps.set(sender, (msg as { capabilities: unknown[] })
          .capabilities.filter((c): c is string => typeof c === 'string'));
      }
      registerWifiEsp32(msg, sender);
      setTaskReader(sender, !!selfBoard, wasInteractive);
      return true;
    }
    touchWifiEsp32Socket(sender);
    if (msg.type === 'client_register'
        && (msg as { clientType?: unknown }).clientType === 'eink-device') {
      // XTeink X3/X4 (fork) volunteering its E-ink roster. Store per-socket so
      // the Downstream E-ink rail can render it; drops on socket close.
      const devices = Array.isArray((msg as { devices?: unknown }).devices)
        ? (msg as { devices: unknown[] }).devices : [];
      einkRegistrations.set(sender, { devices, updatedAt: Date.now() });
      debug('daemon', `client_register eink-device devices=${devices.length}`);
      // Push a fresh state so the rail appears within one frame instead of on
      // the next periodic tick.
      if (lastStateEvent && (lastStateEvent as { type?: string }).type === 'state_update') {
        (lastStateEvent as unknown as Record<string, unknown>).moduleHealth = moduleHealthProvider();
        core.wsServer.broadcast(lastStateEvent);
      }
      return true;
    }
    if (msg.type === 'client_register'
        && (msg as { clientType?: unknown }).clientType === 'android-dashboard') {
      // Android dashboard app volunteering its identity (tablet / e-ink
      // launcher on Wi-Fi) so the topology can show an Android row even when
      // the device is not ADB-bridged; drops on socket close.
      const devices = Array.isArray((msg as { devices?: unknown }).devices)
        ? (msg as { devices: unknown[] }).devices : [];
      androidDashboardRegistrations.set(sender, { devices, updatedAt: Date.now() });
      debug('daemon', `client_register android-dashboard devices=${devices.length}`);
      if (lastStateEvent && (lastStateEvent as { type?: string }).type === 'state_update') {
        (lastStateEvent as unknown as Record<string, unknown>).moduleHealth = moduleHealthProvider();
        core.wsServer.broadcast(lastStateEvent);
      }
      return true;
    }
    if (msg.type === 'client_register'
        && (msg as { clientType?: unknown }).clientType === 'streamdeck-plugin') {
      // Elgato plugin volunteering the physical Stream Decks it drives — the
      // topology's Stream Deck rows. Swift-daemon parity; drops on socket close.
      const devices = Array.isArray((msg as { devices?: unknown }).devices)
        ? (msg as { devices: unknown[] }).devices : [];
      streamDeckRegistrations.set(sender, { devices, updatedAt: Date.now() });
      debug('daemon', `client_register streamdeck-plugin devices=${devices.length}`);
      if (lastStateEvent && (lastStateEvent as { type?: string }).type === 'state_update') {
        (lastStateEvent as unknown as Record<string, unknown>).moduleHealth = moduleHealthProvider();
        core.wsServer.broadcast(lastStateEvent);
      }
      return true;
    }
    if (handleEsp32OtaReply(msg)) {
      return true;
    }
    // Push-channel frames (session_push_register / session_push_state /
    // session_event_up) — extracted handler, integration-tested directly.
    if (handlePushChannelMessage(msg, sender)) {
      return true;
    }
    // Daemon relay frames from a worker daemon (relay_hello / relay_sessions).
    if (relayHub.handleFrame(msg, sender)) {
      if (msg.type === 'relay_hello' && relayHub.isWorker(sender)) {
        taskRestrictions.set(sender, 'relay');
        taskReaders.delete(sender);
        removeIntegrations(sender);
      }
      return true;
    }
    if (msg.type === 'deck_slot_map') {
      // Plugin pushed its keypad layout. Forward to other viewers (extra
      // plugin instance, dashboard) and re-broadcast sessions_list so slot
      // buttons populate immediately — without this they would stay "Empty"
      // until the next 10 s sessions polling tick after the plugin connect.
      core.wsServer.broadcastExcept(msg as unknown as BridgeEvent, sender);
      core.broadcastSessionsList().catch(() => {});
      return true; // consumed
    }
    if (msg.type === 'voice_begin') {
      voiceDeliveryGenerations.delete(stableSink(sender).deviceKey());
      deviceVoice.begin(sender, msg);
      return true; // consumed
    }
    if (msg.type === 'voice_end') {
      const captured = deviceVoice.end(sender, msg);
      if (captured) {
        void finishVoiceCapture(captured, stableSink(sender));
      } else if ((msg as { cancel?: unknown }).cancel !== true) {
        // Nothing was captured but the user did hold the button — answer
        // anyway, or the board's "Sending…" state has nothing to resolve it.
        try {
          sender.send(JSON.stringify({ type: 'voice_result', text: '', error: 'empty_capture' }));
        } catch { /* client disconnecting */ }
      }
      return true; // consumed
    }
    if (msg.type === 'voice_abort') {
      // The board tried to upload an utterance over HTTP and failed; the
      // reason would otherwise only exist on its serial console.
      log(`[agentdeck] voice: device upload aborted (${String((msg as { reason?: unknown }).reason ?? 'unknown')}, `
        + `${String((msg as { total?: unknown }).total ?? '?')} bytes)`);
      return true; // consumed
    }
    if (msg.type === 'photo_begin') {
      devicePhoto.begin(sender, msg);
      return true; // consumed
    }
    if (msg.type === 'photo_end') {
      const captured = devicePhoto.end(sender, msg);
      if (captured) {
        void finishPhotoCapture(captured, stableSink(sender));
      } else if ((msg as { cancel?: unknown }).cancel !== true) {
        // Unlike PCM, a JPEG that lost frames is undecodable — tell the board
        // instead of silently eating the shutter press.
        try {
          sender.send(JSON.stringify({ type: 'photo_result', delivered: false, error: 'empty_or_corrupt_capture' }));
        } catch { /* client disconnecting */ }
      }
      return true; // consumed
    }
    if (msg.type === 'query_session_timeline') {
      // Reply to THIS requester only with the session's recent timeline so a
      // device that connected mid-session can fill its Detail view on demand
      // (the live timeline_event stream is forward-only). Useful for any
      // reconnecting surface, not just the XTeink X3.
      const historyEvent = sessionTimelineReply(msg, {
        toolEvents: surfaceHasCapability(surfaceNegotiations.get(sender), CLAUDE_TOOL_EVENTS_CAPABILITY),
        board: core.wsServer.isEsp32Client(sender),
      });
      if (historyEvent) {
        try {
          sender.send(JSON.stringify(historyEvent));
        } catch { /* client disconnecting */ }
      }
      return true; // consumed
    }
    return false; // not consumed — pass to command handler
  });

  // Device clients with narrow id buffers (ESP32 SessionInfo.id[32]) echo back
  // session ids truncated by prepareForSerial's 31-char cap. Observed ids
  // (`observed:claude:<uuid>`, 52 chars) always exceed that, so an exact-match
  // lookup silently dropped their commands — worse, the observed-steering
  // branch queued state under a truncated uuid no hook ever reads. Restore the
  // full id by unique-prefix match against the known roster before routing.
  function resolveDeviceSessionId(raw: unknown): string {
    if (typeof raw !== 'string' || !raw) return '';
    const known: string[] = ['openclaw-gateway'];
    for (const s of listActiveSessions()) known.push(s.id);
    const last = core.getLastSessionsListEvent() as { sessions?: Array<{ id?: unknown }> } | null;
    if (Array.isArray(last?.sessions)) {
      for (const s of last.sessions) if (typeof s?.id === 'string') known.push(s.id);
    }
    return resolveSessionIdPrefix(raw, known);
  }

  // Steering commands for observed (hook-only, no PTY) Claude sessions —
  // shared by the session_command route and the bare-command fallback below.
  // Semantics differ from managed PTY on purpose:
  //   interrupt/escape → soft STOP (deny at the next tool call)
  //   send_prompt      → queued, delivered when the current turn ends
  //   respond/select_option → resolve an open device-approval gate
  function handleObservedClaudeCommand(uuid: string, command: Record<string, unknown>): 'recorded' | 'expired' | void {
    const type = typeof command?.type === 'string' ? command.type : '';
    if (type === 'interrupt' || type === 'escape') {
      requestStop(uuid);
      core.broadcastSessionsList().catch(() => {});
      return;
    }
    if (type === 'send_prompt' && typeof command.text === 'string') {
      if (queueDirective(uuid, command.text)) core.broadcastSessionsList().catch(() => {});
      return;
    }
    if (type === 'respond' || type === 'select_option') {
      const ov = getAwaitingOverlay(uuid);

      // Stale-press guard. A multi-group AskUserQuestion moves to the next
      // question the instant one is answered, so an index pressed against the
      // question the device was still displaying would select the wrong option
      // in the new list. Devices that echo what they showed get validated;
      // re-broadcasting re-syncs them to the live question.
      const echo = typeof command.question === 'string' ? command.question : undefined;
      if (ov?.kind === 'option' && echo && ov.question && !askEchoMatches(echo, ov.question)) {
        debug('daemon', `observed ${type} dropped: answers a stale question (${uuid.slice(0, 8)})`);
        core.broadcastSessionsList().catch(() => {});
        return;
      }

      // Held AskUserQuestion gate — this daemon owns the prompt (the picker
      // never reached the user's terminal). Record the answer, show the next
      // group, and resolve the hook once every group has one. Every rejection
      // below is a press that would otherwise commit an answer the user did
      // not give, so `askPressVerdict` is deliberately strict.
      const askGate = pendingAskGateBySession.get(uuid);
      if (askGate) {
        const now = Date.now();
        if (now < (askPressGuardUntil.get(uuid) ?? 0)) {
          debug('daemon', `ask-gate press dropped: too soon after the last one (${uuid.slice(0, 8)})`);
          return;
        }
        const verdict = askPressVerdict({
          overlay: ov, gateToolUseId: askGate.toolUseId, command,
        });
        if (!verdict.ok) {
          debug('daemon', `ask-gate press dropped: ${verdict.reason} (${uuid.slice(0, 8)})`);
          if (verdict.resync) core.broadcastSessionsList().catch(() => {});
          return;
        }
        askPressGuardUntil.set(uuid, now + ASK_PRESS_DEBOUNCE_MS);
        const { label } = verdict;
        const step = advanceAskUserQuestionOverlay(uuid, label);
        if (step === 'complete') {
          const resolved = resolvePendingWithReason(
            askGate.requestId, 'deny', buildAskAnswerReason(getAskUserQuestionAnswers(uuid)),
          );
          debug('daemon', `ask-gate answered (${uuid.slice(0, 8)}): "${label.slice(0, 40)}"`);
          return resolved === uuid ? 'recorded' : 'expired';
        }
        if (step !== 'advanced') return;
        askGate.promptInstanceId = randomUUID();
        core.broadcastSessionsList().catch(() => {});
        return 'recorded';
      }

      if (ov?.requestId) {
        const allow = type === 'select_option'
          ? command.index === 0
          : command.value === 'y' || command.value === 'yes';
        resolvePending(ov.requestId, allow ? 'allow' : 'deny');
        return;
      }
      // No held gate — a live TUI prompt (AskUserQuestion / selector) is on
      // the user's screen. Type the selection into the terminal itself
      // (tmux/iTerm2 by tty) — no hold, no timeout, no auto-proceed: if the
      // terminal isn't reachable the prompt simply stays for the user.
      if (type === 'select_option' && typeof command.index === 'number') {
        const idx = command.index as number;
        const now = Date.now();
        if (now < (injectionGuardUntil.get(uuid) ?? 0)) {
          debug('daemon', `observed select_option dropped: injection in flight (${uuid.slice(0, 8)})`);
          return;
        }
        injectionGuardUntil.set(uuid, now + INJECTION_GUARD_MAX_MS);
        const obs = passiveSessionObserver.collect([])
          .find((s) => s.id === `observed:claude:${uuid}`) as
            { tty?: string; appName?: string; pid?: number } | undefined;
        // The option's visible label lets app-hosted prompts press the matching
        // native button instead of guessing cursor movement.
        const label = ov?.options?.[idx]?.label;
        // A grouped AskUserQuestion does not close on its last answer — it
        // shows a "Review your answers → Submit answers" confirmation. Nobody
        // is at that screen to press it, so the last answer carries the extra
        // Enter. Single-question prompts have no such step.
        //
        // The count that decides this is what CLAUDE rendered, not what we
        // parsed: a group we dropped as malformed is still a tab in the user's
        // form, so trusting `groups.length` would skip the confirmation on a
        // form that has one — and the agent would wait on it forever.
        const groupCount = ov?.rawGroupCount ?? ov?.groups?.length ?? 1;
        const parsedCount = ov?.groups?.length ?? 1;
        const confirmSubmit = groupCount > 1 && (ov?.activeGroup ?? 0) === parsedCount - 1;
        injectObservedSelection(
          { tty: obs?.tty, appName: obs?.appName, pid: obs?.pid, label }, idx, { confirmSubmit },
        ).then((r) => {
          injectionGuardUntil.set(uuid, Date.now() + INJECTION_SETTLE_MS);
          debug('daemon', r.ok
            ? `observed selection injected via ${r.via} (idx ${idx}, ${uuid.slice(0, 8)})`
            : `observed selection NOT injected: ${r.reason} (${uuid.slice(0, 8)})`);
          // The keys landed, so the TUI has moved to the next question group —
          // move the overlay with it or devices keep offering the answered one.
          if (r.ok && advanceAskUserQuestionOverlay(uuid, label) !== 'ignored') {
            core.broadcastSessionsList().catch(() => {});
          }
        }).catch(() => {
          injectionGuardUntil.set(uuid, Date.now() + INJECTION_SETTLE_MS);
        });
      }
      return;
    }
    debug('daemon', `observed steering: unsupported command ${type} for ${uuid}`);
  }

  /**
   * `query_session_settings` / `set_session_setting` (#463). Only an agent with
   * a supported write path offers settings — today the OpenClaw Gateway
   * (`sessions.patch`). Every other session answers an empty list: its model
   * and effort are readouts, not switches. The answer is broadcast so every
   * deck showing the session converges on the agent's latest values.
   */
  const handleSessionSettingsCommand = (cmd: unknown, sender?: WebSocket): Promise<void> =>
    handleSessionSettingsSocketRequest(cmd, sender, gatewayAdapter, core.wsServer);

  const handleDeviceCommand = (cmd: PluginCommand, sender?: WebSocket): void => {
    if (cmd.type === 'device_security_restore') {
      if (ownerStopping || !deviceSecurity || !sender || !core.wsServer.isLocalProgramClient(sender) || core.wsServer.isEsp32Client(sender) || surfaceNegotiations.has(sender)) return;
      if (typeof cmd.pid === 'number' && typeof cmd.nonce === 'string' && typeof cmd.transfer === 'string') {
        void deviceSecurityReplica.restore(deviceSecurity, sender, cmd.pid, cmd.nonce, cmd.transfer)
          .catch(() => log('[agentdeck] Device TLS custody recovery was refused.'));
      }
      return;
    }
    if (cmd.type === 'device_security_ack') {
      if (!sender || !core.wsServer.isLocalProgramClient(sender) || core.wsServer.isEsp32Client(sender) || surfaceNegotiations.has(sender)) return;
      if (typeof cmd.pid === 'number' && typeof cmd.nonce === 'string') deviceSecurityReplica.receive(sender, cmd.pid, cmd.nonce);
      if (!ownerStopping && deviceSecurity) deviceSecurityReplica.requestRecovery(deviceSecurity, (socket, event) => core.wsServer.sendTo(socket, event), buildHubStateEvent());
      return;
    }
    if (cmd.type === 'daemon_checkpoint_ack') {
      if (!sender || typeof cmd.checkpointId !== 'string' || !core.wsServer.isLocalProgramClient(sender) || core.wsServer.isEsp32Client(sender) || surfaceNegotiations.has(sender)) return;
      if (cmd.checkpointId === DAEMON_CHECKPOINT_POLICY.subscriptionId || cmd.checkpointId === DAEMON_CONFIGURATION_POLICY.subscriptionId) {
        if (cmd.checkpointId === DAEMON_CONFIGURATION_POLICY.subscriptionId) configurationPeers.add(sender);
        if (ownerStopping) return;
        if (!checkpointPeers.has(sender)) checkpointPeers.set(sender, -1);
        core.wsServer.sendTo(sender, { ...buildHubStateEvent(), daemonCheckpoint: checkpointStore.capture() } as BridgeEvent);
        return;
      }
      const sequence = checkpointStore.acknowledgementSequence(cmd.checkpointId);
      if (sequence === null) return;
      checkpointPeers.set(sender, Math.max(sequence, checkpointPeers.get(sender) ?? -1));
      for (const check of [...checkpointWaiters]) check();
      return;
    }
    if (ownerStopping) return;
    debug('daemon', `cmd: ${cmd.type}`);
    if (cmd.type === 'prompt_decision') {
      if (!sender || surfaceNegotiations.has(sender)) return;
      const history = decisionHistory.get(sender) ?? new PromptDecisions();
      decisionHistory.set(sender, history);
      const { sessionId, promptInstanceId, decisionId, question, index } = cmd;
      const status = history.decide(cmd, target => {
        if (target === OPENCLAW_SESSION_ID) {
          return gatewayAdapter?.submitApproval(promptInstanceId, question, index) ?? 'expired';
        }
        if (target.startsWith('observed:opencode:')) {
          const sid = target.slice('observed:opencode:'.length);
          const wait = hookOpenCodeSessions.currentPrompt(sid);
          if (!wait || wait.instance !== promptInstanceId || wait.question !== question || !isOpenCodeSteerable(sid)) return 'expired';
          return hookOpenCodeSessions.answerOption(sid, index, question,
            (questionId, answers) => enqueueOpenCodeCommand(sid, { type: 'question_reply', questionId, answers }),
            (permissionId, response) => enqueueOpenCodeCommand(sid, { type: 'permission_respond', permissionId, response }))
            ? 'submitted' : 'rejected';
        }
        if (!target.startsWith('observed:claude:')) return 'rejected';
        const uuid = target.slice('observed:claude:'.length);
        const gate = pendingAskGateBySession.get(uuid);
        if (!gate || gate.promptInstanceId !== promptInstanceId || !isPendingRequest(gate.requestId)) return 'expired';
        const overlay = getAwaitingOverlay(uuid);
        if (overlay?.kind !== 'option' || overlay.question !== question) return 'expired';
        return handleObservedClaudeCommand(uuid, { type: 'select_option', question, index }) || 'rejected';
      });
      if ([sessionId, promptInstanceId, decisionId].every(id => typeof id === 'string')) {
        core.wsServer.sendTo(sender, { type: 'prompt_decision_result', sessionId, promptInstanceId, decisionId, status });
      }
      return;
    }
    // Host push-to-talk is the daemon's own capability (host mic + speakers),
    // so claim it ahead of the gateway-first-dibs routing below — it must not
    // depend on what any adapter chooses to do with the legacy `voice` shape.
    if (cmd.type === 'voice') {
      handleHostVoicePtt(cmd);
      return;
    }
    // Agent-native setting switches (#463) are answered by the daemon itself,
    // never consumed by the gateway's generic command handling.
    if (cmd.type === 'query_session_settings' || cmd.type === 'set_session_setting') {
      // Option catalogs belong only to the requester, never the broadcast or
      // serial streams. Boards do not expose this first-party deck control.
      void handleSessionSettingsCommand(cmd, sender);
      return;
    }
    // A session relayed from a worker daemon (#273) is steered on the worker:
    // hand its commands down the relay socket before any local routing — its
    // `observed:claude:` id would otherwise reach this machine's steering,
    // which holds none of its gates.
    if (relayHub.route(cmd, userFocusedSessionId, resolveDeviceSessionId)) {
      return;
    }
    // Session-scoped commands are NEVER OpenClaw's to consume: a device
    // answering a named session (select_option{sessionId}) must reach the
    // session routing below — the gateway swallowing it as an exec-approval
    // ate the Focus Strip's tap-to-approve.
    const sessionScopedCmd = typeof (cmd as any).sessionId === 'string'
      && (cmd as any).sessionId
      && (cmd as any).sessionId !== 'openclaw-gateway';
    if (!sessionScopedCmd && gatewayAdapter?.isAlive() && gatewayAdapter.handleCommand(cmd)) {
      switch (cmd.type) {
        case 'respond': core.stateMachine.handleUserAction('respond'); break;
        case 'interrupt': core.stateMachine.handleUserAction('interrupt'); break;
        case 'escape': core.stateMachine.handleUserAction('interrupt'); break;
        case 'select_option': core.stateMachine.handleUserAction('select_option'); break;
        case 'send_prompt': core.stateMachine.handleUserAction('send_prompt'); break;
      }
      return;
    }
    if (cmd.type === 'switch_agent') {
      userFocusedSessionId = null;
      focusRelay.unfocus(); // Clear session focus on agent switch
      const target = (cmd as any).agent as string;
      if (target === 'openclaw' && gatewayAdapter?.isAlive()) {
        // Force broadcast OpenClaw state to all clients — the Gateway's own,
        // not whatever a Claude session left in the shared machine.
        hubDriver.noteGateway();
        const gwStateEvent = buildHubStateEvent();
        lastStateEvent = gwStateEvent;
        core.wsServer.broadcast(gwStateEvent);
      } else if (target === 'claude-code') {
        // Broadcast daemon/claude-code state — clients reconnect to session bridges independently
        const snap = core.stateMachine.getSnapshot();
        const stateEvent = attachFocusedSessionId(core.buildStateEvent({
          agentType: 'daemon' as any,
          snapshot: snap,
        }));
        lastStateEvent = stateEvent;
        core.wsServer.broadcast(stateEvent);
      }
      return;
    }
    if (cmd.type === 'focus_session') {
      const sessionId = resolveDeviceSessionId((cmd as any).sessionId);
      if (!sessionId) return;
      userFocusedSessionId = sessionId;
      broadcastFocusedState();
      if (sessionId === 'openclaw-gateway' && gatewayAdapter?.isAlive()) {
        focusRelay.unfocus();
        return;
      }
      focusRelay.focus(sessionId);
      return;
    }
    if (cmd.type === 'clear_session_focus') {
      userFocusedSessionId = null;
      focusRelay.unfocus();
      broadcastFocusedState();
      return;
    }
    // Independent on-demand review (REVIEW deck button): judge the session's
    // working-tree delta with an independent model. Valid for every session
    // type — no agent control involved. Result: WS events + badge fields +
    // HTML report opened in the browser (this daemon's "popup" tier).
    if (cmd.type === 'review_run') {
      const sessionId = resolveDeviceSessionId((cmd as any).sessionId);
      if (!sessionId) return;
      const managed = listActiveSessions().find(s => s.id === sessionId);
      const observed = managed ? undefined
        : passiveSessionObserver.collect([]).find(s => s.id === sessionId);
      const target = (managed ?? observed) as (Record<string, unknown> & { projectName?: string }) | undefined;
      // cwd sources: observed rows carry it from the process scan; managed
      // registry rows don't — fall back to the session's APME run projectPath.
      const cwd = (typeof target?.cwd === 'string' && target.cwd) ? target.cwd as string
        : (apme ? (() => {
          const runId = apme.collector.getRunId(sessionId);
          return runId ? apme.store.getRun(runId)?.projectPath ?? undefined : undefined;
        })() : undefined);
      // Recent request↔response lines so the judge evaluates the diff
      // against what the user actually asked (not just code in isolation).
      const recentActivity = core.bridgeTimeline.getChatRowsForSession(sessionId)
        .filter((e) => e.type === 'chat_start' || e.type === 'chat_response')
        .slice(-16)
        .map((e) => `${e.type === 'chat_start' ? 'USER' : 'AGENT'}: ${e.raw}`)
        .join('\n');
      void runSessionReview({
        sessionId,
        cwd,
        projectName: target?.projectName ?? (cwd ? resolveProjectNameFromCwdCached(cwd) : 'unknown'),
        recentActivity,
        onEvent: (event) => {
          core.wsServer.broadcast(event as any);
          core.broadcastSessionsList().catch(() => {}); // badge refresh
        },
        recordEval: apme ? (record) => {
          // Record into the same eval store as the automatic pipeline,
          // flagged `manual_review`, on the session's active task (if any).
          const runId = apme.collector.getRunId(sessionId);
          const taskId = apme.collector.getActiveTaskId(sessionId);
          if (!runId || !taskId) return;
          apme.store.insertEvalForTask({
            runId, taskId, layer: 'manual_review', metric: 'risk',
            score: record.score, raw: record.raw,
            judgeModel: record.judgeModel, createdAt: Date.now(),
          });
        } : undefined,
      });
      core.broadcastSessionsList().catch(() => {}); // REVIEWING tile
      return;
    }
    // Device approval for a gated PreToolUse permission request (observed session).
    // Resolves the held hook HTTP response → Claude allows/denies the tool.
    if (cmd.type === 'permission_decision') {
      const { requestId, decision } = cmd as any;
      if (typeof requestId !== 'string' || (decision !== 'allow' && decision !== 'deny')) return;
      // OpenCode permission (requestId = "ocperm:<rawSid>:<permissionID>"):
      // route through the observer-plugin queue; the plugin resolves it via
      // POST /session/{id}/permissions/{permissionID}.
      if (requestId.startsWith('ocperm:')) {
        const rest = requestId.slice('ocperm:'.length);
        const sep = rest.indexOf(':');
        // The row keeps its prompt until OpenCode reports permission.replied,
        // so a full queue leaves the request answerable rather than lost.
        if (sep > 0 && isOpenCodeSteerable(rest.slice(0, sep)) && !hookOpenCodeSessions.answerPermission(
          rest.slice(0, sep), requestId, decision,
          (permissionId, response) => enqueueOpenCodeCommand(rest.slice(0, sep), { type: 'permission_respond', permissionId, response }))) {
          debug('daemon', `opencode permission ${requestId} not queued: stale request or full command queue`);
          core.broadcastSessionsList().catch(() => {});
        }
        return;
      }
      // resolvePending → onResolved clears the overlay + rebroadcasts (sessions_list
      // + focused state), so all surfaces drop the gate. No-op if already resolved.
      resolvePending(requestId, decision);
      return;
    }
    // Session-scoped command: forward inner command to a specific session's bridge
    if (cmd.type === 'session_command') {
      const { sessionId: rawSessionId, command } = cmd as any;
      if (!rawSessionId || !command) return;
      const sessionId = resolveDeviceSessionId(rawSessionId);
      // The gateway session has no bridge port — the focus-relay path below
      // would connect to nothing and silently drop the command. Hand it to
      // the adapter, the same way the wake-word assistant does.
      if (sessionId === 'openclaw-gateway') {
        if (gatewayAdapter?.isAlive()) gatewayAdapter.handleCommand(command);
        else debug('daemon', 'session_command for openclaw-gateway but gateway not alive');
        return;
      }
      // Observed Claude sessions have no bridge/PTY — route to the hook-based
      // steering primitives instead (soft STOP, turn-end directive queue,
      // gate approval). This replaces the old silent drop.
      if (typeof sessionId === 'string' && sessionId.startsWith('observed:claude:')) {
        handleObservedClaudeCommand(sessionId.slice('observed:claude:'.length), command);
        return;
      }
      // Observed OpenCode sessions steer directly through the observer
      // plugin's command queue (immediate abort / prompt injection).
      if (typeof sessionId === 'string' && (sessionId.startsWith('opencode:') || sessionId.startsWith('observed:opencode:'))) {
        const rawSid = sessionId.replace(/^(?:observed:)?opencode:/, '');
        const type = typeof command?.type === 'string' ? command.type : '';
        if (type === 'select_option') {
          if (isOpenCodeSteerable(rawSid)) hookOpenCodeSessions.answerOption(rawSid, command.index, command.question,
            (questionId, answers) => enqueueOpenCodeCommand(rawSid, { type: 'question_reply', questionId, answers }),
            (permissionId, response) => enqueueOpenCodeCommand(rawSid, { type: 'permission_respond', permissionId, response }));
        } else if (type === 'interrupt' || type === 'escape') {
          enqueueOpenCodeCommand(rawSid, { type: 'interrupt' });
        } else if (type === 'send_prompt' && typeof command.text === 'string') {
          enqueueOpenCodeCommand(rawSid, { type: 'send_prompt', text: command.text });
        }
        return;
      }
      // Observed Codex: the deck's Allow / Deny keys answer a held approval.
      // With no hold open the press is dropped below, as before.
      if (typeof sessionId === 'string' && answerCodexApproval(sessionId, command)) return;
      const sessions = listActiveSessions();
      const target = sessions.find(s => s.id === sessionId) ?? getRemoteSession(sessionId);
      if (!target) {
        debug('daemon', `session_command: session ${sessionId} not found`);
        return;
      }
      // Focus the session first, then route the command
      userFocusedSessionId = sessionId;
      broadcastFocusedState();
      focusRelay.focus(sessionId);
      // Small delay to let focus take effect, then route — to this session
      // only: the focus may have moved to another session meanwhile (#632).
      setTimeout(() => {
        if (!focusRelay.routeCommandTo(sessionId, command)) {
          debug('daemon', `session_command ${command?.type ?? '?'} → ${sessionId} not delivered (target connection not ready or focus moved)`);
        }
      }, 100);
      return;
    }
    // Session-scoped option select from a multi-up panel (IPS10 D1 mosaic):
    // any awaiting cell can be answered, not just the focused one. Focus the
    // named session, then route a plain select_option to its bridge.
    if (cmd.type === 'select_option' && typeof (cmd as any).sessionId === 'string') {
      const sessionId = resolveDeviceSessionId((cmd as any).sessionId);
      // Session-scoped answering of an OBSERVED session's gate — the same
      // steering primitive the session_command route uses. Without this, a
      // device answering an observed awaiting cell fell through to the
      // focused-session relay and was dropped.
      if (sessionId.startsWith('observed:claude:')) {
        handleObservedClaudeCommand(sessionId.slice('observed:claude:'.length), cmd as any);
        return;
      }
      if (sessionId.startsWith('observed:opencode:')) {
        const sid = sessionId.slice('observed:opencode:'.length);
        if (isOpenCodeSteerable(sid)) hookOpenCodeSessions.answerOption(sid, (cmd as any).index, (cmd as any).question,
          (questionId, answers) => enqueueOpenCodeCommand(sid, { type: 'question_reply', questionId, answers }),
          (permissionId, response) => enqueueOpenCodeCommand(sid, { type: 'permission_respond', permissionId, response }));
        return;
      }
      if (answerCodexApproval(sessionId, cmd as unknown as Record<string, unknown>)) return;
      const target = listActiveSessions().find(s => s.id === sessionId) ?? getRemoteSession(sessionId);
      if (target) {
        userFocusedSessionId = sessionId;
        broadcastFocusedState();
        focusRelay.focus(sessionId);
        setTimeout(() => {
          if (!focusRelay.routeCommandTo(sessionId, { type: 'select_option', index: (cmd as any).index })) {
            debug('daemon', `select_option → ${sessionId} not delivered (target connection not ready or focus moved)`);
          }
        }, 100);
        return;
      }
    }
    if (cmd.type === 'select_option' && userFocusedSessionId?.startsWith('observed:opencode:')) {
      const sid = userFocusedSessionId.slice('observed:opencode:'.length);
      if (isOpenCodeSteerable(sid)) hookOpenCodeSessions.answerOption(sid, (cmd as any).index, (cmd as any).question,
        (questionId, answers) => enqueueOpenCodeCommand(sid, { type: 'question_reply', questionId, answers }),
          (permissionId, response) => enqueueOpenCodeCommand(sid, { type: 'permission_respond', permissionId, response }));
      return;
    }
    // Route interactive commands to focused session (if any)
    if (focusRelay.getFocusedSessionId() && focusRelay.routeCommand(cmd)) {
      return;
    }
    // Bare-command fallback for an observed-focused session: older device
    // clients send unwrapped commands after focus_session. The focus relay
    // can't route them (no bridge), so map them to the steering primitives
    // instead of dropping them silently.
    if (
      userFocusedSessionId?.startsWith('observed:claude:')
      && ['interrupt', 'escape', 'send_prompt', 'respond', 'select_option'].includes(cmd.type)
    ) {
      handleObservedClaudeCommand(
        userFocusedSessionId.slice('observed:claude:'.length),
        cmd as unknown as Record<string, unknown>,
      );
      return;
    }
    // Peripheral primitive from a sensor-bearing board (t_embed NFC etc.):
    // log + relay to dashboard clients. Boards never receive it back
    // (peripheral_event is not serial-forwardable), and command mapping
    // (tag → focus/approve) comes later as daemon-side config.
    if ((cmd.type as string) === 'peripheral_event') {
      const p = cmd as any;
      const label = p.uid ?? p.code ?? '';
      debug('daemon', `peripheral_event: ${p.kind} ${label} (${p.board ?? 'esp32'})`);
      core.wsServer.broadcast(cmd as any);
      // Meaning is user configuration, never firmware policy: a mapped tag /
      // code becomes one of the steering commands the daemon already speaks.
      try {
        const mappings = parsePeripheralMappings(loadDaemonSettings());
        if (mappings.length > 0) {
          const roster = (core.getLastSessionsListEvent() as
            { sessions?: Array<Record<string, unknown>> } | null)?.sessions ?? [];
          const view = roster.map((r) => ({
            id: String(r.id ?? ''),
            projectName: typeof r.projectName === 'string' ? r.projectName : undefined,
            state: typeof r.state === 'string' ? r.state : undefined,
            requestId: typeof r.requestId === 'string' ? r.requestId : undefined,
          })).filter((r) => r.id);
          const resolved = resolvePeripheralAction(
            { kind: String(p.kind ?? ''), uid: p.uid, code: p.code }, mappings, view);
          if (!resolved) {
            debug('daemon', `peripheral_event: no mapping for ${label} (add one in settings.json peripheralMappings)`);
          } else {
            const mapped = commandForAction(resolved);
            if (mapped) {
              debug('daemon', `peripheral_event ${label} → ${resolved.action} on ${resolved.session.id.slice(0, 20)}`);
              handleDeviceCommand(mapped as unknown as PluginCommand);
            }
          }
        }
      } catch (err) {
        debug('daemon', `peripheral mapping failed: ${String(err).slice(0, 120)}`);
      }
      return;
    }
    if (cmd.type === 'query_usage') {
      void core.refreshZaiUsage().catch(() => {});
      core.refreshClaudeUsageIfAllowed(() => fetchUsageRelayed(port));
    }
  };
  // ── Device-sourced voice ──────────────────────────────────────────────
  // A board streams PCM16 while its push-to-talk key is held; the daemon
  // transcribes with Apple's on-device recognizer (bundled Swift helper) and
  // turns the text into a prompt for the session the board was pointing at.
  const deviceVoice = new DeviceVoiceCollector();
  // A board sends a one-shot JPEG after its shutter press; the daemon saves it
  // and routes a prompt referencing the file path to the target session.
  const devicePhoto = new DevicePhotoCollector();
  /**
   * Reply router. The resolver lets a queued reply reach a board over whatever
   * transport is live *now*: a board plugged in over USB parks its radio and
   * drops the WebSocket it dictated over, and the answer must still arrive.
   * Serial first, mirroring the single-path dedup policy used elsewhere.
   */
  /**
   * Replies staged for `audio_http_pull` boards, keyed by device (board id) —
   * the board fetches via GET /esp32/voice-reply at its own pace. Swept by
   * TTL: a board that reboots before fetching must not hear a stale answer
   * minutes later.
   */
  const stagedVoiceReplies = new Map<string, { pcm: Buffer; sampleRate: number; ts: number; requestId?: number; fetched?: boolean }>();
  const STAGED_REPLY_TTL_MS = 2 * 60_000;
  const stagedReplySweep = setInterval(() => {
    const cutoff = Date.now() - STAGED_REPLY_TTL_MS;
    for (const [key, entry] of stagedVoiceReplies) {
      if (entry.ts < cutoff) {
        if (!entry.fetched) log(`[agentdeck] voice: reply expired without download board=${key} requestId=${entry.requestId ?? 'none'}`);
        stagedVoiceReplies.delete(key);
      }
    }
  }, 30_000);
  stagedReplySweep.unref?.();

  const voiceReply = new DeviceVoiceReplyRouter(
    () => Date.now(),
    (ms) => new Promise((r) => setTimeout(r, ms)),
    (deviceKey) => {
      // This resolver serves the spoken-reply router only, so unlike the
      // general serial-first dedup it prefers whichever live transport can
      // actually PLAY audio (advertises audio_out): a CH340 serial link
      // physically cannot carry PCM even when it is the primary state path.
      const candidates: ReplySink[] = [];
      const serialPort = liveSerialPortForBoard(deviceKey);
      if (serialPort) candidates.push(serialSinkFor(serialPort));
      for (const [key, sock] of wifiEsp32Sockets) {
        if (sock.readyState !== WebSocket.OPEN) continue;
        const board = wifiEsp32Devices.get(key)?.board;
        if (board === deviceKey || key === deviceKey) candidates.push(stableSink(sock));
      }
      const pick = candidates.find((s) => {
        const caps = s.capabilities();
        return caps.includes('audio_out') || caps.includes('audio_http_pull');
      }) ?? candidates[0];
      if (pick) {
        log(`[agentdeck] voice: routing reply for ${deviceKey} via ${pick.describe()}`
          + ` (caps=${pick.capabilities().join('|') || 'none'})`);
        return pick;
      }
      log(`[agentdeck] voice: no live transport for ${deviceKey}`
        + ` (serial boards: ${serialBoardsAttached().join(',') || 'none'})`);
      return null;
    },
  );

  /**
   * Wrap a board's socket as a reply sink. Capabilities come from the device
   * registry rather than being assumed: only a board that advertised
   * `audio_out` gets audio, so the same voice path degrades to text-only on
   * boards without an amplifier instead of streaming into nothing.
   */
  const replySinkFor = (ws: WebSocket): ReplySink => ({
    send: (data) => { try { ws.send(data); } catch { /* closing */ } },
    sendBinary: (data) => { try { ws.send(data, { binary: true }); } catch { /* closing */ } },
    isOpen: () => ws.readyState === WebSocket.OPEN,
    describe: () => 'ws',
    deviceKey: () => {
      const self = wsSelfBoard.get(ws);
      if (self) return self;
      for (const [key, registered] of wifiEsp32Sockets) {
        if (registered !== ws) continue;
        return wifiEsp32Devices.get(key)?.board ?? key;
      }
      return 'ws';
    },
    capabilities: () => {
      const self = wsSelfCaps.get(ws);
      if (self) return self;
      for (const [key, registered] of wifiEsp32Sockets) {
        if (registered !== ws) continue;
        return wifiEsp32Devices.get(key)?.capabilities ?? [];
      }
      return [];
    },
  });

  /**
   * The other half of the voice round trip. A dictated prompt arms the board
   * that sent it; when that session's turn completes, the reply is synthesized
   * on the host and streamed to the board's amplifier. `chat_response` is the
   * one chokepoint every agent's completion reaches — managed sessions relay it
   * from their bridge, hook-observed ones get it from the Stop handler above —
   * so one listener covers all of them.
   */
  /** Speak `text` to every board waiting on `sessionId`, or tell them there was
   *  nothing to read. Shared by both completion shapes below. */
  const speakReplyTo = (sessionId: string, text: string, requestId?: number, isCurrent: () => boolean = () => true): void => {
    if (!isCurrent()) return;
    const targets = voiceReply.targetsFor(sessionId);
    if (targets.length === 0) return;
    log(`[agentdeck] voice: reply ready for ${sessionId.slice(0, 32)}`
      + ` -> ${targets.length} board(s)`);
    const voiceCfg = loadDaemonSettings().voice as
      { locale?: unknown; speakReplies?: unknown; speakFullReply?: unknown } | undefined;
    if (voiceCfg?.speakReplies === false) {
      for (const sink of targets) {
        sink.send(JSON.stringify({ type: 'voice_reply_skipped', requestId }));
        voiceReply.disarm(sink);
      }
      return;
    }
    // Speech gets the lead, not the transcript: an explicit summary line if the
    // answer has one, else its first sentence. The full answer is already on the
    // screen the user is sitting at, where it can be skimmed — read aloud it is
    // a minute of monologue nobody can skip. `voice.speakFullReply` opts back in.
    const full = voiceCfg?.speakFullReply === true;
    const spoken = spokenDigest(text, { full });
    if (!full) {
      const readable = speakableReply(text, Number.MAX_SAFE_INTEGER);
      if (spoken && readable.length > spoken.length) {
        log(`[agentdeck] voice: reply digested ${readable.length} -> ${spoken.length} chars`);
      }
    }
    if (!spoken) {
      // A code-only answer has nothing worth reading aloud; say that instead of
      // spelling out punctuation, so the user still knows the turn finished.
      log('[agentdeck] voice: reply held nothing speakable — skipped');
      for (const sink of targets) {
        try { sink.send(JSON.stringify({ type: 'voice_reply_skipped', requestId })); } catch { /* closing */ }
        // Consume the arming either way: the dictation was answered, and
        // leaving it armed would read out the session's *next* turn instead.
        voiceReply.disarm(sink);
      }
      return;
    }
    const locale = typeof voiceCfg?.locale === 'string' && voiceCfg.locale
      ? voiceCfg.locale : undefined;
    // Host-armed dictations (deck push-to-talk) play through the host's own
    // speakers — AVSpeechSynthesizer speaks directly, no WAV/PCM streaming
    // detour. Split them out before synthesis so a host-only reply skips the
    // file round trip entirely.
    const hostTargets = targets.filter((s) => s.capabilities().includes('audio_host'));
    const boardTargets = targets.filter((s) => !s.capabilities().includes('audio_host'));
    if (hostTargets.length > 0) {
      for (const sink of hostTargets) voiceReply.disarm(sink);
      void (async () => {
        try {
          await speakWithHelper(spoken, locale ? { locale } : {});
          log(`[agentdeck] voice: spoke reply on host speakers (${spoken.length} chars)`);
        } catch (err) {
          log(`[agentdeck] voice: host speak failed: ${String(err).slice(0, 140)}`);
        }
      })();
    }
    if (boardTargets.length === 0) return;
    void (async () => {
      const out = join(tmpdir(), `agentdeck-reply-${process.pid}-${Date.now()}.wav`);
      const synthesisStarted = performance.now();
      try {
        await synthesizeWavWithHelper(spoken, out, locale ? { locale } : {});
        const wav = await readFile(out);
        if (!isCurrent()) return;
        log(`[agentdeck] voice latency: synthesisMs=${Math.round(performance.now() - synthesisStarted)}`
          + ` chars=${spoken.length} requestId=${requestId ?? 'none'} session=${sessionId}`);
        for (const armedSink of boardTargets) {
          const sink = voiceReply.resolveTarget(armedSink);
          if (!sink.isOpen()) throw new Error("reply_transport_unavailable");
          // Pull-capable boards fetch the audio themselves over HTTP — the WS
          // push stream both stuttered and could crash the hosted-link RX
          // path (pkt_rxbuff assert). Stage the PCM, send a tiny notify
          // frame, and let TCP flow control pace the transfer.
          if (sink.capabilities().includes('audio_http_pull')) {
            const parsed = pcmFromWav(wav);
            if (parsed) {
              stagedVoiceReplies.set(sink.deviceKey(), {
                pcm: parsed.pcm, sampleRate: parsed.sampleRate, ts: Date.now(), requestId,
              });
              try {
                sink.send(JSON.stringify({
                  type: 'audio_reply_ready', requestId,
                  bytes: parsed.pcm.length,
                  sampleRate: parsed.sampleRate,
                  durationMs: Math.round((parsed.pcm.length / 2) / parsed.sampleRate * 1000),
                  text: spoken.slice(0, 120),
                }));
                log(`[agentdeck] voice: staged reply for ${sink.deviceKey()}`
                  + ` (${parsed.pcm.length}B pull, ${spoken.length} chars)`);
              } catch { /* sink closing — TTL sweep reclaims the staging */ }
              voiceReply.disarm(armedSink);
              continue;
            }
          }
          const ok = await voiceReply.stream(armedSink, wav, spoken);
          log(`[agentdeck] voice: ${ok ? 'spoke' : 'FAILED to speak'} reply`
            + ` (${wav.length}B, ${spoken.length} chars)`);
        }
      } catch (err) {
        log(`[agentdeck] voice: reply synthesis failed: ${String(err).slice(0, 140)}`);
        if (isCurrent()) for (const sink of boardTargets) {
          try { sink.send(JSON.stringify({ type: 'voice_result', requestId, delivered: false, error: 'reply_synthesis_failed' })); } catch { /* disconnected */ }
          voiceReply.disarm(sink);
        }
      } finally {
        await rm(out, { force: true }).catch(() => {});
      }
    })();
  };

  /**
   * Turn completion for an armed session. Two shapes reach here:
   *
   * `chat_response` carries the text and speaks immediately. `chat_end` means
   * the turn closed with nothing extractable — which routinely happens because
   * the agent's own record hadn't flushed when the Stop hook fired, not because
   * the turn was silent. (Measured: a Codex turn closed as "Completed · 5s" and
   * its rollout held the full answer seconds later.) So a chat_end retries from
   * that record before giving up, and only then tells the board there was
   * nothing to read.
   */
  const REPLY_RECOVER_DELAY_MS = 2500;
  core.bridgeTimeline.onEntry((entry, upsert) => {
    // Upserts re-fire for rows that already spoke; only a new row is a new turn.
    if (upsert || !entry.sessionId) return;
    if (entry.type !== 'chat_response' && entry.type !== 'chat_end') return;
    const sessionId = String(entry.sessionId);
    if (voiceReply.targetsFor(sessionId).length === 0) {
      // Only noisy while something is actually waiting — and this is exactly the
      // case that used to fail silently: a completion row arrived, nothing
      // matched it, and there was no way to tell a lost arming from a listener
      // that never ran.
      if (voiceReply.armedCount() > 0) {
        log(`[agentdeck] voice: ${entry.type} for ${sessionId.slice(0, 32)} matched no`
          + ` arming (armed: ${voiceReply.describeArmed()})`);
      }
      return;
    }

    if (entry.type === 'chat_response') {
      const detail = typeof entry.detail === 'string' ? entry.detail : '';
      speakReplyTo(sessionId, detail || String(entry.raw ?? ''));
      return;
    }
    const agentType = String(entry.agentType ?? '');
    setTimeout(() => {
      if (voiceReply.targetsFor(sessionId).length === 0) return;
      const recovered = agentType.startsWith('codex')
        ? lastAgentMessageFromCodexRollout(rawSessionId(sessionId))
        : lastAssistantTextForSession(sessionId);
      log(`[agentdeck] voice: chat_end recovery for ${sessionId.slice(0, 32)}`
        + ` (${agentType || 'unknown'}): ${recovered ? `${recovered.length} chars` : 'nothing'}`);
      speakReplyTo(sessionId, recovered || '');
    }, REPLY_RECOVER_DELAY_MS).unref?.();
  });

  const sinkByWs = new Map<WebSocket, ReplySink>();
  const stableSink = (ws: WebSocket): ReplySink => {
    // The router keys arming by sink identity, so the same socket must map to
    // the same object every time — a fresh wrapper per call would arm one
    // object and look up another.
    let sink = sinkByWs.get(ws);
    if (!sink) { sink = replySinkFor(ws); sinkByWs.set(ws, sink); }
    return sink;
  };

  // Serial-attached boards get the same sink shape. Audio rides base64 inside
  // JSON lines because this transport is line-delimited and raw PCM would tear
  // the framing; the encoding cost is invisible on native-USB CDC.
  const serialSinks = new Map<string, ReplySink>();
  const serialSinkFor = (port: string): ReplySink => {
    let sink = serialSinks.get(port);
    if (sink) return sink;
    sink = {
      send: (data) => { sendSerialJson(port, data); },
      sendBinary: (data) => {
        sendSerialJson(port, { type: 'audio_play_chunk', d: data.toString('base64') });
      },
      isOpen: () => serialPortConnected(port),
      describe: () => `serial:${port.replace('/dev/cu.', '')}`,
      deviceKey: () => serialPortBoard(port) ?? port,
      capabilities: () => serialPortCapabilities(port),
    };
    serialSinks.set(port, sink);
    return sink;
  };

  /**
   * Back the `POST /voice/speak` bench test now that both sink flavours exist.
   * Same transport policy as the reply router — serial first, WiFi second — so
   * what this proves is what the real reply path will do.
   */
  speakToBoard = async (board, text, opts) => {
    const spoken = speakableReply(text);
    if (!spoken) return { ok: false, detail: 'nothing speakable in text' };

    const serialPort = liveSerialPortForBoard(board);
    let sink: ReplySink | null = serialPort ? serialSinkFor(serialPort) : null;
    if (!sink) {
      for (const [key, sock] of wifiEsp32Sockets) {
        if (sock.readyState !== WebSocket.OPEN) continue;
        if (wifiEsp32Devices.get(key)?.board === board || key === board) {
          sink = stableSink(sock);
          break;
        }
      }
    }
    if (!sink) {
      const wifi = [...wifiEsp32Devices.values()].map((d) => d.board).filter(Boolean);
      return {
        ok: false,
        detail: `no live transport for "${board}"`
          + ` (serial: ${serialBoardsAttached().join(',') || 'none'};`
          + ` wifi: ${wifi.join(',') || 'none'})`,
      };
    }

    // A board that never initialized its amplifier drops the frames on the
    // floor, which is indistinguishable from a wiring fault at the listening
    // end. Say so instead, and let --force stream anyway when the question is
    // whether the advertisement itself is wrong.
    const caps = sink.capabilities();
    if (!caps.includes('audio_out') && !opts.force) {
      return {
        ok: false,
        detail: `${sink.describe()} does not advertise audio_out`
          + ` (capabilities: ${caps.join(',') || 'none'}) — pass force to stream anyway`,
      };
    }

    const voiceCfg = loadDaemonSettings().voice as { locale?: unknown } | undefined;
    const locale = opts.locale
      ?? (typeof voiceCfg?.locale === 'string' && voiceCfg.locale ? voiceCfg.locale : undefined);
    const out = join(tmpdir(), `agentdeck-speak-${process.pid}-${Date.now()}.wav`);
    try {
      await synthesizeWavWithHelper(spoken, out, locale ? { locale } : {});
      const wav = await readFile(out);
      // Note: stream() consumes any arming held by this sink, so a bench test
      // run while a board is genuinely waiting on a reply eats that reply.
      const ok = await voiceReply.stream(sink, wav, spoken);
      log(`[agentdeck] voice: bench ${ok ? 'spoke' : 'FAILED to speak'} on ${sink.describe()}`
        + ` (${wav.length}B, ${spoken.length} chars)`);
      return {
        ok,
        detail: ok
          ? `${sink.describe()} · ${wav.length}B · ${spoken.length} chars`
          : `stream rejected by ${sink.describe()} (transport closed or already speaking)`,
      };
    } finally {
      await rm(out, { force: true }).catch(() => {});
    }
  };

  // Voice from a USB-attached board. Without this the mic worked only while the
  // board was on WiFi — and attaching USB parks WiFi, so plugging in to charge
  // silently removed the feature.
  // Half-duplex guard: hold daemon→board serial writes while that port has an
  // open photo capture (see flushNextWrite — full-duplex CDC drops blocks).
  setSerialQuiesceCheck((port) => devicePhoto.isOpen(port));

  /**
   * Where a photo_result goes for an HTTP-uploaded photo: the request carries
   * no socket to answer on, so resolve the board's live transport the same
   * way a queued voice reply does (serial first, then its WiFi socket).
   */
  const boardResultSinkFor = (board: string): ReplySink => {
    const port = liveSerialPortForBoard(board);
    if (port) return serialSinkFor(port);
    for (const [key, sock] of wifiEsp32Sockets) {
      if (sock.readyState !== WebSocket.OPEN) continue;
      if (wifiEsp32Devices.get(key)?.board === board || key === board) {
        return stableSink(sock);
      }
    }
    return {
      send: () => {},
      sendBinary: () => {},
      isOpen: () => false,
      capabilities: () => [],
      describe: () => `http:${board}(no live transport)`,
      deviceKey: () => board,
    };
  };

  setSerialVoiceSink((port, msg) => {
    if (msg.type === 'voice_begin') {
      voiceDeliveryGenerations.delete(serialSinkFor(port).deviceKey());
      deviceVoice.begin(port, msg);
    } else if (msg.type === 'audio_chunk') {
      const b64 = typeof msg.d === 'string' ? msg.d : '';
      if (b64) deviceVoice.append(port, Buffer.from(b64, 'base64'));
    } else if (msg.type === 'voice_end') {
      const captured = deviceVoice.end(port, msg);
      if (captured) {
        void finishVoiceCapture(captured, serialSinkFor(port));
      } else if ((msg as { cancel?: unknown }).cancel !== true) {
        try {
          serialSinkFor(port).send(JSON.stringify(
            { type: 'voice_result', text: '', error: 'empty_capture' }));
        } catch { /* port closing */ }
      }
    } else if (msg.type === 'voice_abort') {
      log(`[agentdeck] voice: device upload aborted (${String((msg as { reason?: unknown }).reason ?? 'unknown')}, `
        + `${String((msg as { total?: unknown }).total ?? '?')} bytes) [serial ${port}]`);
    } else if (msg.type === 'photo_begin') {
      // Photo over USB: the strip is a desk fixture and usually powered from
      // the host, which parks its radio — the camera must not go dead just
      // because the board is on the cable it lives on.
      devicePhoto.begin(port, msg);
    } else if (msg.type === 'photo_chunk') {
      const b64 = typeof msg.d === 'string' ? msg.d : '';
      if (b64 && !devicePhoto.append(port, Buffer.from(b64, 'base64'))) {
        // A chunk with no open capture means photo_begin was lost (torn
        // serial line, board reset) — say so, or the drop is undiagnosable.
        debug('photo', `orphan serial photo_chunk from ${port} (no open capture)`);
      }
    } else if (msg.type === 'photo_end') {
      const captured = devicePhoto.end(port, msg);
      if (captured) {
        void finishPhotoCapture(captured, serialSinkFor(port));
      } else if ((msg as { cancel?: unknown }).cancel !== true) {
        try {
          serialSinkFor(port).send(JSON.stringify(
            { type: 'photo_result', delivered: false, error: 'empty_or_corrupt_capture' }));
        } catch { /* port closing */ }
      }
    }
  });
  /**
   * Finish one captured utterance: transcribe, route the text to the session,
   * tell the board what happened, and arm it for the spoken reply. Shared by
   * the WS and serial paths — a board attached over USB must behave exactly
   * like the same board on WiFi, which is only true if there is one
   * implementation.
   */
  /**
   * The sink to ARM for the spoken reply, which is not always the sink the
   * result JSON goes to: an HTTP-uploaded utterance resolves its result sink
   * serial-first (guaranteed delivery), but the ips10 advertises `audio_out`
   * on its WiFi device_info only — its 115200-baud serial physically cannot
   * carry PCM, so arming the serial sink would make voiceReply.arm() decline
   * and the reply silently never play. Prefer the sink itself when it can
   * play audio; otherwise find the board's live WS socket that can.
   */
  const canPlayReply = (s: ReplySink): boolean => {
    const caps = s.capabilities();
    return caps.includes('audio_out') || caps.includes('audio_http_pull');
  };
  const audioArmSinkFor = (sink: ReplySink, board: string): ReplySink => {
    if (canPlayReply(sink)) return sink;
    for (const [key, sock] of wifiEsp32Sockets) {
      if (sock.readyState !== WebSocket.OPEN) continue;
      if (wifiEsp32Devices.get(key)?.board === board || key === board) {
        const s = stableSink(sock);
        if (canPlayReply(s)) return s;
      }
    }
    return sink;
  };

  const personalVoiceActive = new Map<string, string>();

  // OpenClaw may fold a second chat.send into an active run. Keep completed
  // recordings independent and serialize dispatch and playback on the host.
  const deckVoiceQueue = new DeckVoiceQueue();
  function enqueueDeckVoice(text: string): void {
    const adapter = gatewayAdapter;
    const key = adapter?.deckConversationKey;
    if (!adapter || !adapter.isAlive() || !key) throw new Error('gateway_unavailable');
    const id = randomUUID();
    log(`[agentdeck] deck voice queued id=${id} chars=${text.length}`);
    void deckVoiceQueue.enqueue(async () => {
      if (adapter !== gatewayAdapter || !adapter.isAlive()) throw new Error('gateway_disconnected');
      const turn = await startGatewayVoiceTurn(adapter, text, key, id);
      log(`[agentdeck] deck voice accepted id=${id} run=${turn.runId}`);
      const answer = await turn.completion;
      log(`[agentdeck] deck voice answered run=${turn.runId} chars=${answer.length}`);
      const cfg = loadDaemonSettings().voice as { speakReplies?: boolean; speakFullReply?: boolean; locale?: string } | undefined;
      if (cfg?.speakReplies === false) return;
      const spoken = spokenDigest(answer, { full: cfg?.speakFullReply === true });
      if (!spoken) return;
      await speakWithHelper(spoken, cfg?.locale ? { locale: cfg.locale } : {});
      log(`[agentdeck] deck voice played run=${turn.runId} chars=${spoken.length}`);
    }).catch(error => {
      log(`[agentdeck] deck voice failed id=${id}: ${String(error).slice(0, 140)}`);
      if (!hostPttBusy) broadcastVoiceState('error', { sessionId: 'openclaw-gateway', error: String(error).slice(0, 140) });
    });
  }

  const finishVoiceCapture = async (
    captured: {
      wavPath: string;
      [reviewAudio]?: Buffer;
      sessionId: string;
      board: string;
      integrityError?: string;
      manualRelease?: boolean;
      requestId?: number;
      cleanup: () => void;
    },
    sink: ReplySink,
  ): Promise<void> => {
        const device = sink.deviceKey();
        const generation = randomUUID();
        if (voiceDeliveryGenerations.size >= 256) voiceDeliveryGenerations.delete(voiceDeliveryGenerations.keys().next().value!);
        voiceDeliveryGenerations.set(device,generation);
        // Only the helper can supply a host turn. A board name is peer input.
        const host = sink === hostSpeakerSink;
        const mode = !host && captured.board === HOST_SPEAKER_KEY ? undefined : boardMode(liveVoice, captured.board);
        const personal = captured.sessionId === 'openclaw-personal';
        const source = host ? 'mac' : captured.board === 't_embed' ? 't_embed' : 'ips_10';
        const policy = mode === 'daily'
          ? personal ? (liveVoice?.liveWake === 'desk' ? 'desk' : 'shadow') : undefined
          : mode;
        const live = policy && liveDesk.begin(policy, source, personal, host ? captured.manualRelease === true : undefined);
        if (personal) personalVoiceActive.set(device, generation);
        const isCurrent = () => !personal || personalVoiceActive.get(device) === generation;
        try {
          if (captured.integrityError) {
            throw new Error(captured.integrityError);
          }
          const transcriptionStarted = performance.now();
          const panelHit = mode === 'daily' && personal && source === 'ips_10'
            ? await livePanel?.takeDetection() : false;
          const settings = (live && personal && liveVoice?.liveWakeTranscription)
            || loadDaemonSettings().voice as VoiceTranscriptionSettings | undefined;
          const text = await transcribeDeviceAudio(captured.wavPath, settings);
          if (mode === 'daily' && !personal) {
            liveDesk.manual(source, captured.wavPath, host ? captured.manualRelease === true : source === 't_embed',
              performance.now() - transcriptionStarted);
          }
          log(`[agentdeck] voice latency: transcriptionMs=${Math.round(performance.now() - transcriptionStarted)}`
            + ` requestId=${captured.requestId ?? 'none'} board=${device}`);
          if (live) {
            const endpoint = liveVoice?.liveReviewUrl;
            const answer = await live.answer(text, captured.wavPath, async () =>
              (await withinBudget(core.buildSessionsSnapshot(), 2000)) ?? undefined,
              personal && endpoint ? limit => localReview(captured[reviewAudio], endpoint, limit) : undefined,
              panelHit, liveLoop && (() => liveLoop.limit()));
            if (!live.current() || ownerStopping) return;
            const voiceId = 'live:' + generation;
            const arm = audioArmSinkFor(sink, captured.board);
            if (answer && !voiceReply.arm(arm, voiceId)) throw new Error('reply_audio_unavailable');
            sink.send(JSON.stringify({ type: 'voice_result', requestId: captured.requestId,
              sessionId: captured.sessionId, text: answer ? text : '', delivered: !!answer,
              via: 'live-local', ...(!answer ? { error: 'no_speech' } : {}) }));
            if (answer) speakReplyTo(voiceId, answer, captured.requestId, live.current);
            return;
          }
          if (!isCurrent()) return;
          if (personal) {
            if (!gatewayAdapter?.isAlive()) throw new Error('openclaw_unavailable');
            const settings = loadDaemonSettings().voice as { openclawSessionKey?: unknown; openclawThinking?: unknown; speakFullReply?: unknown; locale?: unknown } | undefined;
            const key = typeof settings?.openclawSessionKey === 'string'
              ? settings.openclawSessionKey : 'agent:main:main';
            const thinking = settings?.openclawThinking === 'off' || settings?.openclawThinking === 'low'
              ? settings.openclawThinking : undefined;
            const started = performance.now();
            const turn = await startPersonalVoiceTurn(gatewayAdapter, text, key, undefined, thinking,
              { earlySummary: settings?.speakFullReply !== true });
            if (!isCurrent()) { void turn.completion.catch(() => {}); return; }
            const voiceId = `openclaw-voice:${turn.runId}`;
            const armSink = audioArmSinkFor(sink, captured.board);
            // This ID is never used by generic timeline completions. Only the
            // session+run matched response below can cause personal speech.
            voiceReply.disarm(armSink);
            if (!voiceReply.arm(armSink, voiceId)) throw new Error('reply_audio_unavailable');
            sink.send(JSON.stringify({ type: 'voice_result', requestId: captured.requestId, text, sessionId: captured.sessionId,
              delivered: true, via: 'gateway-personal', runId: turn.runId }));
            log(`[agentdeck] personal voice accepted: ${key} run=${turn.runId} board=${device}`);
            let speechDispatched = false;
            void turn.speech.then((answer) => {
              if (personalVoiceActive.get(device) !== generation) return;
              speechDispatched = true;
              log(`[agentdeck] voice latency: speechReadyMs=${Math.round(performance.now() - started)} run=${turn.runId}`);
              speakReplyTo(voiceId, answer, captured.requestId, isCurrent);
            }).catch((error) => {
              if (!isCurrent()) return;
              log(`[agentdeck] personal voice reply failed: run=${turn.runId} ${String(error).slice(0, 160)}`);
              const korean = typeof settings?.locale === 'string' && settings.locale.startsWith('ko');
              const empty = error instanceof Error && error.message === 'openclaw_empty_reply';
              const notice = korean
                ? (empty ? '답변 내용을 받지 못했습니다. 다시 말씀해 주세요.' : '응답을 완료하지 못했습니다. 잠시 후 다시 말씀해 주세요.')
                : (empty ? 'No answer text was received. Please try again.' : 'The response could not be completed. Please try again shortly.');
              speakReplyTo(voiceId, notice, captured.requestId, isCurrent);
            });
            void turn.completion.then(() => {
              if (isCurrent()) log(`[agentdeck] voice latency: agentMs=${Math.round(performance.now() - started)} thinking=${thinking ?? 'inherit'} run=${turn.runId}`);
            }).catch((error) => {
              // An early spoken summary must not play twice or be cut off by
              // failure in the optional details that follow it.
              if (isCurrent() && speechDispatched) log(`[agentdeck] voice: details failed after summary run=${turn.runId}: ${String(error).slice(0, 120)}`);
            });
            return;
          }
          const sessionId = resolveDeviceSessionId(captured.sessionId);
          debug('voice', `transcript "${text.slice(0, 60)}" → ${sessionId.slice(0, 20) || '(no session)'}`);
          // Always tell the board what was heard, even when it is empty or
          // unroutable — a device that shows nothing is indistinguishable
          // from a broken mic.
          let delivered = false;
          let via: string | undefined;
          let deliverReason: string | undefined;
          let deliveryStatus: string | undefined;
          if (!text || !sessionId) {
            // The delivery block below (and its log) only runs when BOTH are
            // present, so without this the whole turn vanished silently — the
            // state the D200H reported as "voice does nothing". Both halves
            // matter: an empty transcript, and a transcript with nowhere to go
            // (no device session, no focused session).
            const why = !text ? 'empty transcript' : 'no target session';
            log(`[agentdeck] voice: ${why} from ${sink.describe()}`
              + ` (session ${sessionId.slice(0, 32) || 'none'},`
              + ` text ${text ? `"${text.slice(0, 40)}"` : 'none'}) — nothing delivered`);
          }
          if (text && sessionId) {
            if (sessionId === 'openclaw-gateway') {
              if (sink === hostSpeakerSink) {
                enqueueDeckVoice(text);
                broadcastVoiceState('idle', { sessionId, text, deliveryStatus: null });
                return;
              }
              // The gateway session has no bridge port: the generic
              // session_command path focuses a relay that can never connect
              // and silently drops the prompt while this function reported
              // delivered=true (observed 2026-07-31 — "transcript showed,
              // nothing answered"). Route straight to the adapter and report
              // what actually happened.
              delivered = !!(gatewayAdapter?.isAlive()
                && gatewayAdapter.handleCommand({ type: 'send_prompt', text }));
              via = 'gateway';
              if (!delivered) deliverReason = 'gateway_unavailable';
            } else if (sessionId.startsWith('observed:')) {
              // Any observed agent (claude, codex, …): type the dictated line
              // into the terminal that owns the session. session_command only
              // knew how to route observed *Claude*, so a Codex target was
              // silently dropped — the board said "sent" and nothing arrived.
              const obs = passiveSessionObserver.collect([])
                .find((s) => s.id === sessionId) as
                  { tty?: string; appName?: string; pid?: number } | undefined;
              const r = await deliverObservedPrompt(sessionId, obs, text, value => {
                if (voiceDeliveryGenerations.get(device) !== generation) return;
                try { sink.send(JSON.stringify({type:'voice_result',requestId:captured.requestId,text,sessionId,delivered:value.ok,via:value.via,deliverReason:value.reason,deliveryStatus:value.status})); } catch { /* disconnected */ }
              });
              delivered = r.ok;
              via = r.via;
              deliverReason = r.reason;
              deliveryStatus = 'status' in r ? r.status : undefined;
            } else {
              handleDeviceCommand({
                type: 'session_command',
                sessionId,
                command: { type: 'send_prompt', text },
              } as unknown as PluginCommand);
              delivered = true;
              via = 'session-bridge';
            }
            // Only a delivered prompt earns a spoken reply: arming on a
            // dropped one would read out whatever that session happened to
            // answer someone else. Armed on an audio-capable sink, which may
            // differ from the result sink — see audioArmSinkFor.
            const armSink = audioArmSinkFor(sink, captured.board);
            const armed = delivered ? voiceReply.arm(armSink, sessionId) : false;
            // Logged at info level rather than debug: these are rare,
            // user-initiated events, and the silence made "the board said sent
            // but nothing happened" undiagnosable without a rebuild.
            log(`[agentdeck] voice: "${text.slice(0, 40)}" -> ${sessionId.slice(0, 32)}`
              + ` delivered=${delivered}${via ? ` via ${via}` : ''}`
              + `${deliverReason ? ` (${deliverReason})` : ''}`
              + ` spokenReply=${armed ? `armed(${armSink.describe()})` : 'no'}`
              + ` [${sink.describe()} key=${sink.deviceKey()}`
              + ` caps=${sink.capabilities().join('|') || 'none'}]`);
          }
          try {
            sink.send(JSON.stringify({
              type: 'voice_result', requestId: captured.requestId, text, sessionId, delivered,
              ...(via ? { via } : {}),
              ...(deliveryStatus ? { deliveryStatus } : {}),
              ...(deliverReason ? { deliverReason } : {}),
            }));
          } catch { /* client disconnecting */ }
        } catch (err) {
          live?.failed(/No speech detected|kAFAssistantErrorDomain Code=1110/.test(String(err)));
          if (live && !live.current()) return;
          if (!isCurrent()) return;
          const reason = String(err).slice(0, 300);
          // Voice turns are rare and user-initiated. Keep failures at info
          // level so a board's short "Voice error" banner can always be
          // diagnosed after the temporary WAV has been cleaned up.
          log(`[agentdeck] voice: transcription failed on ${sink.describe()}: ${reason}`);
          // The board renders `error` on a one-line banner at glance distance —
          // a short stable code it can translate beats 160 chars of
          // NSError soup. The full reason still ships as `detail` and lives in
          // the log above.
          const code = /No speech detected|kAFAssistantErrorDomain Code=1110/.test(reason)
            ? 'no_speech'
            : /audio_transport_overflow/.test(reason) ? 'audio_lost'
            : /audio_transport_incomplete/.test(reason) ? 'audio_incomplete'
            : 'voice_failed';
          try {
            sink.send(JSON.stringify({
              type: 'voice_result', requestId: captured.requestId, text: '', error: code, detail: reason.slice(0, 160),
            }));
          } catch { /* client disconnecting */ }
        } finally {
          captured.cleanup();
        }
  };

  // ── Host push-to-talk (deck surfaces: Stream Deck, D200H) ────────────────
  // A deck key contributes only a button; the host contributes the mic, the
  // recognizer and the speakers. This restores the capability of the retired
  // Voice dial (pulled pre-Marketplace because capture meant borrowing
  // iTerm2's mic grant via AppleScript + Homebrew sox + a whisper model) on a
  // dependency-free stack: capture, STT and TTS all live in the bundled Swift
  // helper, and delivery/reply reuse the device-voice pipeline unchanged.

  const broadcastVoiceState = (
    state: 'idle' | 'recording' | 'transcribing' | 'error',
    extra: { text?: string; error?: string; sessionId?: string; deliveryStatus?: InboxResult['status'] | null; deliveryReason?: string } = {},
  ): void => {
    core.broadcast({ type: 'voice_state', state, ...extra } as BridgeEvent);
  };

  /**
   * ReplySink whose "board" is the host itself. `voice_result` frames become
   * broadcast `voice_state` events so every deck surface can render the
   * outcome; the spoken reply is played by the audio_host branch in
   * speakReplyTo rather than streamed as PCM frames.
   */
  const hostSpeakerSink: ReplySink = {
    send: (data) => {
      try {
        const msg = JSON.parse(data) as
          { type?: string; text?: string; error?: string; sessionId?: string; deliveryStatus?: InboxResult['status']; deliverReason?: string };
        if (msg.type === 'voice_result') {
          broadcastVoiceState(msg.error ? 'error' : 'idle', {
            ...(msg.text ? { text: msg.text } : {}),
            ...(msg.error ? { error: msg.error } : {}),
            ...(msg.sessionId ? { sessionId: msg.sessionId } : {}),
            deliveryStatus:msg.deliveryStatus ?? null,
            ...(msg.deliverReason ? {deliveryReason:msg.deliverReason} : {}),
          });
        }
      } catch { /* nothing renderable */ }
    },
    sendBinary: () => {},
    isOpen: () => true,
    capabilities: () => ['audio_out', 'audio_host'],
    describe: () => 'host:speaker',
    deviceKey: () => HOST_SPEAKER_KEY,
  };

  /** One capture at a time — PTT models a single held key. */
  let hostPttBusy = false;

  function handleHostVoicePtt(cmd: Extract<PluginCommand, { type: 'voice' }>): void {
    if (process.platform !== 'darwin') {
      broadcastVoiceState('error', { error: 'host voice capture requires macOS' });
      return;
    }
    if (cmd.action === 'stop' || cmd.action === 'cancel') {
      if (!hostPttBusy) return;
      // Resolves the in-flight recordWithHelper below; a release that races
      // the max-duration stop is a harmless no-op.
      //
      // Never swallow the rejection. When this leg silently failed, the capture
      // ran to its 30s cap and transcribed mostly silence — the deck looked
      // like it had ignored the key, and nothing anywhere said otherwise
      // (2026-08-08: the helper's stdin read loop was blocked by an in-flight
      // `generate`, so the stop line was not read for 25 s).
      void stopHelperRecording({ cancel: cmd.action === 'cancel' })
        .then((stopped) => {
          if (!stopped) debug('voice', `host PTT ${cmd.action}: nothing was recording`);
        })
        .catch((err) => {
          log(`[agentdeck] voice: host PTT ${cmd.action} failed: ${String(err).slice(0, 160)}`);
        });
      return;
    }
    if (hostPttBusy) return;
    hostPttBusy = true;
    voiceDeliveryGenerations.delete(HOST_SPEAKER_KEY);
    const sessionId = resolveDeviceSessionId(cmd.sessionId) || userFocusedSessionId || '';
    const sessionExtra = sessionId ? { sessionId } : {};
    const wavPath = join(tmpdir(), `agentdeck-ptt-${process.pid}-${Date.now()}.wav`);
    broadcastVoiceState('recording', sessionExtra);
    void (async () => {
      try {
        const rec = await recordWithHelper(wavPath);
        broadcastVoiceState('transcribing', sessionExtra);
        await finishVoiceCapture({
          wavPath: rec.wav,
          sessionId,
          board: HOST_SPEAKER_KEY,
          manualRelease: rec.stopReason === 'stopped',
          cleanup: () => { void rm(rec.wav, { force: true }).catch(() => {}); },
        }, hostSpeakerSink);
      } catch (err) {
        const reason = String(err);
        if (/record_cancelled/.test(reason)) {
          broadcastVoiceState('idle', sessionExtra);
        } else {
          log(`[agentdeck] voice: host PTT failed: ${reason.slice(0, 200)}`);
          broadcastVoiceState('error', { error: reason.slice(0, 160), ...sessionExtra });
        }
      } finally {
        hostPttBusy = false;
      }
    })();
  }

  /**
   * Finish one captured photo: build the prompt that points the target session
   * at the saved file, deliver it through the same ladder as dictated text
   * (observed → terminal injection, managed → send_prompt), and tell the board
   * what happened. Shared by the WS and serial paths for the same reason as
   * finishVoiceCapture: one implementation or the transports drift.
   */
  const finishPhotoCapture = async (
    captured: { path: string; sessionId: string; board: string; bytes: number },
    sink: ReplySink,
  ): Promise<void> => {
    const photoMode = captured.board === 't_display_pro' ? boardMode(liveVoice) : undefined;
    const photoStart = performance.now();
    try {
      if (photoMode && photoMode !== 'daily') {
        // No terminal injection in Live mode, including if the target vanished.
        const target = resolveDeviceSessionId(captured.sessionId);
        liveDesk.stage(captured.path, target);
        sink.send(JSON.stringify({ type: 'photo_result', delivered: false,
          sessionId: target, bytes: captured.bytes, deliverReason: 'live_pending_review' }));
        return;
      }
      // The strip aims at its own focus pick; when it sends none, fall back to
      // the daemon's explicitly focused session rather than dropping the shot.
      let sessionId = resolveDeviceSessionId(captured.sessionId);
      if (!sessionId && userFocusedSessionId) sessionId = userFocusedSessionId;
      const photoCfg = loadDaemonSettings().photo as { promptTemplate?: unknown } | undefined;
      const template = typeof photoCfg?.promptTemplate === 'string'
          && photoCfg.promptTemplate.includes('{path}')
        ? photoCfg.promptTemplate
        : 'Look at the photo I just captured for you on the AgentDeck device and respond: {path}';
      const text = template.replace('{path}', captured.path);
      let delivered = false;
      let via: string | undefined;
      let deliverReason: string | undefined;
      if (sessionId) {
        if (sessionId.startsWith('observed:')) {
          // Any observed agent: type the prompt into the terminal that owns the
          // session — the same ladder dictated text uses.
          const obs = passiveSessionObserver.collect([])
            .find((s) => s.id === sessionId) as
              { tty?: string; appName?: string; pid?: number } | undefined;
          const r = await deliverObservedPrompt(sessionId, obs, text);
          delivered = r.ok;
          via = r.via;
          deliverReason = r.reason;
        } else {
          handleDeviceCommand({
            type: 'session_command',
            sessionId,
            command: { type: 'send_prompt', text },
          } as unknown as PluginCommand);
          delivered = true;
          via = 'session-bridge';
        }
      } else {
        deliverReason = 'no_target_session';
      }
      if (photoMode === 'daily') liveDesk.photoOutcome(delivered, performance.now() - photoStart);
      // Info level, like voice: rare user-initiated events whose silence made
      // "the board said sent but nothing happened" undiagnosable.
      log(`[agentdeck] photo: ${captured.bytes}B -> ${sessionId.slice(0, 32) || '(no session)'}`
        + ` delivered=${delivered}${via ? ` via ${via}` : ''}`
        + `${deliverReason ? ` (${deliverReason})` : ''} [${captured.path}]`);
      try {
        sink.send(JSON.stringify({
          type: 'photo_result', delivered, sessionId, bytes: captured.bytes,
          ...(via ? { via } : {}),
          ...(deliverReason ? { deliverReason } : {}),
        }));
      } catch { /* client disconnecting */ }
    } catch (err) {
      const reason = String(err).slice(0, 160);
      if (photoMode === 'daily') liveDesk.photoOutcome(false, performance.now() - photoStart);
      debug('photo', `delivery failed: ${reason}`);
      try {
        sink.send(JSON.stringify({ type: 'photo_result', delivered: false, error: reason }));
      } catch { /* client disconnecting */ }
    }
  };

  core.wsServer.onBinary((data, sender) => {
    // A connection holds an open voice utterance OR an open photo, never both
    // (protocol contract) — offer the unenveloped frame to each in turn.
    if (deviceVoice.append(sender, data)) return;
    if (devicePhoto.append(sender, data)) return;
    debug('voice', `binary frame with no open utterance/capture (${data.length} bytes) — ignored`);
  });
  setInterval(() => {
    deviceVoice.sweep();
    for (const conn of devicePhoto.sweep()) {
      // Tell the board its capture died (lost photo_end): the strip otherwise
      // has no way to distinguish "delivered" from "evaporated in transit".
      try {
        const sink = typeof conn === 'string' ? serialSinkFor(conn) : stableSink(conn as WebSocket);
        sink.send(JSON.stringify({ type: 'photo_result', delivered: false, error: 'capture_timeout' }));
      } catch { /* transport gone too */ }
    }
    // Keep armings alive while their session is still working: a dictated
    // question that starts a long task must still get its answer read out when
    // the task finally finishes, and the TTL alone would have expired first.
    void core.buildSessionsSnapshot().then((sessions) => {
      voiceReply.refresh(sessions
        .filter((s) => s.state === 'processing' || s.state === 'awaiting_input')
        .map((s) => String(s.id)));
    }).catch(() => {});
    voiceReply.sweep();
    for (const ws of sinkByWs.keys()) {
      if (ws.readyState !== WebSocket.OPEN) sinkByWs.delete(ws);
    }
    for (const ws of wsSelfBoard.keys()) {
      if (ws.readyState === WebSocket.CLOSED) { wsSelfBoard.delete(ws); wsSelfCaps.delete(ws); }
    }
  }, 30_000).unref?.();

  core.wsServer.onCommand(handleDeviceCommand);
  // Idle display-only boards send no messages — their protocol pongs are the
  // only liveness signal. Without this, every healthy quiet XTeink read as
  // "stale" in /devices and the roster aged it toward eviction.
  core.wsServer.onPong((ws) => touchWifiEsp32Socket(ws));
  // Serial-attached boards get the SAME command pipeline: their steering taps
  // arrive over USB when WiFi is parked (serial-primary), and used to be
  // silently dropped by the device_info-only serial parser.
  setSerialCommandSink((c) => handleDeviceCommand(c as unknown as PluginCommand));

  // ===== Client connect =====
  core.wsServer.onClientConnect((ws) => {
    // The WS class invokes this before installing its message listener. Give a
    // Surface client one short turn to send client_register; legacy clients
    // still receive the exact same initial payload, only 75 ms later.
    const initialTimer = setTimeout(() => {
      if (ws.readyState !== WebSocket.OPEN) return;
      const surface = surfaceNegotiations.get(ws);
      const gwAlive = gatewayAdapter?.isAlive() ?? false;
      if (surface && isPortableReaderProfile(surface.profile)) {
        core.wsServer.sendTo(ws, { type: 'connection', status: 'connected' });
        return;
      }
      core.sendInitialState(ws, {
        agentType: gwAlive ? 'openclaw' : 'daemon' as any,
        agentCapabilities: gwAlive ? OPENCLAW_CAPABILITIES : undefined,
        isAlive: true,
        // The first frame a client sees obeys the same driver rule as every
        // broadcast — otherwise a reconnecting deck re-learns the stale label.
        stateEvent: core.wsServer.isLocalProgramClient(ws) && !surface
          ? { ...buildHubStateEvent(), daemonCheckpoint: checkpointStore.capture() } as BridgeEvent
          : buildHubStateEvent(),
      });

      // Fetch usage on connect if stale
      const cacheAge = Date.now() - core.lastApiFetchTime;
      if (!core.cachedApiUsage || (core.lastApiFetchTime > 0 && cacheAge > 5 * 60 * 1000)) {
        core.refreshClaudeUsageIfAllowed(() => fetchUsageRelayed(port));
      }
    }, 75);
    initialTimer.unref?.();
  });

  core.wsServer.onClientDisconnect((ws) => {
    for (const check of [...checkpointWaiters]) check();
    checkpointPeers.delete(ws); configurationPeers.delete(ws); deviceSecurityReplica.remove(ws);
    surfaceNegotiations.delete(ws);
    removeIntegrations(ws);
    unregisterWifiEsp32Socket(ws);
  });

  // ===== Probes & polling =====
  core.startOllamaProbe();
  core.startMlxProbe();
  core.startAntigravityProbe();
  // AGENTDECK_DAEMON_NO_GATEWAY=1 skips the Gateway probe, the only path to the
  // OpenClaw adapter and the `openclaw doctor` schedule (the opt-in `openclaw`
  // APME judge backend still dials the Gateway). The E2E suites set it: their
  // daemon runs with a temp HOME, where a doctor run bootstraps a fresh
  // OpenClaw state dir (npm and bun installs) that outlives the daemon and
  // races the suite's cleanup. Isolation gate only; normal daemons keep the
  // probe, and the startup line below says which.
  const gatewayProbeOn = process.env.AGENTDECK_DAEMON_NO_GATEWAY !== '1';
  if (gatewayProbeOn) {
    // Level-triggered: `onAvailable` runs on every tick the port is open, and
    // connectGatewayAdapter's own guards make it a no-op while an adapter lives.
    core.startGatewayProbe(5000,
      () => connectGatewayAdapter(),
      () => { if (gatewayAdapter && !gatewayAdapter.isAlive()) disconnectGatewayAdapter(); },
    );
    core.startGatewayHealthCheck(300_000, 5000, () => gatewayAdapter?.fetchHealth() ?? Promise.resolve(null));
  }
  core.startUsageTick();
  core.startApiUsagePolling(60_000, () => fetchUsageRelayed(port));
  // z.ai GLM Coding Plan — an independent provider-account poll; no-ops as a
  // no-op when no key is configured (#348).
  core.startZaiUsagePolling(60_000);
  core.startSessionsListPolling();

  // APME: periodically pick up runs that session bridges closed but couldn't
  // eval (session exits within 2s of shutdown). Daemon is long-lived, so it
  // can run the full deterministic + judge pipeline without time pressure.
  if (apme) {
    const { evaluateOutcome } = await import('./apme/outcome.js');
    const { classifyRunSmart } = await import('./apme/classifier.js');
    const { aggregateOverall } = await import('./apme/http.js');

    // Broadcast eval results to all WS clients + timeline when runner completes
    apme.runner.onResult(({ runId, turnId, taskId, layer1Ran, layer2Ran, overall }) => {
      // Task-level eval: a group of turns between boundary signals
      // (TodoWrite all-completed / /clear / session_end). Distinct timeline
      // entry so users see "★ task 85%" rather than another run-level pulse.
      // The task's summary axis is the most user-readable signal and goes
      // into `detail` ahead of the per-axis breakdown.
      if (taskId) {
        const run = apme!.store.getRun(runId);
        const task = apme!.store.getTask(taskId);
        if (!run || !task) return;
        const taskEvals = apme!.store.listEvalsForTask(taskId);
        const overallEval = taskEvals.find(e => e.metric === 'overall');
        if (!overallEval) return;

        const taskEvalEvent: import('@agentdeck/shared').ApmeEvalEvent = {
          type: 'apme_eval',
          run: {
            runId: run.id, sessionId: run.sessionId, agentType: run.agentType, startedAt: run.startedAt,
            modelId: run.modelId ?? undefined, projectName: run.projectName ?? undefined,
            taskPrompt: run.taskPrompt ?? undefined, taskCategory: run.taskCategory ?? undefined,
            outcome: 'committed',
            compositeScore: overallEval.score,
            overallScore: overallEval.score,
            evals: taskEvals.map(e => ({
              layer: e.layer, metric: e.metric, score: e.score,
              judgeModel: e.judgeModel ?? undefined, createdAt: e.createdAt,
            })),
          },
        };
        core.broadcast(taskEvalEvent);
        return;
      }
      // Turn-level eval: broadcast and add timeline entry with turn score
      if (turnId) {
        const run = apme!.store.getRun(runId);
        if (!run) return;
        const turnEvals = apme!.store.listEvalsForTurn(turnId);
        const overall = turnEvals.find(e => e.metric === 'overall');
        if (!overall) return;
        // Persist turn-level outcome + composite so downstream analytics
        // (category scorecard, recommender) can aggregate per-turn scores.
        try {
          apme!.store.updateTurn(turnId, {
            outcome: 'committed',
            compositeScore: overall.score,
          });
        } catch { /* ignore */ }
        // WS broadcast — reuse apme_eval event for turn eval so dashboards pick it up
        const turnEvalEvent: import('@agentdeck/shared').ApmeEvalEvent = {
          type: 'apme_eval',
          run: {
            runId: run.id, sessionId: run.sessionId, agentType: run.agentType, startedAt: run.startedAt,
            modelId: run.modelId ?? undefined, projectName: run.projectName ?? undefined,
            taskPrompt: run.taskPrompt ?? undefined, taskCategory: run.taskCategory ?? undefined,
            outcome: 'committed',
            compositeScore: overall.score,
            overallScore: overall.score,
            evals: turnEvals.map(e => ({
              layer: e.layer, metric: e.metric, score: e.score,
              judgeModel: e.judgeModel ?? undefined, createdAt: e.createdAt,
            })),
          },
        };
        core.broadcast(turnEvalEvent);
        return;
      }
      const run = apme!.store.getRun(runId);
      if (!run) return;
      const evals = apme!.store.listEvalsForRun(runId);
      const overallScore = aggregateOverall(evals);
      if (!layer1Ran && !layer2Ran && overall === undefined && evals.length === 0) {
        debug('APME', `skip run eval timeline for ${runId.slice(0, 8)} — no eval rows produced`);
        return;
      }
      // WS broadcast: apme_eval event (type already in protocol.ts)
      const evalEvent: import('@agentdeck/shared').ApmeEvalEvent = {
        type: 'apme_eval',
        run: {
          runId: run.id, sessionId: run.sessionId, agentType: run.agentType, startedAt: run.startedAt,
          modelId: run.modelId ?? undefined, projectName: run.projectName ?? undefined,
          taskPrompt: run.taskPrompt ?? undefined, taskCategory: run.taskCategory ?? undefined,
          outcome: (run.outcome as import('@agentdeck/shared').ApmeRunSummary['outcome']) ?? undefined,
          compositeScore: run.compositeScore ?? undefined,
          overallScore: overallScore ?? undefined,
          evals: evals.map(e => ({
            layer: e.layer, metric: e.metric, score: e.score,
            judgeModel: e.judgeModel ?? undefined, createdAt: e.createdAt,
          })),
        },
      };
      core.broadcast(evalEvent);
    });

    let judgeReprobeInFlight = false;
    let outcomeSweepInFlight = false;
    const apmeEvalTimer = setInterval(() => {
      // 1. Enqueue unevaluated runs for deterministic + judge
      const pending = apme!.store.listUnevaluatedRuns(5);
      for (const run of pending) {
        apme!.runner.enqueue({ runId: run.id, projectPath: run.projectPath ?? undefined });
      }
      // 1b. Drain the TASK judge backlog: closed, unjudged, not declined.
      //     A task's one judge call fires from the collector's close path, so
      //     a daemon restart mid-eval, an offline judge, or a backend probe
      //     not yet ready lost it for good — 1,060 closed tasks had piled up
      //     unjudged (2026-09-03). Batched small (the judge is a local model
      //     answering one prompt at a time) and only while the judge is
      //     actually reachable, so an outage does not turn into a retry storm.
      //     Bounded to 30 days: older rows predate response capture and would
      //     mostly be declined anyway.
      //     One at a time, and only when nothing is already at the judge:
      //     the local backends answer serially, so three per tick queued
      //     past the call timeout, burned every task's attempts, and parked
      //     the whole backlog (289 tasks, 2026-09-03). The live close path
      //     still enqueues on its own; the drain yields to it.
      const probe = apme!.runner.lastBackendProbe;
      if (probe && probe.status !== 'ready' && Date.now() - probe.checkedAt >= APME_JUDGE_REPROBE_MS && !judgeReprobeInFlight) {
        judgeReprobeInFlight = true;
        void apme!.runner.refreshBackendProbe(loadApmeConfig().judge).then((status) => {
          if (status.status === 'ready') {
            log(`[agentdeck] APME judge ready again: ${status.backend}${status.model ? ` (${status.model})` : ''} — the task backlog resumes`);
          }
        }).catch(() => {}).finally(() => { judgeReprobeInFlight = false; });
      }
      if (probe?.status === 'ready' && apme!.runner.inFlightTaskEvals === 0) {
        // The backlog query cannot see a park, so ask for a WINDOW and let
        // `pickBacklogTasks` choose. Asking for one row fed the head of
        // `ended_at DESC` and nothing else: a task whose judge call fails
        // every attempt owns that head, and `enqueueTask` drops a parked task
        // silently, so every tick spent its one slot on it and the backlog
        // behind it starved (156 tasks, 2026-08-07..23, measured 2026-09-06).
        // Still one task per tick — the window only decides WHICH one.
        const backlog = apme!.store.listTasksNeedingSummary(APME_TASK_JUDGE_DRAIN_WINDOW, Date.now() - TASK_JUDGE_DRAIN_WINDOW_MS);
        for (const t of apme!.runner.pickBacklogTasks(backlog, APME_TASK_JUDGE_DRAIN_PER_TICK)) {
          apme!.runner.enqueueTask({ runId: t.runId, taskId: t.id, ...(t.taskCategory ? { category: t.taskCategory } : {}) });
        }
      }
      // 2. Run outcome detection + composite scoring on recently closed runs
      // that don't have an outcome yet.
      if (!outcomeSweepInFlight) {
        const store = apme!.store;
        const closedRuns = store.listRuns({ limit: 20 });
        outcomeSweepInFlight = true;
        void (async () => {
          for (const run of closedRuns) {
            if (!store.enabled) break;
            // One bounded Git probe at a time, including across timer ticks.
            if (run.endedAt && !run.outcome && Date.now() - run.endedAt > 10_000) {
              await evaluateOutcome(store, run.id);
            }
          }
        })().catch(() => {
          debug('APME', 'outcome sweep failed; retrying on the next tick');
        }).finally(() => { outcomeSweepInFlight = false; });
      }
      // 3. Classify unclassified runs (fire-and-forget from session bridge may
      //    have been killed by process exit — daemon retries here).
      const unclassified = apme!.store.listUnclassifiedRuns(5);
      for (const run of unclassified) {
        void classifyRunSmart(apme!.store, run.id).then(({ signals, category, source }) => {
          apme!.store.updateRun(run.id, {
            taskSignals: JSON.stringify(signals),
            taskCategory: category,
            taskCategorySource: source,
          });
        }).catch(() => {});
      }
      // 3b. Backfill turn outcome/composite for turns with captured response.
      //     Turn-level judge (turn_judge) only fires for non-code categories,
      //     so code-category turns never get outcome/composite otherwise.
      //     Heuristic: response captured = 'committed', composite from overall
      //     turn_judge score if present, otherwise null (not inflated).
      const needOutcome = apme!.store.listTurnsNeedingOutcome(20);
      for (const t of needOutcome) {
        const evs = apme!.store.listEvalsForTurn(t.id);
        const overall = evs.find(e => e.layer === 'turn_judge' && e.metric === 'overall');
        try {
          apme!.store.updateTurn(t.id, {
            outcome: 'committed',
            ...(overall ? { compositeScore: overall.score } : {}),
          });
        } catch { /* ignore */ }
      }
      // 4. Clean up orphaned runs — session bridges that crashed without graceful
      //    shutdown leave runs with no ended_at, no turns, no prompt. Tag as _empty
      //    so the dashboard filters them out.
      const orphans = apme!.store.listOrphanedRuns(1800); // 30 min stale threshold
      for (const id of orphans) {
        apme!.store.updateRun(id, { endedAt: Date.now(), taskCategory: '_empty' });
      }
      // 5. Reap ABANDONED runs — the ones step 4 cannot see. A daemon restart
      //    (or crash) drops the in-memory session→run map, so every run that
      //    was mid-session is left with ended_at NULL forever. Those carry real
      //    prompts and turns, so they fail step 4's empty-shell predicate, and
      //    because their TASK also never closes they are never evaluated: the
      //    store had accumulated 65 open tasks against 9 closed ones.
      //    Closing the run makes step 1 pick it up next tick; the task eval has
      //    to be enqueued here, since its normal trigger (`onTaskClosed`) fires
      //    from the collector's in-memory close path, which is exactly what
      //    went missing.
      //    Batched small: `enqueueTask` dispatches immediately with no
      //    concurrency cap, so a backlog is drained a few per tick rather than
      //    fired at the judge all at once.
      //    Since `rehydrateOpenRuns` (2026-09-03) a restart no longer feeds
      //    this path — the new daemon adopts the open runs — so what reaches
      //    it is a run nobody resumed: a session bridge that died, or a
      //    daemon that was down for longer than the stale window.
      // 5b. OpenClaw per-key runs have no close signal of their own.
      //     Every other agent's run ends on `session_end`; an OpenClaw run is
      //     opened lazily per session KEY and only ever closed when the Gateway
      //     disconnects. A key that did one turn and went quiet — a cron job, a
      //     model-eval run, the nightly `dreaming-narrative` pair OpenClaw
      //     itself prunes as orphans — therefore kept its run open for as long
      //     as the Gateway stayed up, and step 5 cannot reach it either: the
      //     run is still in the collector's in-memory map, so `isLiveRun`
      //     protects it. Measured 2026-09-07: two runs open 16 h, tasks long
      //     since closed as `idle_gap`, while every other OpenClaw run in the
      //     store had closed at ~1800 s.
      //
      //     The bound is the key's own idleness — what AGENTS.md already says
      //     each key owns. Dropping the key is not a loss:
      //     `openclawRunForSessionKey` re-opens lazily on that key's next
      //     event, which is the documented behaviour.
      for (const [sessionKey, sessionId] of [...openclawRunsBySessionKey]) {
        const runId = apme!.collector.getRunId(sessionId);
        if (!runId) { openclawRunsBySessionKey.delete(sessionKey); continue; }
        const run = apme!.store.getRun(runId);
        if (!run || run.endedAt != null) { openclawRunsBySessionKey.delete(sessionKey); continue; }
        const tasks = apme!.store.listTasksForRun(runId);
        // An open task means the turn machinery still owns this run.
        if (tasks.some((t) => t.endedAt == null)) continue;
        // No task at all is a fresh open, not an abandoned one — leave it to
        // step 4's empty-shell sweep.
        if (tasks.length === 0) continue;
        const lastActivity = Math.max(run.startedAt, ...tasks.map((t) => t.endedAt ?? t.startedAt));
        if (Date.now() - lastActivity < AGENT_IDLE_GAP_MS) continue;
        try { apme!.collector.closeRun(sessionId); }
        catch (err) { debug('APME', `closeRun for idle OpenClaw key ${sessionKey} failed: ${String(err)}`); }
        openclawRunsBySessionKey.delete(sessionKey);
        debug('APME', `closed idle OpenClaw run for key ${sessionKey}`);
      }
      const abandoned = apme!.store.listAbandonedRuns(APME_ABANDONED_RUN_STALE_SEC, 5);
      for (const run of abandoned) {
        if (apme!.collector.isLiveRun(run.id)) continue; // still owned by us
        const closedTasks = apme!.store.reapAbandonedRun(run.id, run.lastActivity);
        // A run adopted at startup whose session never spoke is reapable
        // (see `isLiveRun`), and its in-memory edges must go with the row.
        apme!.collector.releaseRun(run.id);
        for (const task of closedTasks) {
          // Judge only what there is something to judge — the one rule in
          // task-gradeability.ts, which the runner applies again and which
          // also stamps the reason on the row. Closing the row is the
          // data-hygiene win; the eval is a bonus when it can be earned.
          if (!taskGradeability(apme!.store.listTurnsForTask(task.id)).gradeable) continue;
          apme!.runner.enqueueTask({
            runId: run.id, taskId: task.id,
            ...(task.category ? { category: task.category } : {}),
            boundarySignal: task.boundarySignal,
          });
        }
        debug('APME', `reaped abandoned run ${run.id.slice(0, 8)} — ${closedTasks.length} task(s) closed`);
      }
    }, 30_000); // every 30s
    core.addInterval(apmeEvalTimer);
  }

  // Initial usage fetch (delayed 10s)
  core.addTimeout(setTimeout(() => {
    core.refreshClaudeUsageIfAllowed(() => fetchUsageRelayed(port));
  }, 10_000));

  // Backstop sweep for held PreToolUse approval responses whose per-entry timer
  // somehow didn't fire — resolves anything older than 60s to "ask" so a held
  // socket can't leak and Claude's own prompt isn't lost forever.
  const permissionSweepTimer = setInterval(() => { sweepStalePending(60_000); }, 30_000);
  permissionSweepTimer.unref?.();

  // ===== Shutdown =====
  core.onShutdown(async () => {
    ownerStopping = true;
    stopFoundationModelsHelper();
    abortWifiEsp32Ota();
    pocketAutonomy.flush();
    drainAllPending();
    // Both receipts share the core's five-second shutdown budget. Waiting
    // sequentially could close the successor socket before its durable ACK.
    await Promise.all([
      publishCheckpoint(true).catch(() => log('[agentdeck] Final checkpoint replica unconfirmed; durable local checkpoint retained.')),
      (async () => {
        if (!deviceSecurity) return;
        try { await deviceSecurityReplica.transfer(deviceSecurity, (socket, event) => core.wsServer.sendTo(socket, event), buildHubStateEvent()); }
        catch { log('[agentdeck] Device TLS successor unconfirmed; sealed custody remains inactive.'); }
        await deviceSecurity.stop();
      })(),
    ]);
    apme?.historyReader?.close();
    await dotHost?.stop();
    ciPollingStopped = true;
    clearInterval(coordinationTimer);
    drainDaemonSockets();
    clearInterval(permissionSweepTimer);
    clearInterval(daemonInfoHealTimer);
    codexBackgroundTerminals.dispose();
    removeDaemonInfo();
    focusRelay.stop();
    timelineRelay.stop();
    relayUplink?.stop();
    // Clears every per-session poll timer. A watchdog that survived teardown
    // would keep firing self-POSTs at a port this daemon no longer owns.
    observedStopWatchdogs.stop();
    observedDeliveryStopped = true;
    claudeInbox.close();
    voiceDeliveryGenerations.clear();
    voiceAssistant?.stop();
    // A recovery turn in flight is a `claude` child whose own timeout dies with
    // this process; ending it here is the difference between a bounded 25s
    // request and an orphan.
    stopClaudeUsageRecoveryChildren();
    bridgeLogStream.stop();
    // Flush synchronously — the process exits a few lines below and a pending
    // debounce timer would take the last turn's entries with it.
    core.bridgeTimeline.stopPersistence();
    // Same for any pending lastSeenAt write in the session-order pin store.
    sessionOrder.flush();
    // iDotMatrix BLE sync is stopped by IDotMatrixModule.stop() via stopModules below.
    await Promise.all([
      gatewayAdapter ? gatewayAdapter.shutdown().catch(() => {}) : Promise.resolve(),
      stopModules(startedModules)
    ]);
    gatewayAdapter = null;
    httpServer.close(() => exitProcessNow(0));
    // Force exit if httpServer.close() hangs on CLOSE_WAIT connections
    setTimeout(() => exitProcessNow(0), 5000).unref();
  });

  core.registerProcessHandlers('agentdeck');

  // Trigger initial state broadcast so display hardware modules (D200H, Pixoo, Serial) get populated
  broadcastFocusedState();
  core.broadcastUsage();

  // Name the build in the log, once. A daemon log that does not say which build
  // wrote it cannot answer "was this fixed before or after that restart?" —
  // and on a dev checkout the answer changes several times a day.
  log(`[agentdeck] Daemon running (build ${startupBuildId ?? 'unknown'}). Gateway probe ${
    gatewayProbeOn ? 'active' : 'off (AGENTDECK_DAEMON_NO_GATEWAY=1)'}.`);

  // Worker side of the daemon relay (#273): only on an explicit relay.json
  // opt-in, read once here — `agentdeck relay set` asks for a restart.
  const relayConfig = loadRelayConfig();
  if (relayConfig) {
    relayUplink = new RelayUplink({
      target: relayConfig,
      instanceId: relayInstanceId,
      hostLabel: hostname().split('.')[0] || 'worker',
      snapshot: () => core.buildSessionsSnapshot(),
      excludeIds: () => relayHub.relayedIds(),
      execute: (cmd) => handleDeviceCommand(cmd),
      probeHealth: (host, p) => probeHealthAt(host, p, 3_000),
      log,
    });
    relayUplink.start();
    log(`[agentdeck] Relay: publishing observed sessions to ${relayConfig.host}:${relayConfig.port} (relay.json)`);
  }
  // Rows of a worker that went silent age out on read; announce it so devices
  // drop them now rather than at the next unrelated broadcast.
  core.addInterval(setInterval(() => { relayHub.sweep(); }, 5_000));
  try { await deviceSecurity.start(); }
  catch { log('[agentdeck] Scoped device TLS unavailable; existing fleet transport remains active.'); }
  deviceSecurityReplica.requestRecovery(deviceSecurity, (socket, event) => core.wsServer.sendTo(socket, event), buildHubStateEvent());

}
