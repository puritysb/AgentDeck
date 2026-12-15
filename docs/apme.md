---
id: arch.apme
title: APME Evaluation Module
description: Agent Performance Monitoring and Evaluation — sample schema, collector, judges, scorecard, recommender, daemon API.
category: Engineering
locale: en
canonical: true
status: stable
owner: APME maintainers
reviewed: 2026-11-03
revision: 2026-11-03
source_of_truth: docs/apme.md
validators: [pnpm test]
---
# APME — Agent Performance Monitoring & Evaluation

에이전트 세션(Claude Code, OpenClaw, OpenCode, Codex CLI)의 작업 결과를 **데이터셋화**하고, 결정론적 검증 + LLM judge로 **자동 평가**하며, 사용자 피드백(vibe check)을 함께 축적하는 모듈. 그 피드백으로 루브릭을 자동 튜닝하는 층은 설계만 있고 아직 구현되지 않았다 — 아래 **Rubric auto-tuning** 절 참고.

평가는 **카테고리별로 방법이 다르다** — 코딩 태스크는 run-level + git diff + 결정론 레이어, 비코딩 태스크는 turn-level + judge only. 모든 데이터는 `~/.agentdeck/apme.sqlite`에 저장되고, daemon HTTP API + WS 프로토콜로 Apple/Android/Stream Deck/ESP32 UI에 실시간 노출된다.

