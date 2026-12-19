# 2026-12-19 — Standalone XCTest opened serial devices during a UI test

LaunchServices refused to launch the macOS test host with error `-10699`.
A standalone Debug XCTest run used a temporary home, app identifier and
resources from the built app. The runner omitted the launch markers that
normally suppress daemon startup.

The onboarding view fixture constructed the only default-starting
`DaemonService()` in the test target. The view test passed. Later, while
another test was running, a process sample showed `ESP32Serial.startReading`
and the test process held four physical USB serial descriptors. We stopped
the process and confirmed the handles closed. The existing daemon still
listed twelve serial devices. We did not measure transient display or
connection effects.

The [view fixture](apple/AgentDeckTests/OnboardingFlowTests.swift) now opts
out of discovery and daemon startup explicitly. For standalone checks, use
the [test isolation procedure](docs/testing.md#apple-xctest). A temporary
directory alone cannot isolate hardware.
