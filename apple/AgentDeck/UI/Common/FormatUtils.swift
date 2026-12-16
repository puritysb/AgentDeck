// FormatUtils.swift — Shared formatting utilities
// Ported from Android util/TimeFormatUtils.kt

import Foundation

/// Format ISO 8601 reset time string to human-readable relative duration
/// e.g., "45m", "2h 15m", "1d 5h"
///
/// - `graceSeconds`: window after the reset has already passed during which
///   "now" is still displayed (the API clock and our clock drift, and the
///   5h/7d windows get briefly "snapped" at reset). Outside that window the
///   value is treated as stale and `nil` is returned so callers hide the chip
///   rather than confusing the user with a permanent "now". Mirrors the
///   `adjustUsagePercent` stale-window policy (`bug_usage_stale_window_zeroed`).
func formatResetTime(_ isoString: String?, graceSeconds: Int = 3600, now: Date = Date()) -> String? {
    guard let isoString, let date = parseISO8601Stamp(isoString) else { return nil }

    let remaining = date.timeIntervalSince(now)
    if remaining <= 0 {
        return remaining >= -Double(graceSeconds) ? "now" : nil
    }

    let totalMinutes = Int(remaining / 60)
    let days = totalMinutes / (60 * 24)
    let hours = (totalMinutes % (60 * 24)) / 60
    let minutes = totalMinutes % 60

    if days > 0 {
        return hours > 0 ? "\(days)d \(hours)h" : "\(days)d"
    } else if hours > 0 {
        return minutes > 0 ? "\(hours)h \(minutes)m" : "\(hours)h"
    } else {
        return "\(max(1, minutes))m"
    }
}

/// Parse an ISO 8601 stamp with or without fractional seconds. The styles are
/// Sendable values built once: gauges call this on every paint tick, and the
/// former two `ISO8601DateFormatter` allocations per call were measurable there.
func parseISO8601Stamp(_ text: String) -> Date? {
    guard !text.isEmpty else { return nil }
    return (try? iso8601Fractional.parse(text)) ?? (try? iso8601Plain.parse(text))
}

private let iso8601Fractional = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
private let iso8601Plain = Date.ISO8601FormatStyle()

/// Format bytes to human-readable string (e.g., "4.5G", "512M")
func formatBytes(_ bytes: Int) -> String {
    if bytes >= 1_073_741_824 {
        let gb = Double(bytes) / 1_073_741_824
        return gb >= 10 ? "\(Int(gb))G" : String(format: "%.1fG", gb)
    } else if bytes >= 1_048_576 {
        let mb = Double(bytes) / 1_048_576
        return mb >= 10 ? "\(Int(mb))M" : String(format: "%.1fM", mb)
    } else if bytes >= 1024 {
        return "\(bytes / 1024)K"
    } else {
        return "\(bytes)B"
    }
}
