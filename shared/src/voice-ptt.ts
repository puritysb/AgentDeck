/**
 * Hold-to-talk state and wire mapping for every deck's VOICE key.
 *
 * Shared because the two decks must not disagree about what a press means. The
 * D200H originally used a tap-toggle instead — a press started the capture and
 * a SECOND press was supposed to stop it — which put the stop behind a tile
 * that only flips once the daemon's `voice_state` has come back. A user with
 * Stream Deck muscle memory holds the key instead, so nothing ever stopped the
 * capture and it ran to its 30 s cap (measured on hardware 2026-08-08: keydown
 * 17:35:10.399, key release 17:35:13.298, no second press). Both decks now hold
 * to talk, and neither depends on the tile having flipped.
 *
 * Kept free of SDK types so Vitest can drive it directly: the decorated Stream
 * Deck action class and the Ulanzi main service both only forward events here.
 */

export const PTT_MIN_HOLD_MS = 250;

export type VoicePttAction = 'voice-ptt-begin' | 'voice-ptt-end' | 'voice-ptt-cancel';

export interface VoicePttDispatch {
  action: VoicePttAction;
  sessionId?: string;
}

interface ActiveHold {
  actionId: string;
  sessionId?: string;
  downAt: number;
}

export class VoicePttHold {
  private active: ActiveHold | null = null;

  begin(actionId: string, sessionId?: string, downAt = Date.now()): void {
    this.active = { actionId, sessionId, downAt };
  }

  release(actionId: string, now = Date.now()): VoicePttDispatch | null {
    if (!this.active || this.active.actionId !== actionId) return null;
    const hold = this.active;
    this.active = null;
    return {
      action: now - hold.downAt < PTT_MIN_HOLD_MS ? 'voice-ptt-cancel' : 'voice-ptt-end',
      sessionId: hold.sessionId,
    };
  }

  disappear(actionId: string): VoicePttDispatch | null {
    if (!this.active || this.active.actionId !== actionId) return null;
    const hold = this.active;
    this.active = null;
    return { action: 'voice-ptt-cancel', sessionId: hold.sessionId };
  }

  /**
   * Cancel whatever hold is open, whichever key owns it.
   *
   * `disappear` needs the key's id; the events that make a release
   * undeliverable — the host socket closing, the daemon link dropping — do not
   * carry one. Without this the capture would run to the daemon's 30s cap and
   * deliver the room as a prompt.
   */
  cancelActive(): VoicePttDispatch | null {
    if (!this.active) return null;
    const hold = this.active;
    this.active = null;
    return { action: 'voice-ptt-cancel', sessionId: hold.sessionId };
  }
}

export interface VoiceWireCommand {
  type: 'voice';
  action: 'start' | 'stop' | 'cancel';
  sessionId?: string;
}

export function voiceCommandForAction(action: string, sessionId?: string): VoiceWireCommand | null {
  switch (action) {
    case 'voice-ptt-begin': return { type: 'voice', action: 'start', sessionId };
    case 'voice-ptt-end': return { type: 'voice', action: 'stop', sessionId };
    case 'voice-ptt-cancel': return { type: 'voice', action: 'cancel', sessionId };
    default: return null;
  }
}
import { UI } from './design-tokens.js';
import type { SessionInfo, VoiceDeliveryStatus } from './protocol.js';

export function voiceDeliveryStatus(value: unknown): VoiceDeliveryStatus | undefined {
  return typeof value === 'string' && ['delivered','held','refused','denied','expired','dropped','submitted','unavailable'].includes(value) ? value as VoiceDeliveryStatus : undefined;
}
export function voiceDeliveryPresentation(value: unknown): { label: string; tone: 'info' | 'awaiting' | 'error' } | undefined {
  switch (voiceDeliveryStatus(value)) {
    case 'delivered': return {label:'received by Claude',tone:'info'};
    case 'held': return {label:'approve in Claude',tone:'awaiting'};
    case 'submitted': return {label:'receipt pending',tone:'info'};
    case 'refused': return {label:'Claude refused',tone:'error'};
    case 'denied': return {label:'approval declined',tone:'error'};
    case 'expired': return {label:'approval expired',tone:'error'};
    case 'dropped': return {label:'message dropped',tone:'error'};
    case 'unavailable': return {label:'inbox unavailable',tone:'error'};
    default: return undefined;
  }
}

function voiceMicIcon(stroke: string, filled: boolean): string {
  return [
    `<rect x="62" y="16" width="20" height="34" rx="10" fill="${filled ? stroke : 'none'}" ${filled ? 'opacity="0.9" ' : ''}stroke="${stroke}" stroke-width="4"/>`,
    `<path d="M52 42a20 20 0 0 0 40 0" fill="none" stroke="${stroke}" stroke-width="4" stroke-linecap="round"/>`,
    `<line x1="72" y1="62" x2="72" y2="72" stroke="${stroke}" stroke-width="4" stroke-linecap="round"/>`,
    `<line x1="60" y1="72" x2="84" y2="72" stroke="${stroke}" stroke-width="4" stroke-linecap="round"/>`,
  ].join('');
}

/** Build the VOICE hold-to-talk preset styled for the current capture state. */
export function buildVoicePreset(state: 'idle' | 'recording' | 'transcribing' | 'error', delivery?: VoiceDeliveryStatus, session?: SessionInfo) {
  const observedClaude = session?.controlMode === 'observed' && session.agentType === 'claude-code';
  const route = observedClaude ? session.voiceInputRoute : undefined;
  const label = route === 'peer-first' ? 'PEER VOICE' : 'VOICE';
  const idleHint = route === 'peer-first' ? 'inbox first'
    : route === 'terminal' ? 'to terminal'
    : route === 'turn-end' ? 'at turn end'
    : observedClaude ? 'may use inbox' : 'hold to talk';
  const receipt = state === 'idle' ? voiceDeliveryPresentation(delivery) : undefined;
  if (receipt) {
    const color = receipt.tone === 'awaiting' ? UI.attn : receipt.tone === 'error' ? UI.error : UI.cyan;
    return {label,iconSvg:voiceMicIcon(color,false),color:UI.popupBgDark,textColor:color,subtitle:receipt.label,localAction:'voice_ptt'};
  }
  switch (state) {
    case 'recording':
      return {
        label, iconSvg: voiceMicIcon(UI.error, true),
        color: UI.popupBgDark, textColor: UI.error, subtitle: '● listening',
        localAction: 'voice_ptt',
      };
    case 'transcribing':
      return {
        label, iconSvg: voiceMicIcon(UI.cyan, false),
        color: UI.popupBgDark, textColor: UI.cyan, subtitle: 'transcribing…',
        localAction: 'voice_ptt',
      };
    case 'error':
      return {
        label, iconSvg: voiceMicIcon(UI.error, false),
        color: UI.popupBgDark, textColor: UI.error, subtitle: 'no speech',
        localAction: 'voice_ptt',
      };
    default:
      return {
        label, iconSvg: voiceMicIcon(UI.cyan, false),
        color: UI.popupBgDark, textColor: UI.cyan, subtitle: idleHint,
        localAction: 'voice_ptt',
      };
  }
}