**비용 정책**: 기본 judge 체인은 **로컬 MLX 서버 → 온디바이스 Apple Intelligence Foundation Models** 다. 둘 다 무료·로컬이고, 순서는 **실측한 판정 품질 순서**다 — 아래 [기본 judge 백엔드](#기본-judge-백엔드는-왜-mlx-foundation-models-순서인가) 참고. 유료 백엔드(`api`, OpenRouter 계열 `openai`)는 사용자가 명시할 때만 선택된다. 모든 run 을 평가해도 비용이 0 이 되도록 설계.

**사용자 지정 모델 제공자**: 설정에서 OpenAI-compatible 백엔드를 고르고 제공자의 API 주소와 모델 ID를 지정한 다음, 해당 제공자의 키를 입력하고 **Save Key**를 누른다. 제공자를 바꾸면 모델과 키를 다시 지정한다. 예전 버전에서 사용하던 키가 주소와 연결되어 있지 않으면 한 번 다시 입력해야 할 수 있다. 같은 Mac의 Ollama·LM Studio에는 일반적으로 키가 필요 없다. 클라우드 평가는 세션의 일부와 도구 출력을 해당 제공자에게 보낼 수 있다. 사용 전에 제공자의 비용, 보존 및 학습 정책을 확인한다. CLI 설정을 직접 관리하는 경우에는 주소·모델·키를 함께 변경한다.

APME 는 데몬 안에서만 도는 모듈이 아니라 **볼 수 있는 표면**이다. Activity 탭은 에이전트별
누적 작업 시간과 태스크 수를, Work 판은 태스크 하나하나의 판정·점수·턴 수를 보여준다.

<p align="center">
  <img src="media/apme-activity.png" width="880" alt="APME Activity tab — per-agent totals for claude-code, codex-cli, openclaw and kiro-cli, with a table of tasks by agent, project, time and duration">
</p>

<p align="center">
  <img src="media/apme-work.png" width="880" alt="APME Work board — tasks with verdict, score, agent, project and turn count, filtered by attention, judged, reported, in-progress and orphaned">
</p>

## Recent Work in the macOS island

The expanded island shows closed tasks below the live roster. The 24-hour
window follows task end time, including idle closures. A closure alone says
nothing about success. Expand a row in place for the recorded reply excerpt
and input/output breakdown. The review filter uses the existing task verdict
thresholds. Answering a prompt and keyboard session control take priority.

Both daemon owners serve the same generated activity query. The authenticated
`/apme/activity?recent=1` read adds up to 480 characters from the final turn
of a closed local task. Handover caches omit that excerpt. They can supply a
previous owner's summary and score, so the island can show a result without
accessing another owner's database. The merged projection is capped at 500
rows. The Node history worker serves this query outside the hook event loop.

Observed Claude and Codex Stops read a bounded 2 MiB transcript tail when
accessible. Claude input includes cache creation and reads. Codex input already
includes cached tokens. Repeated message IDs or cumulative usage snapshots
count once per turn. A missing boundary, unreadable file or absent usage can
leave a turn unmeasured. The island marks partial totals with `≥` and missing
totals with a dash. Historical records are not repriced or backfilled on read.

For tasks with up to 128 completed turns, the handover snapshot carries
working intervals and token counts. Both owners combine disjoint intervals
and count repeated turns once. Ambiguous overlaps and older snapshots keep
a single aggregate. When the peer omits the reply, expanding a Codex task
can recover a locally accessible final answer within the last turn's interval.

## Task review and evaluation evidence

The built-in task rubric asks the judge to compare the latest relevant
check with the requested deliverables. Both daemons highlight recognized
test summaries in the retained tool output and identify the turn they came
from. A successful shell command can still contain a failing test run.
The score remains an AI estimate. A failing test may fulfill a request to
reproduce a bug, and passing tests may cover only part of a request.

On opening a writable store, the daemon appends the revised rubric only
for a matching original prompt and weights with no parent revision.
Custom rubrics and earlier evaluations remain unchanged. Each judge sees
the evidence available to its own daemon. A later evaluation with more
turns can revise the estimate after a handover.

The Work board opens a task's review directly. It separates the AI estimate,
judge model/rubric/time, recorded reasoning and done/missed items from the
user's own assessment. `POST /apme/task-feedback` accepts `taskId`, a verdict
(`completed`, `partial`, `incorrect`, or `clear`), and an optional note up to
4096 UTF-8 bytes. The append-only `task_feedback` history survives reopening;
clearing records a new entry. It never rewrites AI scores or silently trains a
judge. Feedback errors remain visible and preserve the unsaved note.

`task_judge_attempts` records the latest attempt separately: `running`,
`failed`, `blocked`, or `succeeded`, with a safe reason code and time. A started
attempt is labelled as requested, not a claim of current liveness after a
restart. Old tasks without an attempt record remain pending/unknown. Missing
replies, intentional exclusions, disabled evaluation and actual recorded
failures are explained separately in task detail, with an explicit refresh.

Task-judge inputs preserve the first request and latest result within ten turns,
then favour recorded validation/error tool events within thirty events. Long
turn text keeps both ends within the character budget; tool output includes its
last 600 characters. Prepared selection indices are stored with each new task
judgement. These are bounded inputs, not a claim that all evidence or independent
verification was available. Historical judgements retain their original source.
Node and Swift replay the same evidence-selection vectors and use generated
storage/selection rules from `shared/src/apme-review.ts`.

macOS's recent activity rows open the corresponding task by native session id
and task index plus start time in the embedded report. Reused task indices from
another run never resolve to a different task. A task absent from the active daemon's
private history is labelled unavailable, rather than opening a different task.
The full-report entry resets this scope. Copied report URLs continue to strip
all query, fragment and userinfo values.

### 기본 judge 백엔드는 왜 MLX → Foundation Models 순서인가

2026-08-22 실측(`OpenClaw/model-eval`, `judging` 분류 6 시나리오 × 3 반복, 결과는 <https://eval.foundby.kr>):

| 백엔드 | judge-fidelity 루브릭 | 무너지는 지점 |
|---|---|---|
| Apple FM (온디바이스, 이전 기본값) | **0.580** | 실패한 런에 후한 점수, 무결함 diff 에 결함 발명, diff·번역 입력 15회 `unsupportedLanguageOrLocale` 거부 |
| MLX MoE (Qwen3.6-35B-A3B) | 0.86 | 장문 입력에서 JSON 을 닫지 못하고 잘림(= 판정 행 유실) |
| MLX dense (Qwen3.8-27B) | 1.00 | — |

두 번째 축은 컨텍스트다. FM 창은 **하드 4,096 토큰**이고(초과 시 `exceededContextWindowSize` 로 즉시 거부하며 센 토큰 수를 알려준다), 이 기계의 실제 `task_rollup` 판정 프롬프트 1,294건을 재구성해 애플 토크나이저로 재보니 **4.2% 가 그 창을 넘는다**(p90 2,968 · p99 7,371 · 최대 12,336 토큰). 넘는 순간 판정은 실패하고, 넘지 않으면 방향이 틀린 점수가 그대로 DB 에 적힌다 — 후자가 더 나쁘다.

그래서 기본값을 뒤집되 **FM 을 바닥으로 남긴다**: MLX 서버가 없는 기계(App Store 단독 설치 포함)는 예전과 똑같이 온디바이스로 평가된다. 기능이 사라지지 않는다.

**폴백은 기본값에만 붙는다.** 사용자가 `judge.backend` 를 직접 적었는데 그 서버가 꺼져 있으면 조용히 약한 판정자로 내려가지 않고 **평가를 건너뛴다**(눈에 보이는 실패). `judge.fallbackToFoundationModels` 를 명시하면 되살릴 수 있다.

REVIEW 는 판정 전에 **실제로 답할 백엔드를 먼저 확정한다**(`resolveJudgeBackend` / Swift `ReviewRunner.resolveBackend`). 두 다리의 창이 4배 차이라 diff·궤적 예산을 설정값이 아니라 실행될 다리 기준으로 잡아야 한다. 같은 실측에서 basic 티어(=FM 전용 티어)의 기존 상한 조합이 창을 26% 초과하는 프롬프트를 만들 수 있다는 것도 드러나 상한을 실측값 기준으로 줄였다(diff 12KB → 5KB, 활동 4,000자 → 1,200자, Swift 궤적 6,000자 → 3,000자).

> **관련 문서**
> - [why-apme.md](./why-apme.md) — 왜 APME를 만들었는가 (설계 의도, 카테고리별 평가 전략)
> - [apme-pipeline.md](./apme-pipeline.md) — 8 레이어 파이프라인 심층 해설 (file:line 앵커 포함)

## Architecture

```
┌──────────────────────────────────────────────────────────────────────┐
│                        Agent Sessions                                │
│  claude-code (hooks)  │ openclaw/opencode (GW)  │ codex-cli (hooks)  │
└───────┬───────────────┴────────┬─────────────────┴──────┬────────────┘
        │ hook POST              │ timeline events        │ hook POST +
        │ + transcript JSONL     │                        │ notify + rollout
        ▼                        ▼                        ▼
┌──────────────────────────────────────────────────────────────────────┐
│  wireAgentApme() / claudeHookToSpans  (bridge/src/index.ts)          │
│  3경로 수렴 → ApmeCollector 공통 API                                   │
└──────────────────────────────┬───────────────────────────────────────┘
                               ▼
┌──────────────────────────────────────────────────────────────────────┐
│  Collector  (bridge/src/apme/collector.ts)                           │
│  openRun → ingestHook → setTurnResponse → closeTurn → closeRun       │
└──────────────────────────────┬───────────────────────────────────────┘
                               ▼
┌──────────────────────────────────────────────────────────────────────┐
│  SQLite Store  (~/.agentdeck/apme.sqlite)                            │
│  runs │ turns │ steps │ artifacts │ evals │ rubrics │ vibe_feedback  │
│  + v_run_metrics, v_model_scorecard, v_category_scorecard            │
└──────┬────────────────┬──────────────────┬──────────────┬────────────┘
       │                │                  │              │
       ▼                ▼                  ▼              ▼
  ┌─────────┐    ┌──────────────┐   ┌────────────┐  ┌────────────┐
  │Classifier│   │   Runner     │   │Tuner(미구현)│  │Recommender │
  │rules+MLX │   │ det+judge    │   │ OPRO loop  │  │ scorecard  │
  │10 cats   │   │ category-    │   │ 설계만 존재 │  │ cost/qual  │
  │          │   │ aware        │   │            │  │            │
  └─────────┘    └──────┬───────┘   └────────────┘  └────────────┘
                        │
                        ▼
  ┌────────────────────────────────────────────────────────────────┐
  │  Daemon 30s Loop + HTTP /apme/* + WS apme_eval broadcast        │
  │  → BridgeTimeline `eval_result` entries                         │
  │  → Apple / Android / Stream Deck / ESP32 / TUI dashboard        │
  └────────────────────────────────────────────────────────────────┘
```

## Execution model

APME는 **수집**과 **평가**를 분리한다:

- **Deprecated session bridge** (`agentdeck claude/codex/opencode/monitor`): 호환성 유예 기간 동안 세션 시작~종료의 runs, turns, steps, usage, git diff artifact 를 SQLite에 기록. 세션 종료 시 eval 은 실행하지 않음 (프로세스가 2초 내 exit). 제거 계획은 #273.
- **Daemon** (`agentdeck daemon start`): 30초마다 복구 루프를 돈다 — 미평가 run을 eval 큐에 넣고, 10초 이상 닫힌 run의 outcome을 계산하고, `task_category IS NULL` run을 재분류하고, orphan run을 태깅. 장수 프로세스이므로 deterministic (lint/build/test) + LLM judge 를 여유롭게 실행.
- **Turn-level 즉시 평가** (runner 내부): 비코딩 카테고리는 턴 완료 직후 daemon 없이도 judge 호출 — conversation/planning/research/review 세션은 실시간 피드백 루프.
- **Task-level 즉시 평가** (runner 내부): `TodoWrite all-completed` 나 `/clear` 등 task 경계 신호가 감지되면, 해당 태스크에 속한 여러 턴을 모아 `task_rollup` 루브릭으로 즉시 평가.

daemon 없이 session bridge 단독 사용 시 데이터만 축적되고 coding eval 은 daemon 기동 후 자동 처리된다. Turn/Task-level eval은 세션 중에도 작동한다.

## File map

| File | Role |
|---|---|
| `bridge/src/apme/types.ts` | DB row TS types (Run, Turn, Step, Eval, Rubric, Vibe, Scorecard, TaskSignals) |
| `bridge/src/apme/store.ts` | SQLite DAO — DDL, CRUD, 집계 뷰 3종, 기본 + 카테고리별 루브릭 seed |
| `bridge/src/apme/settings.ts` | `~/.agentdeck/settings.json` 병합 로더 + `shouldJudge()` gate |
| `bridge/src/apme/collector.ts` | 수집 경계 — session/turn lifecycle, hook → steps, transcript/rollout response → turns |
| `bridge/src/apme/classifier.ts` | Task signals 계산 + rule-based + MLX fallback 분류 |
| `bridge/src/apme/runner.ts` | Run-level (coding) + turn-level (non-coding) 평가 파이프라인 |
| `bridge/src/apme/reference-judge.ts` | Reference judge (CLI 전용) — `codex exec` 호출, 루브릭 템플릿 → strict schema, 송출 전 마스킹, agreement 계산 |
| `bridge/src/foundation-models-helper.ts` | CLI-only Foundation Models Swift helper resolver / JSONL process manager |
| `bridge/fm-helper/AgentDeckFMHelper.swift` | macOS 26+ Swift helper source bundled with the CLI package |
| `bridge/src/apme/outcome.ts` | Outcome 판정 (committed/iterated/abandoned 등) + composite score |
| `bridge/src/apme/recommend.ts` | 모델 추천 — scorecard 기반 |
| `bridge/src/apme/hw-sampler.ts` | macOS HW 스냅샷 — `vm_stat`, `sysctl`, `uptime` |
| `bridge/src/apme/http.ts` | Daemon HTTP routes (`/apme/*`) |
| `bridge/src/apme/index.ts` | 모듈 초기화 + re-export (`initApme()`) |
| `shared/src/protocol.ts` | WS 프로토콜 — `ApmeEvalEvent`, `ApmeScorecardEvent`, `ApmeRecommendationEvent` |

## Data schema

### runs — 한 세션 = 한 run

```
id, session_id, agent_type, model_id, project_name, project_path,
task_prompt, started_at, ended_at,
input_tokens, output_tokens, cost_usd, exit_code,
git_before, git_after, parent_run_id, hw_profile,
task_signals, task_category, task_category_source,
outcome, outcome_confidence,
efficiency_json, composite_score
```

- `task_prompt`는 첫 `UserPromptSubmit` 훅/이벤트에서 lazily capture
- `git_before`/`git_after`는 `git rev-parse HEAD`
- `task_signals` — classifier가 계산한 툴 히스토그램/지표의 JSON
- `task_category` — 10개 카테고리 중 하나, `task_category_source` 는 `'rule' | 'llm' | 'auto'`
- `outcome` — `committed | iterated | exploratory | abandoned | interrupted | ab_winner | ab_loser | pending`
- `composite_score` — 4차원 가중합 (outcome + judge + efficiency + vibe)
- `parent_run_id` — `/clear` 로 갈라진 직전 run. `/clear` 는 컨텍스트를 리셋할 뿐 사용자의 작업을 끝내지 않으므로, 이 엣지가 없으면 한 대화가 서로 끊긴 N개의 run 으로 흩어진다 (실제로 한 세션에 127 run 관측). 진짜 세션 시작이면 NULL

### 그래프 투영 — 행 저장소를 property graph 로 보기

`runs → tasks → turns → sample_events` 는 실제 FK 를 가진 containment tree 라 그대로 그래프가 된다. 하지만 **작업 단위끼리 이어주는 간선**(공통 조상이 없는 두 task 의 연결)은 컬럼에 문자열로 눌려 있었다. 그래서:

- **스키마로 고친 것** — `sample_events.turn_id`(기존엔 run 안에서만 유일한 `turn_index` 뿐이라 event→turn 엣지가 아예 없었음), `runs.parent_run_id`(위 참고). 둘 다 마이그레이션에서 backfill.
- **투영으로 유도하는 것** — session / project / model / agent / tool / subagent / file 은 행이 아니라 컬럼·payload 이므로 그래프 빌더가 노드로 materialize 한다. subagent 는 census 가 부모 task 의 sample 에 쓴 lifecycle event 에서 나오며 `delegated` 엣지로 연결된다. 특히 **file 노드**는 tool payload 의 `file_path` 에서 뽑아 run 의 `project_path` 기준 상대경로로 키잉하므로, 같은 파일을 worktree 와 본 체크아웃에서 만졌어도 한 노드로 합쳐진다. 커버리지는 부분적이다(경로를 받지 않는 Bash/WebFetch 등) — `stats.fileCoverage` 가 그 비율을 그대로 보고한다.

모델 정의는 `shared/src/apme-graph.ts`(SSOT), 빌더는 Node `bridge/src/apme/graph.ts`와 Swift `ApmeGraphProjection.swift`, 노출은 양 데몬의 `GET /apme/graph`, 뷰어는 대시보드 **Graph** 탭(외부 라이브러리 없이 canvas force layout — 대시보드는 self-contained HTML 이라 CDN 을 못 쓴다).

투영은 파생물이며 저장하지 않는다 — 마이그레이션 없이 형태를 바꿀 수 있다.

### turns — 멀티턴 세션의 개별 턴

```
id, run_id, turn_index, prompt, response,
started_at, ended_at, tool_calls,
files_modified, files_created,
git_before, git_after,
task_category, outcome, composite_score, efficiency_json,
end_source
```

턴은 `UserPromptSubmit`/`chat_start`/`user_prompt` 이벤트마다 생성되고, 응답 캡처 시 `response` 채워짐. **닫히는 시점은 Stop** (`collector.noteTurnStop()`) — 다음 프롬프트가 아니다. 이전에는 `ended_at` 이 다음 프롬프트 시각이었으므로 턴 길이에 사용자가 다음 지시를 타이핑한 시간이 통째로 섞였고(실측: 5h 턴 = 대부분 유휴), duration 파생 효율 지표가 전부 오염돼 있었다.

#### 판정 대상 선별 — 에이전트의 작업이 없으면 판정도 없다 (2026-09-03)

task rollup judge 는 텍스트가 있으면 무엇이든 채점했고, 그 "텍스트"에 사용자 프롬프트가
포함됐다. 실측(한 주): 채점된 182건 중 **69건은 에이전트 응답이 하나도 없었고**(평균
0.59 로 scorecard 에 진짜 작업 옆에 섰다), 사용량 한도 abort 한 건은 abort 안내문을
읽고 "세션 한도로 실패" 0%, `hello` 는 "planning 실패" 0% — 셋 다 Work 판 attention
정렬 맨 위에 떴다. 규칙은 `bridge/src/apme/task-gradeability.ts` **한 곳**(runner 와
reaper 의 enqueue 게이트가 같이 읽는다): `no_reply`(에이전트 응답 없음) ·
`aborted_only`(모든 턴이 클라이언트 종료 — 한도/인증/API, "응답"은 안내문) ·
`trivial`(툴 없는 단일 교환, 프롬프트 ≤12자·응답 ≤200자 — 인사말) ·
`notification_only`(모든 턴이 `<task-notification>` 으로 열림 — 아래). 거부된 task 는
`notes_json={"notGradeable":…}` 로 이유가 찍히고 Work 판이 `not graded · no reply
captured` 처럼 그대로 말한다 — 조용히 건너뛰면 "unjudged" 가 백로그로 읽힌다.

**응답 소스는 에이전트별로 정한다** (`bridge/src/hook-response-source.ts`, 순수함수).
인라인 텍스트(`last_assistant_message` …)가 있으면 그것, 없으면 Claude transcript 는
Claude 리더, Codex rollout 은 Codex 리더. 이전 규칙은 "`transcript_path` 가 있으면 Claude
리더" 였는데 Codex 훅도 `transcript_path` 를 싣는다 — 자기 rollout 경로다 — 그래서 한 주의
codex stop 턴 128건 중 **3건**만 응답을 가졌고 나머지 task 는 침묵을 채점받았다. 같은
페이로드에 `model` 도 실려 있어 codex run/turn 의 model_id 는 전부 NULL 이었다; 이제
Codex 는 훅의 `model`, Claude 는 transcript(단 `<synthetic>` — 클라이언트 abort 안내문의
모델명 — 은 제외)에서 읽고, `collector.updateModel` 이 run 뿐 아니라 **turn** 에 찍는다
(`turns.model_id` 가 scorecard 의 원천인데 훅 관측 턴 648건이 전부 NULL 이었다). 과거
codex 턴 732건은 rollout 전체 스캔으로 응답을 1회 복원했다(`efficiency_json.
response_source=rollout_backfill_2026-09-03`).

**OpenCode 는 observer plugin v5 부터 Stop 에 모델을 싣는다.** 그 전 플러그인의
`opencode_stop` 에는 모델이 없어서 30일간 끝난 관측 OpenCode 턴 39개의 model_id 가 전부
NULL 이었다(`agentdeck apme coverage`, 2026-10-18). OpenCode 는 assistant `message.updated`
마다 `modelID`/`providerID` 를 싣는다 — 자체 이벤트 로그에서 10,474건 전부, 완료 전
첫 갱신 포함(1.18.35). 플러그인은 턴의 마지막 assistant 메시지 값을 세션별로 들고 있다가
Stop 에 `model`/`model_provider` 로 보내고 턴과 함께 버린다(child 세션 값은 부모 턴에
섞지 않는다). `providerID` 는 endpoint 이므로 모델 id 보다 우선한다:
`mlx-community/Qwen…` 은 모델 id 만으로는 `alibaba` 지만 MLX 가 서빙했으니 `local` 이다.
허용 목록 밖의 이름(`zai-coding-plan`, OpenCode Zen 의 `opencode`)은 모델 id 로 내려가고,
둘 다 모르면 `unknown` 그대로다. Swift 데몬은 훅 Stop 의 `model` 을 아예 턴에 찍지 않았다
— run 을 열 때 `model_name` 만 읽으니 Codex 턴도 모델이 없었다 — 그래서
`DaemonServer.stampApmeStopIdentity` 가 Node 의 Stop 경로와 같은 일을 한다. 기존
플러그인 파일은 `agentdeck daemon install`(또는 setup, `agentdeck opencode`)이 다시 쓸 때
v5 가 된다.

**Stop 시 빈 transcript 읽기는 답이 아니다.** Claude Code 는 마지막 assistant 레코드를 쓰는
도중에 Stop 훅을 돌린다 — 실측: Stop 21:20:22Z, 1,638자 응답 레코드 21:20:22.395Z. 한 주
Claude stop 턴 344건 중 113건이 그렇게 응답 없이 보관됐다. `deferred-reply-read.ts` 가
1.5s·6s 두 번 다시 읽어 `setLastClosedTurnResponse`(기존 응답은 덮지 않음)로 넘긴다.
과거 30일의 Claude 턴 396건은 transcript 전체 스캔(턴 창 안의 마지막 assistant text)으로
1회 복원했다(`response_source=transcript_backfill_2026-09-03`).

**근거 없이 내려진 판정은 시작 시 철회된다** (`retractUngradeableVerdicts`, 30일 창,
멱등): 규칙이 지금 거부할 task 의 judge/scorer 행을 지우고 요약·점수·outcome 을 비운 뒤
`notGradeable` 을 찍는다(수동 `abandoned` 는 사용자의 진술이라 보존). 반대로 규칙이
느슨해져 다시 판정 가능해진 task 는 stamp 를 지워 백로그로 돌려보낸다 — 첫 규칙은
"응답 없음=거부" 였고 헤드리스/워크플로 에이전트(마지막이 Write 나 Bash, 맺음말 없음)
67건의 타당한 판정을 철회했다가, 툴 궤적(호출 ≥3 또는 파일 기록)을 작업 증거로 인정한 뒤
64건이 재입장했다.

**백그라운드 알림만으로 열린 task 는 판정하지 않는다** (`notification_only`, 2026-10-18).
백그라운드 작업이 끝나면 Claude Code 는 `<task-notification>` 봉투를 사용자 프롬프트로
큐에 넣고, 세션이 유휴면 새 턴으로 전달한다. 30일 실측(Node 스토어): 닫힌 Claude task
414건 중 **70건이 이 알림 턴만으로** 이뤄졌고, 그중 64건이 채점돼 평균 0.77 — 나머지
task 의 0.91 보다 낮았다. 요청이 없으니 judge 가 무엇을 기준으로 채점할지 추측한 것이다.
원인은 task 분할이다: 큐 메시지(알림·`<agent-message>`·`<cross-session-message>`)로만 된
task 93건 중 81건이 바로 앞 task 가 `idle_gap` 으로 닫힌 직후였다 — 15분 유휴 간격이
백그라운드 작업이 아직 도는 동안 원래 task 를 닫고, 완료 알림이 의도 없는 새 task 를 연다.
봉투 판정은 `shared/src/harness-queued-message.ts` 와 같다(선행 공백 뒤 프롬프트 맨 앞,
대소문자 무관, 태그 뒤 `>` 또는 공백). 사람이 친 프롬프트가 하나라도 있으면 판정
대상이고, 다른 세션의 `<cross-session-message>` 는 요청이라 판정한다. `<agent-message>` 도
질문이나 요청을 실을 수 있어 거부하지 않는다. 기존 판정은 Node 데몬이 시작할 때 위 철회가
걷어낸다(30일 창 안, 2026-10-18 이 기계 기준 64건). Swift 데몬에는 철회 경로가 없어, 앞으로 닫히는 task 에만
적용된다.

기각한 대안 둘. (1) 세션의 백그라운드 작업이 살아 있는 동안 idle gap 을 보류: 원인을
고치지만, 기다리는 사이 사용자가 친 새 요청이 이전 task 에 합쳐지고, 개발 서버처럼 끝나지
않는 백그라운드 작업이면 task 가 무기한 열린다. 두 collector 의 상태 기계도 같이 바꿔야
한다. (2) 알림이 오면 닫힌 task 를 다시 연다: 이미 내려진 판정을 다시 내려야 하고, 한 번
닫힌 task 가 닫힌 상태로 남지 않는다. 이 규칙의 한계도 적어 둔다 — 알림 뒤에 에이전트가 한
작업은 원래 task 로 돌아가지 않으므로, 이제 어느 task 의 점수에도 들어가지 않는다.

**judge 백로그는 데몬 틱이 배출한다.** task 의 judge 호출은 collector 의 close 경로에서
한 번 발화하므로 재시작 중·judge 오프라인·probe 미완이면 영영 잃었다 — closed 미채점
1,060건. `listTasksNeedingSummary` 는 호출자가 없었다. 이제 틱 1b 가 judge probe 가
`ready` 일 때만 3건씩, 30일 창 안에서, 거부된 task 를 제외하고 enqueue 하며, runner 는
프로세스당 task 별 실패 2회 후 다시 올리지 않는다.

#### end_source — Stop hook 유실률 상시 계측

Claude 턴을 닫는 권한은 Stop hook **하나뿐**이고 그 전달은 fire-and-forget 이라 보장되지 않는다. 문제는 유실이 구조적으로 안 보인다는 점이다 — Stop 이 유실된 턴은 "다음 프롬프트에 닫힌 턴"과 행 모양이 똑같다. `end_source` 는 **어느 신호가 그 턴을 닫았는지**를 기록해 유실을 일화가 아닌 비율로 만든다:

| 값 | 의미 |
|----|------|
| `stop` | 진짜 Stop hook 도착 — 정상 |
| `synthetic_stop` | Stop 유실 → `claude-turn-watchdog.ts` 가 transcript tail 근거로 복구. **이 개수가 곧 유실 측정치** |
| `next_prompt` | Stop 도 없고 복구도 없었음 — 다음 프롬프트가 밀어내며 닫음. **미복구 유실** |
| `interrupted` | 사용자가 ESC 로 취소 — Claude Code 는 취소 시 hook 을 **하나도 emit 하지 않으므로** 애초에 올 Stop 이 없었다. 유실이 아니다 |
| `aborted` | **클라이언트가** 턴을 끝냄 — 사용량 한도(`You've hit your session limit`), 인증 만료(`Please run /login`), 크레딧 소진, API 429/529. assistant 레코드 하나에 `stop_reason: "stop_sequence"` 로 기록되고 Stop hook 은 발화하지 않는다. 취소와 같은 이유로 유실이 아니다 |
| `superseded` | 이 프롬프트의 턴이 **돌기도 전에** 다음 프롬프트가 도착 — 큐잉된 메시지와 `<task-notification>` 주입은 ~130ms 간격 쌍으로 들어오고, 모델 턴 하나가 둘을 처리하며 Stop 도 하나만 빚진다(마지막 것에 대해). 밀려난 행은 "프롬프트당 턴 1개" 계수 방식의 산물이지 유실이 아니다 |
| `injected` | 턴이 **실행 중일 때** Claude Code 가 큐잉한 메시지(백그라운드 작업의 `<task-notification>`, 서브에이전트의 `<agent-message>`, 다른 세션의 `<cross-session-message>`)가 배달됨 — 실행 중 턴의 도구 경계에서 `UserPromptSubmit` 이 발화하므로 턴이 끝나기도 전에 밀려난다. 그 시점엔 빚진 Stop 이 없었고, 뒤따르는 Stop 하나가 그 메시지가 연 턴을 닫는다. 유실이 아니다 |
| `session_end` / `clear` | 턴이 열린 채로 세션이 끝나거나 `/clear` 로 잘림 |
| `run_close` | 열린 턴 밑에서 abandoned-run reaper 가 run 을 닫음. 실측(2026-09-03, 5.5일): 52건 중 45건이 턴 시작과 다음 턴 사이에 **데몬 재시작**을 끼고 있었다 — 에이전트가 Stop 을 잃은 게 아니라 받을 프로세스가 없었다. `stop-health` 의 `Reaped` 열로 따로 세고, 비율에는 넣지 않는다(세션 종료로 접어 세던 시절 codex 유실 29% 가 11% 로 읽혔다) |
| `NULL` | 아직 열려 있음(`ended_at IS NULL`), 또는 컬럼 도입 이전 행 |

컬럼 도입 이전 행은 **backfill 하지 않는다**. 당시엔 전부 다음 프롬프트에 닫혔으므로 Stop 도착 여부를 구분할 근거가 없고, 추측 backfill 은 이 컬럼이 재려는 바로 그 비율을 오염시킨다. `stop-health` 는 그 행들을 `?` 로 따로 센다.

**ESC 취소를 유실로 세지 않는 이유와 그 근거 위치.** 취소는 `PostToolUse`/`Stop`/`UserPromptSubmit` 중 무엇도 emit 하지 않으므로(2026-07-18 실측) 전달될 Stop 자체가 없다 — 이걸 `next_prompt` 로 두면 사용자의 ESC 키가 인프라 유실로 집계된다. 증거는 transcript 의 interrupt 마커 하나뿐이고, 판별 규칙은 `bridge/src/claude-interrupt-marker.ts` 한 곳에 있다(관측자·워치독·collector 3소비자 공용). 마커는 **text 블록만** 본다 — `tool_result` 가 같은 문장을 인용하는 일이 흔해서(자기 transcript 를 grep 하는 세션이면 반드시 생긴다) 원문 매칭은 유령 취소를 만든다.

취소는 두 지점에서 잡힌다. 마커가 tail 로 남아 있으면 워치독이(= ESC 후 그대로 둔 경우, 5분 stuck timeout 까지 PROCESSING 으로 남던 것도 같이 해소), 취소 직후 바로 다시 입력해 마커가 새 프롬프트 밑에 묻히면 다음 프롬프트의 close 경로가 `readOpenTurnEvidence` 로 확인한다. 후자의 읽기는 **이미 열린 채 밀려난 턴**에서만 발생한다 — 정상 턴은 Stop 이 그 전에 닫는다.

**클라이언트 중단(`aborted`) 을 유실로 세지 않는 이유.** `stop_reason: "stop_sequence"` 는 모델이 아니라 클라이언트가 턴을 끝냈다는 뜻이고, 그 레코드 뒤에 Stop hook 은 오지 않는다. 추측이 아니라 실측이다 — 로컬 transcript 211개(assistant 레코드 61,281건)에서 `stop_reason` 은 `tool_use` 58,765 / `end_turn` 2,513 / `stop_sequence` 37 이었고, 그 37건은 **전부** 한도·인증·크레딧·API 오류 메시지였으며, **하나도** `stop_hook_summary` 레코드가 뒤따르지 않았고, 같은 턴에서 assistant 작업이 이어진 것도 없었다. 혼동할 양성 모양이 존재하지 않는다.

이 값이 중요한 진짜 이유는 통계가 아니라 **턴이 안 닫히는 것**이다. 중단된 턴은 워치독의 `end_turn` 술어에 걸리지 않아 다음 프롬프트까지 열려 있었고 — 2026-08-16 실측 두 건 모두 **8시간 넘게** — 그동안 모든 기기에 PROCESSING 으로 떠 있고 APME run 도 열린 채였다(open run/task 는 eval 을 굶긴다). 이제 워치독이 ~15초 안에 닫는다.

**`superseded` 는 계수 방식의 산물이다.** 턴은 `UserPromptSubmit` 마다 생성되는데, 큐잉된 메시지와 `<task-notification>` 주입은 ~130ms 간격 쌍으로 도착하고 Claude 는 그 둘을 **모델 턴 하나로** 처리한다. 그래서 앞 행은 "돌지도 않은 턴"이고 Stop 은 마지막 행 하나에만 빚진다. 판별 근거는 시간 임계값이 아니라 transcript 다 — 턴이 열린 뒤 assistant 레코드가 **하나도** 없으면 그 턴은 돈 적이 없다. transcript 를 못 읽으면 `next_prompt` 로 남긴다(읽을 수 없음 ≠ 근거 없음).

**`injected` 는 실행 중에 배달된 큐 메시지다 (2026-10-18).** Claude Code 는 백그라운드 작업 완료·서브에이전트 결과·다른 세션의 SendMessage 를 사용자 프롬프트로 큐잉하고, 세션이 놀고 있으면 새 턴으로, **턴이 돌고 있으면 그 턴의 다음 도구 경계에서** 배달하며 어느 쪽이든 `UserPromptSubmit` 을 발화한다. 후자에서 collector 는 아직 끝나지 않은 턴을 다음 프롬프트로 닫았고, 그게 `next_prompt`(미복구 유실)로 집계됐다. 실측(30일, 한 스토어): Claude `next_prompt` 587건 중 **517건이 이 모양** — 들어온 프롬프트가 큐 메시지 봉투로 시작하고, transcript 에 턴이 열린 뒤 `end_turn` 이 하나도 없었다. 재분류하면 Claude Stop 유실은 **35% → 8%** 로 읽힌다(나머지 70건 = 봉투 없는 타이핑 프롬프트 65 + 끝난 뒤 Stop 을 잃은 5).

판별엔 두 사실이 모두 필요하다(`superseded` 와 같은 원칙). ① 들어온 프롬프트가 `<task-notification>` / `<agent-message` / `<cross-session-message` 봉투로 **시작**한다 — hook 시점엔 이것만이 "큐잉됐다"는 증거다: 같은 메시지의 transcript `queued_command` 레코드는 hook 보다 ~0.5초 늦게 쓰인다(2026-10-18 실측: hook 00:32:53.826Z, 큐 제거 00:32:54.302Z). 판정 SSOT 는 `shared/src/harness-queued-message.ts`. ② transcript 에 그 턴이 열린 뒤의 `end_turn` 이 없다(`readOpenTurnEvidence.completedAt`; slack 창 안의 더 오래된 `end_turn` 은 이전 턴의 것). 턴이 **끝난 뒤** 알림이 세션을 깨운 경우엔 Stop 을 진짜로 잃은 것이므로 `next_prompt` 로 남는다. 타이핑한 프롬프트도 Claude Code 가 큐잉하지만 봉투가 없어 hook 시점엔 구분할 수 없으므로 `next_prompt` 로 남는다. 우선순위는 `interrupted` → `aborted` → `superseded` → `injected` → `next_prompt`.

**Swift 데몬은 이 구분을 하지 않는다.** 밀려난 턴은 항상 `next_prompt` 로 닫는다 — 샌드박스 앱은 transcript 를 읽을 수 없어 ②를 확인할 수 없고, `superseded`/`interrupted` 판별도 같은 이유로 Node 전용이다(기존 비대칭).

```bash
agentdeck apme stop-health --since 7d [--agent claude-code]
```

분모는 **판정 가능한 턴만** — `stop + synthetic_stop + next_prompt`. 열린 턴·취소된 턴·중단된 턴·밀려난 턴·실행 중 큐 메시지에 밀린 턴(`Inject`)·세션 종료로 닫힌 턴·reaper 가 닫은 턴(`Reaped`)·도입 이전 행은 Stop 도착 여부의 증거가 아니므로 비율에서 제외한다. 어느 버킷이 분자·분모에 들어가는지는 `stopDeliveryLoss()`(`@agentdeck/shared`) 한 곳에만 있다 — 소비자가 그 규칙을 다시 적으면 범례가 주장하는 것과 다른 값을 재게 된다. 다만 `total` 에는 열린 턴이 포함되는데, 열린 턴이야말로 "아직 안 온 Stop" 이라 분모에서 빼면 측정하려는 실패를 숨기게 되기 때문이다.

### 판정 반복 루프와 repetition penalty

`mlx` 레그는 `repetition_penalty` 를 함께 보낸다(기본 1.05, `apme.judge.repetitionPenalty`
로 재정의, **정확히 1** 이면 해제 — [1,2] 밖은 폐기되고 기본값이 적용되므로 `0` 은 해제가
아니다). 취향 손잡이가 아니라 **측정된 잘림 비율**이 근거다.

**실측(2026-09-07/08)**: gemma-4-26b 는 일부 프롬프트에서 `summary` 문자열 **안쪽**의 반복
루프에 빠져 800토큰 상한까지 가고 객체를 끝내 닫지 않는다. 설계 두 가지로 쟀다 — 연속 3회
반복, 그리고 각 반복 사이에 다른 5개 프롬프트를 끼워 **서버 프롬프트 캐시를 비운** 3회 반복.
두 설계가 **같은 총계**를 냈고 task 별로도 같았다: **6건 중 4건 잘림 → 6건 중 1건**, 나빠진
task 없음, 모든 셀이 자기 반복과 일치(설계별 조건당 18관측 = 12/18 → 3/18).

**분모는 task 수로 적는다.** 반복은 표본 크기가 아니라 안정성 결과다 — 바로 아래에서 이 문서
스스로 "temperature 0 greedy 디코딩은 명세상 반복하면 같은 값을 낸다"고 적는다. 즉 한 프롬프트의
3회 반복은 한 측정을 세 번 본 것이다. 독립 단위는 task 이고 n=6 이다. 헤드라인엔 12/18 을 쓰면서
몇 줄 아래 **같은 6건 그룹**을 "반복 검증되지 않은 n=6"이라 부르는 것은(이 문서가 그랬다) 근거를
한 방향으로만 부풀린다 — 주장에는 n=18, 반대 근거에는 n=6.

연속 반복 로그는 **재실행분**이다(2026-09-08, `repeat.log`). 원 실행의 출력을 저장하지 않아서
한동안 이 문서는 **artifact 가 없는 설계의 숫자**를 인용하고 있었다. 재실행은 같은 6개 task id
로 고정했고(라이브 백로그 질의는 task 가 닫힐 때마다 계속 밀린다 — 칸 수는 적지 않는다. 다음 task 가 닫히는 순간 낡는 숫자다) 인터리브 결과를 그대로 재현했다. 대신
독립성 측면의 한계는 아래 caveat 에 적었다 — 기록된 모든 실행은 **같은 `mlx_vlm.server` 프로세스**
(2026-09-06 03:58 기동)가 답했다.

품질 축은 이 "두 설계"에 포함되지 않는다 — 아래 참조.

**이 숫자가 보여주지 않는 것을 분명히 해둔다.** 각 task 는 자기 반복과 일치했지만, 그건
temperature 0 greedy 디코딩이 **서버 상태가 같을 때** 명세상 하는 일이라 발견이 아니다. 그리고
이 논리는 양쪽으로 작동한다 — 명세가 말하는 건 "고정된 서버"이므로, 재시작을 건넌 뒤집힘은
명세로 예측되지도 배제되지도 않는다. 인터리브는 캐시를 원인에서 배제할 뿐이다. **서버 재시작·
모델 재적재를 건너서도 같은 결과가 나오는지는 검증되지 않았다** — 그리고 이제 그건 측정된
사실이다: 기록된 모든 실행을 같은 서버 프로세스가 답했으므로(2026-09-06 03:58 기동, 09-08 확인)
재시작을 가로지르는 실행이 아예 없다. 같은 프로세스 안에서의 모델 재적재도 배제되지 않는다. (이전 판은 "몇 시간 간격의 두 실행이 같은 프롬프트에서 갈렸다"고 적었으나
기록은 반대다: 같은 **프로덕션 프롬프트**로 14시간 떨어진 유일한 쌍은 5/5 일치하고(probe 프롬프트 쌍도 15.8시간 간격 4/4 일치), 그때 갈린 건
production 대 probe — **프롬프트가 다른** 경우이고, 이건 "3번 중 2번 풀린다"를 철회시킨 바로 그
교란이다. 철회한다.) 따라서 이 변경은 "영구 실패를 막는다"고 주장하지 않고, "park 후 재시도로는
절대 못 푼다"고도 하지 않는다 (배출기는 그것 말고도 멈출 이유가 있다 — tick 당 1건, 전부 park 된
창은 배출기를 놀린다, 30분당 2회 시도). 주장하는 것은 **비율뿐이다**.

**품질 축은 약하고, 읽히는 것보다 더 약하다**: 대조로 쓴 5건은 **단발 실행에서 한 번만** 쟀다 —
어느 반복 설계도 대조군을 포함하지 않았고 점수를 기록하지도 않았으므로, 반복으로 뒷받침되는
품질 결과는 하나도 없다. 5건 모두 1.0 만점이라 위로 여유가 없다. 다만 여유가 있는 관측이 실패
그룹에 하나 있다 — f8ee310b 이 0.95 → 1.0 으로 **올라갔다**. 그러니 검증되지 않은 것은 중간대
점수의 **하락**이지, 중간대 점수 전체가 아니다. JSON 유효성은 덮인다(`unparseable` 은 어느
설계에서도 한 번도 안 나왔다).

**1.1 이 기본값이 아닌 근거는 "높을수록 나쁘다"보다 얇다.** 같은 6건 단발에서 1.1 은 1.05 가
통과시킨 두 건(ba27d31a, bbb519fe)을 잘랐다 — **1.05 대비** 두 건 악화이고, 아무것도 안 보낸
경우 대비로는 한 건이다(ba27d31a 는 원래 잘렸다). 하지만 1.1 은 **1.05 가 어느 관측에서도 풀지 못한
d9f2d409 을 풀었다** — 1.05 잔여 잘림의 전부다. 즉 차이는 반복 검증되지 않은 n=6 에서 5 ok 대
4 ok 이고, 추세가 아니라 **근소하게 갈린 두 후보 중 나은 쪽**이다.

**서버는 모르는 필드를 조용히 무시한다** — 지어낸 파라미터도 HTTP 200 을 돌려준다. 따라서
"서버가 받아들이는가"는 아무것도 증명하지 않는다. 반영 여부는 **기록된 실행의 결과로**
확인된다: temperature 0 에서 디코딩은 서버 상태가 같으면 고정인데, 같은 프롬프트가 penalty
조건에 따라 다른 결과를 냈다(`ba27d31a`: none=cut, 1.05=ok, 1.1=cut). 서버가 무시한 필드는
그렇게 할 수 없다. (이전 판은 "대조군 필드를 넣으면 바이트 동일"이라는 실험을 근거로 적었으나,
기록된 실행 중 응답 **텍스트**를 저장한 것이 하나도 없어 그 계측은 기록에 없다. 근거를 실제로
남아 있는 것으로 바꿨다.)

**`mlx` 레그에만 보낸다 — 이건 명시된 범위지 누락이 아니다.** `callOpenAICompatible` 의
주석은 자기 대상으로 OpenRouter 와 "그 밖의 모든 OpenAI 호환 엔드포인트"를 꼽는다. 거기에
보내면 **호스팅 제공자에 닿는다**. 그중 여럿이 이 필드를 실제로 반영하므로(OpenRouter 는
문서에 있다), 로컬 gemma-4-26b 하나로 잰 근거로 **사용자가 호출당 돈을 내는 판정자의 샘플링을
조용히 바꾸게 된다**. 같은 로컬 서버를 `backend:"openai"` 로 부르는 사용자는 이 값을 못 받는데,
그건 문서로 밝힌 범위다.

`repetition_penalty` 는 OpenAI 표준 필드가 **아니다**. 엄격한 서버가 400/422 를 내면
`isJsonModeRejection` 이 그걸 필드 거부로 읽는다 — 그런데 어느 필드인지는 그 한 응답만으로는
모호하다(penalty 인지 `response_format` 인지, 아니면 컨텍스트 초과인지). 그래서 이 필드는
`response_format` **보다 먼저** 버려진다(비표준 쪽이 범인일 확률이 높고, JSON 모드를 잃는 비용이
더 크다).

**소유자 결정(#299 item 1, 2026-09-10): 엔드포인트별 "이 필드는 안 통한다" 기억을 아예 없앤다.**
요청마다 새로 판단하고, 거부되면 그 요청 안에서만 한 번 더 시도하고, 아무것도 남기지 않는다 —
다음 호출은 penalty 와 `response_format` 둘 다 다시 들고 시작한다. 이전 버전은 정반대였다: 프로세스
수명 동안 살아남는 `Set<url>` 에 "이 엔드포인트는 penalty 를 거부했다"를 적어 두고 그 뒤로는
아예 보내지 않았다. 그 기억이 4번 연속 적대적 리뷰 라운드에서 HIGH/MEDIUM 결함을 냈다 — 처음엔
필드를 버리는 순간 기록해 무관한 400 하나가 양쪽 다 마킹했고, 다음엔 그 수정이 "언제 기록해도
되는가"를 놓쳐 프롬프트 압축과 겹친 성공을 필드 탓으로 돌렸다(바로 아래 옛 문단들이 그 규칙이었다).
그리고 그 방어가 지키려던 서버는 이 저장소의 어떤 실측에서도 한 번도 나타나지 않았다 — 이 문서의
모든 측정이 의존하는 `mlx_vlm.server` 는 **모르는 필드를 조용히 무시한다**(위 참고), 즉 정의상
`repetition_penalty` 를 거부할 수 없는 서버다. #286 item 3 이 이미 한 번 같은 모양의 교훈을 남겼다 —
"본문이 아니라 상태만으로 판단하자"는 예외가 세 라운드 연속 결함을 내고 실측 수혜자가 0 이어서
삭제됐다. 여기서도 같다: 기억이 지키는 대상이 실재하지 않는데 대가(결함 4연속)만 실재했다.

남는 비용은 명확하다 — 엄격한 서버 하나를 상대로는 **매 호출마다** 추가 요청이 1~2개 더 나간다.
그 서버가 있다면 계속 나가고, 없다면(실측상 이게 이 코드베이스가 본 유일한 경우) 비용도 없다.
영구히 잘못 마킹된 엔드포인트가 주는 손해보다 이쪽이 싸다.

기본값 1.05 는 **생성기 없는 손 미러**다(`MLX_JUDGE_REPETITION_PENALTY` ↔
`ApmeJudgeMlx.defaultRepetitionPenalty`). 양쪽이 각자의 스위트에서 리터럴을 고정하고 있으며,
다음에 손댈 때 생성기로 접어야 할 부채로 남긴다.

### 같은 설정 파일, 같은 판정 — 두 데몬 사이의 갈라짐

Node와 서명하지 않은 개발용 Swift 데몬은 9120을 사용할 수 있고 같은 CLI 프로필을 읽는다.
App Store macOS 앱은 별도 샌드박스 프로필을 사용한다. 설정 규칙이 여기서
갈라지면 **같은 사용자 설정이 어느 데몬이 응답했느냐에 따라 다른 점수를 낸다** — 그리고 어느 쪽
로그에도 그 사실이 남지 않는다. #299 에서 정리한 것들:

- **MLX 판정 URL은 `apme.judge.endpoint` → `llm.mlx.endpoint` 순으로 푼다.** Swift 는 모델
  핀만 `llm.mlx` 에서 읽고 URL 은 루프백으로 고정돼 있었다. `{"llm":{"mlx":{"endpoint":
  "http://192.168.1.5:8800"}}}` 만 설정한 사용자는 Node 에서는 LAN 서버가 판정하고 Swift 에서는
  루프백에 붙었다 실패해 FM 바닥(0.580 대 0.86–1.00)으로 조용히 내려갔다.
- **MLX 판정 타임아웃은 양쪽 90 s.** Swift 만 60 s 였는데, 이 문서가 근거로 삼는 `task_rollup`
  프롬프트에서 로컬 부하 시 68.7 s 가 실측된 적이 있다 — 같은 프롬프트가 한쪽에서는 판정이고
  한쪽에서는 타임아웃이었다.
- **MLX → FM 폴백은 평범한 로그에 남긴다.** Swift 는 `debug` 였다. 이 전환은 측정 가능한 더 약한
  판정자로 내려가는 사건이고, 위의 `repetition_penalty` 기본값이 바로 그 빈도(잘림률)에 맞춰
  고른 값이다. 디버그 플래그 뒤에 있으면 그 데몬에서는 비율 자체를 잴 수 없다.
- **OpenAI 호환 레그의 성공 상태는 200–299.** Node 의 `resp.ok` 와 같다. `== 200` 이면 201/202 로
  답하는 프록시가 한쪽에서는 판정, 한쪽에서는 실패였다. 상태 게이트를 넓히는 것은 **본문 게이트와
  무관하다** — 201 이어도 잘린 본문은 여전히 판정이 아니다.

아직 갈라진 채로 남은 것은 없다: JSON 모드 사다리 격차는 #299 item 1 로(위), 분류기
(`task_category`)의 백엔드·프롬프트·`max_tokens`·타임아웃·폴백은 `shared/src/apme-classifier-rules.ts`
로 합쳤다 — 아래 "LLM fallback" 절.

### Remote judge API-key storage

Shipped Apple apps keep the remote judge API key in a noninteractive, device-local Keychain item,
excluded from synchronization and restricted to this device. `UserDefaults` and the sandbox
`settings.json` retain non-secret judge configuration only. The in-process OpenAI and Anthropic
adapters resolve the secure credential before making a request; an unavailable secure store never
falls back to a plaintext key. An explicitly supplied `ANTHROPIC_API_KEY` environment variable retains
its existing priority for the Anthropic adapter.

Migration acknowledges the secure write before removing legacy copies. A failed migration preserves
the original and displays a settings notice. Clearing a key retains an empty secure item so an old
profile restored later cannot revive the credential. Malformed configuration is preserved rather
than overwritten. Tests inject storage and temporary profiles. An inert credential profile does not read legacy
defaults. Hosted APME provider lookups ignore inherited paid-provider environment keys and refuse
implicit user-profile paths; an explicit temporary `AGENTDECK_DATA_DIR` remains available for fixtures.
The secure-store test double replaces login-Keychain access.

Unsandboxed development builds retain the Node CLI contract: an explicitly configured
`apme.judge.apiKey` may remain in `AgentDeckPaths.settingsJson`, written by this settings path through
an exclusive temporary file with mode `0600` and an atomic replacement. They stop duplicating it in
`UserDefaults`. This development-file compatibility path is separate from the shipped apps' secure
storage and does not make keys portable between the CLI and the App Store sandbox.

### judge-health — 닫힌 작업이 실제로 판정을 받았는가

```bash
agentdeck apme judge-health --since 14d [--json]
```

`stop-health` 가 "턴이 어떻게 닫혔는가" 를 묻는다면 이쪽은 그 **다음** 질문이다 — 닫힌
작업이 판정을 받았는가. 날짜는 판정된 날이 아니라 **작업이 닫힌 날**로 묶는다. 묻는 게
"그날 한 일이 평가됐는가" 이므로, 사흘 늦게 판정된 작업도 그 일이 일어난 날의 것이다.

| 열 | 뜻 |
|---|---|
| `Declined` | task-gradeability 가 거부 — 응답 없음·중단만 있음·사소함·백그라운드 알림만. **실패가 아니다**: 에이전트의 작업에 대한 판정은 에이전트의 작업을 필요로 한다 |
| `Waiting` | 미판정이지만 아직 배출기의 조회 창 **안**. 판정이 도달할 수 있다 |
| `AgedOut` | 미판정이고 창 **밖**. 배출기가 더는 이 행을 판정자에게 내놓을 수 없다 — 아무것도 이걸 판정하지 않는다 |

`Coverage` 분모는 `judged + waiting + agedOut` 이다. `Declined` 는 빼는데, 빈 작업을
채점하지 않는 것은 판정자가 **제대로 동작한 것**이지 놓친 게 아니기 때문이다. 어느 버킷이
분자·분모에 들어가는지는 `judgeCoverage()`(`@agentdeck/shared`) 한 곳에만 있다 —
`stopDeliveryLoss` 와 같은 이유로, 소비자가 그 규칙을 다시 적으면 범례가 주장하는 것과
다른 값을 재게 된다.

**`AgedOut` 이 따로 있는 이유.** 배출기는 30일 창으로 제한돼 있고(`TASK_JUDGE_DRAIN_WINDOW_MS`,
CLI 와 데몬이 같은 상수를 쓴다 — 배출기가 쓰지 않는 창을 보고하는 계기는 아무것도 재지
않는다), 그 근거는 "더 오래된 행은 대부분 응답 캡처 이전이라 어차피 declined 된다" 이다.
실측(2026-09-07): 창 밖 미판정 762건 중 **536건이 `no_reply`** 로 근거는 대체로 맞다.
그런데 **226건은 판정 가능한 작업**이고 그냥 창 밖으로 밀려난 것이다. 게다가 park 된 채로도
밀려난다 — 실패를 반복하던 작업이 어느 날 조용히 영영 사라진다. 그래서 총계에 섞지 않고
자기 열로 센다. 이 열이 없던 동안 그 숫자는 그냥 "오래된 백로그 얼마" 로만 보였다.

전체 합계는 **창과 무관하게 따로 한 줄로** 찍는다. 일별 `AgedOut` 열은 그 날짜 자체가
배출 창보다 오래됐을 때만 0 이 아니므로, `--since` 가 창 안쪽이면(기본 14d) 열 전체가
구조적으로 0 이다 — 이 명령이 드러내려던 누수가 "창을 넓혀야 한다는 걸 이미 아는 사람"
에게만 보이게 된다. 그 줄은 "판정 안 됨"만 주장하고 "판정 가능했는데 잃었다"고는 하지
않는다: 이 행들은 gradeability 검사에도 올라간 적이 없고, 실측상 그 검사가 70% 를 거부한다.

`Coverage` 는 **내림**한다. `toFixed(0)` 은 469/471 을 `100%` 로 찍는데, 같은 줄
`Waiting` 열이 2 라고 말하는 중이다. 누수를 드러내는 게 유일한 일인 계기가 완벽 쪽으로
반올림하면 안 된다. `Math.floor` 만으로 충분하고(비율이 정확히 1 일 때만 100 이 된다),
그래서 옆에서 낡아갈 `>99%` 같은 특례는 두지 않는다.

**"judged" 의 정의는 배출기와 계기가 공유한다**(`JUDGED_SQL`). `summary IS NOT NULL` 이
아니다 — task_rollup 외의 루브릭은 summary 를 요구하지 않으므로, 카테고리·general 루브릭
으로 판정된 작업은 composite score 와 eval 행을 갖고 summary 는 NULL 이다. 배출기가
summary 만 보고 고르던 동안 그런 작업은 **매 tick 다시 판정 대상**이 됐고, 판정이
**성공**하므로 park 되지 않아 `pickBacklogTasks` 도 건너뛸 수 없었다 — 실패가 없어서
감지되지 않는 #289 형태의 기아 상태다. 계기와 배출기가 "판정됨"을 다르게 답하면 둘은
서로 다른 시스템을 설명하는 것이다.

지연은 **nearest-rank** 백분위다(`ceil(q·n)`). `floor(q·n)` 은 한 순위 높게 집어서
`q·n` 이 정수인 모든 n 에서 p90 이 최댓값과 같아진다 — n=10 일 때 backfill 된 이상치
하나가 그대로 p90 이 됐고, 그건 백분위를 쓰는 이유 자체다.

`Close → verdict` 는 평균이 아니라 백분위다. 몇 주 뒤에 backfill 된 작업 하나가 평균을
실제 값 전부보다 위로 끌어올린다.

### coverage — 에이전트별로 무엇이 판정까지 도달했는가

```bash
agentdeck apme coverage --since 30d [--json]
```

`judge-health` 는 날짜별 합계라서, 작업이 판정에 아예 닿지 않는 에이전트를 합계 속에 숨긴다.
이 명령은 같은 질문을 **에이전트별로** 묻고, 판정이 기대는 두 캡처 사실 — 끝난 턴이
에이전트의 응답을 지녔는가, 그 턴을 어느 모델이 처리했는지 아는가 — 을 같이 보여준다.

| 열 | 뜻 |
|---|---|
| `Reply` | 끝난 턴(`stop` + `synthetic_stop`) 중 비어 있지 않은 응답을 가진 비율. 끝나지 않은 턴(밀려남·취소·중단·`injected`)은 응답을 빚지지 않으므로 분모에 없다 |
| `Model` | 끝난 턴 중 `model_id` 를 가진 비율 — scorecard 는 **턴의** 모델로 순위를 매기므로, 없는 턴은 순위에 들 수 없다 |
| `Declined` / `Waiting` / `AgedOut` / `Coverage` | `judge-health` 와 같은 술어(`JUDGED_SQL` / `DECLINED_SQL`), 같은 배출 창, 같은 `judgeCoverage()` — 두 명령은 작업 하나를 다르게 셀 수 없다(테스트가 합계를 맞대어 고정). 거부 사유별 개수는 표 아래 한 줄과 JSON 에 실린다 |

창은 각 사실이 원래 쓰던 계기의 것을 따른다: run·턴은 `started_at`(stop-health), 작업은
`ended_at`(judge-health). 그래서 창 이전에 시작된 run 은 턴을 보태도 `Runs` 에는 세지 않는다.
비율은 `coverageText` 와 같은 이유로 **내림**한다.

첫 실측(2026-10-18, `--since 30d`, 이 PR 의 수정 **이전** 데이터):

| 에이전트 | Runs | Turns | Reply | Model | Tasks | Judged | Declined | Coverage |
|---|---|---|---|---|---|---|---|---|
| claude-code | 195 | 1909 | 79% of 1181 | 98% of 1181 | 413 | 381 | 14 | 95% of 399 |
| codex-cli | 455 | 1074 | 96% of 883 | 98% of 883 | 547 | 502 | 26 | 96% of 521 |
| hermes | 16 | 16 | 100% of 14 | 100% of 14 | 16 | 14 | 2 | 100% of 14 |
| kiro-cli | 8 | 8 | 100% of 8 | 0% of 8 | 8 | 0 | 8 (전부 trivial) | — |
| openclaw | 100 | 127 | 99% of 109 | 99% of 109 | 92 | 80 | 12 | 100% of 80 |
| opencode | 14 | 44 | 87% of 39 | 0% of 39 | 29 | 25 | 4 | 100% of 25 |

**Claude 의 `Reply` 79% 는 데몬의 Stop 응답 라우팅 결함이었다.** 데몬은 Stop 이 실어 온 응답을
어느 턴에 붙일지 **타임라인**의 "열린 턴" 판정 — 세션의 최근 24행 안에 완료가 뒤따르지 않은
`chat_start` 가 있는가 — 으로 골랐다. 흔한 두 턴이 거기에 열린 `chat_start` 를 갖지 않는다:
`<task-notification>` 이 연 턴(타임라인은 그 프롬프트를 저신호로 버린다), 그리고 자기 도구
행들이 프롬프트를 24행 창 밖으로 밀어낼 만큼 긴 턴. 그 응답은 **이전 턴**으로 갔다 — 이전 턴에
응답이 있으면 버려지고, 없으면 한 턴 일찍 붙었다. Stop 시점의 transcript 읽기가 비어서 지연
재읽기(턴이 닫힌 뒤 도착)로 넘어간 경우만 살아남았다. 실측(30일): Stop 으로 닫힌 Claude 턴
1,145건 중 **558건이 이 경로**를 탔고 그중 **247건이 응답 없이** 남았다 — 열린 턴으로 간 587건은
0건. 이 경로를 탄 턴은 알림이 연 턴 432건 중 417건, 그 밖의 턴 중 도구 12회 이상인 173건 중
136건, 그보다 짧은 540건 중 5건이었다. 이제 응답의 주인은 **collector 의 열린 턴**이
정한다(`ApmeCollector.recordStopReply`; 열린 턴이 없을 때만 마지막으로 닫힌 턴에, 그 턴에 응답이
없을 때만). 지난 행은 backfill 하지 않았다 — transcript 에 응답이 남아 있어 복구는 가능하지만
별도 결정이다. 기기 타임라인의 `chat_response` 행도 같은 24행 판정으로 발행됐는데, 지금은
세션의 chat 행 전부를 읽어 판정하므로(`getChatRowsForSession`, #574) 긴 턴의 응답 행은 더
빠지지 않는다. 알림이 연 턴은 타임라인에 `chat_start` 가 없으니 여전히 응답 행이 없다.

**에이전트별 APME 생산자 (2026-10-18):**

| 에이전트 | 생산자 | 빠진 것 |
|---|---|---|
| claude-code | Claude 훅(`UserPromptSubmit` / 도구 / `Stop`) + transcript | — |
| codex-cli | `codex_*` 훅 + rollout | — (데스크톱 앱의 턴도 `codex_*` 훅으로 들어오면 codex-cli 행이 된다; codex-app 행은 없다) |
| openclaw | Gateway 이벤트(세션 키별 run) | — |
| hermes | `hermes_*` 훅 | — |
| opencode | 옵저버 플러그인(`opencode_*` 훅) | v5 이전 플러그인은 `opencode_stop` 에 모델을 싣지 않는다 → 다시 설치하기 전까지 `Model 0%` |
| kiro-cli / kiro-ide | Kiro 타임라인 피드(`chat_start` / `chat_response`) | 도구·모델 없음; kiro-ide 세션도 kiro-cli 로 연다; 기록된 작업 8건이 전부 trivial 로 거부 |
| antigravity | **없음** — 패시브 옵저버는 roster/상태용 transcript 폴링만 하고, 데몬은 `antigravity_*` 훅을 받을 준비만 돼 있다(설치기 없음) | 전부 |

표에 없는 에이전트는 창 안에 기록이 없다는 뜻이고, 위 표가 그 0 이 "안 썼다"인지 "생산자가
없다"인지를 가른다.

### steps — 훅 이벤트 + tool 호출 기록

```
id, run_id, ts, kind (UserPromptSubmit|PreToolUse|PostToolUse|Stop|...),
tool_name, payload (JSON)
```

### 보존(retention) — `agentdeck apme prune` (#302)

실측(2026-09-09, 실사용 데스크 1대): `apme.sqlite` 2.33 GB 중 **71%가
`steps.payload`**(225,256행, 1,661 MB, 행당 ~7.7 KB). `sample_events` 는
102,295행/213 MB — 거의 전부 `kind='tool'`. 삭제 경로는 `ApmeStore.deleteRun`
(run 통째 삭제) 하나뿐이었고 보존 정책도 VACUUM 도 없었다.

`steps`/`sample_events`(tool)는 죽은 데이터가 아니다 — `getSteps`/`listSteps`
와 scorers/outcome/classifier 가 여전히 그 행에서 신호를 뽑는다. 그래서
`agentdeck apme prune`은 **행을 지우지 않는다**: `--older-than <days>`(기본
30일 — judge backlog drain 이 이미 쓰는 30일 창을 그대로 앵커로 씀)보다 오래된
행의 `payload` 만 작은 마커(`{"pruned":true,"prunedAt":…,"bytes":…}`)로
교체한다. `runs`/`tasks`/`turns`/`evals` 는 절대 건드리지 않고(영구 보존),
`ts=0`(나이를 알 수 없는 행)은 절대 대상이 아니다 — 추측으로 지우지 않는다는
원칙. `sample_events` 는 `kind='tool'` 인 행만 대상(실측상 그 테이블 payload
바이트의 ~98%) — `user_message`/`assistant_message`/`model`/`subagent`/
`state`/`info`/`relation` 은 작고 의미가 있는 텍스트(작업 제목, judge 컨텍스트
등)라 건드릴 이유가 없다.

마커도 유효한 JSON 이라 `JSON.parse` 후 익숙한 키(`command`, `file_path`,
`input`…)를 찾는 리더는 자연히 "내용 없음"으로 처리되지만, 그 구분을 명시로
만든 곳이 `bridge/src/apme/payload-prune.ts` 의 `isPrunedPayload` — 이걸 쓰는
곳: `classifier.ts`(Bash 커맨드/plan 모드/OpenClaw 시그널 추출 건너뜀,
`kind` 기반 카운터는 영향 없음), `graph.ts`(`filePathFromToolPayload` 가 pruned
행에서 file 노드를 만들지 않음), `sample-to-timeline.ts`, 그리고
`store.ts`의 `sampleEventRowToTrajectory` 가 `ToolEvent.pruned` 플래그를 세팅해
`scorers/index.ts`(pruned 쌍은 "연속 중복 호출"로 세지 않음)와
`runner.ts`의 `buildTrajectoryLines`(judge 프롬프트에 `[payload pruned]` 라고
명시, 빈 입력을 지어내지 않음)가 잘못 채점하지 않도록 한다.

기본은 **dry-run** — 테이블별 행 수/MB 만 보고하고 아무것도 바꾸지 않는다.
`--apply` 는 하나의 트랜잭션 안에서 실행한다. `--vacuum` 은 `--apply` 뒤에만
동작하며, DB 볼륨의 여유 공간이 현재 파일 크기의 1.1배 이상일 때만 실제로
`VACUUM` 을 돌린다(부족하면 왜 건너뛰었는지 출력) — `UPDATE` 만으로는 SQLite
파일이 디스크에서 줄어들지 않기 때문. **자동/백그라운드 실행은 없다** — 이
커맨드는 사람이 직접(또는 본인의 cron/launchd 에서) 돌려야 한다. 전체 CLI
계약은 [cli.md § Evaluation (APME)](cli.md#evaluation-apme) 참고.

### Swift 보존·용량 관리 (2026-10-31)

macOS 앱이 자체 Swift 데몬을 실행할 때 **Full report → Storage**에서 조회한다.
Node 연결 모드에서는 이 로컬 저장소 작업을 제공하지 않는다. 설치된 앱 업데이트나
실제 사용자 DB 정리는 이번 구현 검증에 포함하지 않는다.

- **조회**: DB 파일, WAL, SHM, SQLite 전체 페이지·재사용 가능 페이지 및 디스크
  여유 공간을 구분한다. 읽을 수 없는 크기는 `Unknown`이며 0으로 만들지 않는다.
- **미리보기**: 기본 30일, 선택한 보존 기간보다 엄격히 오래된 payload만 조회한다.
  `ts <= 0`, NULL payload, 기존 compact prune 마커는 제외한다. `steps`는 모든
  종류, `sample_events`는 `kind='tool'`만 대상이다. 조회는 행을 변경하지 않는다.
- **수동 적용**: 미리보기 후 별도 확인을 거친다. 대상 ID·payload·cutoff의 지문이
  달라지면 409로 거부하고 새 미리보기를 요구한다. 두 테이블은 하나의 트랜잭션에서
  마커로 교체하며 행, run/task/turn/eval, 사용자 교정·판정 시도 기록은 보존한다.
  payload 내용 제거는 되돌릴 수 있으리라고 약속하지 않는다. 자동 정리는 없다.
- **별도 압축**: 추가 확인 후 VACUUM을 실행한다. Node와 같은 파일 크기 1.1배
  여유 공간 조건을 사용하고 조회 불가는 거부한다. checkpoint가 WAL 독자 때문에
  완료되지 않아도 실제 파일 크기를 다시 보여주며, 예상 회수량을 성공으로 보고하지 않는다.

정책 SSOT는 [apme-retention-policy.json](../shared/apme-retention-policy.json),
생성 명령은 `pnpm generate-apme-retention`이다. Node의 기존 의미를 유지한다:
미리보기 `bytesBefore`는 SQLite `LENGTH`(코드 포인트, NUL에서 종료), 실제 적용의
`bytesBefore`와 마커 `bytes`는 JS 문자열 길이(UTF-16 단위)다. 이 이름은 **물리적
바이트 수가 아니며** 이모지에서 두 값이 다를 수 있다. UI는 이를 payload 문자 수로
표시하고 디스크 크기와 혼동하지 않는다. 작은 payload는 마커로 바꿔 더 커질 수도 있다.

Swift는 기존 DB에 별도 연결을 열어 utility 작업에서 처리한다. UI/DaemonActor에서
정리 SQL을 실행하거나 스키마를 변경하지 않는다. 중복 유지보수는 거부하고, 잠금 대기는
250ms, 조회·해시는 SQL progress 및 행 처리 검사로 30초 제한한다. 적용도 먼저
읽기 snapshot에서 해시를 계산하고, 그 사이 다른 쓰기가 커밋되면 SQLite의 snapshot
upgrade 거부를 따른다. 실제 정리·압축의 쓰기 구간은 2초로 제한해 기존 수집기의
5초 busy timeout보다 먼저 롤백한다. 큰 저장소는 제한 안에 끝나지 않으면 503으로
거부될 수 있으며 일부만 정리하지 않는다. 느린 정리 중 새 기록의 저장도 임시 DB로
검증한다. 쓰기 잠금 동안 저장은 잠시 지연될 수 있다. UI 요청 제한은 40초이며
끝난 정리를 재시도하라고 오인시키지 않도록 크기 갱신 실패와 정리 성공을 구분한다.

API는 기존 daemon 인증 정책에 더해 token과 loopback 주소를 모두 요구한다.
크기·미리보기는 GET, 변경은 확인된 POST만 허용하며, 외부 DB 경로를 받지 않는다.

| 경로 | 계약 |
|---|---|
| `GET /apme/storage` | 실제 파일 크기·페이지·여유 공간 조회 |
| `GET /apme/storage/preview?days=30` | 고정 cutoff·후보 지문·테이블별 길이/행 수; `bytesAfter: null` |
| `POST /apme/storage/prune` | `{cutoffMs, fingerprint, confirm:true}`; 후보 변경은 409, 잘못된 요청은 400 |
| `POST /apme/storage/compact` | `{confirm:true}`; 공간 부족·조회 불가·DB 이용 불가는 503 |

[공통 벡터](../shared/apme-retention-vectors.json)로 실제 Node store와 Swift SQLite
worker를 실행해 결과 및 전체 행을 비교한다. 한글·이모지·결합 문자·NUL·빈 문자열,
경계 시각, 나이 불명, NULL, 기존 마커와 보존할 비도구 이벤트를 포함한다.
`ApmeRetentionTests`는 Swift store/HTTP 경로, 미리보기 불변성, 사용자 교정 보존,
재개방·멱등성, 원자적 롤백, 여러 배치, WAL snapshot, 잠금, deadline 및 임시 DB의
실제 VACUUM을 검증한다. `ApmeStorageModelTests`는 미리보기만으로 적용하지 않는 것,
기간 변경·stale 응답·timeout과 정리 후 크기 조회 실패를 검증한다.
모든 정리·압축 대상은 새 임시 DB이며 실제 사용자 데이터는 사용하지 않는다.

2026-10-31 소프트웨어 검증: 최종 `VITEST_MAX_WORKERS=2 pnpm verify:quick`는
7,031건 통과·17건 skip으로 완료했다. 변경 영역 검증은 네이티브와 나머지 단계를
분리해 모두 통과했다. macOS Debug XCTest 1,429건(기존 skip 4건), 최적화된
DotPreview XCTest 1,447건(기존 skip 9건)에 실패가 없었고, 표준 macOS Release와
일반/DotPreview iOS 시뮬레이터 빌드 및 Dot 아티팩트 경계 검증도 통과했다.
새 저장소/API 테스트 7건과 UI 모델 테스트 2건이 두 macOS 구성에서 모두 통과했다.
macOS login-Keychain daemon E2E는 기존 opt-in 정책에 따라 실행하지 않았다.
서명된 설치본의 GUI 수동 조작·배포 검증은 포함하지 않으며 설치본과 공유 데몬은
변경하지 않았다. 이 결과는 실제 사용자 DB를 정리해 얻은 회수 용량 측정이 아니다.

### evals — 평가 결과 (결정론 + judge + turn-level + vibe)

```
id, run_id, turn_id (nullable), layer, metric, score, raw (JSON),
rubric_ver, judge_model, created_at
```

- `layer`: `deterministic` | `llm_judge` | `turn_judge` | `vibe`
- `turn_id`: `layer='turn_judge'`인 경우만 사용 — 특정 턴에 연결된 eval
- `metric`: `build_ok`, `tests_pass`, `lint_clean` (결정론) / `overall`, `task_completion`, `code_quality`, `efficiency`, `accuracy`, `helpfulness`, `diagnosis`, ... (카테고리별 axes)
- `raw`: judge의 JSON 응답 전체 (`reasoning`, `done`, `missed` 포함)

### rubrics — 루브릭 버전 관리

```
version (PK, auto-assign), purpose, prompt, weights (JSON),
created_at, parent_ver (lineage), notes
```

Store 초기화 시:
- `version=1` 로 `purpose='general'` (코딩 루브릭) seed
- 그 후 `CATEGORY_RUBRICS`의 6종(conversation/planning/research/debugging/refactoring/review)을 **version 자동 할당**으로 seed
- `getCurrentRubric(purpose)`는 해당 purpose의 최신 version 반환
- `appendRubric()` 가 새 버전을 추가한다 (parent_ver 링크). 이 API 를 부를 튜너는 아직 없다 — 아래 **Rubric auto-tuning** 절 참고

### vibe_feedback — 사용자 승인/거절

```
id, run_id, verdict (approve|reject|neutral), note, ts
```

### reference_evals — reference judge 의 두 번째 판정 (2026-10-18)

```
id, task_id, run_id, judge ('codex:<model>@<effort>'),
sample ('uniform' | 'local_band=fail' | 'project=agentdeck' …), category, rubric_ver,
prompt_sha, overall, scores_json, verdict_json, error,
local_judge, local_overall, local_rubric_ver, local_judged_at,
input_tokens, cached_input_tokens, output_tokens, reasoning_tokens,
latency_ms, created_at
```

`agentdeck apme reference-judge --run` 만 쓴다. `evals` 와 분리한 이유: scorecard, outcome, Work 판 어떤 쿼리도 reference 판정을 제품 자신의 판정으로 오인할 수 없게. `local_*` 는 비교 시점의 로컬 판정 스냅샷이고, 실패한 호출도 행으로 남는다(`overall` NULL, `error`). `sample` 은 task 를 뽑은 설계다 — 설계가 다른 행은 다른 질문에 답하므로 보고서가 따로 낸다. 아래 [Reference judge](#reference-judge-2026-10-18) 절 참고.

### 집계 뷰

```sql
v_run_metrics           -- run별 overall + tests_pass 단일값 (MAX로 축약)
v_model_scorecard       -- (agent_type, model_id) 그룹: runs, avg_overall,
                        --  avg_tests_pass, total_cost, cost_per_quality
v_category_scorecard    -- (task_category, model_id) 그룹: runs, avg_overall,
                        --  avg_tests_pass, total_cost
```

`v_category_scorecard`가 "카테고리별 어느 모델이 좋은가"를 직접 보여주는 뷰.

## Wiring into the bridge

### Session bridge (`bridge/src/index.ts`)

1. `startSession()` 진입 시 `await initApme()` → `core.setApme(apme, cwd)`
2. **Claude Code**: `adapter.on('event', 'hook')` → `claudeHookToSpans` → `apme.collector.ingestSpan(sessionId, span)`
3. **Non-Claude 에이전트** (OpenClaw/OpenCode/Codex): `wireAgentApme(adapter, agentType, apme, core)` — timeline 이벤트(OpenClaw/OpenCode)와 Codex lifecycle hook + notify를 collector로 변환
4. **Claude Code 응답 캡처**: Stop hook의 `transcript_path` JSONL tail 을 읽어 `setTurnResponse()` (`readClaudeTranscriptLastTurn`). Stop 자체가 유실되면 hook 침묵 + transcript `end_turn` 레코드를 근거로 synthetic Stop 을 주입해 **같은 경로로** 닫는다 — 화면(PTY) 파싱은 어느 단계에도 없다. 복구는 세션 종류별로 두 벌:
   - **legacy managed PTY** (`agentdeck claude`) — `claude-turn-watchdog.ts`, 브리지 프로세스당 1개, 어댑터 이벤트 파이프로 직접 주입
   - **hook-observed** (터미널에서 직접 `claude`) — `observed-turn-watchdogs.ts`, 데몬 1프로세스가 session_id 로 다중화하므로 **세션당 1개**. 복구는 데몬이 자기 loopback `/hooks/Stop` 으로 self-POST 한다: Stop 분기는 상태머신·타임라인·APME·모델복구·스티어링 6가지를 하는데 그 두 번째 사본은 반드시 드리프트하므로, 복구 경로는 원래 경로와 **같은 경로여야** 한다. 1.0.20 은 앞의 한 벌만 있었고 실측상 기록된 Claude 턴은 전부 후자여서 복구가 한 턴도 걸리지 않았다

   synthetic Stop 에서 지켜야 할 계약 두 가지: **디렉티브 큐를 소비하면 안 된다**(`takeDirectiveForStop`) — 전달은 Claude 가 기다리는 hook 을 block 해서 이뤄지는데 self-POST 응답은 아무도 안 듣기 때문에, 큐에서 꺼내면 사용자 후속 지시가 조용히 증발한다. 그리고 **세션이 식으면 워치독을 수거해야 한다** — 관측 세션은 죽을 때 SessionEnd 를 안 보내므로(터미널 닫힘, 슬립) 수거 없이는 5초 폴링이 데몬 수명 내내 남는다

> **관측(observed) 세션의 응답 캡처는 데몬 쪽에 따로 있다.** 위 세션 브리지 경로는 `agentdeck claude` 로 띄운 managed 세션 전용이라, 직접 실행한 `claude`/`codex`/`opencode` 는 이 경로를 타지 않는다. 그 결과 hook 으로만 관측되는 세션은 프롬프트와 툴 궤적만 아카이빙되고 **응답은 통째로 유실**됐다 (claude-code turn 1589개 중 response 219개, 마지막이 2026-07-11; `assistant_message` 궤적 이벤트는 전 기간 15개뿐이고 그중 12개가 OpenClaw). 대시보드가 TIMELINE 이 온전히 보여주는 대화를 재현할 수 없었고, judge 는 침묵을 채점하고 있었다. 지금은 `daemon-server.ts` 의 stop 훅 핸들러가 타임라인 행을 결정하는 **같은 분기에서** `setTurnResponse()` 를 호출한다. Swift 데몬도 같은 증상이었지만 원인이 달랐다 — `getLastEntry(type:"chat_end")` 를 읽었는데 `chat_end` 는 응답이 **없을 때만** 나오는 행이라 구조적으로 응답을 볼 수 없었다(`DaemonServer.appendClaudeCodeChatEnd` 로 이동).
5. `usage_info` 메타데이터 → `apme.collector.updateUsage(sessionId, snapshot)`
6. `state_changed` → `apme.collector.updateModel(sessionId, modelName)`

> **실패한 턴도 턴이다 — 이유를 남기고, 경계는 그대로 둔다.** OpenClaw `chat` 의 `error` 프레임은 오래도록 궤적에 아무것도 남기지 않았다. 그래서 실패한 턴이 `turn_start` 만 있고 응답도 주석도 없는 모양으로 도착했고, 이는 **응답 이벤트가 유실된 턴과 바이트 단위로 동일**해서 judge 도 사람도 프로바이더 장애와 우리 캡처 버그를 구분할 수 없었다. 지금은 `agent_error` span(`agentdeck.error_label` / `.error_detail`)이 `info` 궤적 이벤트로 기록된다. 두 가지가 계약이다 — **(1) 태스크를 닫지 않는다**: 에이전트가 같은 프롬프트를 재시도할 수 있으므로 경계는 여전히 idle-gap 타이머 소유다. **(2) 그 타이머를 다시 건다**: `chat.send` 가 타이머를 지우고 `final` 만 다시 걸었기 때문에, 에러 후 사용자가 자리를 뜬 프롬프트는 태스크가 영영 열린 채 남아 eval 을 굶겼다. 라벨 문자열은 어댑터의 타임라인 행 `raw` 와 **같은 헬퍼**(`openclawChatErrorLabel`)에서 나온다 — `AGENTDECK_TIMELINE_PROJECTION=1` 일 때 projection 이 같은 실패를 `error` 행으로 되돌리는데, `error` 는 `PROJECTED_TYPES` 에 없어 어댑터 행이 억제되지 않으므로 두 문자열이 바이트 동일해야 스토어의 exact-dedup(같은 type+raw, 8초)이 둘을 합친다.
>
> Gateway 의 error 프레임은 `errorMessage`/`errorKind`/`stopReason`/`runId` 만 싣는다 — **프로바이더도 모델도 없다**(failover 때문에 실패한 모델은 턴이 끝난 모델과 애초에 다르다). 그래서 행의 `detail` 은 프레임이 준 것 + 어댑터가 아는 턴 사실(소요 시간, 사용 툴)로만 구성하고 없는 건 추측하지 않는다. `runId` 는 프로바이더·모델·HTTP 상태가 실제로 남는 OpenClaw gateway 로그로 들어가는 join key 라서 넣는다.

### BridgeCore (`bridge/src/bridge-core.ts`)

- `registerSession(agentType)` → `apme.collector.openRun()` (daemon meta-session 제외)
- `deregisterSession()` → `apme.collector.closeRun()` + `apme.runner.enqueue()`

### Daemon (`bridge/src/daemon-server.ts`)

- 부팅 시 `await initApme()` (HTTP routes + 30s loop용)
- `/apme/*` 요청 → `handleApmeRequest(req, res, apme)` 로 dispatch
- **30초 주기 루프**:
  1. 미평가 run 큐에 enqueue
  2. 10초 이상 닫힌 run의 outcome 계산
  3. `task_category IS NULL` 재분류 (세션 프로세스 조기 종료 복구)
  4. orphan run 태깅 — `task_prompt` 도 turn 도 없는 **빈 껍데기**만 대상
  5. **abandoned run 수확** — 4번이 볼 수 없는 것들. 이들은 실제 프롬프트·턴·툴 궤적을 갖고 있어 4번의 빈-껍데기 술어를 통과하지 못하고, **task 도 닫히지 않으므로 평가가 아예 돌지 않는다** (실측: open task 65 vs closed 9). 마지막 활동 시각 기준 2시간 무활동(`AGENTDECK_APME_ABANDON_SEC`)이면 turn/task/run 을 **그 마지막 활동 시각으로** 닫고, 응답 텍스트가 있는 task 만 judge 에 enqueue 한다. `collector.isLiveRun()` 으로 자기 프로세스가 아직 쥐고 있는 run 은 건너뛴다. **task 의 boundary 는 reaper 가 무엇을 발견했는지를 말한다** (2026-09-03): 모든 턴이 닫혀 있던 task 는 깨끗이 끝난 뒤 조용해진 것이므로 `idle_gap`(타이머가 프로세스와 함께 죽어 늦게 도달했을 뿐 같은 경계), **열린 턴을 쥔 task 만 `orphaned`** 이고 그 턴은 `run_close` 로 닫힌다. 전부 `orphaned` 로 찍던 시절 한 주의 task 79% 가 "reaper" 칩에 들어갔고, 그중 대부분은 세그먼테이션이 옳았던 경우였다. 양 데몬 미러(`ApmeStore.reapAbandonedRun`), 분류는 턴 UPDATE **이전**에 — 턴을 닫는 순간 구분이 사라진다.

  **재시작은 더 이상 이 경로를 먹이지 않는다.** 데몬이 시작하면 첫 훅을 받기 전에 `collector.rehydrateOpenRuns()` 가 store 의 open run 을 전부 다시 채택한다 — session→run 엣지, open task(턴 범위·첫 프롬프트), open turn(툴 카운터는 `sample_events` 에서 복원 — 카운터는 turn close 때만 flush 되므로 재시작을 넘긴 턴은 예외 없이 `tool_calls=0` 으로 닫히고 있었다), 그리고 마지막 턴이 닫힌 세션엔 **남은 만큼**의 idle-gap 타이머(다운타임 중 이미 지났으면 0 → 다음 틱에 `idle_gap`). codex 의 열린 턴은 rollout 에 한 번 물어본다: 턴보다 새로운 `task_complete` 는 이 데몬이 못 받은 Stop 이므로 `synthetic_stop` 으로 닫고 응답을 싣는다(`codexTurnCompletionSince`). 실측 근거: 머지 후 5.5일간 reaper 가 닫은 task 68건 중 60건이 재시작을 끼고 있었고(개발 머신, 5일간 재시작 40회), 갓 추가된 idle-gap 경계는 그중 어느 것도 닫을 수 없었다 — 타이머가 죽은 프로세스 안에 있었으니까. 데몬 전용이다: 세션 브리지가 데몬의 run 을 채택하면 훔치는 것이 된다. Claude 의 열린 턴은 transcript 경로가 run 에 저장되지 않아 시작 시점엔 검사하지 않고, 세션의 다음 훅에서 재구성되는 관측 워치독에 맡긴다. Swift 데몬은 아직 재수화하지 않는다(reaper 의 정직한 boundary 만 미러).
- `apme.runner.onResult()` 리스너: 평가 완료마다 `apme_eval` WS 브로드캐스트 + `BridgeTimeline.addEntry({ type: 'eval_result' })`

## Task classification

`classifier.ts` — 수집된 run을 10개 카테고리 중 하나로 분류한다.

### Signals (`computeSignals`)

Steps 테이블을 훑어 `TaskSignals` 구조체 생성:

```
toolCounts, dominantTool, totalToolCalls,
turnCount, sessionDurationSec, promptLengthChars,
planModeUsed, permissionRequests, diffReviews,
filesCreated, filesModified, testCommandsRun,
webSearches, agentDelegations, isAutomated,
ocToolNames
```

### Rule-based categories

우선순위 순서:

| 우선순위 | Category | 조건 |
|---|---|---|
| 1 | `multi_agent` | ≥2 delegations |
| 2 | `planning` | plan mode 사용 |
| 3 | `conversation` | ≤2 tools, <120s |
| 4 | `planning` | 1-3 turns, 파일 변경 없음 |
| 5 | `research` | web search + grep/glob |
| 6 | `debugging` | tests + edits + bash |
| 7 | `refactoring` | >50% Edit, 3+ 파일 수정 |
| 8 | `coding` | Edit/Write + 파일 변경 |
| 9 | `review` | >50% Read, ≥5 tools, ≤1 파일 수정 |
| 10 | `ops` | >50% Bash |
| — | `unknown` | 위 어디에도 해당 없음 |

### LLM fallback (#299 — 양 데몬 공유 SSOT)

`unknown`이면 `classifyWithLlm(prompt, signals)` — 프롬프트/레이블 목록/`max_tokens`/타임아웃/백엔드
순서는 `shared/src/apme-classifier-rules.ts` 가 SSOT 이고, `pnpm generate-apme-classifier-rules` 가
Swift 미러(`ApmeClassifierRules.generated.swift`)를 찍는다 (드리프트 게이트:
`apme-classifier-rules-sync.test.ts`). `task_category` 가 루브릭을 고르므로, 분류 결과가 두 데몬에서
다르면 그 자체로 점수 차이다.

이전에는 Node 는 로컬 MLX(`http://127.0.0.1:8800`, ~20 토큰, 15초)만 시도했고, Swift 는
`callConfiguredJudge` 를 통해 **사용자가 설정한 judge 백엔드를 그대로** 탔다 — `api`/`openai` 포함,
judge 자신의 800 토큰/60초 예산으로. `judge.backend: "api"` 를 설정한 사용자는 Swift 에서만 분류
1건당 과금됐다.

**백엔드 순서: `mlx → foundationModels → rules`, `api`/`openai` 는 절대 없음.** 2026-09-10 유지보수자의
실제 `apme.sqlite` 40개 실제 task 프롬프트(룰이 배정한 카테고리 전역에 분산, 스크립트
`scripts/measure-apme-classifier-backends.mjs`)로 측정:

| 백엔드 | 완료율(15초 예산 내) | 룰과 일치율 | 잘못된 레이블 |
|---|---|---|---|
| Foundation Models | 16/40 (40%) | 5/15 = 33% | 1/16 |
| MLX (측정 당시 로드된 모델: `Qwen3.8-27B-4bit`) | 7/40 (18%) | 1/7 = 14% | 0/7 |

**이 측정은 순위를 정하기엔 불충분하다고 기록한다.** 세 가지 이유: MLX 서버에 그날 27B 모델이
올라가 있어 15초 예산은 백엔드의 적성이 아니라 그 서버의 부하를 쟀고, 살아남은 표본(15 대 7)은
순위를 매길 크기가 아니며, "룰과 일치"는 정확도가 아니다 — 룰은 LLM 이 프롬프트를 읽어 **개선해야
할 대상**이지 정답이 아니다. 그래서 위 순서는 "어느 쪽이 더 잘 분류한다"는 주장이 아니라 **기존
결과를 가장 적게 바꾸면서 Apple Intelligence 를 받아들이는 순서**다: `mlx` 가 첫째인 건 분류의
대부분을 돌리는 Node 의 유일한 LLM 레그가 원래 MLX 였고 프롬프트도 거기에 맞춰져 있어서,
`foundationModels` 가 둘째인 건 MLX 서버가 없는 Mac — 대부분의 Mac 이 그렇고 Apple Intelligence 는
기본으로 있다 — 에서도 룰로 떨어지지 않고 LLM 답을 받게 하려고. 순서를 바꾸려면 다시 재야 한다:
평소 로드되는 MLX 모델, 두 레그가 모두 맞출 수 있는 예산, 룰 일치가 아닌 오너 라벨 정답. 두 데몬
모두 이 순서를 `shared/src/apme-classifier-rules.ts` 에서 읽으며(Swift 는 생성 미러), `api`/`openai`
는 배열의 원소가 아니라 **구조적으로 도달 불가**다 — 분류는 매 task 마다 조용히 도는 호출이라 유료
백엔드로 보내는 것 자체가 금지.

### `classifyRunSmart(store, runId)`

엔트리 포인트. rules → unknown이면 LLM → `{ signals, category, source }` 반환.

## Evaluation pipeline

### 카테고리별 평가 전략

APME의 핵심 결정: **카테고리마다 평가 방법이 다르다.**

```
┌─────────────────┬──────────────────┬────────────────────────────┐
│   카테고리       │  평가 타이밍      │   사용하는 레이어           │
├─────────────────┼──────────────────┼────────────────────────────┤
│ coding          │                  │                            │
│ refactoring     │  run-level       │ deterministic + llm_judge │
│ debugging       │  (세션 종료 후)   │ (카테고리별 루브릭)         │
├─────────────────┼──────────────────┼────────────────────────────┤
│ conversation    │  turn-level      │                            │
│ planning        │  (턴 직후)       │ llm_judge only             │
│ research        │  task-level      │ (결정론 레이어 없음)        │
│ review          │  (태스크 경계)   │                            │
├─────────────────┼──────────────────┼────────────────────────────┤
│ ops             │                  │                            │
│ multi_agent     │  run-level       │ deterministic + general    │
│ unknown         │                  │ rubric fallback            │
└─────────────────┴──────────────────┴────────────────────────────┘
```

### Layer 1 — Deterministic (코딩 run-level만)

`runDeterministic(run, cfg)` in `runner.ts`:

1. `detectLanguage(projectPath)` — `package.json` → typescript, `.xcodeproj` → swift, `build.gradle*` → kotlin
2. `hasChanges(run)` — git diff 확인. 변경 없으면 skip (stale baseline 방지)
3. 명령 실행 (`spawn('sh', ['-c', cmd])`) — 각 단계별 timeout, exit code 캡처
4. 기본 명령: TS(`pnpm lint/build/test`), Swift(`xcodebuild test`), Kotlin(`./gradlew testDebugUnitTest`)
5. 결과 → `evals` 테이블에 `layer='deterministic'`, `score=0|1`

Node 데몬에서 Layer 1을 실행하려면 `apme.deterministic.enabled`를 `true`로 설정하고,
`apme.deterministic.trustedProjectRoots`에 실행을 허용할 프로젝트의 절대 경로를 추가한다.
목록은 프로젝트 루트와 정확히 일치해야 하며 하위 프로젝트는 따로 등록한다.
`commands.typescript.test` 등으로 언어별 명령을 지정할 수 있다.

### Layer 2 — LLM Judge (G-Eval)

`shouldJudge(cfg.judge, layer1Passed)` 게이트 후 실행:

1. `store.getCurrentRubric(run.taskCategory)` — 카테고리별 루브릭 선택, 없으면 `general` fallback
2. `buildJudgePrompt()` — 루브릭 prompt + task_prompt + git diff + deterministic 결과 + 메타데이터
3. `callJudge()` — 백엔드 분기:
   - `mlx` → `http://127.0.0.1:8800/v1/chat/completions` (OpenAI-compatible, **기본값**)
   - `foundationModels` → `http://127.0.0.1:port/apme/judge/foundation-models` (Swift daemon 경유 Apple Intelligence, App Store 빌드 전용)
   - `openclaw` → `http://127.0.0.1:18789/chat` (Gateway 라우팅, 보조)
4. `parseJudgeJson()` — JSON 추출, 0-10 스케일 자동 정규화, 코드펜스 관용
5. 결과 → `evals` 테이블에 `layer='llm_judge'`, 카테고리별 axis metrics (예: debugging → `diagnosis/fix_quality/verification/overall`)

게이팅 기본값: `sampleRate: 1.0` (모든 run 평가), `onlyWhenDisagreement: false`. 로컬 MLX라 비용이 0이므로 전수 평가가 기본. 필요 시 축소 가능.

### 판정 응답 유효성과 서빙 재현

MLX와 OpenAI 호환 응답은 **양 데몬 모두** `choices`가 비어 있지 않은 **배열**이어야 하고,
content 는 비어 있지 않은 문자열이어야 한다. 빈 문자열·공백·content 누락·`choices` 부재는
실패다. `finish_reason=length` 는 본문이 **닫힌 JSON 객체를 하나도 담고 있지 않거나, 마지막으로
닫힌 객체 뒤에 닫히지 않은 `{` 가 남아 있을 때** 거부한다 — 두 번째 조건은 아래의 모호성
규칙이 볼 수 없는 경우다. 추론 모델이 `<think>{"overall":0.5}</think>` 를 닫고 나서 진짜
`{"overall":0.9…` 를 쓰다 잘리면 닫힌 구간이 **하나뿐**이라 모호해 보이지 않고 초안이 점수가
된다
(순수하게 **구조적** 질문이다 — "파싱되는가"가 아니다. 두 데몬의 JSON 파서는 관대함이
다르다: 실측상 Swift `JSONSerialization` 은 Gemma 4 가 뱉는 trailing comma 를 받아들이고
Node `JSON.parse` 는 거부한다. 그렇게 물으면 데몬마다 답이 갈리는데, 균형 스캐너는 양쪽이
동일하므로 이 질문은 갈리지 않는다)
— 객체가 닫혔다면 그것이 완성된 판정이고 닫는 중괄호 뒤에 모델이 더 쓴 것은 판정의 일부가
아니다. 반대로 객체 도중에 잘린 본문은 애초에 파싱되지 않으므로 `parseJudgeJson` 이 같은
케이스를 이미 거부한다. 잘림 검사는 실패 사유를 "잘렸다"고 말할 수 있게 하려고 남아 있다
(#286). 실측: gemma-4-26b 는 일부 프롬프트에서 `summary` 문자열 안에서 같은 문장을 반복하다
800토큰 상한에 닿고 객체를 끝내 닫지 않는다 — 이것이 이 규칙이 거부해야 하는 본문이다.

본문에서 객체를 꺼내는 방식도 양 데몬이 같아야 한다. Node 는 첫 `{`부터 **마지막** `}`까지
집는 greedy 정규식이었고 Swift 는 균형 스캐너였다 — 판정 뒤에 중괄호가 든 산문이 붙으면
한쪽만 거부한다. 잘린 본문을 받아들이기 시작하면 "닫는 중괄호 뒤의 텍스트"가 바로 그
경로이므로 Node 도 균형 스캔을 먼저 쓴다. 다만 키의 여는 따옴표가 빠진 본문은 문자열
추적 자체가 어긋나므로(그래서 `repairJudgeJson` 이 있다) greedy 구간을 두 번째 후보로
남긴다. 응답 게이트는 `shared/apme-judge-response-vectors.json`을, Anthropic `api` 레그는
`shared/apme-judge-api-response-vectors.json`을 Vitest와 macOS XCTest 에서 함께 재생한다
(`api` 레그는 SDK 를 통해서만 도달하므로 자기 벡터 파일이 없으면 규칙을 지워도 양쪽
스위트가 초록이었다). JSON 파싱·루브릭 검증은 그 다음 단계다.

여러 객체 중 **무엇이 판정인지는 위치가 아니라 `overall` 필드로 정한다.** 균형 스캔은
파싱 가능한 구간을 늘리므로 "먼저 파싱되는 것"은 안전한 규칙이 아니다 — 로컬 추론 모델이
답 앞에 스크래치패드 객체를 뱉으면 그걸 점수로 저장한다. `overall` 을 가진 구간이 둘 이상이면
**모호**로 보고 null(=시끄러운 실패)로 떨어뜨린다. eval 에 들어간 틀린 점수는 건너뛴 것보다
확실히 나쁘다. 벡터 파일의 `accepted` 는 전송 게이트, `verdict`(생략 시 `accepted` 와 동일)는
그 뒤 파서가 판정을 내야 하는지를 뜻한다 — 게이트는 통과시키고 파서는 거부해야 하는 본문은
이 두 축이 없으면 고정할 수 없다.

판정 요청은 **`response_format: {"type":"json_object"}`를 보낸다**. 프롬프트가 JSON을
요구하고 러너가 JSON으로 파싱하는데 서버에는 아무것도 요구하지 않던 상태였고, 모델이
객체를 산문으로 감싸면 판정 불가 → 재시도 → 30분 park 가 반복된다(실측: 한 task 가
3시간에 6회, 9/3 이후 17회 park 되고 끝내 판정되지 않았다). 이 필드는 보편적이지 않아
일부 OpenAI 호환 서버는 400/422로 거부하는데, 그런 서버가 판정 자체를 잃으면 안 되므로
**거부 시 필드 없이 그 요청 안에서 1회 재시도**한다 — 그리고 아무것도 기억하지 않는다
(#299 item 1, 2026-09-10). 401·429·5xx는 필드 거부가 아니므로 그대로 올린다(재시도하면
인증 실패가 같은 실패 뒤에 숨는다). MLX의 context overflow 400은 기존대로 프롬프트를
압축해 재시도하며 JSON 모드를 유지한다.

이전 판은 엔드포인트별로 "이 서버는 `response_format` 을 거부한다"를 기억해 프로세스 수명 동안
다시 보내지 않았다. 그 기억을 지운 이유는 `repetition_penalty` 절(위)과 같다 — 어느 필드가
원인인지 한 번의 400/422 만으로는 모호한 채 기록이 남았고, 그 모호함이 4번 연속 적대적 리뷰
라운드에서 결함을 냈으며, 지키려던 서버(정말로 `response_format` 을 거부하는 서버)는 이
저장소의 실측에 한 번도 나타나지 않았다. 남는 비용은 엄격한 서버 하나당 매 호출 1회 추가
요청뿐이고, 그런 서버가 없으면(실측상 유일한 경우) 비용도 없다.

**이 JSON 모드 사다리는 이제 두 데몬 모두에 있다(#299 item 1로 해소).** `apple/` 은
`response_format` 을 아예 보내지 않던 쪽이었지만, 지금은 `ApmeJudgeMlx.judge`(penalty →
JSON 모드 순으로 버림)와 `ApmeJudgeOpenAI.judgeThrowing`(JSON 모드만 버림) 양쪽에 같은
per-request 재시도가 있다 — 기억이 없으니 이식할 상태도 없다: Node 의 `Set<url>` 을 그대로
옮기는 대신, Swift 도 처음부터 "요청마다 새로 판단"으로 맞췄다.

`apme.judge.reasoningEffort`는 **OpenAI 호환 백엔드 전용 선택 옵션**이다.
`none | low | medium | high | max`를 `reasoning_effort`로 전달하며 생략하면 서버 기본값을
유지한다. 지원 여부는 서버·모델에 달려 있다. #286 이후 두 데몬 모두 이 값을 전달한다 — 같은
설정 파일을 읽는 이상 한쪽만 무시하면 사용자가 `none` 으로 막으려던 thinking 토큰이 1,024 캡을
먹고 `finish_reason: "length"` 로 돌아온다. 공통 응답 유효성 규칙과 백엔드별 조절 옵션은
계속 구분한다.

개발용 재생 도구는 데몬을 시작하지 않고, 사용자가 준비한 일관된 SQLite 스냅샷의
**사본에만** 판정을 저장한다. WAL 사용 중인 DB 파일만 복사하지 말고 SQLite backup으로
`fixture.sqlite`를 준비한다. `selection.json` 형식은
`[{"case":"AD01","taskId":"<snapshot task id>"}]`이며, 원문·DB·응답은 저장소 밖에 둔다.
`boundaries.json`은 `[{"case":"INPUT12K","prompt":"<synthetic prompt>"}]` 형식이다.

```bash
pnpm build
BENCH_PROFILE=mlx-baseline-01 BENCH_SERVER_REVISION='<server commit + model digest + context/cache settings>' \
  node scripts/apme-serving-normalized.mjs /absolute/private/fixtures mlx
# 비정규화 요청/프롬프트 캡처: apme-serving-replay.mjs PRIVATE_DIR capture|mlx|ollama
# 입력 경계: apme-serving-boundary.mjs PRIVATE_DIR mlx|ollama
```

정규화는 출력 800·온도 0·top_p 1·seed 42·추론 끔을 요청하고, 최초/즉시 반복/전체 재방문을
기록한다. 서버가 요청 옵션을 실제로 적용했는지는 서버 계측으로 별도 확인해야 한다.
`manifest.json`에는 소스 커밋과 작업 트리 상태, 실제 bridge/shared 빌드 해시, 스크립트·입력
해시, Node 버전, 서버 식별 설명이 들어간다. 조건이 달라지면 새 프로필을 요구하고 기존
성공·실패·중단 결과를 덮어쓰지 않는다. 결과 없는 `.started.json`은 중단 시도다. 모델 이름은 과거 실험의 명시적 고정값이다.
다른 모델로 실험하면 스크립트 변경과 서버 모델 digest를 함께 기록해야 한다.

2026-09-06 기록상 기본 MLX와 추론을 끈 Ollama는 각각 30/30 저장에 성공했다.
APC 기본과 APC 24개+JSON object는 각각 27/30이었고, 초기 중단 19회도 보존했다.
이는 **서빙 완료율**이다. 판정 정확도·동등성의 근거로 사용하지 않는다. 운영 MLX 선택과
실패 사례의 상세 근거는 DEVELOPMENT_LOG의 같은 날짜 두 실험 항목에 유지한다.

다음 품질 비교는 고정 입력·루브릭 버전과 사람이 확인한 기준 판정을 먼저 준비한다.
완료율/형식 유효성, 사람과의 축별 일치·오판, 반복 편차, 지연·토큰·비용을 각각 보고한다.
과거 자동 점수는 정답으로 취급하지 않고, 누락·변경된 응답이 있는 작업은 기준셋에서
구분한다. 이 기준셋과 품질 비교는 아직 완료되지 않았다.

관측 검증도 평가의 선행 조건이다. SubagentStart와 PERM의 라이브 근거는
DEVELOPMENT_LOG의 `2026-09-06 — PERM 후속 라이브 감사`에 있다. 내부 Claude fork의 Stop을
Agent 실행으로 세지 않으며, 사용량 복구용 CLI 호출은 도구·훅·세션 저장을 비활성화해
사용자 작업의 관측과 평가에 섞이지 않게 한다.

### Turn-level judge (`runner.enqueueTurn`)

비코딩 카테고리 (conversation/planning/research/review)는 턴 완료 직후 즉시 평가:

1. `enqueueTurn({ runId, turnId, category })` 호출 — wireAgentApme에서 `chat_response`마다 트리거
2. 카테고리별 루브릭 선택 (없으면 `conversation` fallback)
3. Judge 입력: turn prompt + response만 (전체 diff 없음)
4. `evals` 테이블에 `layer='turn_judge'`, `turn_id` 연결
5. `onResult()` 콜백 → `apme_eval` WS 브로드캐스트 → 대시보드 Turn 카드에 즉시 표시

### Task-level judge (`runner.enqueueTask`)

`TodoWrite all-completed`, `/clear`, 세션 종료 등의 boundary signal이 감지되면 Task 단위로 묶어서 평가:

1. `enqueueTask({ runId, taskId, category, boundarySignal })` 호출
2. 턴들을 모아 `task_rollup` 루브릭 (없으면 카테고리/general) 적용
3. 턴 텍스트들을 묶어 Judge 에 전송
4. `evals` 테이블에 `layer='task_judge'` 기록 및 `tasks` 테이블에 `compositeScore`, `summary` 업데이트
5. `onResult()` 콜백 트리거

### Outcome & composite score

`outcome.ts`:

**Non-coding** (conversation/planning/research/review): 응답 캡처 여부로 판정 — turns.response가 있으면 `committed` (score 1.0), 없으면 `abandoned`.

**Coding**: git 상태 + 커밋 이력 기반:

| Outcome | Score | 조건 |
|---|---|---|
| `committed` | 1.0 | gitAfter != gitBefore + 커밋 존재 |
| `ab_winner` | 1.0 | A/B 테스트 승리 |
| `iterated` | 0.6 | 여러 번 시도 후 종료 |
| `exploratory` | 0.5 | 변경 있으나 커밋 안 함 |
| `pending` | 0.5 | 진행 중 |
| `interrupted` | 0.3 | 사용자 중단 |
| `abandoned` | 0.2 | 변경 없음 |
| `ab_loser` | 0.1 | A/B 테스트 패배 |

**Composite score** (`outcome.ts`):

```
composite = 0.40 × outcomeScore
          + 0.40 × judgeScore (overall)
          + 0.15 × efficiencyScore
          + 0.05 × vibeScore
```

`efficiencyScore`는 `tokensPerChange`, `costPerChange`, `timeToCompleteSec`, `toolEfficiency`로 산출.

## Rubric auto-tuning — 설계만 있고 **미구현** (2026-08-06 확인)

> **경고**: 이 절은 오랫동안 구현된 기능처럼 서술돼 있었으나, `bridge/src/apme/tuner.ts` 도 `ApmeTuner` 도 `shouldRetune()` 도 `POST /apme/tune` 도 저장소에 존재하지 않는다. 설계 스케치로만 읽을 것.
>
> **실제로 있는 것**: `rubrics` 테이블의 버전 관리(`parentVer` 링크 포함)와 카테고리별 루브릭 seed, `vibe_feedback` 수집(`POST /apme/vibe`), 현재 루브릭 조회(`GET /apme/rubric/current`). 즉 튜너가 읽고 쓸 **저장 구조는 준비돼 있고, 튜너 루프만 없다.**
>
> **없는 것**: disagreement 감지, meta-prompt 제안, shadow-eval, 자동 accept/reject, 자동 실행 트리거, 그리고 그것을 켜고 끄는 `apme.autoTune` 설정(어떤 로더도 읽지 않는다).

구현한다면 이런 모양이었다 — OPRO(Optimization by PROmpting) 스타일:

1. **Disagreement detector**: 최근 30개 run에서
   - `tests_pass=1 ∧ judge.overall<0.5` (false negative)
   - `tests_pass=0 ∧ judge.overall>0.8` (false positive)
   - `vibe=reject ∧ judge.overall>0.8` (judge 과대평가)
   - `vibe=approve ∧ judge.overall<0.4` (judge 과소평가)
2. **Baseline correlation**: `evals.overall` ↔ `vibe_feedback.verdict` 간 Pearson 상관 계산
3. **Meta-prompt**: 현재 루브릭 + disagreement 샘플을 judge 백엔드에 보내 새 `prompt` + `weights` 제안
4. **Shadow-eval**: 제안된 루브릭으로 같은 샘플을 재채점, vibe와의 상관이 개선되었는지 비교
5. **Accept/reject**: 상관 개선 > 0.05 시 `rubrics` 테이블에 새 버전 append (`parentVer` 링크). 미개선 시 폐기 + 로그

자동 실행 조건도 같은 설계의 일부였다: vibe correlation < 0.4 이면 재튜닝, 단 disagreement 샘플 최소 3개. 위 경고대로 이 트리거 역시 코드에 없다.

## Reference judge (2026-10-18)

로컬 judge 의 판정을 믿지 않고 잰다. 2026-10-16 포지션 워크숍 결정 ⑪ — "`codex exec` 로 구동하는 고급 모델을 reference judge 로, 로컬 judge 와의 agreement 지표, 그리고 불일치로 루브릭을 고치는 OPRO 루프. 사람 레이블은 reference 를 보정할 뿐" — 의 앞 두 조각이다. OPRO 루프는 아직 없다(위 절). `agentdeck apme reference-judge` 가 판정하고 `agentdeck apme agreement` 가 보고한다. 명령 표와 옵션: [cli.md § Evaluation](cli.md#evaluation-apme).

**같은 프롬프트.** 로컬 판정이 끝난 task 의 판정 요청을 `buildTaskJudgeInput` 으로 다시 만든다 — `runTaskEval` 이 판정 요청을 만드는 바로 그 함수다. 두 judge 가 다른 프롬프트를 봤다면 agreement 는 judge 가 아니라 프롬프트를 잰다. `apme-reference-judge.test.ts` 가 라이브 judge 에 전달된 문자열과 같음을 고정한다. 다른 점은 송출 전 마스킹뿐이고, 마스킹은 **필드마다 잘라내기 전에** 한다(`buildTaskJudgeInput` 의 `field` — 턴의 프롬프트·응답, 도구 입력·오류, 서브에이전트 요약). 잘린 뒤에 가리면 credential 이 자기를 알아보게 하는 모양을 잃는다: 1,500자 필드에서 잘린 PEM 키에는 END 줄이 없다. 그 뒤 프롬프트 전체를 한 번 더 훑는다. 로컬 judge 의 프롬프트는 바이트 그대로이고 `prompt_sha` 는 그 해시다. 가리는 것: 이 머신의 페어링 토큰(서빙 중인 것 + accepted ring) 그대로; PEM private key 블록(END 줄이 없으면 그 필드 끝까지); `redactSecrets` 의 접두사; `sk-`, `AKIA`, `npm_`, `AIza`, `xox?-`, GitHub(`gh[oprsu]_`, `github_pat_`), Hugging Face(`hf_`), JWT; 레이블 붙은 값 — `Authorization:` 헤더(`Basic`·`Bearer`·`token`), 대소문자 무관 `bearer`, URL 의 `user:password@`(scheme·host 는 남긴다), 이름이 secret 을 말하는 할당·플래그(`DB_PASSWORD=…`, `"api_key": "…"`, `--password …`, z.ai 의 `ANTHROPIC_AUTH_TOKEN=<hex>.<alnum>`). **best effort 다** — 이 모양 어디에도 들지 않는 credential(레이블 없는 임의 문자열, 일반 단어 비밀번호)은 그대로 나간다. 마스킹이 필드를 줄이면 로컬 judge 에게서 잘려 나간 뒷부분이 reference 에게는 보일 수 있다; dry run 이 task 마다 마스킹 수를 보여준다. 커밋 해시와 UUID, 그리고 secret 을 이름만 말하는 코드(`getToken()`, `password: string`, `max_tokens`, `TOKEN_TYPE=bearer`)는 남긴다 — judge 가 증거로 읽는다.

**`codex exec` 호출.** 사용자 자신의 Codex 로그인으로 부르니 API 키가 없다. 플래그마다 이유가 있다:

| 플래그 | 이유 |
|---|---|
| `--ephemeral` | rollout 을 쓰지 않는다 — AgentDeck 의 Codex rollout reader 가 judge 를 세션으로 보지 않는다 |
| `--ignore-user-config` | `~/.codex/config.toml` 에는 AgentDeck 자신의 Codex 훅이 있다. 읽히면 judge 가 데몬에 Codex 세션으로 보고되고 APME run 이 열린다(2026-10-01 headless 홍수). 사용자의 model/effort 기본값도 빠지므로 `-m`/`-c model_reasoning_effort` 로 넘긴다 — 모델 기본값은 같은 파일의 최상위 `model` 을 직접 읽는다 |
| `-s read-only`, 빈 임시 `-C` | 스키마 파일은 그 디렉터리 밖에 둔다. read-only 는 쓰기만 막는다 — 읽기는 아래 두 행이 막는다 |
| `--disable` × 16: `shell_tool` `unified_exec` `shell_snapshot` `code_mode_host` `view_image` `apps` `plugins` `browser_use` `computer_use` `image_generation` `multi_agent` `skill_search` `tool_suggest` `sleep_tool` `goals` `hooks` (`REFERENCE_DISABLED_FEATURES`) | 모델에게 도구가 없다 — 비교 대상인 로컬 judge 에도 없다. 파일을 읽거나 서브에이전트에 물어 낸 판정은 프롬프트보다 많이 본 판정이고, 그런 호출 하나하나가 로컬 데이터가 머신 밖으로 나가는 길이다. `code_mode_host` 를 끄면 code mode 는 fail closed. `hooks` 는 `--ignore-user-config` 의 이중 잠금. 모르는 기능 이름은 `codex exec` 가 거부하므로, 이름이 바뀐 기능은 켜진 채 도는 대신 호출이 실패한다 |
| `-c web_search=disabled` | 웹 검색은 기능이 아니라 설정이고 `--ignore-user-config` 아래에서도 기본으로 켜져 있다. 모르는 `-c` 키는 경고만 내고 무시되므로, "unrecognized configuration" 경고가 나온 실행의 판정은 버린다(`isolationBreach`) |
| `--output-schema` | 루브릭의 `Return strict JSON` 템플릿에서 만든 strict schema(`verdictSchemaFromRubric`) — 로컬 judge 가 요청받은 축 그대로 답하게. 템플릿을 못 읽으면 스키마 없이 부르고 `parseJudgeJson` 이 판정한다 |
| `--json`, 프롬프트는 stdin(`-`) | JSONL 이벤트: 마지막 `agent_message` = 판정, `turn.completed.usage` = 토큰. stdin 을 닫지 않으면 `codex exec` 는 영원히 기다린다 |

격리는 실측으로 확인했다(2026-10-18): 12회 호출 동안 새 rollout 0, 그 시간대에 시작된 APME run·turn 0. 도구 차단 후 4회도 rollout·shell snapshot·run·turn 모두 0.

도구 차단도 실측으로 정했다(codex-cli 0.160.1, "가능하면 직접 확인하라"는 합성 프롬프트). read-only 샌드박스인데도 모델은 `rg` 로 `/etc/hosts` 를 읽었고, 기본 설정에서는 웹 검색을 2회 했다. shell 만 끄면 code mode 의 `exec` 도구를 대신 두 번 불렀다. 이 호출은 `--json` 이벤트 어디에도 없고 `RUST_LOG=codex_core=info` 의 `ToolCall: exec` 로만 보였으며, 입력 토큰이 10k 에서 64k 로 늘었다. 위 전부를 끈 구성에서는 ToolCall 0, 요청 1회(10,015 토큰). 이벤트에 도구 item(`command_execution`, `web_search` …)이 하나라도 나오면 그 판정은 저장하지 않고 실패로 남긴다(`isolationBreach`). 이벤트에 안 보이는 호출은 감지가 아니라 차단(`code_mode_host` off)으로 다룬다.

**타임아웃과 중단은 프로세스 트리 전체를 멈춘다.** npm `codex` 래퍼는 네이티브 바이너리를 stdio 를 물려준 자식으로 띄우고 SIGINT/SIGTERM/SIGHUP 만 넘긴다. 그래서 래퍼만 SIGKILL 하던 첫 구현은 타임아웃 뒤에도 진짜 Codex 를 파이프를 연 채 남겨 두었다. POSIX 에서는 judge 를 자기 프로세스 그룹으로 띄우고(`detached`), 타임아웃이면 그룹에 SIGTERM, 2 s 뒤에도 남아 있으면 SIGKILL 을 보낸 다음 임시 디렉터리를 지운다. 그룹은 터미널의 Ctrl-C 를 받지 않으므로 `--run` 동안은 CLI 가 SIGINT/SIGTERM/SIGHUP 을 받아 같은 정지를 하고 끝난다(종료 코드 128 + 신호 번호). Windows 는 `taskkill /T /F` 를 먼저 — 트리를 뿌리부터 걸으므로 뿌리가 살아 있을 때 — 그다음 뿌리를 죽인다. stdout·stderr 는 스트림으로 디코딩한다(청크 경계에서 갈린 한글이 깨지지 않게).

effort 기본값은 `high` — 사용자 Codex 기본값이 `ultra` 여도 따르지 않는다. `ultra` 는 서브에이전트에 위임하는데 판정 하나에는 쓸모가 없다.

**저장.** `reference_evals` 테이블(위 Data schema). `evals` 가 아니므로 scorecard·outcome·Work 판 어떤 쿼리도 reference 판정을 제품의 판정으로 읽지 않는다. 실패한 호출(타임아웃 포함)도 행이다. 중단된 호출(Ctrl-C)과 시작조차 못 한 호출(`codex` 없음)은 행을 남기지 않는다 — task 에 대해 아무것도 말하지 않는다. 같은 (judge, 설계)에서 실패 행이 두 개인 task 는 재실행이 보내지 않는다(park; `--retry-parked` 가 다시 보낸다): 매번 실패하는 task 가 매 실행의 자리를 차지하지 않게. 실패가 세 번 연달아 나면 실행이 멈춘다 — 로그인 만료나 네트워크 장애는 모든 호출을 실패시키고, 그 실패 하나하나가 task 를 park 쪽으로 민다. 스키마 변경은 없다: 실패 행은 이미 있었다.

**표본.** `--since`(기본 30일 — `apme prune` 기본 창과 같아서 tool payload 가 아직 지워지지 않은 task 다) 안의 로컬 판정 task 위에서 균등하게, 순서는 (seed, task id) 해시. 재실행은 같은 설계에서 이미 판정했거나 park 된 task 를 건너뛰고 다음으로 간다. dry run 은 풀을 한 시각(`--until`, 기본 지금)의 상태로 읽는다 — 그때까지 닫힌 task, 각자 그때까지의 마지막 로컬 판정, 그때까지 판정·park 된 task 제외 — 그리고 그 시각과 뽑힌 목록의 digest 를 박은 `--run` 명령을 출력한다. 그 명령은 같은 풀을 읽으니 같은 목록을 뽑고, digest 가 다르면(그사이 task 가 다시 분류되거나 지워졌다) 아무것도 보내지 않는다(`--expect`). 그사이 판정·park 된 pick(같은 명령을 먼저 돌렸다)은 빠지고 다른 task 로 채우지 않는다 — run 은 dry run 이 보여준 목록의 부분집합만 보낸다. `--until` 없이 친 `--run` 은 그 순간의 풀에서 뽑는다. 다른 설계에서 판정한 task 는 건너뛰지 않는다 — 건너뛰면 그 task 가 이 설계의 표본에서 빠진다. 균등 순서 20·21번째가 fail 밴드 표본의 task 였으니, 건너뛰었다면 균등 표본이 fail 을 덜 셌을 것이다. `--local-band`·`--category` 는 표본을 좁힌다. `--project` 는 허용 목록이다 — 적은 프로젝트(Work 판의 `project_name`, 대소문자 무시)의 task 만 뽑으므로 나머지 프로젝트의 텍스트는 머신 밖으로 나가지 않는다. dry run 표에 task 마다 프로젝트가 나온다. 각 행은 자기 설계(`sample`: `uniform`, `local_band=fail` …)를 기록하고 보고서는 (judge, 설계)별로 따로 낸다 — 좁힌 표본의 MAE 는 모집단 추정이 아니라 그 조각의 값이고, `local_band=fail` 의 밴드 일치율은 로컬 fail 의 정밀도다.

**지표**(`apme agreement`): n, MAE(95% 부트스트랩 CI), bias = 평균(local − reference)(양수 = 로컬이 후함), Spearman(동점은 평균 순위), outcome 밴드 일치율과 Cohen's κ(`deriveTaskOutcome` 의 0.75/0.5 경계), confusion matrix, 정확히 0 또는 1 인 점수 비율, 로컬 judge 모델·카테고리별 분해, 가장 큰 불일치(양쪽 요약 + reference 의 missed). judge 태그(`codex:<model>@<effort>`)마다 따로 — 다른 모델·effort 는 다른 계기다.

**비용**(2026-10-18, `gpt-6-astra@high`): 호출당 중앙값 12 s. 입력 토큰은 Codex 자신의 고정분에 프롬프트를 더한 값이다. 고정분은 도구를 다 끈 지금 9.7–10.2k 이고, 도구가 켜져 있던 첫 측정에서는 15.7k 였다. 프롬프트는 한글 음절당 0.91 토큰, 그 밖의 문자당 0.28 토큰이다(실제 프롬프트 20개에 맞춘 값, 잔차 1.1k 이내). dry run 의 추정이 이 식이다(`estimateCodexInputTokens`). 첫 측정의 12 task 는 143 s 걸렸다.

### 첫 측정 (2026-10-18)

로컬 judge `mlx:gemma-4-26b-a4b-it-4bit`, reference `codex:gpt-6-astra@high`, 30일 창의 로컬 판정 task 996개.

| 설계 | n | 결과 |
|---|---|---|
| `uniform` | 12 | MAE 0.24(CI 0.10–0.43), bias +0.08(CI −0.14–+0.28), 같은 밴드 9/12, κ −0.09, Spearman −0.31. 로컬 점수 12/12 가 정확히 0 또는 1, reference 는 1/12 |
| `local_band=fail` | 8 | reference 가 fail 로 확인 2/8(정밀도 25%), 6건은 0.92–0.96 |

이 20건은 도구가 켜진 채 판정했지만 도구는 쓰이지 않았다. 20개 프롬프트를 다시 만들어 보니 `prompt_sha` 가 20/20 일치했고, 입력 토큰을 프롬프트 크기에 회귀한 잔차는 모두 −566…+1,018 토큰이다. 도구 호출에는 고정분(약 15.7k)을 다시 보내는 두 번째 요청이 필요하다. 웹 검색은 결과를 입력에 더한다(합성 프롬프트에서 2회에 +36k). 도구를 끈 뒤 균등 표본에 4건을 더했다(n=16): MAE 0.23(CI 0.12–0.36), bias +0.11(CI −0.07–+0.25), 같은 밴드 12/16, κ −0.07.

1. **로컬 judge 는 사실상 이진 판정이다.** 30일 창 996개 중 1.00 이 70.6%, 0.00 이 19.7%, 그 사이는 약 10%. gemma 전체 1,805건 중 1,311건이 1.0, 289건이 0.0이다. 앞선 Qwen3.6-35B 는 773건 중 218건만 1.0 이었다. 그래서 위의 κ 와 Spearman 은 측정이 아니라 동점의 산물이다 — 축이 거의 두 값뿐이면 순위 상관이 설 자리가 없다.
2. **로컬 fail 의 60% 가 한 배치의 오판이다.** 30일 창 로컬 fail(점수 < 0.5) 216건 중 130건이 2026-10-01 headless `codex exec` 이미지 배치다(그 배치 140건 중 130건 fail). 로컬 judge 의 이유는 매번 같다 — "DONE 만 답하고 실제 생성은 안 했다, tool 호출은 파일 복사를 시도했다". trajectory 는 imagegen skill 읽기 → 이미지 툴 호출 → `~/.codex/generated_images/…` 의 결과를 요청 경로로 `cp` → `DONE` 이다. 작업은 됐고, 증거는 로컬 judge 가 본 바로 그 프롬프트 안에 있다. reference 는 표본에 든 이 배치 7건을 전부 0.92–0.96 으로 뒤집었다. reference 가 확인한 fail 2건은 이 배치가 아니었다(광고 소재 교체를 거부한 opencode task 0.22, `<task-notification>` 만 있는 task 0.40).
3. **사용자 작업이 아닌 task 가 판정 풀에 있다.** 첫 프롬프트가 `<task-notification>` 인 task 75건, Codex Desktop 백그라운드 스레드 98건(ambient suggestions 34건 09-21–09-29, composer suggestion 64건 10-10–10-17). 수집 단계 drop 규칙이 생긴 뒤에도 그 전 행은 남아 있다. 균등 표본 12건 중 1건(로컬 1.00, reference 0.30)이 composer suggestion 이었다.

**이 측정이 정하지 않는 것.** reference 는 정답이 아니다. 워크숍 결정대로 사람 레이블로 보정해야 하는데, `vibe_feedback` 은 run 단위라 task 단위 레이블 경로가 아직 없다. n 이 작다(CI 를 같이 읽을 것). 저장된 로컬 판정은 그 시점의 프롬프트로 만들어졌다 — 루브릭은 모든 판정이 같은 버전(3469)이지만, turn 응답 backfill 이나 payload prune 이 이후 프롬프트를 바꿨을 수 있다.

**후속.** (1) task-gradeability 가 `<task-notification>` 만 있는 task 를 거절하고, 이미 남은 Codex 백그라운드 스레드 판정을 `retractUngradeableVerdicts` 처럼 소급 철회 — 양 데몬 규칙이라 Node SSOT + Swift 생성 미러. (2) 이미지 배치 오판은 OPRO 루프의 첫 표적: 불일치 사례(이 테이블)로 루브릭을 고치고 같은 표본으로 재채점. (3) task 단위 사람 레이블 경로로 reference 보정.

## Daemon HTTP API

| Method | Path | Description |
|---|---|---|
| GET | `/apme` | 대시보드 HTML (inline SPA) |
| GET | `/apme/activity` | Swift/CLI 로컬 기록을 자동 중복 제거·병합한 간단한 에이전트 활동 요약 |
| GET | `/apme/runs?limit=&agent=&model=` | 최근 runs + evals + overallScore |
| GET | `/apme/run/:id` | 단일 run 상세 (steps, turns, per-turn evals, vibe) |
| GET | `/apme/tasks?limit=&offset=&agent=&session=&project=&category=&outcome=&state=&view=&sort=&q=` | **처리된 task 단위 전체 목록** (paged + faceted) — Work 판의 데이터 소스. `session`은 native `session_id` exact match이며, Work 행의 프로젝트·세션 칩 또는 Run/Task 상세의 **View session work** 버튼이 이 필터를 열어 한 세션의 모든 task를 한 번에 모은다(세션 538개 실측에서 거대한 전역 드롭다운 대신 문맥 안에서 진입). `view` = 라이프사이클 버킷(`attention`/`inprogress`/`judged`/`reported`/`orphaned`), `sort=attention` 은 Work 판 **전용** attention-first 정렬(기본은 순수 최신순 — graph/activity 등 다른 `listTaskPage` 소비자의 기존 계약). 응답에 `viewCounts`(탭 배지 — 행과 **같은 협소 필터**·같은 SQL 정의를 읽되 10초 TTL 캐시라 버킷 이동 직후 최대 10초 지연 가능)와 행별 `title`(`deriveTaskTitle`, `ownFirstPrompt` 전용)·`actionFold`(`foldActionCounts`)·`coordination`(dispatch/메시징 카운트)·`attention` 플래그 포함. 버킷 정의는 store 의 `TASK_VIEW_SQL`/`taskAttentionSql` 한 곳이고 attention 식은 `IFNULL(...,0)` — NULL 점수 행이 DESC 정렬에서 맨 뒤로 가라앉는 SQLite 함정 방지. attention 은 7일 최근성 창(`TASK_ATTENTION_WINDOW_MS`): 실측(2026-08-28)에서 무창 버킷이 1,519개 중 1,412개를 담아 트리아지가 아니라 아카이브였다. **양 데몬 서빙** (2026-08-29): Swift 데몬도 같은 목록 라우트를 서빙한다(`ApmeHttpRoutes` + `ApmeStore.listTaskPage`/`taskViewCounts` — 버킷 SQL 은 Node `TASK_VIEW_SQL`/`taskAttentionSql` 과 표현식 단위로 맞춘 미러, `ApmeTaskBoundaryTests.testListTaskPageBucketsAndViewCounts` 가 배지=행 일치를 고정). 행 강화(`title`/`actionFold`/`coordination`)는 생성 미러 `TaskTitleRules`/`ActionFoldRules`(`pnpm generate-apme-display-rules`, 공유 벡터 파일 리플레이)로 계산한다. 번들 대시보드(`apple/AgentDeck/Resources/apme-dashboard.html`)는 손복사 스냅샷이 아니라 `apmeDashboardHtml()` 의 생성 미러다 — `pnpm generate-apme-dashboard`, drift 는 `apme-dashboard-html.test.ts` 가 바이트 단위로 게이트(손복사 시절 31KB 스냅샷은 Work 판이 통째로 빠진 채 App Store 로 나가고 있었다). 구식 데몬이 목록 라우트를 모르는 경우만 대시보드가 라벨된 상태("Task list unavailable")로 강등된다 |
| GET | `/apme/tasks/:id` | 단일 task 상세 — task row + run context + turns + evals + SessionSample |
| GET | `/apme/graph?limit=&minHubDegree=&turns=&files=&agent=&project=&category=` | 행 저장소의 property-graph 투영 (nodes/edges/stats) |
| GET | `/apme/scorecard` | `v_model_scorecard` |
| GET | `/apme/categories` | `v_category_scorecard` |
| GET | `/apme/samples` | sample-granularity 스코어카드 (Pareto 입력) |
| GET | `/apme/pareto` | (quality, cost) frontier + dominated 분할 |
| GET | `/apme/judge/detect` | 로컬 추론 서버 자동 탐지 (Ollama / LM Studio / MLX) |
| GET | `/apme/rubric/current` | 현재 활성 루브릭 (general) |
| POST | `/apme/vibe` | `{ runId, verdict, note? }` |
| POST | `/apme/recommend` | `{ taskKind?, budgetUsd?, preferLocal? }` → top-3 후보 |

라우트 표는 `bridge/src/apme/http.ts` 의 실제 분기와 1:1이다. 예전에 실려 있던 `POST /apme/tune` 은 구현된 적이 없어 삭제했다(위 auto-tuning 절 참고).

모든 응답은 JSON 이고 `Access-Control-Allow-Origin` 은 없다. 같은 머신에서 온 GET 은 어떤 페이지가 보냈든 로컬 신뢰를 유지하므로, 그 헤더가 있으면 사용자가 연 아무 웹 페이지나 프롬프트·task 제목·판정을 읽는다([docs/daemon.md § LAN security model](daemon.md#lan-security-model-issue-145)). 대시보드는 같은 출처의 `/apme` 에서 서빙되므로 CORS 가 필요 없다. APME 미초기화 시 503.

### Unified activity projection

`/apme/activity`의 안정 계약은 `agentdeck-activity/v1`이다. 각 데몬은 자기 APME SQLite만
읽고, 상대 데몬의 DB나 App Store 컨테이너를 직접 열지 않는다. CLI가 Swift 리스너를
인계받기 직전과 Swift가 외부 CLI 데몬을 관찰하는 동안, 인증된 loopback HTTP로 최대
500개의 작은 파생 행만 교환해 각 데이터 디렉터리의 삭제 가능한
`apme-peer-activity.json` 캐시에 보관한다.

동일 행은 agent + native session + task index + 정규화한 첫 프롬프트의 SHA-256 기반
`originKey`를 만든다. 키가 같아도 시간 구간이 겹치거나 5분 이내로 맞닿아야 합치며,
구버전/인계 조각 역시 같은 agent/session/task index와 같은 시간 조건을 모두 만족할 때만
보수적으로 합친다. 애매하면 별도 행으로 둔다. 숫자는 합산하지
않고 더 완전한 쪽의 최대값을 택해 이중 계측을 부풀리지 않는다. 표시하는 사용 시간은
task 벽시계가 아니라 닫힌 turn 실행 구간의 합이며, 현재 실행 중인 turn만 현재까지
누적한다. 따라서 사용자가 응답을 읽거나 다음 프롬프트를 고민한 시간은 제외된다.

## WS protocol additions

`shared/src/protocol.ts`:

**Bridge → Client (BridgeEvent)**:
- `ApmeEvalEvent` — run 평가 완료 시 broadcast (`type: 'apme_eval'`, `run: ApmeRunSummary`)
- `ApmeScorecardEvent` — 모델 스코어카드 갱신 (`type: 'apme_scorecard'`, `scorecards[]`)
- `ApmeRecommendationEvent` — 모델 추천 결과 (`type: 'apme_recommendation'`, `candidates[]`)
- `eval_result` timeline entry — 별도 브로드캐스트 없이 `BridgeTimeline` 스냅샷으로 확산

**Client → Bridge (PluginCommand)**:
- `ApmeVibeFeedbackCommand` — 사용자 vibe check (`type: 'apme_vibe'`, `runId`, `verdict`)
- `ApmeRecommendCommand` — 추천 요청

### Device rendering

`eval_result` timeline entry는 모든 디바이스가 동일한 시각적 언어로 렌더링:

| Device | 렌더링 |
|---|---|
| Stream Deck | ★ amber (score별 색상 override: 녹색 ≥70%, 앰버 ≥40%, 레드 <40%) |
| Apple (SwiftUI) | `ledAmber` LED row, `EVAL` 라벨 |
| Android (Compose) | `LEDAmber`, `EVAL` 태그 |
| ESP32 | `TLToolReq` 섹션에 `@` prefix + 축약 텍스트 |
| TUI dashboard | terrarium timeline strip |

공통 경로: `bridge/src/plugin/renderers/timeline-renderer.ts` (`evalScoreColor`).

### Task hierarchy rows — one-row-per-task render contract (2026-07-19)

`task_start`/`task_end` timeline 행은 **데이터 계층에서는 쌍으로 유지**되지만
(스피너 정지, judge 결과 upsert 매개체, orphan reaper 합성 대상), 렌더링은
태스크당 **헤더(`task_start`) 한 행**뿐이다. 헤더는 매칭 closure(`task_end`,
같은 `taskId`)를 접어 넣는다: judge 요약이 "Task N" 제목을 대체하고, closure
라벨("Session end · 2 turns · 6m 5s")이 칩으로, score/outcome 배지가 함께
렌더된다. eval payload 없는 bare 태스크(리퍼 합성 `interrupted` closure 포함)는
아무 행도 남기지 않는다 — 타임라인은 실제 턴의 activity log로 유지된다.

SSOT: `shared/src/timeline-task-display.ts` (`timelineShouldRenderTaskRow` /
`timelineTaskClosure` / `timelineTaskHeaderDisplay`). 미러: Apple
`TimelineStripView.swift`, Android `TimelineDisplay.kt`+`TimelineStrip.kt`,
TUI `renderer.ts`. 글랜스 표면(ESP32 카드/티커, 양 데몬의
`lastEventText` milestone 선정)은 task 행을 아예 제외하고 turn 행만 쓴다.

### 태스크 이름 — intent 제목 + judge 요약의 우선순위 (2026-08-28)

`task_start.raw` 는 더 이상 `Task N` 이 아니다. 승격 시점에 태스크의 **첫 user
prompt** 에서 제목을 파생한다 — SSOT `shared/src/task-title.ts`
(`deriveTaskTitle`). 규칙: 마크업으로 **시작하는** 프롬프트는 기계 주입이므로
통째로 null(내부 본문을 제목으로 승격하지 않음), 그 외 첫 줄 중 ASCII 슬래시
**명령**(경로 `/Users/...` 는 명령이 아님 — 두 번째 `/` 로 구분)·마크업·코드
펜스가 아닌 줄, 마크다운 장식 제거, **72 code point** 캡(모든 인덱스 연산이
code point — UTF-16 단위 금지), 4 미만이면 null → `Task N` 폴백.

**한 줄 슬롯의 우선순위는 judge 요약 > intent 제목** (`timelineTaskHeaderDisplay`
2026-08-28 계약 플립): 타임라인 행이 갖는 유일한 한 줄에서 outcome 문장이
intent 를 이긴다 — intent 제목은 판정 전(그리고 영원히 미판정인 대다수)의
공백을 채운다. 미러 3곳(Swift `TimelineStripView`, Kotlin `TimelineDisplay`,
TUI=shared 직수입)과 Work 판 라벨이 같은 우선순위를 쓴다.

파생 구현은 Node(`shared/src/task-title.ts`)와 Swift
`ApmeCollector.deriveTaskTitle` 손 미러 두 곳이지만, 패리티는 산문이 아니라
**공유 벡터 파일** `shared/task-title-vectors.json` 이 고정한다 — vitest 와
XCTest 가 같은 파일을 리플레이하므로 한쪽만 고친 규칙 변경은 반대쪽에서
빨간불이 된다. `/apme/tasks` 의 `title` 은 태스크 **자신의** 첫 턴 프롬프트
(`ownFirstPrompt`)에서만 파생한다 — run 프롬프트 폴백을 쓰면 분할된 run 의
태스크 2+가 태스크 0 의 의도로 이름 붙는다.

### 범용 idle-gap 경계 (2026-08-28)

claude-code/codex 는 명시적 경계(`/clear`·manual·session_end)뿐이어서 유일한
암묵 종결이 30분 orphan reaper 였다 — 실측: codex 태스크 **289/289 (100%)**
가 `orphaned`, 평균 2.4시간 열려 있다가 10%만 judge 도달(open-task eval
starvation). collector 가 이제 **turn 종료(closeTurn)에 15분 타이머**를 걸고
새 turn 이 열리면 해제한다(`AGENT_IDLE_GAP_MS`, 측정 근거: 실제 turn 간격의
96%(claude)/87%(codex)가 15분 미만이고 그 위는 대부분 리퍼의 30분도 넘겨 이미
분할되던 구간). 에이전트 무관 범용 — OpenClaw/OpenCode 는 어댑터 소유 90초
타이머(명시적 idle 이벤트 기반)가 먼저 닫고, 이 타이머는 활성 태스크가 없어
no-op. Swift 데몬의 기존 `idleGapSec`(1800→900)도 같은 값으로 정렬(응답 후
arm, min-turn-age 가드 포함 — arm 지점은 다르지만 상수는 한 사실). 게이트:
`bridge/src/__tests__/apme-idle-gap-and-title.test.ts`.

### 재시작 채택은 임시이고, 턴은 에이전트 자신의 기록으로 닫힌다 (2026-09-03)

`rehydrateOpenRuns` 가 열린 run 을 다시 채택한 뒤 남은 구멍 넷을 라이브 창(재시작 2026-09-02
23:40Z 포함 3일)에서 실측해 닫았다.

- **채택은 세션이 말하기 전까지 임시다.** 채택된 run 은 `isLiveRun` 이 영원히 참이라 reaper 가
  건너뛰었고, 데몬이 꺼진 사이 끝난 claude 세션의 열린 턴은 Stop 도 idle 타이머(턴 종료에만
  arm)도 없이 아무도 닫지 않았다 — 두 run 이 재시작 후 17시간째 열려 있었다. 첫 훅이 오기
  전까진 `rehydratedSessions` 에 남고 `isLiveRun` 은 거짓 → 2시간 reaper 가 가져가며
  `releaseRun` 으로 메모리 엣지도 함께 버린다(닫힌 행에 후속 턴을 쓰지 않도록).
- **에이전트 자신의 기록이 그 턴을 닫는다.** rehydrate 시 codex 는 rollout, claude 는 transcript
  (`claudeTurnCompletionSince` — `~/.claude/projects/<cwd-slug>/<sid>.jsonl`, slug 추측 후 전체
  스캔)를 읽어 `end_turn` 이면 그 기록의 시각에 응답과 함께 `synthetic_stop`, `stop_sequence`
  면 `aborted`, 인터럽트 마커면 `interrupted` 로 닫는다. 꼬리가 `tool_use` 면 아무 주장도 하지
  않는다(세션이 살아 있을 수 있다). `closeTurn(…, endedAt)` 은 데몬이 꺼져 있던 시간을 누구의
  턴 길이에도 넣지 않는다.
- **codex 의 next_prompt 는 대부분 유실이 아니었다.** 7일간 next_prompt 로 닫힌 codex 턴 23건을
  rollout 으로 재조사: 16건은 완료 응답이 있었고(Stop 만 유실), 2건은 API 오류(`task_complete.
  error` — Codex 는 이때 Stop 을 아예 안 쏜다), 5건만 흔적 없음. 다음 프롬프트가 열릴 때
  `codexCompletionProbe` 로 같은 판정을 내려 응답·Codex 의 종료 시각과 함께 `synthetic_stop`
  또는 `aborted` 로 닫고, 진짜 유실(5건)만 `next_prompt` 에 남긴다. stop-health 의 codex
  손실률은 그만큼 내려간다(측정 전 15%).
- **run 이 닫힌 뒤 도착한 응답도 그 턴에 붙는다.** 단일 턴 워커(`claude -p`) 는 Stop 뒤
  80–130ms 에 SessionEnd 를 보내 run 을 닫고, 지연 transcript 재읽기(1.5s) 는 그 뒤에 도착해
  `sessionToLastTurnId` 가 없어 버려졌다 — 하루 13건 중 6건. `setLastClosedTurnResponse` 가
  store 의 `latestClosedTurnIdForSession`(60초 창, `idx_runs_session`) 으로 폴백한다. 30일
  창의 단일 턴 무응답 57건 중 53건은 transcript 로 백필했다.
- **judge 백로그가 멈추는 두 경로.** (1) 드레인이 30초마다 3건을 동시 투입했고 로컬 MLX 는
  직렬이라 60초 호출 타임아웃을 넘긴 태스크마다 2회 실패 → 프로세스 수명 동안 보류, 로그엔
  한 줄도 없었다(23–00시 283건 → 이후 0, 289건 pending). 이제 판정 중인 호출이 없을 때만
  1건(`APME_TASK_JUDGE_DRAIN_PER_TICK`), 보류는 30분 후 만료(`TASK_EVAL_PARK_MS`), 보류
  1·10·100번째마다 마지막 실패 사유를 `log` 로 남긴다. (2) 백엔드 프로브는 시작 시 한 번뿐이라
  그 순간 남의 추론으로 바쁜 MLX 가 8초 안에 답하지 못하면 프로세스 수명 동안 드레인이 꺼졌다
  — 실측된 상태였다. `unavailable` 이면 5분마다 재프로브(`APME_JUDGE_REPROBE_MS`)하고 복귀를
  로그한다.

게이트: `apme-rehydrate.test.ts`(임시 채택·transcript/rollout 닫기·releaseRun),
`apme-collector.test.ts`(codex next-prompt 회수·늦은 응답 창), `apme-claude-turn-completion.test.ts`,
`codex-rollout-response.test.ts`(실패 완료), `apme-task-boundary.test.ts`(보류 만료).

**후속 라이브 측정(2026-09-04 07:56 KST).** 체크아웃 데몬 build `cbf78061aa2e`가
13개 open run(8 task, 8 open turn)을 재수화했고, 그 자리에서 3개 turn을 에이전트 기록으로
닫았다. MLX `/v1/models`는 30ms에 HTTP 200, health probe는
`gemma-4-26b-a4b-it-4bit` ready(1.165s)로 회복했으며 22시 UTC 한 시간에 task 6건을 새로
판정했다. 30일 backlog는 이전 301→현재 250, 전체 task judge는 808(30일 595)이다.
commit `5ad609cf` 뒤 codex closed turn 표본은 stop 4/4가 모두 응답을 가져 응답 소스는
정상이나, 새 `next_prompt` 표본은 아직 0이라 그 복구 분기의 잔여 손실률은 더 쌓여야 한다.
같은 이유로 이번 재시작 뒤 2시간이 지나지 않아 provisional adoption reaper의 새 실물 표본은
아직 없다(회귀 테스트는 통과). 반면 P5 producer는 재시작 74초 뒤 다른 Claude 세션의 실제
child completion을 `sample_events(kind='subagent')`로 기록했고, 같은 task의
`model_config.subagents`와 `/apme/graph`의 subagent 노드·`delegated` 엣지를 실물로 확인했다.

**Swift 데몬 미러 상태(2026-09-04).** 순수 규칙인 gradeability 는 계획대로
`generate-apme-display-rules` 가 `TaskGradeabilityRules.generated.swift` 를 생성하고,
Node/Swift 가 `shared/task-gradeability-vectors.json` 을 같이 리플레이한다. Swift
`ApmeRunner` 는 judge 호출 전에 같은 `no_reply`/`aborted_only`/`trivial` 판정을 적용해
`notes_json.notGradeable` 을 남긴다. 백로그 드레인과 rehydrate 는 데몬 상태 기계라 여전히
생성 대상이 아니며, Swift 데몬에 포팅할 때 `boundary_signal`/`end_source` 스탬프를 별도
공유 벡터로 고정한다.

**잔여 개선안 현황(2026-09-04).** P5(a)(b)는 완료했다. Node
`SubagentTimelineTracker` 와 Swift `subagentCensus` 가 자식 hook 을 일반 APME 경로보다 먼저
소비한 뒤, lifecycle 증거만 활성 부모 task 에 명시적으로 handoff 한다. 이 producer 가
`sample_events.kind='subagent'` 와 `SampleModelConfig.subagents` 를 같이 채우며, 모델/사용량
후속 hook 은 기존 model_config 를 병합해 그 값을 지우지 않는다. task judge rollup 은 자식의
start/completion·duration·summary 를 읽고, 양 데몬의 `/apme/graph` 는 한 subagent 노드와
`delegated` 엣지로 투영한다. 활성 부모 task 가 없으면 가장 최근 세션을 추측하지 않고 기록을
거부한다. P6 evidence tier 는 여전히 미착수다.

**관측 결과 비교(2026-10-27).** 대시보드 Compare 탭은 카테고리별 `POST /apme/recommend` 결과를
표시한다. 두 데몬은 최소 3개 평가 task 를 요구하고, unknown/mixed/합성 모델과 미분류 카테고리는
제외한다(`shared/src/apme-comparison.ts` → 생성 Swift 규칙). 3개는 표시 최소 조건이며 통계적
신뢰도를 뜻하지 않는다. 표본이 부족하면 다른 카테고리나 legacy run 점수로 대체하지 않는다.
가용 모델·예산·지연 제약은 Pareto 계산 전에 적용한다. 미확인 비용끼리도 비용 우열을 가정하지 않는다.
비용 미확인은 무료가 아니며, 미측정 또는
0인 지연시간은 지연 예산을 충족한 증거가 아니다. UI 는 최적/기본 모델을 단정하지 않고 전체 이력의
AI 추정치·작업 수·작업당 추정 비용을 보여준다. 프로젝트·시기·판정 조건에 따른 비교 통제는 아직 없다.

scorecard SQL 은 `shared/src/apme-scorecard-sql.ts` 한 곳에서 정의하고 Swift 로 생성한다.
`cost_per_quality` 는 **평가 단위당 평균 비용 / 평균 점수**이며 누적 비용을 평균 점수로 나누지 않는다.
동일 관측을 반복해도 효율 값은 변하지 않고 미확인 비용은 NULL 로 남는다. Swift 자동 평가기는
각 turn/task/run 평가 시작 시 저장된 설정을 읽고, 진행 중인 평가는 시작 때의 설정을 유지한다.
보고서 복사 URL 에서는 query·fragment·사용자 인증정보를 제거한다.

## Settings

`~/.agentdeck/settings.json` 의 `apme` 블록:

```json
{
  "apme": {
    "enabled": true,
    "deterministic": {
      "enabled": false,
      "trustedProjectRoots": [],
      "timeoutSec": 180,
      "commands": {
        "typescript": {
          "lint": "pnpm lint",
          "build": "pnpm build",
          "test": "pnpm vitest run --reporter=json"
        }
      }
    },
    "judge": {
      "backend": "mlx",
      "model": "qwen3-30b",
      "sampleRate": 1.0,
      "onlyWhenDisagreement": false,
      "fallbackToFoundationModels": true,
      "fallbackToMlx": true,
      "endpoint": "http://127.0.0.1:8800/v1/chat/completions"
    },
    "availableModels": ["claude-opus-4-6", "claude-sonnet-4-6", "qwen3-30b"]
  }
}
```

| Key | Default | Description |
|---|---|---|
| `enabled` | `true` | APME 전체 on/off |
| `deterministic.enabled` | `false` | 신뢰 목록에 등록한 프로젝트의 Layer 1 (lint/build/test) 실행 여부 |
| `deterministic.trustedProjectRoots` | `[]` | Node 데몬에서 명령 실행을 허용할 프로젝트의 절대 경로 목록 |
| `deterministic.timeoutSec` | `180` | 단계별 하드 타임아웃 (초) |
| `deterministic.commands` | `{}` | 언어별 명령 override |
| `judge.backend` | `"mlx"` | `"mlx"` \| `"foundationModels"` \| `"openai"` \| `"openclaw"` \| `"api"` |
| `judge.model` | `"qwen3-30b"` | 백엔드에서 사용할 모델 id. `qwen3-30b`는 legacy placeholder 로 취급되고, 실제 모델은 서버 상주 모델로 검증하며 임의 fallback 모델을 로드하지 않음 |
| `judge.sampleRate` | `1.0` | judge 호출 비율 (0..1) — 로컬 backend는 비용 0이므로 전수 평가 기본 |
| `judge.onlyWhenDisagreement` | `false` | `true`면 결정론 clear pass는 judge skip |
| `judge.fallbackToMlx` | `true` | `backend:"foundationModels"` 일 때 FM 경로가 없으면 MLX 로 재시도 |
| `judge.fallbackToFoundationModels` | `true` (기본값일 때만) | MLX 서버가 응답하지 않으면 온디바이스 FM 으로 재시도. **사용자가 `backend` 를 직접 적으면 꺼진다** — 명시한 백엔드가 죽어 있으면 조용한 강등 대신 보이는 skip |
| `availableModels` | `[]` | 추천 엔진이 필터할 가용 모델 목록 |

## HW sampler

`ApmeHwSampler.snapshot()` — macOS only, `runs.hw_profile`에 JSON 저장:

```json
{
  "platform": "darwin",
  "memTotal": 68719476736,
  "memUsed": 32145678336,
  "cpuLoad": 0.23,
  "cpuCount": 12,
  "model": "Mac14,14",
  "timestamp": 1712880000000
}
```

`sysctl hw.memsize`, `vm_stat` (active+wired+compressed pages), `uptime` load average, `sysctl hw.model`. 권한 상승 없음.

## Optional dependency

`better-sqlite3`는 bridge의 **optional** native dep. 미설치 시:

- `ApmeStore.init()` → `false` → `initApme()` → `null`
- `BridgeCore.setApme(null)` → 모든 collector 호출 no-op
- bridge 정상 부팅, APME만 비활성

설치: `pnpm install` (pnpm `onlyBuiltDependencies`에 등록됨). 모듈 해석은 `createRequire(import.meta.url)` 사용 — vitest가 repo root에서 실행돼도 `bridge/node_modules/better-sqlite3` symlink를 따라감.

## Test coverage

APME 테스트는 `bridge/src/__tests__/apme-*.test.ts` 다(2026-10-18 기준 43개 파일). 파일별 개수 표는 두지 않는다. 이전 표는 5개 파일, 75개 테스트에서 멈춰 있었고 소스 트리에 없는 `apme-tuner.test.ts` 까지 적고 있었다(튜너는 위 OPRO 절에 적힌 대로 아직 없다). store 를 쓰는 테스트는 실제 SQLite(`better-sqlite3`, `createRequire` 해석)를 연다. 두 데몬이 같게 판정해야 하는 규칙(judge 응답 게이트, task gradeability, task 제목)은 `shared/` 의 벡터 파일(`apme-judge-response-vectors.json`, `apme-judge-api-response-vectors.json`, `task-gradeability-vectors.json`, `task-title-vectors.json`)을 Node·Swift 두 스위트가 재생한다.

## Schema versioning — `agentdeck-eval/v1`

APME 의 외부 노출 데이터는 **`agentdeck-eval/v1`** 라는 안정 계약을 따른다. 외부 도구(자체 dashboard, exporter 스크립트, 미래 통합) 가 안심하고 소비할 수 있도록 버전을 고정한다.

### 어디에 사는가

- 타입 정의: [`shared/src/eval-schema.ts`](../shared/src/eval-schema.ts) — `@agentdeck/shared` 에서 export.
- 버전 상수: `EVAL_SCHEMA_VERSION = 'agentdeck-eval/v1'`
- 모든 GET HTTP 응답 본문에 `schema` 필드가 포함된다 — 예: `GET /apme/runs` → `{ "schema": "agentdeck-eval/v1", "runs": [...] }`. POST write-ack 응답(`/apme/vibe`, `/apme/tune` 등) 은 envelope 미포함.
- bridge 내부 `bridge/src/apme/types.ts` 는 shared 의 type 을 그대로 re-export — 동일한 contract 위에서 동작.

### 버전 규칙

| 변경 종류 | 버전 |
|---|---|
| 새 optional 필드 추가 | v1 유지 (additive) |
| 새 axis (rubric 안에서) 추가 | v1 유지 |
| 새 카테고리 / 새 boundary signal | v1 유지 |
| 새 layer (`task_judge` 같은 enum 값 추가) | v1 유지 |
| 기존 필드 이름 변경 / 제거 | **v2 필요** |
| 기존 필드의 의미·타입 변경 | **v2 필요** |
| 응답 envelope 의 키 구조 변경 | **v2 필요** |

v2 가 필요할 때는 `EVAL_SCHEMA_VERSION` 을 bump 하고, 한 메이저 사이클 정도는 양쪽 schema 를 동시에 노출해 외부 소비자에게 마이그레이션 시간을 준다.

### 핵심 타입 (요약)

| Type | 의미 |
|---|---|
| `ApmeRunRow` | 한 세션. `compositeScore`, `taskCategory`, `outcome`, `agentType` 포함 |
| 개별 turn row | turn(Q&A) 단위. `prompt`, `response`, `efficiency_json` |
| `ApmeTaskRow` | turn 들을 boundary signal 로 묶은 단위 — `todo_complete` / `clear` / `session_end` |
| `ApmeStepRow` | 모든 hook event 원본 로그 |
| `ApmeEvalRowDb` | layer 별 axis 점수 + `raw` (JSON judge 출력) |
| `ApmeRubricRow` | versioned rubric (general / 7개 category 별 / `task_rollup`) |
| `ApmeVibeRow` | 사용자 라벨 (`approve` / `reject` / `neutral`) |
| `ParsedJudge` | judge LLM JSON 응답의 파싱 결과 — `scores`, `reasoning`, `done`, `missed`, `summary` |

### Judge JSON 계약

Layer 2 judge 는 `parseJudgeJson()` ([runner.ts](../bridge/src/apme/runner.ts)) 가 받는 strict JSON 을 출력한다:

```json
{
  "task_completion": 0.85,
  "code_quality": 0.8,
  "efficiency": 0.7,
  "overall": 0.82,
  "reasoning": "...",
  "done": ["item1", "item2"],
  "missed": ["item3"]
}
```

axes 이름은 rubric 별로 다르다 (general / conversation / planning / research / debugging / refactoring / review / ops / task_rollup). 모든 axes 점수는 `[0,1]` float, judge 가 0–10 으로 반환하면 `parseJudgeJson` 이 자동 정규화. `task_rollup` 만 `summary` 필드를 추가로 가진다.

### OTel / 외부 표준화 정책

이 schema 는 **OTel 호환이 목표가 아니다.** judge axes / vibe / composite_score 는 OpenTelemetry GenAI semantic conventions 에 1급 시민으로 매핑되지 않는다. lifecycle 정렬은 별도의 internal envelope (`shared/src/telemetry-envelope.ts`) 가 담당한다 — 자세한 근거: [otel-standardization-study.md](otel-standardization-study.md).


## MLX 운영 안전성 (2026-09-11)

`/v1/models`는 MLX-VLM에서 **다운로드 목록**이다. 첫 항목은 현재 상주 모델이 아니다.
운영 서버에 다른 모델을 요청하면 이전 생성 스레드의 종료와 GPU 메모리 해제가 끝나기
전에 교체 모델을 로드할 수 있다. 0.6.15의 10초 join 제한, HTTP 취소 뒤 계속되는
non-stream 추론, 살아 있는 오류 프로세스를 재시작하지 않는 supervisor가 사고를 확대했다.

AgentDeck의 Node·Swift MLX judge, classifier, summarizer, 모델 탐색은 다음 정책을 공유한다.

- `/health.loaded_model`을 사용하고 명시된 pin과 다르면 추론 없이 거부한다. pin은
  운영 중 모델 교체 권한이 아니다. 해당 기능이 없는 서버는 모델 목록이 단 하나일 때만
  호환 경로를 허용한다. 서버가 실제 상주 상태를 제공하지 않으면 singleton도 최초 로드를
  유발할 수 있으므로, 운영자는 모델을 미리 로드하고 서버 측 정책도 적용해야 한다.
- 매 요청 전에 `/metrics`의 진행 중 요청·큐·마지막 OOM을 확인한다. `healthy` 문자열만으로
  GPU 상태가 복구됐다고 판단하지 않는다. metrics 미지원(404/405)은 구형 서버 호환 경로다.
- 같은 프로세스의 동일 endpoint에 대한 추론은 응답 본문 완료까지 한 건만 허용한다.
  대기 큐는 만들지 않는다. POST 이후 timeout·전송 실패·5xx·429는 5분 동안 재시도를 막는다.
  다른 프로그램이나 별도 daemon과의 원자적 동시 실행 제어는 서버 책임이다.
- 모델을 추측하는 fallback을 제거한다. `apme.judge`의 legacy 설정은 backend가 MLX이거나
  생략됐을 때만 상속한다. API·Ollama 등 다른 backend의 주소와 모델을 MLX에 섞지 않는다.
- 초기 설정의 MLX 탐색도 상주 모델만 제시하고 MLX backend를 선택한다. 일반 OpenAI 호환
  backend는 자동 선택 시 singleton만 허용한다. 명시적으로 선택한 일반 OpenAI 모델은
  해당 서버의 정책을 따르므로 MLX 사용자는 MLX backend를 선택해야 한다.

### 운영자용 서버 보호

`scripts/mlx-server-guard.py`는 **검증된 mlx-vlm 0.6.15 전용** 실행 어댑터다.
App Store 앱에 포함되거나 앱에서 실행되지 않으며 Python·MLX·supervisor를 설치하지 않는다.
기존 서버의 Python으로 기존 서버 인자를 그대로 전달하되 `--model`과 메모리 예산을 명시한다.

```sh
AGENTDECK_MLX_MEMORY_GIB=32 /path/to/mlx/python scripts/mlx-server-guard.py \
  --model mlx-community/gemma-4-26b-a4b-it-4bit [기존 서버 인자]
```

32GiB는 64GiB Studio에서 선택한 운영 예산이며 제품 기본값이 아니다. 각 장비에 맞춰
모델·context·동시성을 포함한 예산을 정해야 한다. 어댑터는 모델/adapter/kind 교체를
loader 진입 전 HTTP 409로 거부하고, allocator OOM이나 GPU high-water 예산 초과 시
종료 코드 70으로 끝내 supervisor의 재시작을 유도한다. `set_memory_limit`는 swap 환경의
강제 상한이 아니므로 별도 0.5초 감시를 둔다. 감시 주기 내 초과나 GPU 호출이 멈추는
상황까지 완벽한 하드 상한을 보장하지 않는다. supervisor에는 restart throttle을 유지한다.
버전이 달라지면 검증 없이 실행하지 않도록 차단한다. 업그레이드 시 adapter를 재검증한다.

`scripts/measure-apme-classifier-backends.mjs`는 **실제 추론을 하는** 측정 도구다.
DB read-only는 GPU 부하가 없다는 뜻이 아니다. 실험은 별도 endpoint에서 수행한다.
`--endpoint`/`--model`을 지정할 수 있지만 운영 pin 교체는 허용하지 않으며 첫 MLX 실패에서
중단한다. 기본값은 사용자 MLX 설정이다.

회귀 검증: `pnpm build && pnpm typecheck && pnpm test`, `pnpm generate-mlx-safety --check`,
macOS `MlxSafetyTests`와 `ApmeJudgeCrossDaemonTests`. 서버 어댑터의 교체 거부·OOM 종료·
메모리 예산 테스트는 fake loader/allocator로 검증하며 CI에서 대형 모델을 로드하지 않는다.

## CI wait timing

Observed CI watches create `waiting_on` relation events with invocation identity.
`ci_wait_foreground` spans are unioned and clipped to the actual turn boundaries;
`ci_wait_background` remains visible evidence but never reduces active time.
Turn `efficiency_json` retains `wall_time_ms`, `ci_wait_ms`, and `agent_active_ms`.
The run dashboard shows CI and active time alongside elapsed time when a
foreground wait occurred. `end_source` still records the actual Stop, interruption,
next prompt or session boundary; a green provider check does not synthesize Stop.
The shared accounting fixtures run in TypeScript and native Swift tests.
