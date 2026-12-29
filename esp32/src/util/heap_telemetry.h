#pragma once

#include <Arduino.h>

// The heap census (device_info's heap*Kb and allocFail{Internal,Dma,Psram,Plain}
// fields, the "[HeapMap]" and "[TaskStack]" lines) runs on every board. Its
// static cost is four counters and one flag. A device_info frame that outgrows
// a tight heap drops these fields rather than the board's identity
// (protocol.cpp, sendDeviceInfoFrame).
#define AGENTDECK_HEAP_CENSUS 1

// Allocations that came back NULL, counted from setup() on.
//
// device_info's minFreeHeapKb cannot say whether anything failed: on the PSRAM
// boards an ordinary malloc that misses internal RAM is retried in PSRAM, so
// the internal low-water mark can read 0 while every allocation succeeded.
// ESP-IDF calls its failed-allocation hook only once the last attempt has
// failed, and that is the event counted here. It also fires for a deliberate
// attempt that has a fallback (an internal-RAM buffer retried in PSRAM, as
// display.cpp does), so read a count together with the size and capabilities
// of the failure.
namespace HeapTelemetry {

// Registers the hook. ESP-IDF keeps a single hook; nothing else here sets it.
void begin();

uint32_t failures();
// Size and MALLOC_CAP_* mask of the most recent failure; 0 before the first.
uint32_t lastFailedBytes();
uint32_t lastFailedCaps();

// Prints one numeric "[HeapFail]" line when the count has moved, at most every
// two seconds. Runs on the network task: the hook itself only stores numbers.
void logIfChanged();

#if defined(AGENTDECK_HEAP_CENSUS)
// failures() split by the capability mask of the request. A mask that names
// more than one class counts in each, so the four need not sum to failures().
// Plain: none of INTERNAL, DMA, SPIRAM, which on a PSRAM board is a malloc/new
// that found no room in internal RAM or PSRAM. Without PSRAM in the malloc
// path ESP-IDF asks for INTERNAL there, so it counts as internal.
uint32_t failuresInternal();
uint32_t failuresDma();
uint32_t failuresPsram();
uint32_t failuresPlain();

// Prints one numeric "[HeapMap]" line, heap_caps_print_heap_info(INTERNAL) (the
// per-region table) and one "[TaskStack]" line per task with its stack
// low-water mark. Walks every heap block, PSRAM included, so it is for rare
// moments only. Call from a task with a few KB of stack to spare.
void logBreakdown(const char* tag);

// Calls logBreakdown("t+60s") once, when uptime first reaches 60 s.
void logBreakdownOnSchedule();
#endif

}  // namespace HeapTelemetry
