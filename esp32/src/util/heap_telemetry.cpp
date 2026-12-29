#include "heap_telemetry.h"

#include <esp_attr.h>
#include <esp_heap_caps.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>

#include "internal_reserve.h"

namespace HeapTelemetry {

namespace {

// The hook runs inside whichever allocation failed, which can be on either
// core and with the flash cache disabled, so it lives in IRAM and touches only
// these DRAM words.
uint32_t failureCount = 0;
uint32_t lastBytes = 0;
uint32_t lastCaps = 0;
#if defined(AGENTDECK_HEAP_CENSUS)
uint32_t failInternal = 0;
uint32_t failDma = 0;
uint32_t failPsram = 0;
uint32_t failPlain = 0;
#endif

void IRAM_ATTR onAllocFailed(size_t size, uint32_t caps, const char* /*function*/) {
    __atomic_store_n(&lastBytes, (uint32_t)size, __ATOMIC_RELAXED);
    __atomic_store_n(&lastCaps, caps, __ATOMIC_RELAXED);
#if defined(AGENTDECK_HEAP_CENSUS)
    if (caps & MALLOC_CAP_INTERNAL) __atomic_add_fetch(&failInternal, 1u, __ATOMIC_RELAXED);
    if (caps & MALLOC_CAP_DMA) __atomic_add_fetch(&failDma, 1u, __ATOMIC_RELAXED);
    if (caps & MALLOC_CAP_SPIRAM) __atomic_add_fetch(&failPsram, 1u, __ATOMIC_RELAXED);
    if (!(caps & (MALLOC_CAP_INTERNAL | MALLOC_CAP_DMA | MALLOC_CAP_SPIRAM)))
        __atomic_add_fetch(&failPlain, 1u, __ATOMIC_RELAXED);
#endif
    __atomic_add_fetch(&failureCount, 1u, __ATOMIC_RELEASE);
}

}  // namespace

void begin() { heap_caps_register_failed_alloc_callback(onAllocFailed); }

uint32_t failures() { return __atomic_load_n(&failureCount, __ATOMIC_ACQUIRE); }
uint32_t lastFailedBytes() { return __atomic_load_n(&lastBytes, __ATOMIC_RELAXED); }
uint32_t lastFailedCaps() { return __atomic_load_n(&lastCaps, __ATOMIC_RELAXED); }

void logIfChanged() {
    static uint32_t logged = 0;
    static uint32_t lastLogMs = 0;
    const uint32_t count = failures();
    if (count == logged) return;
    const uint32_t now = millis();
    if (lastLogMs != 0 && now - lastLogMs < 2000) return;
    lastLogMs = now;
    logged = count;
    // Formatted on the stack: Print::printf mallocs for lines over 63 bytes,
    // and this line is written when the heap has just refused someone.
    char line[160];
    snprintf(line, sizeof(line),
             "[HeapFail] count=%lu lastBytes=%lu lastCaps=0x%lx internalFree=%lu internalMin=%lu internalLargest=%lu",
             (unsigned long)count, (unsigned long)lastFailedBytes(), (unsigned long)lastFailedCaps(),
             (unsigned long)InternalReserve::heapFreeBytes(MALLOC_CAP_INTERNAL),
             (unsigned long)InternalReserve::heapMinFreeBytes(MALLOC_CAP_INTERNAL),
             (unsigned long)InternalReserve::heapLargestFreeBlock(MALLOC_CAP_INTERNAL));
    Serial.println(line);
    // The internal figures above leave the pool out; this is its side of the
    // same moment, on a board that has one.
    InternalReserve::logState("heap-fail");
}

#if defined(AGENTDECK_HEAP_CENSUS)
namespace {

// One "[TaskStack]" line per task: the least stack it has ever had left, which
// is what sizes a stack (xTaskCreate allocates every stack here from internal
// RAM). The status array is borrowed from PSRAM for the call, or from internal
// RAM on a board without any.
void logTaskStacks(const char* tag) {
#if configUSE_TRACE_FACILITY
    const UBaseType_t cap = uxTaskGetNumberOfTasks() + 4;
    TaskStatus_t* status = static_cast<TaskStatus_t*>(
        heap_caps_malloc(cap * sizeof(TaskStatus_t),
                         (heap_caps_get_total_size(MALLOC_CAP_SPIRAM) > 0 ? MALLOC_CAP_SPIRAM : MALLOC_CAP_INTERNAL) |
                             MALLOC_CAP_8BIT));
    if (!status) {
        Serial.println("[TaskStack] no memory for the task table");
        return;
    }
    // A task can exit during serial output. Only use values copied into the
    // snapshot, since FreeRTOS stores the name as a pointer into the live task.
    const UBaseType_t n = uxTaskGetSystemState(status, cap, nullptr);
    for (UBaseType_t i = 0; i < n; i++) {
        char line[96];
        snprintf(line, sizeof(line), "[TaskStack] at=%s id=%lu minFreeBytes=%lu prio=%lu", tag,
                 (unsigned long)status[i].xTaskNumber, (unsigned long)status[i].usStackHighWaterMark,
                 (unsigned long)status[i].uxCurrentPriority);
        Serial.println(line);
    }
    heap_caps_free(status);
#else
    // The prebuilt FreeRTOS of led8x32 (Arduino 2.x) has no task table.
    (void)tag;
#endif
}

}  // namespace

uint32_t failuresInternal() { return __atomic_load_n(&failInternal, __ATOMIC_RELAXED); }
uint32_t failuresDma() { return __atomic_load_n(&failDma, __ATOMIC_RELAXED); }
uint32_t failuresPsram() { return __atomic_load_n(&failPsram, __ATOMIC_RELAXED); }
uint32_t failuresPlain() { return __atomic_load_n(&failPlain, __ATOMIC_RELAXED); }

void logBreakdown(const char* tag) {
    // Stack-formatted like the [HeapFail] line: Print::printf mallocs for long lines.
    char line[200];
    snprintf(line, sizeof(line),
             "[HeapMap] at=%s intTotal=%lu intFree=%lu intLargest=%lu intMin=%lu dmaLargest=%lu psFree=%lu psLargest=%lu",
             tag, (unsigned long)InternalReserve::heapTotalBytes(MALLOC_CAP_INTERNAL),
             (unsigned long)InternalReserve::heapFreeBytes(MALLOC_CAP_INTERNAL),
             (unsigned long)InternalReserve::heapLargestFreeBlock(MALLOC_CAP_INTERNAL),
             (unsigned long)InternalReserve::heapMinFreeBytes(MALLOC_CAP_INTERNAL),
             (unsigned long)InternalReserve::heapLargestFreeBlock(MALLOC_CAP_INTERNAL | MALLOC_CAP_DMA),
             (unsigned long)heap_caps_get_free_size(MALLOC_CAP_SPIRAM),
             (unsigned long)heap_caps_get_largest_free_block(MALLOC_CAP_SPIRAM));
    Serial.println(line);
    heap_caps_print_heap_info(MALLOC_CAP_INTERNAL);
    logTaskStacks(tag);
}

void logBreakdownOnSchedule() {
    static bool done = false;
    if (done || millis() < 60000) return;
    done = true;
    logBreakdown("t+60s");
}
#endif

}  // namespace HeapTelemetry
