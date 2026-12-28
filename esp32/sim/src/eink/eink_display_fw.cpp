// Unity-include wrapper for the real TRMNL 7.5" e-ink render tree (direct-draw
// GxEPD2, no LVGL). Self-gated on BOARD_TRMNL_75. See fw/renderer.cpp for the
// per-env compilation rationale.
//
// The SimEink render entry point lives HERE (after the include) rather than in a
// separate file because the firmware's `display` object sits in eink_display.cpp's
// anonymous namespace — only code in this same translation unit can read the host
// framebuffer the GxEPD2_BW shim accumulated.
#include "../../../src/ui/eink/eink_display.cpp"

#ifdef BOARD_TRMNL_75
#include "../sim.h"
#include <Arduino.h>
#include <cstdlib>
#include <cassert>

// Panel bus instance (declared extern in the SPI shim). No real transfer on host.
SimSPIClass SPI;

bool SimEink::renderToPng(const char* scene, const char* path) {
  const bool simulateDecision = std::strcmp(scene, "decision") == 0;
  const bool aquarium = std::strcmp(scene, "aquarium") == 0;
  const bool aquariumOffline = std::strcmp(scene, "aquarium-offline") == 0;
  const bool pairingRequired = std::strcmp(scene, "pairing-required") == 0;
  if (!SimScenes::apply(aquarium ? "multi" : aquariumOffline || pairingRequired ? "offline" : simulateDecision ? "permission" : scene)) return false;
  Eink::init();
#if !defined(BOARD_SIM_PULL)
  if (aquarium) {
    // Exercise the actual footer hash: transient tool text must not spend an
    // EPD cycle, but a GLM change must. These are intentionally not a mirror hash.
    static Snap sample; snapshot(sample);
    sample.bridgeConnected = true; sample.usageStale = false; sample.zaiP = 10;
    const uint32_t before = paperHash(sample, PaperFace::Aquarium);
    strncpy(sample.tickerText[0], "different milestone", sizeof(sample.tickerText[0]));
    strncpy(sample.rows[0].work, "different tool call", sizeof(sample.rows[0].work));
    assert(before == paperHash(sample, PaperFace::Aquarium));
    sample.zaiP = 11;
    assert(before != paperHash(sample, PaperFace::Aquarium));
    sample.usageStale = true;
    const uint32_t stale = paperHash(sample, PaperFace::Aquarium);
    sample.zaiP = 12;
    assert(stale == paperHash(sample, PaperFace::Aquarium));
  }
#endif
#if !defined(BOARD_SIM_PULL)
  manualFace = (aquarium || aquariumOffline) ? PaperFace::Aquarium : PaperFace::Glance;
#endif
#if defined(BOARD_SIM_PULL)
  if (simulateDecision) {
    // Pixel-exact post-primary-action state: the real pull boards open an
    // eight-minute interactive lease before DECISION becomes eligible.
    interactiveLeaseUntilMs = g_sim_millis + FACE_HOLD_MS;
    faceHoldUntilMs = 0;
    suppressedDecisionHash = 0;
  }
#endif
#if defined(AGENTDECK_EPD47_UI)
  // SIM_EPD47_PAGE=limits renders the EPD47 Limits page (reached by touch on
  // the device) so its provider cards can be reviewed without hardware.
  if (const char* page = std::getenv("SIM_EPD47_PAGE"))
    if (std::strcmp(page, "limits") == 0) {
      epd47Page = AgentDeckEpd47::Page::Limits;
      epd47PageHoldUntilMs = g_sim_millis + 3600000;   // as a touch would hold it
    }
#endif
  // render() is content-hash + min-refresh-interval gated. In an --all run these
  // statics persist across scenes with millis() otherwise frozen, so advance the
  // virtual clock past the coalesce window and render twice to force a fresh draw.
  g_sim_millis += 3600;
  Eink::render();
  g_sim_millis += 3600;
  Eink::render();

#if defined(AGENTDECK_TRMNL_75_UI)
  if (std::strcmp(scene, "question-compact") == 0) {
    // Reproduce the board immediately after returning from DECISION, before
    // the daemon removes the request. No decision command is sent on host.
    static Snap sample; snapshot(sample);
    assert(sample.optionCount == 3);
    assert(dashboardLayout(sample).cardHeight == 204);
    suppressedDecisionHash = lastDecisionHash;
    manualFace = PaperFace::Glance;
    faceHoldUntilMs = 0;
    forceFull = true;
    g_sim_millis += 3600; Eink::render();
    g_sim_millis += 3600; Eink::render();
    assert(renderFace == PaperFace::Glance);
  }
#endif

  if (pairingRequired) {
    // Drive a real cached OFFLINE -> auth-refused transition. Both admission
    // hashes must change, and the real renderer must replace the framebuffer.
    static Snap sample; snapshot(sample);
    const uint32_t roster = paperHash(sample, PaperFace::Roster);
    const uint32_t aquariumHash = paperHash(sample, PaperFace::Aquarium);
    sample.pairingRequired = true;
    assert(roster != paperHash(sample, PaperFace::Roster));
    assert(aquariumHash != paperHash(sample, PaperFace::Aquarium));
    const uint32_t before = Eink::repaintCount(), frame = lastFrameHash;
    lockState(); g_state.pairingRequired = true; unlockState();
    g_sim_millis += 3600; Eink::render();
    g_sim_millis += 3600; Eink::render();
    assert(Eink::repaintCount() > before);
    assert(lastFrameHash != frame);
  }

  const uint8_t* buf = display.hostBuffer();   // anon-namespace global, visible here
  const int W = display.hostWidth(), H = display.hostHeight();
  if (!buf) return false;

#if defined(AGENTDECK_NM_UI) || defined(AGENTDECK_EPD47_UI) || defined(AGENTDECK_TRMNL_75_UI)
  if (!std::strcmp(scene, "task-input")) {
    // Check the actual glass-facing bitmap, including the narrow 400x300
    // panel. Its previous one-line summary clipped the prompt and "+2".
    static Snap sample;
    snapshot(sample);
    if (W != SCREEN_W || H != SCREEN_H || sample.rowCount ||
        sample.assistantCount != 2 || sample.moreAssistants != 2) return false;
#if defined(AGENTDECK_NM_UI)
    int windows = 0;
    for (uint8_t g = 0; g < sample.usageCount; ++g) windows += sample.usage[g].rowCount;
    const int mid = W / 2, gap = W / 4, cy = windows > 2 ? 99 : 116;
    const int size = 32, top = cy - 40, status = cy + 35, overflowX = W - 14, overflowY = 73;
#elif defined(AGENTDECK_EPD47_UI)
    const int mid = 282, gap = 129, size = 64, top = 132, status = 251, overflowX = 520, overflowY = 134;
#else
    const auto cards = dashboardLayout(sample).cards;
    const int mid = W / 2, gap = 152, cy = cards.y + cards.h / 2;
    const int size = 64, top = cy - 69, status = cy + 50, overflowX = W - 20, overflowY = cards.y + 26;
#endif
    auto inkIn = [&](int x, int y, int w, int h) {
      if (x < 0 || y < 0 || x + w > W || y + h > H) return false;
      for (int dy = 0; dy < h; ++dy)
        for (int dx = 0; dx < w; ++dx)
          if (buf[(y + dy) * W + x + dx] < 8) return true;
      return false;
    };
    bool hasRequest = false;
    for (unsigned i = 0; i < 2; ++i) {
      const int x = mid + (i ? gap : -gap);
      if (!inkIn(x - size / 2, top, size, size)) return false;
      const auto phase = sample.assistantPhases[i];
      hasRequest |= phase == Assistants::InputRequested;
      const int half = textWidth(Assistants::Peer::labelOf(phase), &FreeSans9pt7b) / 2;
      if (half >= gap || !inkIn(x - half, status - 14, 12, 15) ||
          !inkIn(x + half - 12, status - 14, 12, 15)) return false;
    }
    if (!hasRequest || !inkIn(overflowX - 26, overflowY - 15, 26, 16)) return false;
  }
#endif

  // Host ink codes (0..15 grayscale level, 16 = red) → RGB565 for the shared
  // PNG writer. Red appears only on the tri-color NM face and intermediate
  // levels only on the EPD47; the other panels emit 0/15 alone, so this is a
  // no-op for them.
  uint16_t* img = static_cast<uint16_t*>(std::malloc((size_t)W * H * sizeof(uint16_t)));
  if (!img) return false;
  for (int i = 0; i < W * H; i++) {
    if (buf[i] == 16) { img[i] = 0xF800; continue; }
    const uint8_t g = (uint8_t)(buf[i] * 17);         // 0..15 → 0..255
    img[i] = (uint16_t)(((g & 0xF8) << 8) | ((g & 0xFC) << 3) | (g >> 3));
  }
  bool ok = SimPng::writeRgb565(path, img, W, H);
  std::free(img);
  return ok;
}
#endif  // BOARD_TRMNL_75
