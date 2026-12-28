// ApmeTaskBoundaryTests.swift — Swift mirror of
// bridge/src/__tests__/apme-task-boundary.test.ts.
//
// Exercises the task-unit evaluation pipeline that runs on-device via Apple
// Intelligence (Foundation Models) for App Store builds. Tests focus on the
// deterministic parts — boundary detection, task lifecycle, task_id wiring —
// and skip the judge network path (the E2E with FM is a manual verification
// step, same as ApmeCategoryE2ETests).

#if os(macOS)
import XCTest
import SQLite3
@testable import AgentDeck

// Exercises daemon-actor types (ApmeCollector, DaemonServer statics).
@DaemonActor
final class ApmeTaskBoundaryTests: XCTestCase {

    // MARK: - Helpers

    private func makeTempStore() throws -> (store: ApmeStore, dir: URL) {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("apme-task-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        setenv("AGENTDECK_DATA_DIR", dir.path, 1)
        let store = ApmeStore()
        XCTAssertTrue(store.open(), "store should open")
        return (store, dir)
    }

    private func cleanup(_ tmp: (store: ApmeStore, dir: URL)) {
        tmp.store.close()
        try? FileManager.default.removeItem(at: tmp.dir)
        unsetenv("AGENTDECK_DATA_DIR")
    }

    /// Bring up a collector with an active hook session so UserPromptSubmit /
    /// PostToolUse events are attributed to a real run. Returns the runId.
    @discardableResult
    private func openSessionAndRun(_ collector: ApmeCollector) -> String {
        collector.handleHook(event: "session_start", data: [
            "agent_type": "claude-code",
            "project_name": "demo",
        ])
        // The generated runId is internal — fetch it by scanning the newest
        // run. Tests only run one at a time against a fresh DB.
        return ""
    }

    func testP1ReviewStoragePreservesCorrectionAndFailureAcrossReopen() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        tmp.store.insertRun(ApmeRun(id: "p1-run", sessionId: "p1-session", agentType: "claude-code", startedAt: 1))
        tmp.store.insertTask(ApmeTask(id: "p1-task", runId: "p1-run", taskIndex: 0, boundarySignal: "session_end", startedAt: 1))
        tmp.store.updateTask(id: "p1-task", fields: ["compositeScore": 0.2])
        XCTAssertTrue(tmp.store.recordTaskFeedback(taskId: "p1-task", verdict: "incorrect", note: "Final tests passed"))
        tmp.store.noteTaskAttempt("p1-task", status: "failed", reason: "invalid_verdict")
        tmp.store.close()
        XCTAssertTrue(tmp.store.open())
        XCTAssertEqual(tmp.store.latestTaskFeedback("p1-task")?["verdict"] as? String, "incorrect")
        XCTAssertEqual(tmp.store.taskAttempt("p1-task")?["status"] as? String, "failed")
        XCTAssertEqual(tmp.store.getTask(id: "p1-task")?.compositeScore, 0.2)
        XCTAssertTrue(tmp.store.recordTaskFeedback(taskId: "p1-task", verdict: "clear", note: nil))
        XCTAssertEqual(tmp.store.latestTaskFeedback("p1-task")?["verdict"] as? String, "clear")
        XCTAssertEqual(tmp.store.getTask(id: "p1-task")?.compositeScore, 0.2)
    }

