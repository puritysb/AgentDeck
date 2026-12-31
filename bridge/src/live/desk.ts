import { sessionTier } from '@agentdeck/shared';
import { personalVoiceCommand } from '../personal-voice-turn.js';

export interface Row {
  id: string;
  alive: boolean;
  agentType?: string;
  state?: string;
  requestId?: string;
}
type Intent = 'waiting' | 'working' | 'summary' | 'followup';
export interface Summary { total: number; waiting: number; working: number }

function waiting(row: Row) {
  return !!row.requestId || sessionTier(row.state) === 'attention';
}
function working(row: Row) {
  return !waiting(row) && sessionTier(row.state) === 'active';
}

export function summary(rows: Row[]): Summary {
  const active = rows.filter(r => r.alive);
  return { total: active.length, waiting: active.filter(waiting).length, working: active.filter(working).length };
}

// Closed, read-only vocabulary. Never forward an unrecognized phrase to an
// agent. Manual status queries don't need the invocation, acoustic ones do.
export function intentOf(text: string): Intent | undefined {
  if (/승인해|허용해|실행해|취소해|\b(approve|allow|execute|cancel|delete)\b/i.test(text)) return;
  if (/대기|기다리|기다려|기다려요|응답이 필요|\b(waiting|needs? (me|attention|input))\b/i.test(text)) return 'waiting';
  if (/작업\s*중|일하|처리\s*중|\b(working|running|busy)\b/i.test(text)) return 'working';
  if (/상태|현황|몇\s*개|뭐\s*하|\b(summary|status|overview|how many)\b/i.test(text)) return 'summary';
  if (/^(?:그거|그건|다시|그 세션|again|that one|which one|what about (?:it|that))[\s?.!]*$/i.test(text)) return 'followup';
}

export function directed(text: string) {
  const command = personalVoiceCommand(text);
  return command !== text.trim() && !!command && !!intentOf(command) &&
    !/(라고|라는|말했|동영상|said|video|heard|mentioned)/i.test(command);
}

export class Desk {
  private last?: { intent: Intent; until: number; ids: string[] };
  private generation = 0;
  private recent?: { key: string; at: number };
  constructor(private readonly now = Date.now) {}

  reserve() {
    const turn = ++this.generation;
    return () => this.generation === turn;
  }

  answer(text: string, rows: Row[], automatic = false) {
    const question = personalVoiceCommand(text);
    const korean = /[가-힣]/.test(text);
    let intent = intentOf(question);
    if (!intent || (automatic && !directed(text))) return;
    const now = this.now();
    const active = rows.filter(r => r.alive);
    let selection = active;
    if (intent === 'followup') {
      const previous = this.last;
      if (!previous || previous.until <= now) return;
      selection = active.filter(r => previous.ids.includes(r.id));
      if (!selection.length || selection.length !== previous.ids.length) return;
      intent = previous.intent;
    }
    const matches = intent === 'waiting' ? selection.filter(waiting)
      : intent === 'working' ? selection.filter(working) : selection;
    const ids = matches.map(r => r.id).sort();
    const key = JSON.stringify([intent, ids]);
    if (automatic && this.recent?.key === key && now - this.recent.at < 3000) return;
    this.recent = { key, at: now };
    this.last = { intent, ids, until: now + 30000 };
    const counts = summary(selection);
    if (intent === 'summary') {
      return korean
        ? `세션 ${counts.total}개 중 ${counts.working}개가 작업 중이고 ${counts.waiting}개가 응답을 기다립니다.`
        : `${counts.total} sessions, ${counts.working} working, ${counts.waiting} waiting for you.`;
    }
    const names = matches.slice(0, 4).map(r => (r.agentType || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32)).filter(Boolean);
    const detail = names.length ? ' ' + names.join(', ') + '.' : '';
    const count = matches.length;
    return (korean
      ? `${count}개 세션이 ${intent === 'waiting' ? '응답을 기다립니다' : '작업 중입니다'}.`
      : `${count} ${intent === 'waiting' ? 'waiting for you' : 'working'}.`) + detail;
  }
}