    func testP1TaskFeedbackRouteRequiresTokenValidatesAndReturnsSavedAssessment() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        tmp.store.insertRun(ApmeRun(id: "p1-api-run", sessionId: "p1-api-session", agentType: "claude-code", startedAt: 1))
        tmp.store.insertTask(ApmeTask(id: "p1-api-task", runId: "p1-api-run", taskIndex: 0, boundarySignal: "session_end", startedAt: 1))
        tmp.store.updateTask(id: "p1-api-task", fields: ["compositeScore": 0.2])
        tmp.store.insertEvalForTask(ApmeEval(runId: "p1-api-run", layer: "task_judge", metric: "overall", score: 0.1, createdAt: 1), taskId: "p1-api-task")
        tmp.store.insertEvalForTask(ApmeEval(runId: "p1-api-run", layer: "task_judge", metric: "overall", score: 0.2, createdAt: 2), taskId: "p1-api-task")
        let http = HTTPServer()
        await ApmeHttpRoutes.register(on: http, store: tmp.store)
        func request(_ body: [String: Any], token: String) throws -> HTTPServer.HTTPRequest {
            HTTPServer.HTTPRequest(method: "POST", path: "/apme/task-feedback", headers: ["authorization": "Bearer \(token)"],
                                   body: try JSONSerialization.data(withJSONObject: body), queryParams: [:], remoteIP: "127.0.0.1")
        }
        let unauthorized = await http.route(try request(["taskId": "p1-api-task", "verdict": "completed"], token: ""))
        XCTAssertEqual(unauthorized.status, 401)
        let token = AuthManager.shared.token
        let response = await http.route(try request(["taskId": "p1-api-task", "verdict": "incorrect", "note": "I checked the final result"], token: token))
        XCTAssertEqual(response.status, 200)
        XCTAssertEqual(tmp.store.latestTaskFeedback("p1-api-task")?["verdict"] as? String, "incorrect")
        XCTAssertEqual(tmp.store.getTask(id: "p1-api-task")?.compositeScore, 0.2)
        let invalid = await http.route(try request(["taskId": "p1-api-task", "verdict": "completed", "note": String(repeating: "가", count: 1500)], token: token))
        XCTAssertEqual(invalid.status, 400)
        let missing = await http.route(try request(["taskId": "missing", "verdict": "completed"], token: token))
        XCTAssertEqual(missing.status, 404)
        let queryOnly = await http.route(HTTPServer.HTTPRequest(method: "GET", path: "/apme/tasks/p1-api-task",
            headers: [:], body: nil, queryParams: ["token": token], remoteIP: "127.0.0.1"))
        XCTAssertEqual(queryOnly.status, 401)
        let detail = await http.route(HTTPServer.HTTPRequest(method: "GET", path: "/apme/tasks/p1-api-task", headers: [:], body: nil, queryParams: [:], remoteIP: "127.0.0.1", peerOwnedByUser: true))
        XCTAssertEqual(detail.status, 200)
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(detail.body)) as? [String: Any])
        XCTAssertNotNil(json["evaluation"])
        XCTAssertEqual(json["overallScore"] as? Double, 0.2)
        XCTAssertEqual((json["feedback"] as? [String: Any])?["verdict"] as? String, "incorrect")
    }

    func testValidationAwareTaskRubricMigration() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let store = tmp.store
        for seed in ApmeReviewRules.legacyTaskRubrics {
            let old = store.appendRubric(purpose: "task_rollup", prompt: seed,
                                         weights: ApmeReviewRules.taskWeights, parentVer: nil, notes: nil)
            store.close()
            XCTAssertTrue(store.open())
            let updated = try XCTUnwrap(store.getCurrentRubric(purpose: "task_rollup"))
            XCTAssertEqual(updated["parent_ver"] as? Int, old)
            XCTAssertEqual(updated["prompt"] as? String, ApmeReviewRules.taskRubric)
            let custom = store.appendRubric(purpose: "task_rollup", prompt: seed + " Extra criteria",
                                            weights: ApmeReviewRules.taskWeights, parentVer: nil, notes: nil)
            store.close()
            XCTAssertTrue(store.open())
            XCTAssertEqual(store.getCurrentRubric(purpose: "task_rollup")?["version"] as? Int, custom)
        }
    }

    func testValidationEvidencePreservesTestFailuresDespiteSuccessfulTool() async {
        let baseline = "Ran 4 tests in 0.004s\n\nFAILED (failures=2)"
        let tool: [String: Any] = ["turnIndex": 1, "kind": "tool", "name": "Bash", "status": "success", "output": baseline]
        let lines = ApmeRunner.buildTrajectoryLines(sample: ["events": [tool]])
        XCTAssertTrue(lines.contains("  [Turn 1] Test output: Ran 4 tests in 0.004s FAILED (failures=2)"))
        XCTAssertEqual(ApmeReviewRules.testSummary(baseline + "\nRan 5 tests in 0.007s\r\n\r\nOK"), "Ran 5 tests in 0.007s OK")
        XCTAssertEqual(ApmeReviewRules.testSummary("Tests  1 failed | 15 passed (16)"), "Tests 1 failed | 15 passed (16)")
        XCTAssertNil(ApmeReviewRules.testSummary("pnpm test succeeded"))
        XCTAssertNotNil(ApmeReviewRules.testSummary("=== 1 failed, 3 passed in 0.41s ==="))
    }

    func testP1EvidenceVectorsAndLongTaskFinalValidation() async throws {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("shared/apme-evidence-vectors.json")
        let vectors = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [[String: Any]])
        for v in vectors {
            XCTAssertEqual(ApmeReviewRules.evidenceIndices(v["count"] as! Int, cap: v["cap"] as! Int, preferred: v["preferred"] as! [Int]), v["expected"] as! [Int])
        }
        let turns: [[String: Any]] = (0..<50).map { ["turn_index": $0, "prompt": "request \($0)", "response": "result \($0)"] }
        let events: [[String: Any]] = (0..<60).map { ["kind": "tool", "name": "Read", "input": "file \($0)"] }
        var trajectory = events
        trajectory[20] = ["kind": "tool", "name": "Bash", "input": ["command": "pnpm test"], "output": "FINAL_VALIDATION_PASSED"]
        let prompt = ApmeRunner.buildTaskJudgePrompt(rubricPrompt: "Judge", category: "coding", boundarySignal: "session_end", turns: turns, sample: ["events": trajectory])
        XCTAssertTrue(prompt.contains("request 0"))
        XCTAssertTrue(prompt.contains("result 49"))
        XCTAssertTrue(prompt.contains("FINAL_VALIDATION_PASSED"))
        XCTAssertTrue(prompt.contains("40 more turns omitted"))
        let trailingEmpty: [[String: Any]] = (0..<50).map { ["response": $0 == 10 ? "final result" : ""] }
        XCTAssertTrue(ApmeReviewRules.turnIndices(trailingEmpty).contains(10))
        XCTAssertEqual(ApmeReviewRules.turnIndices(trailingEmpty).count, 10)
        let clipped = ApmeReviewRules.clipText("FIRST😀" + String(repeating: "가", count: 100) + "FINAL😀", cap: 50)
        XCTAssertEqual(clipped.unicodeScalars.count, 50)
        XCTAssertTrue(clipped.contains("FIRST😀")); XCTAssertTrue(clipped.contains("FINAL😀"))
    }

    // MARK: - allTodosCompleted (helper unit)

    func testCostProvenanceIsBackfilledOnlyForLegacyTables() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        tmp.store.close()
        var db: OpaquePointer?
        XCTAssertEqual(sqlite3_open(tmp.store.dbPath, &db), SQLITE_OK)
        defer { sqlite3_close(db) }
        func execute(_ sql: String) {
            XCTAssertEqual(sqlite3_exec(db, sql, nil, nil, nil), SQLITE_OK, sql)
        }
        func scalar(_ sql: String) -> Int {
            var stmt: OpaquePointer?
            XCTAssertEqual(sqlite3_prepare_v2(db, sql, -1, &stmt, nil), SQLITE_OK, sql)
            defer { sqlite3_finalize(stmt) }
            XCTAssertEqual(sqlite3_step(stmt), SQLITE_ROW, sql)
            return Int(sqlite3_column_int(stmt, 0))
        }
        let tables = ["runs", "tasks", "sample_events"]
        for view in ["v_sample_scorecard", "v_category_scorecard", "v_model_scorecard", "v_run_metrics"] {
            execute("DROP VIEW IF EXISTS \(view)")
        }
        for table in tables { execute("ALTER TABLE \(table) DROP COLUMN cost_known") }
        for (id, cost) in [("positive", 0.5), ("zero", 0.0)] {
            execute("INSERT INTO runs(id, session_id, agent_type, started_at, cost_usd) VALUES ('\(id)', '\(id)', 'claude-code', 1, \(cost))")
            execute("INSERT INTO tasks(id, run_id, task_index, boundary_signal, started_at, cost_usd) VALUES ('\(id)', '\(id)', 0, 'prompt', 1, \(cost))")
            execute("INSERT INTO sample_events(task_id, run_id, seq, ts, kind, cost_usd) VALUES ('\(id)', '\(id)', 0, 1, 'usage', \(cost))")
        }
        XCTAssertTrue(tmp.store.open())
        tmp.store.close()
        for table in tables {
            XCTAssertEqual(scalar("SELECT cost_known FROM \(table) WHERE cost_usd>0"), 1)
            XCTAssertEqual(scalar("SELECT cost_known FROM \(table) WHERE cost_usd=0"), 0)
            // A modern positive subtotal may still include unpriced calls.
            execute("UPDATE \(table) SET cost_known=0 WHERE cost_usd>0")
        }
        XCTAssertTrue(tmp.store.open())
        for table in tables {
            XCTAssertEqual(scalar("SELECT SUM(cost_known) FROM \(table)"), 0,
                           "Reopening must preserve modern unknown costs")
        }
    }

    func testCapturedHermesIngestionPersistsModelOnRunTurnAndTask() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let collector = ApmeCollector(store: tmp.store)
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("bridge/src/__tests__/fixtures/hermes-live-ci.json")
        let capture = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let events = try XCTUnwrap(capture["events"] as? [[String: Any]])
        var gate = HermesObserverGate()
        for row in events {
            let event = try XCTUnwrap(row["event"] as? String)
            let payload = try XCTUnwrap(row["payload"] as? [String: Any])
            guard case let .accept(_, sid) = gate.admit(event: event, payload: payload, now: Date()) else {
                return XCTFail("Captured hook rejected: \(event)")
            }
            let hook = DaemonServer.normalizeApmeObservedHook(event: event, json: payload, sessionId: sid)
            DaemonServer.recordHermesApmeHook(hook, sessionId: sid, collector: collector)
        }
        let run = try XCTUnwrap(tmp.store.listRuns().first)
        let turn = try XCTUnwrap(tmp.store.listTurns(runId: run.id).first)
        let task = try XCTUnwrap(tmp.store.listTasksForRun(run.id).first)
        XCTAssertEqual(run.modelId, "agentdeck-ci-fixture")
        XCTAssertEqual(turn["model_id"] as? String, "agentdeck-ci-fixture")
        XCTAssertEqual(task.modelId, "agentdeck-ci-fixture")
        XCTAssertEqual(turn["end_source"] as? String, "stop")
        XCTAssertNil(run.provider, "An unrecognized custom provider stays unknown")
        XCTAssertNil(turn["provider"] as? String)
        XCTAssertNil(task.provider)
    }

    func testHermesTurnIdentityUsesExplicitMetadataAndKeepsUnknownSessionSeparate() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let collector = ApmeCollector(store: tmp.store)
        for (sid, model) in [("known", "first-model"), ("unknown", "")] {
            for (event, extra) in [("hermes_session_start", [:]), ("hermes_user_prompt_submit", ["prompt": "go"])] {
                let hook = DaemonServer.normalizeApmeObservedHook(event: event,
                    json: ["model": model].merging(extra) { _, new in new }, sessionId: sid)
                DaemonServer.recordHermesApmeHook(hook, sessionId: sid, collector: collector)
            }
        }
        let stop = DaemonServer.normalizeApmeObservedHook(event: "hermes_stop",
            json: ["model": "reported-at-stop"], sessionId: "known")
        DaemonServer.recordHermesApmeHook(stop, sessionId: "known", collector: collector)
        let known = try XCTUnwrap(tmp.store.listRuns().first { $0.sessionId == "known" })
        let unknown = try XCTUnwrap(tmp.store.listRuns().first { $0.sessionId == "unknown" })
        XCTAssertEqual(tmp.store.listTurns(runId: known.id).first?["model_id"] as? String, "reported-at-stop")
        XCTAssertNil(tmp.store.listTurns(runId: unknown.id).first?["model_id"] as? String)
        XCTAssertNil(unknown.modelId)
    }

    /// Mirror of Node's Stop-path `updateModel`: Codex and the OpenCode
    /// observer report the answering model on their stop hook. The stop
    /// payloads are the shapes the producers send (OpenCode observer v5 reads
    /// `providerID` off the assistant message; values from OpenCode 1.18.35's
    /// own store).
    func testStopHookModelStampsTheTurnItClosed() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let collector = ApmeCollector(store: tmp.store)
        let cases: [(prefix: String, sid: String, stop: [String: Any], model: String?, provider: String?)] = [
            ("opencode_", "ses_zai", ["model": "glm-5.3", "model_provider": "zai-coding-plan",
                                      "last_assistant_message": "done"], "glm-5.3", "zai"),
            // The endpoint outranks the model id's maker: served by MLX, not by Qwen.
            ("opencode_", "ses_mlx", ["model": "mlx-community/Qwen3.6-35B-A3B-4bit", "model_provider": "mlx"],
             "mlx-community/Qwen3.6-35B-A3B-4bit", "local"),
            ("codex_", "thread-1", ["model": "gpt-5.6-sol", "last_assistant_message": "ok"], "gpt-5.6-sol", "openai"),
            // A stop that names no model claims nothing.
            ("opencode_", "ses_none", ["last_assistant_message": "done"], nil, nil),
        ]
        for c in cases {
            for (event, extra) in [("session_start", [String: Any]()), ("user_prompt_submit", ["prompt": "go"])] {
                let hook = try XCTUnwrap(DaemonServer.normalizeApmeObservedHook(
                    event: c.prefix + event, json: extra, sessionId: c.sid))
                collector.handleHook(event: hook.event, data: hook.payload)
                DaemonServer.stampApmeStopIdentity(hook, collector: collector)
            }
            let stop = try XCTUnwrap(DaemonServer.normalizeApmeObservedHook(
                event: c.prefix + "stop", json: c.stop, sessionId: c.sid))
            collector.handleHook(event: stop.event, data: stop.payload)
            DaemonServer.stampApmeStopIdentity(stop, collector: collector)
            let run = try XCTUnwrap(tmp.store.listRuns().first { $0.sessionId == c.sid })
            let turn = try XCTUnwrap(tmp.store.listTurns(runId: run.id).first)
            XCTAssertEqual(turn["end_source"] as? String, "stop", c.sid)
            XCTAssertEqual(turn["model_id"] as? String, c.model, c.sid)
            XCTAssertEqual(turn["provider"] as? String, c.provider, c.sid)
        }
    }

    func testAllTodosCompleted_trueWhenEveryStatusIsCompleted() async {
        let data: [String: Any] = [
            "tool_name": "TodoWrite",
            "tool_input": [
                "todos": [
                    ["content": "a", "status": "completed"],
                    ["content": "b", "status": "completed"],
                ]
            ],
        ]
        XCTAssertTrue(ApmeCollector.allTodosCompleted(data: data))
    }

    func testAllTodosCompleted_falseWhenAnyTodoIsInProgress() async {
        let data: [String: Any] = [
            "tool_name": "TodoWrite",
            "tool_input": [
                "todos": [
                    ["content": "a", "status": "completed"],
                    ["content": "b", "status": "in_progress"],
                ]
            ],
        ]
        XCTAssertFalse(ApmeCollector.allTodosCompleted(data: data))
    }

    func testAllTodosCompleted_falseWhenTodosMissingOrEmpty() async {
        XCTAssertFalse(ApmeCollector.allTodosCompleted(data: [:]))
        XCTAssertFalse(ApmeCollector.allTodosCompleted(data: [
            "tool_input": ["todos": []],
        ]))
    }

    // MARK: - Task lifecycle through handleHook

    func testFirstUserPromptOpensTaskAndAttachesTurn() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let store = tmp.store
        let collector = ApmeCollector(store: store)
        openSessionAndRun(collector)

        collector.handleHook(event: "UserPromptSubmit", data: ["prompt": "hello"])

        // Find the run (there is exactly one).
        guard let run = store.listRuns().first else { return XCTFail("no run") }
        let tasks = store.listTasksForRun(run.id)
        XCTAssertEqual(tasks.count, 1, "exactly one task opened on first prompt")
        XCTAssertEqual(tasks[0].taskIndex, 0)
        XCTAssertNil(tasks[0].endedAt, "task still open until boundary")
        XCTAssertEqual(tasks[0].boundarySignal, "open")

        // Turn is attached to the task.
        let turns = store.listTurns(runId: run.id)
        XCTAssertEqual(turns.count, 1)
        XCTAssertEqual(turns[0]["task_id"] as? String, tasks[0].id)

        XCTAssertEqual(collector.activeTaskId, tasks[0].id)
    }

    /// A hook `session_start` without `project_name` (direct `claude`
    /// install payload shape) opened the run with a nil projectName, and
    /// the TASK header — which reads run.projectName fresh from the store
    /// at emit time — degraded to the agentType fallback prefix. The
    /// prompt path backfills the run from the first payload carrying the
    /// field (the daemon enriches payloads from the session entry / cwd),
    /// and never overwrites a projectName that is already set.
    func testRunProjectNameBackfilledFromLaterPromptButNeverOverwritten() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let store = tmp.store
        let collector = ApmeCollector(store: store)
        collector.handleHook(event: "session_start", data: [
            "agent_type": "claude-code",
            // no project_name
        ])
        collector.handleHook(event: "UserPromptSubmit", data: [
            "prompt": "hello",
            "project_name": "agentdeck",
        ])
        guard let run = store.listRuns().first else { return XCTFail("no run") }
        XCTAssertEqual(run.projectName, "agentdeck", "empty run projectName backfilled from prompt payload")

        collector.handleHook(event: "UserPromptSubmit", data: [
            "prompt": "follow-up",
            "project_name": "some-other-project",
        ])
        XCTAssertEqual(store.listRuns().first?.projectName, "agentdeck",
                       "backfill fills only empty projectName — never overwrites")
    }

    func testTodoWriteAllCompletedRecordsSoftHintWithoutClosingTask() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let store = tmp.store
        let collector = ApmeCollector(store: store)
        openSessionAndRun(collector)

        collector.handleHook(event: "UserPromptSubmit", data: ["prompt": "build plan"])
        collector.handleHook(event: "PostToolUse", data: [
            "tool_name": "TodoWrite",
            "tool_input": [
                "todos": [
                    ["content": "a", "status": "completed"],
                    ["content": "b", "status": "completed"],
                ]
            ],
        ])

        guard let run = store.listRuns().first else { return XCTFail("no run") }
        let tasks = store.listTasksForRun(run.id)
        XCTAssertEqual(tasks.count, 1)
        XCTAssertEqual(tasks[0].boundarySignal, "open")
        XCTAssertNil(tasks[0].endedAt, "TodoWrite completion is a non-segmenting hint")
        XCTAssertEqual(collector.activeTaskId, tasks[0].id)

        let events = store.listSampleEventRows(tasks[0].id)
        XCTAssertTrue(
            events.contains { row in
                (row["kind"] as? String) == "state" &&
                ((row["payload"] as? String)?.contains("todos_completed") ?? false)
            },
            "TodoWrite all-completed should remain visible in the sample trajectory"
        )
    }

    func testTodoWritePartialDoesNotCloseTask() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let store = tmp.store
        let collector = ApmeCollector(store: store)
        openSessionAndRun(collector)

        collector.handleHook(event: "UserPromptSubmit", data: ["prompt": "p"])
        collector.handleHook(event: "PostToolUse", data: [
            "tool_name": "TodoWrite",
            "tool_input": [
                "todos": [
                    ["content": "a", "status": "completed"],
                    ["content": "b", "status": "in_progress"],
                ]
            ],
        ])

        guard let run = store.listRuns().first else { return XCTFail("no run") }
        let tasks = store.listTasksForRun(run.id)
        XCTAssertEqual(tasks.count, 1)
        XCTAssertNil(tasks[0].endedAt)
        XCTAssertEqual(tasks[0].boundarySignal, "open")
    }

    func testSecondUserPromptAfterTodoCompleteStaysInSameTask() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let store = tmp.store
        let collector = ApmeCollector(store: store)
        openSessionAndRun(collector)

        collector.handleHook(event: "UserPromptSubmit", data: ["prompt": "first"])
        collector.handleHook(event: "PostToolUse", data: [
            "tool_name": "TodoWrite",
            "tool_input": ["todos": [["content": "a", "status": "completed"]]],
        ])
        collector.handleHook(event: "UserPromptSubmit", data: ["prompt": "second"])

        guard let run = store.listRuns().first else { return XCTFail("no run") }
        let tasks = store.listTasksForRun(run.id)
        XCTAssertEqual(tasks.count, 1, "TodoWrite completion is not a boundary")
        XCTAssertEqual(tasks[0].taskIndex, 0)
        XCTAssertNil(tasks[0].endedAt)

        let turns = store.listTurns(runId: run.id)
        XCTAssertEqual(turns.count, 2)
        XCTAssertEqual(turns[0]["task_id"] as? String, tasks[0].id)
        XCTAssertEqual(turns[1]["task_id"] as? String, tasks[0].id)
    }

    func testSessionEndClosesActiveTaskWithSessionEndBoundary() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let store = tmp.store
        let collector = ApmeCollector(store: store)
        openSessionAndRun(collector)

        collector.handleHook(event: "UserPromptSubmit", data: ["prompt": "x"])
        // Must grab runId BEFORE session_end — sessionToRun clears it there.
        guard let run = store.listRuns().first else { return XCTFail("no run") }

        collector.handleHook(event: "session_end", data: [:])

        let tasks = store.listTasksForRun(run.id)
        XCTAssertEqual(tasks.count, 1)
        XCTAssertEqual(tasks[0].boundarySignal, "session_end")
        XCTAssertNotNil(tasks[0].endedAt)
    }

    // MARK: - parseJudgeJson summary extraction

    func testParseJudgeJsonExtractsSummaryAndScores() async {
        let raw = #"""
        {
          "summary": "Added task boundary detection.",
          "completion": 0.9,
          "coherence": 0.8,
          "efficiency": 0.7,
          "overall": 0.85,
          "reasoning": "agent delivered end-to-end",
          "done": ["boundary detection"],
          "missed": []
        }
        """#
        guard let parsed = ApmeRunner.parseJudgeJson(raw) else {
            return XCTFail("parseJudgeJson returned nil")
        }
        XCTAssertEqual(parsed.summary, "Added task boundary detection.")
        XCTAssertEqual(parsed.scores["overall"] ?? -1, 0.85, accuracy: 0.001)
        XCTAssertEqual(parsed.scores["completion"] ?? -1, 0.9, accuracy: 0.001)
        XCTAssertEqual(parsed.scores["coherence"] ?? -1, 0.8, accuracy: 0.001)
        XCTAssertEqual(parsed.scores["efficiency"] ?? -1, 0.7, accuracy: 0.001)
        XCTAssertEqual(parsed.done ?? [], ["boundary detection"])
    }

    func testParseJudgeJsonSummaryIsOptional() async {
        // No summary field — the existing turn/run eval path must still parse.
        let raw = #"{"overall": 0.5, "reasoning": ""}"#
        guard let parsed = ApmeRunner.parseJudgeJson(raw) else {
            return XCTFail("parseJudgeJson returned nil")
        }
        XCTAssertNil(parsed.summary)
        XCTAssertEqual(parsed.scores["overall"] ?? -1, 0.5, accuracy: 0.001)
    }

    func testParseJudgeJsonSummaryClippedTo280() async {
        let longStr = String(repeating: "x", count: 400)
        let raw = "{\"summary\":\"\(longStr)\",\"overall\":0.5}"
        guard let parsed = ApmeRunner.parseJudgeJson(raw) else {
            return XCTFail("parseJudgeJson returned nil")
        }
        XCTAssertEqual(parsed.summary?.count, 280, "summary defensively clipped")
    }

    // MARK: - Deferred task_start emit + idle_gap timer (timeline UX)

    /// A single-turn conversation that never uses TodoWrite must not produce
    /// a `task_start` or `task_end` row on the dashboard timeline — the row
    /// would render as a TASK header with a spinner that never resolves
    /// (because there's no closing signal until session_end). The DB record
    /// is still written so APME evaluations stay accurate.
    func testSingleTurnDoesNotEmitTaskStartToTimeline() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let collector = ApmeCollector(store: tmp.store)
        var emitted: [DaemonTimelineEntry] = []
        collector.emitTimelineEntry = { emitted.append($0) }
        openSessionAndRun(collector)

        collector.handleHook(event: "UserPromptSubmit", data: ["prompt": "hello"])

        XCTAssertTrue(
            emitted.allSatisfy { $0.type != "task_start" && $0.type != "task_end" },
            "single-turn task must not surface a TASK row"
        )
        // But the DB row still exists for evaluation.
        guard let run = tmp.store.listRuns().first else { return XCTFail("no run") }
        XCTAssertEqual(tmp.store.listTasksForRun(run.id).count, 1)
    }

    /// As soon as a second user prompt arrives on the same task, the
    /// collector promotes the deferred `task_start` so the dashboard shows
    /// the conversation hierarchy.
    func testLazyOpenRunCreatesTaskWhenSessionStartMissed() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let collector = ApmeCollector(store: tmp.store)
        var emitted: [DaemonTimelineEntry] = []
        collector.emitTimelineEntry = { emitted.append($0) }

        // NO session_start — simulate a daemon that started mid-session (or a
        // dropped session_start hook). The first prompt must still open a run
        // + task, then a follow-up prompt must group under the SAME task and
        // promote the deferred header.
        collector.handleHook(event: "UserPromptSubmit", data: ["prompt": "first"])
        XCTAssertNotNil(collector.activeTaskId, "lazy openRun must create a task without session_start")
        let firstTaskId = collector.activeTaskId

        collector.handleHook(event: "UserPromptSubmit", data: ["prompt": "second"])
        XCTAssertEqual(collector.activeTaskId, firstTaskId, "follow-up prompt stays in the same task")
        let starts = emitted.filter { $0.type == "task_start" }
        XCTAssertEqual(starts.count, 1, "grouped follow-up promotes exactly one header")
    }

    func testSecondTurnEmitsDeferredTaskStart() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let collector = ApmeCollector(store: tmp.store)
        var emitted: [DaemonTimelineEntry] = []
        collector.emitTimelineEntry = { emitted.append($0) }
        openSessionAndRun(collector)

        collector.handleHook(event: "UserPromptSubmit", data: ["prompt": "first"])
        XCTAssertEqual(emitted.filter { $0.type == "task_start" }.count, 0)

        collector.handleHook(event: "UserPromptSubmit", data: ["prompt": "second"])
        let starts = emitted.filter { $0.type == "task_start" }
        XCTAssertEqual(starts.count, 1, "second turn promotes the TASK header")
        XCTAssertEqual(starts.first?.taskId, collector.activeTaskId)
    }

    /// TodoWrite is the explicit "this is a planned task" signal — emit the
    /// TASK header on first invocation regardless of turn count.
    func testTodoWriteTriggersImmediateTaskStartEmit() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let collector = ApmeCollector(store: tmp.store)
        var emitted: [DaemonTimelineEntry] = []
        collector.emitTimelineEntry = { emitted.append($0) }
        openSessionAndRun(collector)

        collector.handleHook(event: "UserPromptSubmit", data: ["prompt": "build it"])
        XCTAssertEqual(emitted.filter { $0.type == "task_start" }.count, 0)

        collector.handleHook(event: "PreToolUse", data: ["tool_name": "TodoWrite"])
        XCTAssertEqual(emitted.filter { $0.type == "task_start" }.count, 1)
    }

    /// When a task that was promoted to the timeline closes, a matching
    /// `task_end` row must reach the dashboard so the spinner can stop.
    /// (The opposite — a never-emitted task — is covered above.)
    func testPromotedTaskEmitsTaskEndOnClose() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let collector = ApmeCollector(store: tmp.store)
        var emitted: [DaemonTimelineEntry] = []
        collector.emitTimelineEntry = { emitted.append($0) }
        openSessionAndRun(collector)

        collector.handleHook(event: "UserPromptSubmit", data: ["prompt": "plan"])
        collector.handleHook(event: "PreToolUse", data: ["tool_name": "TodoWrite"])
        collector.handleHook(event: "PostToolUse", data: [
            "tool_name": "TodoWrite",
            "tool_input": ["todos": [["content": "a", "status": "completed"]]],
        ])
        collector.closeTaskExternal(boundarySignal: "manual")

        let kinds = emitted.map(\.type)
        XCTAssertEqual(kinds.filter { $0 == "task_start" }.count, 1)
        XCTAssertEqual(kinds.filter { $0 == "task_end" }.count, 1)
    }

    /// idle_gap timer: armed at the end of `setTurnResponse` (agent has
    /// delivered its reply). After `idleGapSec` of no new user prompt the
    /// task auto-closes with boundary `idle_gap`. Tests use a 50 ms
    /// threshold — production default is 90 s, mirroring the Node bridge
    /// OpenClaw adapter. `idleGapMinTurnAgeSec` is set to 0 here so the
    /// race-guard introduced for the Codex stop-time review doesn't make
    /// the test fight against itself (real production turns are easily
    /// older than the default 0.5 s by the time the agent responds).
    func testIdleGapTimerClosesTaskAfterInactivity() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let collector = ApmeCollector(store: tmp.store)
        collector.idleGapSec = 0.05
        collector.idleGapMinTurnAgeSec = 0
        openSessionAndRun(collector)

        // Open a task and let it cross the multi-turn threshold so the
        // task closure has something visible to emit.
        collector.handleHook(event: "UserPromptSubmit", data: ["prompt": "first"])
        collector.handleHook(event: "UserPromptSubmit", data: ["prompt": "second"])

        // Agent finishes responding — this is when the idle-gap timer arms.
        _ = collector.setTurnResponse("answer to second")

        XCTAssertNotNil(collector.activeTaskId, "task is open while waiting for next prompt")

        // Wait past the idle-gap window (idleGapSec * 4 to absorb jitter).
        try? await Task.sleep(nanoseconds: UInt64(0.25 * 1_000_000_000))

        XCTAssertNil(collector.activeTaskId, "idle_gap should auto-close the task")

        // Verify the boundary signal recorded matches.
        guard let run = tmp.store.listRuns().first else { return XCTFail("no run") }
        let tasks = tmp.store.listTasksForRun(run.id)
        XCTAssertEqual(tasks.first?.boundarySignal, "idle_gap")
    }

    /// A new user prompt arriving inside the idle-gap window must cancel
    /// the pending close — otherwise multi-turn debugging sessions would
    /// be split into separate tasks every 90 s.
    func testNewPromptCancelsIdleGapTimer() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let collector = ApmeCollector(store: tmp.store)
        collector.idleGapSec = 0.1
        collector.idleGapMinTurnAgeSec = 0
        openSessionAndRun(collector)

        collector.handleHook(event: "UserPromptSubmit", data: ["prompt": "first"])
        _ = collector.setTurnResponse("response one")  // arms idle-gap

        // Half-way through the window — keep talking.
        try? await Task.sleep(nanoseconds: UInt64(0.05 * 1_000_000_000))
        collector.handleHook(event: "UserPromptSubmit", data: ["prompt": "still talking"])

        // Wait past the original window — task must still be open.
        try? await Task.sleep(nanoseconds: UInt64(0.07 * 1_000_000_000))
        XCTAssertNotNil(collector.activeTaskId, "new prompt resets the idle timer")
    }

    /// Regression for the Codex stop-time review finding: the idle-gap
    /// timer must NOT fire while the assistant is still generating its
    /// reply. Previously `closeTurn` (called at the start of every new
    /// `user_prompt_submit`) armed the timer for 90 s, so a long agent
    /// generation that ran past the threshold would close its own task.
    /// The fix moves arming to `setTurnResponse`.
    func testIdleGapDoesNotFireDuringActiveGeneration() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let collector = ApmeCollector(store: tmp.store)
        collector.idleGapSec = 0.05
        openSessionAndRun(collector)

        // User submits a prompt. The agent is still generating — no
        // setTurnResponse yet. The timer must remain dormant.
        collector.handleHook(event: "UserPromptSubmit", data: ["prompt": "long running task"])

        try? await Task.sleep(nanoseconds: UInt64(0.2 * 1_000_000_000))

        XCTAssertNotNil(
            collector.activeTaskId,
            "idle-gap must not close the task while the agent is still generating"
        )
    }

    /// Defensive guard: if the idle-gap Task somehow runs after a new turn
    /// has opened (e.g. a continuation prompt won the race against the
    /// timer cancel), the `handleIdleGapFire` snapshot check on
    /// (taskId, turnId) must refuse to close. This drives that guard
    /// directly: arm with the active turn's id, swap the active turn
    /// out from under it, and confirm closeTask doesn't fire.
    func testIdleGapSnapshotTurnIdGuardPreventsStaleClose() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let collector = ApmeCollector(store: tmp.store)
        // Threshold short enough to fire quickly; we'll race a follow-up
        // prompt past the cancel via the actor scheduler.
        collector.idleGapSec = 0.05
        collector.idleGapMinTurnAgeSec = 0
        openSessionAndRun(collector)

        collector.handleHook(event: "UserPromptSubmit", data: ["prompt": "first"])
        _ = collector.setTurnResponse("done")

        // Continuation prompt — cancels the prior timer and opens a new
        // turn. In the race the cancel handles in-progress sleeps; the
        // turnId snapshot guards the post-sleep path.
        collector.handleHook(event: "UserPromptSubmit", data: ["prompt": "second"])

        // Even waiting well past the original window, the second turn is
        // active and the timer for the first turn must not fire on it.
        try? await Task.sleep(nanoseconds: UInt64(0.25 * 1_000_000_000))
        XCTAssertNotNil(
            collector.activeTaskId,
            "stale idle-gap timer must not close a task hosting a fresh turn"
        )
    }

    /// Codex stop-time review (2026-05-15, follow-up #3): the late
    /// stop-hook callback in `DaemonServer.swift:2792` carries the
    /// response text but is dispatched through `Task { await … }`. When
    /// a fast follow-up `user_prompt_submit` rotates `activeTurn` to a
    /// fresh new turn before the callback runs, the response was
    /// generated for the *previous* (now closed) turn — it must not
    /// mutate the fresh turn's record (the mid-session classifier and
    /// turn_judge would then read the wrong text). `setTurnResponse`
    /// disambiguates by comparing `chatEndTs` against
    /// `activeTurn.startedAt`: an earlier `chatEndTs` routes the
    /// response to `lastClosedTurnByRun` instead.
    func testStaleResponseRoutesToClosedTurnNotFreshTurn() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let collector = ApmeCollector(store: tmp.store)
        collector.idleGapMinTurnAgeSec = 0
        openSessionAndRun(collector)

        // Turn 1
        collector.handleHook(event: "UserPromptSubmit", data: ["prompt": "Q1"])

        // Capture a ts the Stop-hook's chat_end *would* carry — between
        // turn1 open and the follow-up prompt. Sleeping briefly ensures
        // turn2's `startedAt` lands strictly after `chatEndQ1`.
        let chatEndQ1 = Double(Int(Date().timeIntervalSince1970 * 1000))
        try? await Task.sleep(nanoseconds: UInt64(0.03 * 1_000_000_000))

        // Turn 2 (fast follow-up — `closeTurn` puts turn1 into
        // lastClosedTurnByRun, then turn2 opens fresh).
        collector.handleHook(event: "UserPromptSubmit", data: ["prompt": "Q2"])

        // Now the late callback arrives carrying Q1's chat_end ts.
        // `chatEndQ1 < turn2.startedAt` → response must route to turn1.
        _ = collector.setTurnResponse("Q1's stale answer", chatEndTs: chatEndQ1)

        guard let run = tmp.store.listRuns().first else { return XCTFail("no run") }
        let turns = tmp.store.listTurns(runId: run.id)
        XCTAssertEqual(turns.count, 2)
        let turn1 = turns.first(where: { ($0["turn_index"] as? Int) == 0 })
        let turn2 = turns.first(where: { ($0["turn_index"] as? Int) == 1 })
        XCTAssertEqual(
            turn1?["response"] as? String,
            "Q1's stale answer",
            "stale response should land on closed turn1"
        )
        let turn2Response = turn2?["response"] as? String
        XCTAssertNotEqual(
            turn2Response,
            "Q1's stale answer",
            "fresh turn2 must NOT be polluted by the stale Q1 response"
        )
    }

    /// Sanity check the disambiguator's non-race path: a `chatEndTs`
    /// that's *not* before `activeTurn.startedAt` (normal flow) attributes
    /// to activeTurn as before.
    func testSetTurnResponseAttributesToActiveTurnWhenChatEndIsCurrent() async {
        let tmp: (store: ApmeStore, dir: URL)
        do { tmp = try makeTempStore() } catch { return XCTFail("store") }
        defer { cleanup(tmp) }
        let collector = ApmeCollector(store: tmp.store)
        collector.idleGapMinTurnAgeSec = 0
        openSessionAndRun(collector)

        collector.handleHook(event: "UserPromptSubmit", data: ["prompt": "Q"])
        // chatEndTs slightly *after* turn start — normal in-turn callback.
        let chatEndNow = Double(Int(Date().timeIntervalSince1970 * 1000) + 50)
        let turnId = collector.setTurnResponse("answer", chatEndTs: chatEndNow)

        guard let run = tmp.store.listRuns().first else { return XCTFail("no run") }
        let turns = tmp.store.listTurns(runId: run.id)
        XCTAssertEqual(turns.count, 1)
        XCTAssertEqual(turns[0]["response"] as? String, "answer")
        XCTAssertEqual(turnId, turns[0]["id"] as? String)
    }

    /// Codex stop-time review (2026-05-15, follow-up #4): stale-routed
    /// responses must NOT arm the idle-gap timer either. Previously
    /// `setTurnResponse` always armed at the end — when the response
    /// landed on `lastClosedTurnByRun` via the stale fallback, the
    /// arming still targeted `activeTurn` (the fresh, still-generating
    /// turn) and only the age guard inside `scheduleIdleGapClose`
    /// blocked it. With `idleGapMinTurnAgeSec = 0` the age guard is
    /// disabled, exposing the bug. The fix gates arming on
    /// `attributedToActiveTurn`.
    func testStaleRoutedResponseDoesNotArmIdleGapOnFreshTurn() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let collector = ApmeCollector(store: tmp.store)
        collector.idleGapSec = 0.05
        collector.idleGapMinTurnAgeSec = 0  // disable the secondary guard
        openSessionAndRun(collector)

        collector.handleHook(event: "UserPromptSubmit", data: ["prompt": "Q1"])
        let chatEndQ1 = Double(Int(Date().timeIntervalSince1970 * 1000))
        try? await Task.sleep(nanoseconds: UInt64(0.03 * 1_000_000_000))

        collector.handleHook(event: "UserPromptSubmit", data: ["prompt": "Q2"])
        // Stale response → routes to closed turn1. With the fix this
        // call must NOT arm an idle-gap timer against the fresh turn2.
        _ = collector.setTurnResponse("Q1 stale", chatEndTs: chatEndQ1)

        // Wait past idleGapSec. If arming wrongly happened on turn2, the
        // timer's snapshot turnId would match the still-active turn2 and
        // closeTask would fire.
        try? await Task.sleep(nanoseconds: UInt64(0.2 * 1_000_000_000))
        XCTAssertNotNil(
            collector.activeTaskId,
            "stale-routed response must not arm idle-gap on the fresh active turn"
        )
    }

    /// As above (idle-gap regression), kept after the response-routing
    /// fix to confirm both guards co-exist.
    func testIdleGapDoesNotArmOnFreshActiveTurn() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let collector = ApmeCollector(store: tmp.store)
        collector.idleGapSec = 0.05
        // Any activeTurn younger than 500 ms is treated as race-tainted.
        // The brand-new turn we open below is 0 ms old.
        collector.idleGapMinTurnAgeSec = 0.5
        openSessionAndRun(collector)

        // Brand-new turn (age 0). Simulate a late stop-hook callback by
        // calling setTurnResponse immediately — like the racing async
        // path in DaemonServer.swift:2792.
        collector.handleHook(event: "UserPromptSubmit", data: ["prompt": "Q from race"])
        _ = collector.setTurnResponse("stale response from prior turn")

        // Wait past idleGapSec (50 ms) — if the guard worked, no timer is
        // armed and the task remains open. If the guard regressed, the
        // timer would fire and close the task here.
        try? await Task.sleep(nanoseconds: UInt64(0.2 * 1_000_000_000))
        XCTAssertNotNil(
            collector.activeTaskId,
            "fresh active turn must not be armed by a late/stale setTurnResponse"
        )
    }

    // MARK: - Gateway tool hook routing (Codex review #5 — start vs end discrimination)

    /// OpenClaw emits a `tool_exec` entry with `status="running"` and an
    /// `input` payload when a tool starts. OpenClawAdapter builds those
    /// into a non-empty `detail` blob ("status: running\ninput: {...}"),
    /// which the previous handler's `entry["detail"] != nil` fallback
    /// treated as "has output" and routed to `tool_end`. The strict
    /// discriminator now lives in `DaemonServer.gatewayToolHookFromEntry`:
    /// only `status in {complete,error,failed}` or a non-nil
    /// `toolOutput` qualifies as end. Running-with-input → start.
    func testGatewayToolRunningWithInputRoutesAsStart() async {
        let entry: [String: Any] = [
            "raw": "shell · running",
            "type": "tool_exec",
            "toolName": "shell",
            "toolInput": ["command": "ls -la"],
            "status": "running",
            "detail": "status: running\ninput: {\"command\":\"ls -la\"}",
        ]
        let routed = DaemonServer.gatewayToolHookFromEntry(entry)
        XCTAssertEqual(routed.event, "tool_start", "status=running must route as tool_start even when detail is non-nil")
        XCTAssertEqual(routed.data["tool_name"] as? String, "shell")
        XCTAssertNotNil(routed.data["tool_input"])
        XCTAssertNil(routed.data["tool_response"])
    }

    /// Complete with output → tool_end.
    func testGatewayToolCompleteWithOutputRoutesAsEnd() async {
        let entry: [String: Any] = [
            "raw": "shell · complete",
            "type": "tool_exec",
            "toolName": "shell",
            "toolInput": ["command": "ls"],
            "toolOutput": "total 0",
            "status": "complete",
        ]
        let routed = DaemonServer.gatewayToolHookFromEntry(entry)
        XCTAssertEqual(routed.event, "tool_end")
        XCTAssertEqual(routed.data["tool_name"] as? String, "shell")
        XCTAssertEqual(routed.data["tool_response"] as? String, "total 0")
    }

    /// Error status → tool_end (output may be absent — the agent failed
    /// before producing one).
    func testGatewayToolErrorStatusRoutesAsEnd() async {
        let entry: [String: Any] = [
            "raw": "shell · error",
            "type": "tool_exec",
            "toolName": "shell",
            "status": "error",
        ]
        let routed = DaemonServer.gatewayToolHookFromEntry(entry)
        XCTAssertEqual(routed.event, "tool_end")
    }

    /// Output present without explicit status → tool_end (agent produced
    /// a result even if it didn't tag it).
    func testGatewayToolOutputWithoutStatusRoutesAsEnd() async {
        let entry: [String: Any] = [
            "raw": "shell",
            "type": "tool_exec",
            "toolName": "shell",
            "toolOutput": "done",
        ]
        let routed = DaemonServer.gatewayToolHookFromEntry(entry)
        XCTAssertEqual(routed.event, "tool_end")
    }

    /// Legacy entry (no structured `toolName`/`toolOutput`, only `raw` of
    /// the form "{name} · {status}") must still split on " · " to recover
    /// the tool name and route by status.
    func testGatewayToolLegacyRawSplitsAndRoutesAsStart() async {
        let entry: [String: Any] = [
            "raw": "shell · running",
            "type": "tool_exec",
        ]
        let routed = DaemonServer.gatewayToolHookFromEntry(entry)
        XCTAssertEqual(routed.data["tool_name"] as? String, "shell", "split on ' · ' to recover legacy name")
        XCTAssertEqual(routed.event, "tool_start")
    }

    /// No status, no toolOutput → start (default — tool is still in flight).
    func testGatewayToolNoStatusRoutesAsStart() async {
        let entry: [String: Any] = [
            "raw": "shell",
            "type": "tool_exec",
            "toolName": "shell",
        ]
        let routed = DaemonServer.gatewayToolHookFromEntry(entry)
        XCTAssertEqual(routed.event, "tool_start")
    }

    /// Codex stop-time review #6 (2026-05-16): JSON `null` values arrive
    /// in `[String: Any]` dicts as `NSNull`, which `Optional` treats as
    /// "set" (`Optional.some(NSNull())`). A naive `toolOutput != nil`
    /// check then misclassified a running tool whose payload carried an
    /// explicit `"toolOutput": null` as having real output, routing it
    /// to `tool_end`. The fix unwraps NSNull as absent in the router
    /// (`unwrapJSONValue`) AND filters it on the producer side
    /// (`OpenClawAdapter.firstJSONValue`).
    func testGatewayToolExplicitNullToolOutputRoutesAsStart() async {
        let entry: [String: Any] = [
            "raw": "shell · running",
            "type": "tool_exec",
            "toolName": "shell",
            "toolInput": ["command": "sleep 30"],
            "toolOutput": NSNull(),  // explicit JSON null
            "status": "running",
        ]
        let routed = DaemonServer.gatewayToolHookFromEntry(entry)
        XCTAssertEqual(routed.event, "tool_start",
            "NSNull toolOutput must be treated as absent, not as real output")
        XCTAssertNil(routed.data["tool_response"],
            "NSNull must not leak into the APME payload as `tool_response: null`")
    }

    /// Defensive: explicit-null `toolInput` should also be dropped (not
    /// stored as NSNull in the payload). Cleaner downstream payload
    /// inspection + matches the firstJSONValue contract end-to-end.
    func testGatewayToolExplicitNullToolInputDroppedFromPayload() async {
        let entry: [String: Any] = [
            "raw": "shell · running",
            "type": "tool_exec",
            "toolName": "shell",
            "toolInput": NSNull(),
            "status": "running",
        ]
        let routed = DaemonServer.gatewayToolHookFromEntry(entry)
        XCTAssertEqual(routed.event, "tool_start")
        XCTAssertNil(routed.data["tool_input"],
            "NSNull tool_input must not be serialized into the hook data")
    }

    // MARK: - Gateway tool hook: real tool name + input/output (Codex review #5)

    /// Gateway (OpenClaw) tool events arrive via DaemonServer's
    /// `gateway_timeline_entry` handler, which used to wire only the
    /// placeholder `entry["raw"]` (e.g. "tool · running") into the APME
    /// hook — leaving sqlite `steps.tool_name = "tool"` and an empty
    /// `payload` for every Gateway tool call. The new contract is:
    /// OpenClawAdapter emits `toolName`/`toolInput`/`toolOutput` as
    /// out-of-band keys, the handler maps them to a Claude-Code-shaped
    /// hook payload (`tool_name`/`tool_input`/`tool_response`), and
    /// ApmeCollector.recordStep persists them through the `payload`
    /// JSON blob.
    ///
    /// This test drives the collector directly with the new payload
    /// shape — covering the contract the DaemonServer hand-off has to
    /// produce, without needing the full Gateway/WS infrastructure.
    func testGatewayToolHookStoresRealNameAndStructuredInput() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let collector = ApmeCollector(store: tmp.store)
        collector.idleGapMinTurnAgeSec = 0
        // Mirror the production hand-off exactly: DaemonServer opens the
        // gateway run with session_id "openclaw-gateway" on connect and
        // stamps the same id on every synthesized prompt/tool payload
        // (connectGatewayAdapter / handleGatewayEvent). The per-session
        // collector drops events for sessions it never opened — attributing
        // them to "whichever session is active" was the cross-session
        // contamination this refactor removes.
        collector.handleHook(event: "session_start", data: [
            "session_id": "openclaw-gateway",
            "agent_type": "openclaw",
            "project_name": "OpenClaw",
        ])

        collector.handleHook(event: "UserPromptSubmit", data: [
            "session_id": "openclaw-gateway",
            "prompt": "summarize repo",
        ])

        // Realistic OpenClaw tool_start payload after the fix: real
        // tool name + structured input dict (mirrors Claude Code's
        // PreToolUse hook shape).
        collector.handleHook(event: "tool_start", data: [
            "session_id": "openclaw-gateway",
            "tool_name": "shell",
            "tool_input": ["command": "ls -la"],
            "status": "running",
        ])

        // tool_end follow-up with output payload.
        collector.handleHook(event: "tool_end", data: [
            "session_id": "openclaw-gateway",
            "tool_name": "shell",
            "tool_input": ["command": "ls -la"],
            "tool_response": "total 0\ndrwxr-xr-x...",
            "status": "complete",
        ])

        guard let run = tmp.store.listRuns().first else { return XCTFail("no run") }
        let steps = tmp.store.listSteps(runId: run.id)

        // The tool_start + tool_end rows must carry the real tool name.
        let toolSteps = steps.filter { ($0.kind == "tool_start" || $0.kind == "tool_end") }
        XCTAssertGreaterThanOrEqual(toolSteps.count, 2, "both tool_start and tool_end should be persisted")
        XCTAssertTrue(toolSteps.allSatisfy { $0.toolName == "shell" }, "real tool name (not 'tool' placeholder) must reach steps.tool_name")

        // Payload column should carry the structured input/output so
        // downstream rubric / replay can reconstruct what the agent did.
        let payloads = toolSteps.map(\.payload)
        XCTAssertTrue(
            payloads.contains(where: { $0.contains("\"command\":\"ls -la\"") }),
            "tool_input dict must be serialized into the steps.payload JSON"
        )
        XCTAssertTrue(
            payloads.contains(where: { $0.contains("\"tool_response\"") }),
            "tool_response should be persisted on the tool_end step"
        )
    }

    /// The handler must also tolerate the legacy `raw` placeholder shape
    /// (entries pre-dating the structured-extras change). The DaemonServer
    /// branch splits on " · " — this test exercises ApmeCollector with the
    /// pre-split name so the contract on its side is documented even
    /// though the splitting itself lives in DaemonServer.
    func testToolNameNotTreatedAsTodoWriteUnlessExact() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let collector = ApmeCollector(store: tmp.store)
        collector.idleGapMinTurnAgeSec = 0
        openSessionAndRun(collector)

        var emitted: [DaemonTimelineEntry] = []
        collector.emitTimelineEntry = { emitted.append($0) }

        collector.handleHook(event: "UserPromptSubmit", data: ["prompt": "tool race"])
        // A tool_start whose name happens to be the substring "tool · …"
        // must NOT be mis-detected as TodoWrite (which would promote the
        // task to the visible timeline). Guards regression: previously
        // tool_name="tool" never matched "TodoWrite", but the substring
        // could have ambiguous future fall-through.
        collector.handleHook(event: "PreToolUse", data: [
            "session_id": "openclaw-gateway",
            "tool_name": "tool · running",
        ])

        XCTAssertEqual(
            emitted.filter { $0.type == "task_start" }.count,
            0,
            "non-TodoWrite tool must not promote task to timeline"
        )
    }

    // MARK: - Per-session chat turn anchor tracker (lost-Stop resync / 2026-07-11)

    /// Normal turn: chat_start opens the turn, the Stop hook claims its
    /// anchor exactly once, and a duplicate/late Stop claims nothing —
    /// so it can't re-emit the previous turn's completion pair.
    func testTurnAnchorClaimOnceAndDuplicateStopSuppressed() async {
        var t = ChatTurnAnchorTracker()
        t.noteChatStart(sid: "s1", ts: 1000)
        XCTAssertEqual(t.claimOpenTurn(sid: "s1"), 1000)
        XCTAssertNil(t.claimOpenTurn(sid: "s1"), "duplicate Stop finds the turn closed")
    }

    /// THE regression the tracker replaces the FIFO queue for: turn 1's
    /// Stop hook is lost. Under FIFO, turn 2's Stop popped turn 1's
    /// orphaned head — a permanent off-by-one that mis-anchored every
    /// later chat_response (responses rendered standalone / merged into
    /// the wrong turn). The tracker re-syncs on every chat_start: the
    /// newest prompt supersedes the orphaned anchor, so turn 2's Stop
    /// claims turn 2's own ts.
    func testTurnAnchorLostStopResyncsOnNextChatStart() async {
        var t = ChatTurnAnchorTracker()
        t.noteChatStart(sid: "s1", ts: 1000) // turn 1 — its Stop never arrives
        t.noteChatStart(sid: "s1", ts: 5000) // turn 2 supersedes the orphan
        XCTAssertEqual(t.claimOpenTurn(sid: "s1"), 5000, "turn 2's Stop claims turn 2's anchor")
        XCTAssertNil(t.claimOpenTurn(sid: "s1"), "orphaned turn 1 anchor is gone, not queued")
    }

    /// Node daemon parity trade-off, documented on purpose: when a
    /// follow-up chat_start genuinely lands before the previous turn's
    /// Stop, that Stop claims the NEWER turn's anchor (the Node
    /// backscan does the same — most recent chat_start newer than the
    /// last completion IS the open turn) and the second Stop finds the
    /// turn closed. Accepted because hook-observed turns are serial per
    /// session and lost Stops vastly outnumber true interleaves.
    func testTurnAnchorFollowupSupersedesPendingAnchor() async {
        var t = ChatTurnAnchorTracker()
        t.noteChatStart(sid: "s1", ts: 1000) // turn 1
        t.noteChatStart(sid: "s1", ts: 5000) // turn 2 before turn 1's Stop
        XCTAssertEqual(t.claimOpenTurn(sid: "s1"), 5000)
        XCTAssertNil(t.claimOpenTurn(sid: "s1"))
    }

    /// Anchors are independent per sessionId — a multi-agent dashboard
    /// (Claude + Codex running in parallel) must not cross-stamp.
    func testTurnAnchorIsolatedAcrossSessions() async {
        var t = ChatTurnAnchorTracker()
        t.noteChatStart(sid: "claude", ts: 10)
        t.noteChatStart(sid: "codex", ts: 99)
        XCTAssertEqual(t.claimOpenTurn(sid: "codex"), 99)
        XCTAssertEqual(t.claimOpenTurn(sid: "claude"), 10)
    }

    // MARK: - chat_response startedAt anchor fallback (2026-07-13)
    //
    // The timeline data audit found 42% of Swift chat_response rows shipped
    // `startedAt = nil` — a duplicate/late Stop claimed nil even though the
    // turn's chat_start was still on the timeline, so the answer rendered
    // orphaned ("답변만 튀어나옴"). `lastChatStart` survives the claim and backs
    // the emit-path fallback `claimOpenTurn(sid) ?? lastChatStart(sid)`.

    /// `lastChatStart` retains the anchor across a claim, so a second (late/
    /// duplicate) Stop can still anchor its response to the turn's chat_start.
    func testTurnAnchorLastChatStartSurvivesClaim() async {
        var t = ChatTurnAnchorTracker()
        t.noteChatStart(sid: "s1", ts: 1000)
        XCTAssertEqual(t.claimOpenTurn(sid: "s1"), 1000)
        XCTAssertNil(t.claimOpenTurn(sid: "s1"), "open turn consumed")
        XCTAssertEqual(t.lastChatStart(sid: "s1"), 1000,
                       "anchor fallback survives the claim so a late response isn't orphaned")
    }

    /// The fallback tracks the MOST RECENT chat_start — a fresh prompt updates
    /// it, so a claimed-nil response anchors to the current turn, not a stale one.
    func testTurnAnchorLastChatStartTracksNewestPrompt() async {
        var t = ChatTurnAnchorTracker()
        t.noteChatStart(sid: "s1", ts: 1000)
        _ = t.claimOpenTurn(sid: "s1")
        t.noteChatStart(sid: "s1", ts: 5000)
        XCTAssertEqual(t.lastChatStart(sid: "s1"), 5000)
    }

    /// No chat_start seen yet → nil (a genuinely anchorless observed response
    /// stays null; there is no turn to pair with).
    func testTurnAnchorLastChatStartNilBeforeAnyPrompt() async {
        let t = ChatTurnAnchorTracker()
        XCTAssertNil(t.lastChatStart(sid: "s1"))
    }

    /// `clear` (session_end / eviction) drops the fallback too — a post-close
    /// response must not anchor to a pre-session_end prompt.
    func testTurnAnchorLastChatStartClearedOnSessionEnd() async {
        var t = ChatTurnAnchorTracker()
        t.noteChatStart(sid: "s1", ts: 1000)
        t.clear(sid: "s1")
        XCTAssertNil(t.lastChatStart(sid: "s1"))
        XCTAssertNil(t.claimOpenTurn(sid: "s1"))
    }

    /// `peekOpenTurn` is for mid-turn rows (tool_exec) that stamp the
    /// turn currently generating without consuming the anchor the Stop
    /// hook owns — and it goes nil once the Stop claims the turn, so a
    /// straggler tool event can't anchor to a closed turn.
    func testTurnAnchorPeekNonConsumingAndClosedAfterClaim() async {
        var t = ChatTurnAnchorTracker()
        t.noteChatStart(sid: "s1", ts: 1000)
        XCTAssertEqual(t.peekOpenTurn(sid: "s1"), 1000)
        XCTAssertEqual(t.peekOpenTurn(sid: "s1"), 1000, "peek is idempotent")
        XCTAssertTrue(t.hasOpenTurn(sid: "s1"))
        XCTAssertEqual(t.claimOpenTurn(sid: "s1"), 1000)
        XCTAssertNil(t.peekOpenTurn(sid: "s1"))
        XCTAssertFalse(t.hasOpenTurn(sid: "s1"))
    }

    /// No TTL: the old queue expired entries after 10 minutes, so a
    /// legitimately long agentic turn (>10 min of tools/thinking) lost
    /// its anchor and the response rendered standalone. The tracker is
    /// clock-free — an anchor stays claimable until its Stop arrives or
    /// a newer prompt supersedes it.
    func testTurnAnchorHasNoTTL() async {
        var t = ChatTurnAnchorTracker()
        t.noteChatStart(sid: "s1", ts: 1) // arbitrarily old wall-ms value
        XCTAssertEqual(t.claimOpenTurn(sid: "s1"), 1)
    }

    /// Empty/unknown-session access must not crash, and `clear` drops
    /// the open turn (session_end / stale-eviction path).
    func testTurnAnchorEmptyAccessSafeAndClear() async {
        var t = ChatTurnAnchorTracker()
        XCTAssertNil(t.claimOpenTurn(sid: "unknown"))
        XCTAssertNil(t.peekOpenTurn(sid: "unknown"))
        XCTAssertFalse(t.hasOpenTurn(sid: "unknown"))
        t.clear(sid: "unknown") // no-op

        t.noteChatStart(sid: "s1", ts: 1000)
        t.clear(sid: "s1")
        XCTAssertNil(t.claimOpenTurn(sid: "s1"))

        // Re-note after a claim/clear reopens cleanly.
        t.noteChatStart(sid: "s1", ts: 2000)
        XCTAssertEqual(t.claimOpenTurn(sid: "s1"), 2000)
    }

    // MARK: - updateRun outcome round-trip (Codex review #6 / 2026-05-16)

    /// Regression for the silent-drop bug in `ApmeStore.updateRun`'s
    /// column map. The map gates which Swift keys are bound to UPDATE
    /// SET clauses; any key missing from the map is `continue`d past
    /// without an error, so `evaluateOutcome → updateRun(... outcome ...)`
    /// previously turned into an empty UPDATE and the same 6 closed runs
    /// got re-evaluated every `apmeEvalTick` (30 s) forever — surfaced
    /// in production as "outcome 2B5A8489: abandoned(medium)" repeating
    /// 217× in the daemon log across a single 5000-line window.
    ///
    /// This test writes the four outcome fields directly through
    /// `updateRun` and verifies that `getRun` reads them back. If a
    /// future column is added to `runs` and someone forgets to extend
    /// the colMap, this assertion fails immediately instead of silently
    /// shipping a re-eval cycle into production.
    func testUpdateRunPersistsOutcomeFields() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let store = tmp.store

        let runId = UUID().uuidString
        store.insertRun(ApmeRun(
            id: runId, sessionId: "s1", agentType: "claude-code",
            modelId: nil, projectName: nil, projectPath: nil,
            taskPrompt: nil, startedAt: 1, endedAt: 100
        ))

        // Mirror the exact field set that ApmeOutcomeEngine.evaluateOutcome
        // hands to updateRun.
        store.updateRun(id: runId, fields: [
            "outcome": "committed",
            "outcomeConfidence": "high",
            "efficiencyJson": #"{"response_kind":"text","duration_ms":4200}"#,
            "compositeScore": 0.72,
        ])

        guard let run = store.getRun(id: runId) else { return XCTFail("run missing") }
        XCTAssertEqual(run.outcome, "committed", "outcome must round-trip through updateRun")
        XCTAssertEqual(run.outcomeConfidence, "high", "outcomeConfidence must round-trip")
        XCTAssertEqual(run.compositeScore ?? .nan, 0.72, accuracy: 0.0001)
        XCTAssertTrue(
            run.efficiencyJson?.contains("\"duration_ms\":4200") ?? false,
            "efficiencyJson body must survive UPDATE/SELECT"
        )
    }

    // MARK: - Concurrent sessions (per-session task isolation)

    /// Regression for cross-session taskId contamination: the collector used
    /// to hold ONE activeTask scalar for the whole daemon, so with two
    /// concurrent sessions every timeline stamp copied whichever session
    /// most recently opened a task — nesting unrelated Codex/Claude turns
    /// under one TASK header. Per-session maps must keep runs, tasks, and
    /// turn counts fully isolated.
    func testConcurrentSessionsKeepIsolatedTasks() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let collector = ApmeCollector(store: tmp.store)
        var emitted: [DaemonTimelineEntry] = []
        collector.emitTimelineEntry = { emitted.append($0) }

        collector.handleHook(event: "session_start", data: [
            "session_id": "sess-A", "agent_type": "claude-code", "project_name": "projA",
        ])
        collector.handleHook(event: "session_start", data: [
            "session_id": "sess-B", "agent_type": "claude-code", "project_name": "projB",
        ])

        // Interleaved prompts: A, B, A — B's prompt must not rotate A's task.
        collector.handleHook(event: "UserPromptSubmit", data: ["session_id": "sess-A", "prompt": "A first"])
        collector.handleHook(event: "UserPromptSubmit", data: ["session_id": "sess-B", "prompt": "B first"])
        collector.handleHook(event: "UserPromptSubmit", data: ["session_id": "sess-A", "prompt": "A second"])

        let taskA = collector.activeTaskId(sessionId: "sess-A")
        let taskB = collector.activeTaskId(sessionId: "sess-B")
        XCTAssertNotNil(taskA)
        XCTAssertNotNil(taskB)
        XCTAssertNotEqual(taskA, taskB, "concurrent sessions must own distinct tasks")

        // Each session got its own run, keyed by the REAL session id — this
        // is what lets task_start/task_end rows survive the dashboard's
        // per-session filter.
        let runs = tmp.store.listRuns()
        let runA = runs.first { $0.sessionId == "sess-A" }
        let runB = runs.first { $0.sessionId == "sess-B" }
        XCTAssertNotNil(runA)
        XCTAssertNotNil(runB)

        // A reached its second turn → exactly one promoted header, carrying
        // A's session id and A's taskId (not B's).
        let starts = emitted.filter { $0.type == "task_start" }
        XCTAssertEqual(starts.count, 1, "only session A reached its second turn")
        XCTAssertEqual(starts.first?.sessionId, "sess-A")
        XCTAssertEqual(starts.first?.taskId, taskA)

        // Turn counts stay per-session: A=2, B=1.
        XCTAssertEqual(tmp.store.listTurns(runId: runA!.id).count, 2)
        XCTAssertEqual(tmp.store.listTurns(runId: runB!.id).count, 1)
    }

    /// `setTurnResponse(sessionId:)` must land the response on THAT
    /// session's open turn even when another session prompted afterwards
    /// (i.e. the response target is not the most recently active session).
    func testSetTurnResponseRoutesBySessionId() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let collector = ApmeCollector(store: tmp.store)

        collector.handleHook(event: "session_start", data: [
            "session_id": "sess-A", "agent_type": "claude-code",
        ])
        collector.handleHook(event: "session_start", data: [
            "session_id": "sess-B", "agent_type": "claude-code",
        ])
        collector.handleHook(event: "UserPromptSubmit", data: ["session_id": "sess-A", "prompt": "A question"])
        collector.handleHook(event: "UserPromptSubmit", data: ["session_id": "sess-B", "prompt": "B question"])

        // A's response arrives AFTER B prompted — the sessionless legacy
        // fallback would have written it onto B's turn.
        _ = collector.setTurnResponse("A answer", sessionId: "sess-A")

        let runs = tmp.store.listRuns()
        guard let runA = runs.first(where: { $0.sessionId == "sess-A" }),
              let runB = runs.first(where: { $0.sessionId == "sess-B" }) else {
            return XCTFail("runs missing")
        }
        let turnA = tmp.store.listTurns(runId: runA.id).first
        let turnB = tmp.store.listTurns(runId: runB.id).first
        XCTAssertEqual(turnA?["response"] as? String, "A answer")
        XCTAssertNil(turnB?["response"] as? String, "B's turn must stay untouched")
    }

    func testOpenClawTurnIdentityDoesNotReassignEarlierTurns() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let collector = ApmeCollector(store: tmp.store)
        let sid = "openclaw-model-switch"
        collector.handleHook(event: "session_start", data: ["session_id": sid, "agent_type": "openclaw"])

        func complete(_ prompt: String, _ model: String, _ provider: String) {
            collector.handleHook(event: "UserPromptSubmit", data: ["session_id": sid, "prompt": prompt])
            _ = collector.setTurnResponse("answer \(prompt)", sessionId: sid)
            collector.handleHook(event: "stop", data: ["session_id": sid])
            collector.updateTurnIdentity(modelId: model, provider: provider, sessionId: sid)
        }
        complete("one", "glm-5.3", "z-ai")
        complete("two", "claude-sonnet-4-6", "anthropic")

        guard let run = tmp.store.listRuns().first(where: { $0.sessionId == sid }) else {
            return XCTFail("run missing")
        }
        let turns = tmp.store.listTurns(runId: run.id)
        XCTAssertEqual(turns.map { $0["model_id"] as? String }, ["glm-5.3", "claude-sonnet-4-6"])
        XCTAssertEqual(turns.map { $0["provider"] as? String }, ["zai", "anthropic"])
        let task = tmp.store.listTasksForRun(run.id).first
        XCTAssertEqual(task?.modelId, "mixed")
        XCTAssertEqual(task?.provider, "mixed")
    }

    func testOpenClawFullFinalWinsBothResponseArrivalOrders() async throws {
        for projectionFirst in [true, false] {
            let tmp = try makeTempStore()
            defer { cleanup(tmp) }
            let collector = ApmeCollector(store: tmp.store)
            let sid = "openclaw-response-\(projectionFirst)"
            collector.handleHook(event: "session_start", data: ["session_id": sid, "agent_type": "openclaw"])
            collector.handleHook(event: "UserPromptSubmit", data: ["session_id": sid, "prompt": "long answer"])
            let full = String(repeating: "full-response-block ", count: 550) + "AUTHORITATIVE-TAIL"
            let projection = String(full.prefix(8_000))
            if projectionFirst {
                _ = collector.setTurnResponse(projection, sessionId: sid, source: "session_message_projection")
                _ = collector.setTurnResponse(full, sessionId: sid, source: "chat_final")
            } else {
                _ = collector.setTurnResponse(full, sessionId: sid, source: "chat_final")
                _ = collector.setTurnResponse(projection, sessionId: sid, source: "session_message_projection")
            }
            guard let run = tmp.store.listRuns().first(where: { $0.sessionId == sid }),
                  let turn = tmp.store.listTurns(runId: run.id).first,
                  let task = tmp.store.listTasksForRun(run.id).first else {
                return XCTFail("response rows missing")
            }
            XCTAssertEqual(turn["response"] as? String, String(full.prefix(10_000)))
            let assistantRows = tmp.store.listSampleEventRows(task.id)
                .filter { ($0["kind"] as? String) == "assistant_message" }
            XCTAssertEqual(assistantRows.count, 1)
        }
    }

    func testCostProvenanceSeparatesUnpricedZeroFromKnownFreeLocal() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let collector = ApmeCollector(store: tmp.store)

        for (sid, model) in [("remote-zero", "future/model"), ("local-zero", "mlx:qwen3")] {
            collector.handleHook(event: "session_start", data: ["session_id": sid, "agent_type": "openclaw"])
            collector.handleHook(event: "UserPromptSubmit", data: ["session_id": sid, "prompt": "go"])
            collector.updateTurnIdentity(modelId: model, provider: nil, sessionId: sid)
            collector.addUsageIncrement(inputTokens: 10, outputTokens: 1, costUsd: 0, sessionId: sid)
        }

        let runs = tmp.store.listRuns()
        XCTAssertEqual(runs.first(where: { $0.sessionId == "remote-zero" })?.costKnown, false)
        XCTAssertEqual(runs.first(where: { $0.sessionId == "local-zero" })?.costKnown, true)
    }

    func testLaterUnpricedCallPoisonsAggregateButKeepsPriorNumericCost() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let collector = ApmeCollector(store: tmp.store)
        let sid = "partial-cost"
        collector.handleHook(event: "session_start", data: ["session_id": sid, "agent_type": "openclaw"])
        collector.handleHook(event: "UserPromptSubmit", data: ["session_id": sid, "prompt": "go"])
        collector.updateTurnIdentity(modelId: "future/model", provider: nil, sessionId: sid)
        collector.addUsageIncrement(inputTokens: 10, outputTokens: 1, costUsd: 0.5, sessionId: sid)
        collector.addUsageIncrement(inputTokens: 5, outputTokens: 1, costUsd: nil, sessionId: sid)

        guard let run = tmp.store.listRuns().first(where: { $0.sessionId == sid }) else {
            return XCTFail("run missing")
        }
        XCTAssertEqual(run.costUsd, 0.5)
        XCTAssertEqual(run.costKnown, false)
        let task = try XCTUnwrap(tmp.store.listTasksForRun(run.id).first)
        XCTAssertFalse(task.costKnown)
        XCTAssertEqual(task.inputTokens, 15)
        XCTAssertEqual(task.outputTokens, 2)
        tmp.store.updateTask(id: task.id, fields: ["inputTokens": 0, "outputTokens": 0])
        tmp.store.close()
        XCTAssertTrue(tmp.store.open())
        XCTAssertEqual(tmp.store.getTask(id: task.id)?.inputTokens, 15)
        XCTAssertEqual(tmp.store.getTask(id: task.id)?.outputTokens, 2)
    }

    /// session_end for one session must not tear down the other session's
    /// task (the single-activeHookSession design attributed a session_end
    /// to whichever session started most recently).
    func testSessionEndClosesOnlyItsOwnTask() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let collector = ApmeCollector(store: tmp.store)

        collector.handleHook(event: "session_start", data: [
            "session_id": "sess-A", "agent_type": "claude-code",
        ])
        collector.handleHook(event: "session_start", data: [
            "session_id": "sess-B", "agent_type": "claude-code",
        ])
        collector.handleHook(event: "UserPromptSubmit", data: ["session_id": "sess-A", "prompt": "A work"])
        collector.handleHook(event: "UserPromptSubmit", data: ["session_id": "sess-B", "prompt": "B work"])

        collector.handleHook(event: "session_end", data: ["session_id": "sess-A"])

        XCTAssertNil(collector.activeTaskId(sessionId: "sess-A"), "A's task closed with its session")
        XCTAssertNotNil(collector.activeTaskId(sessionId: "sess-B"), "B's task survives A's session_end")
    }

    // MARK: - Subagent census → SessionSample producer

    func testSubagentLifecyclePersistsAcrossModelUpdateAndReachesRollup() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let collector = ApmeCollector(store: tmp.store)
        let sid = "parent-subagent"

        collector.handleHook(event: "session_start", data: [
            "session_id": sid,
            "agent_type": "claude-code",
            "model_name": "claude-opus-5",
        ])
        collector.handleHook(event: "UserPromptSubmit", data: [
            "session_id": sid,
            "prompt": "review the authentication changes in parallel",
        ])
        guard let taskId = collector.activeTaskId(sessionId: sid) else {
            return XCTFail("active parent task missing")
        }

        XCTAssertTrue(collector.noteSubagentLifecycle(
            sessionId: sid,
            id: "child-review-2",
            name: "reviewer#iew2",
            phase: "started",
            ts: 1_000
        ))
        collector.updateTurnIdentity(
            modelId: "claude-opus-5-1", provider: "anthropic", sessionId: sid)
        XCTAssertTrue(collector.noteSubagentLifecycle(
            sessionId: sid,
            id: "child-review-2",
            name: "reviewer#iew2",
            phase: "completed",
            ts: 6_000,
            startedAt: 1_000,
            summary: "Found two authentication race conditions."
        ))

        guard let sample = tmp.store.getSampleDict(taskId),
              let model = sample["model"] as? [String: Any],
              let events = sample["events"] as? [[String: Any]] else {
            return XCTFail("sample missing")
        }
        XCTAssertEqual(model["modelId"] as? String, "claude-opus-5-1")
        XCTAssertEqual(model["subagents"] as? [String], ["reviewer#iew2"])
        let children = events.filter { ($0["kind"] as? String) == "subagent" }
        XCTAssertEqual(children.count, 2)
        XCTAssertEqual(children.last?["durationMs"] as? Int, 5_000)

        let trajectory = ApmeRunner.buildTrajectoryLines(sample: sample)
        XCTAssertTrue(trajectory.contains(
            "  subagent reviewer#iew2 → completed (5s): Found two authentication race conditions."))
        let prompt = ApmeRunner.buildTaskJudgePrompt(
            rubricPrompt: "rubric",
            category: "code",
            boundarySignal: "session_end",
            turns: tmp.store.listTurnsForTask(taskId),
            sample: sample
        )
        XCTAssertTrue(prompt.contains("--- TASK TRAJECTORY ---"))
        XCTAssertTrue(prompt.contains("subagent reviewer#iew2 → completed"))

        var graphOptions = ApmeGraphProjection.Options()
        graphOptions.minHubDegree = 1
        graphOptions.includeTurns = false
        let graph = ApmeGraphProjection.build(store: tmp.store, options: graphOptions)
        let nodes = graph["nodes"] as? [[String: Any]] ?? []
        let edges = graph["edges"] as? [[String: Any]] ?? []
        let childId = "subagent:\(sid):child-review-2"
        let child = nodes.first { ($0["id"] as? String) == childId }
        XCTAssertEqual(child?["kind"] as? String, "subagent")
        XCTAssertEqual((child?["meta"] as? [String: Any])?["phase"] as? String, "completed")
        XCTAssertTrue(edges.contains {
            ($0["from"] as? String) == "task:\(taskId)"
                && ($0["to"] as? String) == childId
                && ($0["kind"] as? String) == "delegated"
        })
    }

    func testSubagentLifecycleRefusesMissingParentTask() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let collector = ApmeCollector(store: tmp.store)
        collector.handleHook(event: "session_start", data: [
            "session_id": "parent-no-task", "agent_type": "codex-cli",
        ])
        XCTAssertFalse(collector.noteSubagentLifecycle(
            sessionId: "parent-no-task",
            id: "child-1",
            name: "reviewer#ild1",
            phase: "started",
            ts: 1_000
        ))
    }

    // MARK: - task_rollup rubric seeded

    func testTaskRollupRubricSeededOnOpen() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let store = tmp.store
        let rubric = store.getCurrentRubric(purpose: "task_rollup")
        XCTAssertNotNil(rubric, "task_rollup rubric should be seeded")
        if let prompt = rubric?["prompt"] as? String {
            XCTAssertTrue(prompt.contains("completion"), "rubric covers completion axis")
            XCTAssertTrue(prompt.contains("summary"), "rubric asks for summary")
        }
    }

    // MARK: - Work board task page (mirrors bridge listTaskPage/taskViewCounts)

    /// The Work board's lifecycle buckets, attention ordering and badge
    /// counts — the Swift half of the single-source bucket SQL. The badge
    /// consistency loop is the load-bearing assertion: a badge count must
    /// equal the row total its tab lists, per bucket, because both read the
    /// same SQL expressions.
    func testListTaskPageBucketsAndViewCounts() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let store = tmp.store

        let now = Int(Date().timeIntervalSince1970 * 1000)
        let dayMs = 24 * 60 * 60 * 1000
        let runId = UUID().uuidString
        store.insertRun(ApmeRun(
            id: runId, sessionId: "s1", agentType: "claude-code",
            modelId: "m1", projectName: "demo", projectPath: nil,
            taskPrompt: "run prompt", startedAt: now - dayMs
        ))

        func addTask(_ id: String, index: Int, startedAt: Int,
                     endedAt: Int? = nil, boundary: String? = nil,
                     score: Double? = nil) {
            store.insertTask(ApmeTask(
                id: id, runId: runId, taskIndex: index,
                boundarySignal: "open", startedAt: startedAt))
            var fields: [String: Any?] = [:]
            if let endedAt { fields["endedAt"] = endedAt }
            if let boundary { fields["boundarySignal"] = boundary }
            if !fields.isEmpty { store.updateTask(id: id, fields: fields) }
            if let score {
                store.insertEvalForTask(ApmeEval(
                    runId: runId, layer: "task_judge", metric: "overall",
                    score: score, createdAt: now), taskId: id)
            }
        }

        // Recent reaper-closed → attention + orphaned.
        addTask("t-orphan", index: 0, startedAt: now - 3600_000,
                endedAt: now - 1800_000, boundary: "orphaned")
        // Still accumulating → inprogress, not attention (open ≠ needs eyes).
        addTask("t-open", index: 1, startedAt: now - 1200_000)
        // Closed and well-judged → judged, not attention.
        addTask("t-good", index: 2, startedAt: now - 7200_000,
                endedAt: now - 7000_000, boundary: "clear", score: 0.9)
        // Closed, never scored → reported.
        addTask("t-report", index: 3, startedAt: now - 9000_000,
                endedAt: now - 8000_000, boundary: "session_end")
        // Judged badly → judged AND attention (red-band score).
        addTask("t-bad", index: 4, startedAt: now - 5400_000,
                endedAt: now - 5000_000, boundary: "clear", score: 0.2)
        // Orphaned a month ago → orphaned but OUTSIDE the attention window.
        addTask("t-old-orphan", index: 5, startedAt: now - 30 * dayMs,
                endedAt: now - 30 * dayMs + 1800_000, boundary: "orphaned")

        // A prompt on the task's own first turn feeds firstPrompt AND
        // ownFirstPrompt; a task with no turns keeps the run fallback for
        // firstPrompt only (title derivation must never inherit it).
        store.insertTurn(id: "tu1", runId: runId, turnIndex: 0,
                         prompt: "fix the flaky test", startedAt: now - 3600_000,
                         taskId: "t-orphan")

        let attention = store.listTaskPage(view: "attention")
        XCTAssertEqual(Set(attention.tasks.compactMap { $0["id"] as? String }),
                       ["t-orphan", "t-bad"],
                       "attention = recent AND (orphaned | unanswered reply | red score)")

        let counts = store.taskViewCounts()
        XCTAssertEqual(counts["all"], 6)
        for view in ["attention", "inprogress", "judged", "reported", "orphaned"] {
            XCTAssertEqual(store.listTaskPage(view: view).total, counts[view],
                           "badge for \(view) must count exactly the rows its tab lists")
        }
        XCTAssertEqual(counts["orphaned"], 2, "orphaned stays un-windowed")
        XCTAssertEqual(counts["inprogress"], 1)
        XCTAssertEqual(counts["judged"], 2)
        // Buckets overlap by design: an unjudged orphan is also "reported"
        // (closed, never scored) — same expressions as Node's TASK_VIEW_SQL.
        XCTAssertEqual(counts["reported"], 3)

        // Attention-first ordering floats the attention rows above newer
        // non-attention rows; recency breaks the tie within each half.
        let ordered = store.listTaskPage(order: "attention")
        let ids = ordered.tasks.compactMap { $0["id"] as? String }
        XCTAssertEqual(Array(ids.prefix(2)), ["t-orphan", "t-bad"])
        XCTAssertEqual(ordered.total, 6)

        // Row projection: camelCase keys + prompt ownership.
        guard let orphanRow = ordered.tasks.first(where: { ($0["id"] as? String) == "t-orphan" })
        else { return XCTFail("t-orphan row missing") }
        XCTAssertEqual(orphanRow["agentType"] as? String, "claude-code")
        XCTAssertEqual(orphanRow["projectName"] as? String, "demo")
        XCTAssertEqual(orphanRow["firstPrompt"] as? String, "fix the flaky test")
        XCTAssertEqual(orphanRow["ownFirstPrompt"] as? String, "fix the flaky test")
        XCTAssertEqual(orphanRow["attention"] as? Bool, true)
        XCTAssertEqual(orphanRow["turnCount"] as? Int, 1)
        guard let openRow = ordered.tasks.first(where: { ($0["id"] as? String) == "t-open" })
        else { return XCTFail("t-open row missing") }
        XCTAssertEqual(openRow["firstPrompt"] as? String, "run prompt",
                       "display prompt keeps the run fallback")
        XCTAssertNil(openRow["ownFirstPrompt"],
                     "title source must NOT inherit the run prompt")
        XCTAssertEqual(openRow["attention"] as? Bool, false)

        // Narrowing filters ride rows and badges identically.
        let filtered = store.taskViewCounts(agentType: "codex-cli")
        XCTAssertEqual(filtered["all"], 0)
        XCTAssertEqual(store.listTaskPage(agentType: "codex-cli").total, 0)
        XCTAssertEqual(store.listTaskPage(sessionId: "s1").total, 6)
        XCTAssertEqual(store.listTaskPage(sessionId: "another-session").total, 0)
        XCTAssertEqual(store.taskViewCounts(sessionId: "another-session")["all"], 0)

        // Tool counts group by task in one query.
        for seq in 0..<2 {
            _ = store.insertSampleEvent(
                taskId: "t-orphan", runId: runId, turnIndex: 0, turnId: "tu1",
                seq: seq, ts: now + seq, kind: "tool", model: nil,
                inputTokens: nil, outputTokens: nil, costUsd: nil, costKnown: nil,
                latencyMs: nil, toolName: "Read", toolStatus: nil, toolError: nil,
                payload: nil, dedupKey: "tool-\(seq)")
        }
        let toolCounts = store.toolCountsForTasks(["t-orphan"])
        XCTAssertEqual(toolCounts["t-orphan"]?.first?.name, "Read")
        XCTAssertEqual(toolCounts["t-orphan"]?.first?.count, 2)
    }

    // MARK: - Generated display-rules parity (shared/src/task-title.ts, action-fold.ts)

    /// Replays the SHARED vector file (shared/task-title-vectors.json) — the
    /// same file vitest replays against the TS implementation. The Swift copy
    /// is generated (pnpm generate-apme-display-rules) and byte-gated, but the
    /// vectors stay the BEHAVIOR gate: an emitter edit that compiles yet
    /// diverges from the TS rules goes red here, not just on a byte diff.
    func testDeriveTaskTitleMatchesSharedVectors() async throws {
        struct Vector: Decodable {
            let input: String?
            let expected: String?
            let note: String
        }
        let vectorsURL = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()   // AgentDeckTests/
            .deletingLastPathComponent()   // apple/
            .deletingLastPathComponent()   // repo root
            .appendingPathComponent("shared/task-title-vectors.json")
        let data = try Data(contentsOf: vectorsURL)
        let vectors = try JSONDecoder().decode([Vector].self, from: data)
        XCTAssertGreaterThanOrEqual(vectors.count, 12, "vector file too small to be a gate")
        for v in vectors {
            XCTAssertEqual(TaskTitleRules.deriveTaskTitle(v.input), v.expected, v.note)
        }
    }

    /// Same contract for the action-fold mirror: shared/action-fold-vectors.json
    /// replayed against the generated `ActionFoldRules`.
    func testActionFoldMatchesSharedVectors() async throws {
        struct ToolCount: Decodable { let name: String; let count: Int }
        struct Coordination: Decodable { let dispatches: Int; let messages: Int }
        struct Vector: Decodable {
            let tools: [ToolCount]
            let filesTouched: Int?
            let fold: String?
            let coordination: Coordination?
            let note: String
        }
        let vectorsURL = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appendingPathComponent("shared/action-fold-vectors.json")
        let data = try Data(contentsOf: vectorsURL)
        let vectors = try JSONDecoder().decode([Vector].self, from: data)
        XCTAssertGreaterThanOrEqual(vectors.count, 8, "vector file too small to be a gate")
        for v in vectors {
            let tools = v.tools.map { (name: $0.name, count: $0.count) }
            XCTAssertEqual(
                ActionFoldRules.foldActionCounts(tools: tools, filesTouched: v.filesTouched),
                v.fold, v.note)
            let coord = ActionFoldRules.agentCoordinationSummary(tools)
            XCTAssertEqual(coord?.dispatches, v.coordination?.dispatches, v.note)
            XCTAssertEqual(coord?.messages, v.coordination?.messages, v.note)
        }
    }

    /// Same contract for the task-gradeability mirror: tasks with no agent
    /// work, abort notices only, or a trivial exchange are retained but never
    /// sent to the judge. The generated rule and both language suites replay
    /// this one vector file so the two daemons cannot silently diverge.
    func testTaskGradeabilityMatchesSharedVectors() async throws {
        struct Turn: Decodable {
            let prompt: String?
            let response: String?
            let toolCalls: Int?
            let filesModified: Int?
            let filesCreated: Int?
            let endSource: String?
            let efficiencyJson: String?

            var row: [String: Any] {
                var row: [String: Any] = [:]
                if let prompt { row["prompt"] = prompt }
                if let response { row["response"] = response }
                if let toolCalls { row["tool_calls"] = toolCalls }
                if let filesModified { row["files_modified"] = filesModified }
                if let filesCreated { row["files_created"] = filesCreated }
                if let endSource { row["end_source"] = endSource }
                if let efficiencyJson { row["efficiency_json"] = efficiencyJson }
                return row
            }
        }
        struct Vector: Decodable {
            let turns: [Turn]
            let expected: String?
            let note: String
        }
        let vectorsURL = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appendingPathComponent("shared/task-gradeability-vectors.json")
        let data = try Data(contentsOf: vectorsURL)
        let vectors = try JSONDecoder().decode([Vector].self, from: data)
        XCTAssertGreaterThanOrEqual(vectors.count, 10, "vector file too small to be a gate")
        for v in vectors {
            XCTAssertEqual(
                TaskGradeabilityRules.notGradeableReason(v.turns.map(\.row)),
                v.expected, v.note)
        }
    }

    // MARK: - Abandoned-run reaper honesty

    /// Mirrors bridge/src/__tests__/apme-abandoned-run-reaper.test.ts "what
    /// the reaper says it found": a task whose every turn had closed went
    /// quiet after a clean finish (`idle_gap`, reached late); only a task
    /// still holding an open turn is `orphaned`. Both daemons write this
    /// store, so the two reapers must stamp the same boundary for the same
    /// rows.
    func testReapAbandonedRunClassifiesTasksByOpenTurn() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let store = tmp.store
        let lastActivity = Int(Date().timeIntervalSince1970 * 1000) - 3 * 3600_000
        let runId = UUID().uuidString
        store.insertRun(ApmeRun(
            id: runId, sessionId: "s-reap", agentType: "codex-cli",
            modelId: nil, projectName: "demo", projectPath: nil,
            taskPrompt: "do the thing", startedAt: lastActivity - 60_000
        ))
        store.insertTask(ApmeTask(id: "t-quiet", runId: runId, taskIndex: 0,
                                  boundarySignal: "open", startedAt: lastActivity - 60_000))
        store.insertTurn(id: "u-quiet", runId: runId, turnIndex: 0, prompt: "done cleanly",
                         startedAt: lastActivity - 30_000, taskId: "t-quiet")
        store.updateTurn(id: "u-quiet", fields: ["endedAt": lastActivity - 1_000, "endSource": "stop"])
        store.insertTask(ApmeTask(id: "t-cut", runId: runId, taskIndex: 1,
                                  boundarySignal: "open", startedAt: lastActivity))
        store.insertTurn(id: "u-cut", runId: runId, turnIndex: 1, prompt: "cut off",
                         startedAt: lastActivity, taskId: "t-cut")

        let closed = store.reapAbandonedRun(runId: runId, endedAt: lastActivity)
        let byId = Dictionary(uniqueKeysWithValues: closed.map { ($0.id, $0.boundarySignal) })
        XCTAssertEqual(byId, ["t-quiet": "idle_gap", "t-cut": "orphaned"])
        XCTAssertEqual(store.getTask(id: "t-quiet")?.boundarySignal, "idle_gap")
        XCTAssertEqual(store.getTask(id: "t-cut")?.boundarySignal, "orphaned")
        let cut = store.listTurnsForTask("t-cut").first
        XCTAssertEqual(cut?["end_source"] as? String, "run_close")
        XCTAssertEqual(cut?["ended_at"] as? Int, lastActivity)
        let quiet = store.listTurnsForTask("t-quiet").first
        XCTAssertEqual(quiet?["end_source"] as? String, "stop", "a closed turn is left as it was")
    }
    // MARK: - P0 comparison and settings regressions

    func testComparisonEligibilityMatchesSharedVectors() async throws {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("shared/apme-comparison-vectors.json")
        let vectors = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [[String: Any]])
        for vector in vectors {
            XCTAssertEqual(ApmeComparisonRules.eligible(modelId: vector["model"] as? String ?? "",
                                                       category: vector["category"] as? String,
                                                       samples: vector["samples"] as? Int ?? 0),
                           vector["eligible"] as? Bool, "\(vector)")
        }
    }

    func testComparisonCostIsPerTaskAndUnknownCostSurvivesReopen() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        func seed(_ index: Int, known: Bool = true) {
            let id = "comparison-\(index)"
            tmp.store.insertRun(ApmeRun(id: id, sessionId: id, agentType: "claude-code", modelId: "real-model", startedAt: 1, endedAt: 2))
            tmp.store.insertTask(ApmeTask(id: id, runId: id, taskIndex: 0, boundarySignal: "session_end", startedAt: 1))
            tmp.store.updateTask(id: id, fields: ["endedAt": 2, "modelId": "real-model", "taskCategory": "coding",
                                                "compositeScore": 0.8, "costUsd": 0.1, "costKnown": known])
        }
        for i in 0..<3 { seed(i) }
        let first = try XCTUnwrap(tmp.store.sampleScorecard().first?["cost_per_quality"] as? Double)
        XCTAssertEqual(first, 0.125, accuracy: 0.000001)
        for i in 3..<6 { seed(i) }
        XCTAssertEqual(try XCTUnwrap(tmp.store.sampleScorecard().first?["cost_per_quality"] as? Double), first, accuracy: 0.000001)
        tmp.store.close()
        XCTAssertTrue(tmp.store.open())
        XCTAssertEqual(try XCTUnwrap(tmp.store.sampleScorecard().first?["cost_per_quality"] as? Double), first, accuracy: 0.000001)
        seed(6, known: false)
        XCTAssertNil(tmp.store.sampleScorecard().first?["cost_per_quality"] as? Double)
        XCTAssertNil(ApmeRecommender.recommend(store: tmp.store).first?.expectedCostUsd)
        XCTAssertTrue(ApmeRecommender.recommend(store: tmp.store, input: ApmeRecommendInput(taskKind: "research")).isEmpty)
    }

    func testComparisonFiltersConstraintsBeforeDominance() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        for (model, quality, cost) in [("unavailable", 1.0, 0.01), ("available", 0.8, 0.1), ("unknown", 1.0, 0.0)] {
            for i in 0..<3 {
                let id = "\(model)-\(i)"
                tmp.store.insertRun(ApmeRun(id: id, sessionId: id, agentType: "claude-code", modelId: model, startedAt: 1, endedAt: 2))
                tmp.store.insertTask(ApmeTask(id: id, runId: id, taskIndex: 0, boundarySignal: "session_end", startedAt: 1))
                tmp.store.updateTask(id: id, fields: ["endedAt": 2, "modelId": model, "taskCategory": "coding",
                                                    "compositeScore": quality, "costUsd": cost, "costKnown": true])
            }
        }
        let input = ApmeRecommendInput(taskKind: "coding", availableModels: ["available"])
        XCTAssertEqual(ApmeRecommender.recommend(store: tmp.store, input: input).map(\.modelId), ["available"])
        for model in ["available", "unavailable"] {
            for i in 0..<3 { tmp.store.updateTask(id: "\(model)-\(i)", fields: ["costKnown": false]) }
        }
        XCTAssertEqual(ApmeRecommender.pareto(rows: tmp.store.sampleScorecard()).frontier.count, 2,
                       "Unknown prices cannot establish equal cost or dominance")
        XCTAssertTrue(ApmeRecommender.recommend(store: tmp.store, input: ApmeRecommendInput(availableModels: [])).isEmpty)
        XCTAssertFalse(ApmeRecommender.recommend(store: tmp.store).contains { $0.modelId == "unknown" })
    }

    func testRunnerReadsSavedSettingsForEachTurnTaskAndRunEvaluation() async throws {
        let tmp = try makeTempStore()
        defer { cleanup(tmp) }
        let settingsURL = tmp.dir.appendingPathComponent("settings.json")
        @Sendable func save(_ config: [String: Any]) throws {
            try JSONSerialization.data(withJSONObject: ["apme": config]).write(to: settingsURL, options: .atomic)
        }
        try save(["enabled": false, "judge": ["backend": "mlx"]])
        let runner = ApmeRunner(store: tmp.store)
        let turnDone = expectation(description: "turn uses new backend")
        let taskDone = expectation(description: "task uses new endpoint/model/key")
        let runDone = expectation(description: "run uses newest settings")
        await runner.onResult { result in
            switch result.runId {
            case "live-turn": turnDone.fulfill()
            case "live-task": taskDone.fulfill()
            case "live-run": runDone.fulfill()
            default: break
            }
        }
        for id in ["live-turn", "live-task", "live-run"] {
            tmp.store.insertRun(ApmeRun(id: id, sessionId: id, agentType: "claude-code", modelId: "agent-model", taskPrompt: "Implement the requested feature and verify the resulting behavior", startedAt: 1, endedAt: 2))
            tmp.store.insertTask(ApmeTask(id: id, runId: id, taskIndex: 0, boundarySignal: "session_end", startedAt: 1))
            tmp.store.insertTurn(id: id, runId: id, turnIndex: 0, prompt: "Implement the requested feature and verify the resulting behavior", startedAt: 1, taskId: id)
            tmp.store.updateTurn(id: id, fields: ["response": "Implemented the requested feature and verified the resulting behavior with passing tests.", "toolCalls": 2])
        }
        let recorder = ApmeP0RequestRecorder()
        let body = try JSONSerialization.data(withJSONObject: ["choices": [["message": ["content": "{\"overall\":0.8,\"summary\":\"Implemented and verified the feature.\"}"], "finish_reason": "stop"]]])
        try await ApmeJudgeOpenAI.withTransportForTests({ request in
            let json = try JSONSerialization.jsonObject(with: request.httpBody ?? Data()) as? [String: Any]
            let model = json?["model"] as? String ?? "missing"
            await recorder.record("\(request.url!.absoluteString)|\(model)|\(request.value(forHTTPHeaderField: "Authorization") ?? "")")
            return (body, 200)
        }) { @Sendable in
            for (index, id) in ["live-turn", "live-task", "live-run"].enumerated() {
                try save(["enabled": true, "judge": ["backend": "openai", "endpoint": "http://127.0.0.1:\(19001 + index)/v1", "model": "judge-\(index)", "apiKey": "test-key-\(index)"]])
                switch index {
                case 0: runner.enqueueTurn(runId: id, turnId: id, category: "coding")
                case 1: runner.enqueueTask(runId: id, taskId: id, category: "coding")
                default: runner.enqueue(runId: id)
                }
                let result = await XCTWaiter.fulfillment(of: [[turnDone, taskDone, runDone][index]], timeout: 5)
                XCTAssertEqual(result, .completed)
                let overall = tmp.store.listEvalsForRun(id).first { $0.metric == "overall" }
                XCTAssertEqual(overall?.judgeModel, "openai:judge-\(index)")
            }
        }
        let calls = await recorder.snapshot()
        XCTAssertEqual(calls, (0..<3).map { "http://127.0.0.1:\(19001 + $0)/v1/chat/completions|judge-\($0)|Bearer test-key-\($0)" })
    }

}
private actor ApmeP0RequestRecorder {
    private var calls: [String] = []
    func record(_ call: String) { calls.append(call) }
    func snapshot() -> [String] { calls }
}
#endif
