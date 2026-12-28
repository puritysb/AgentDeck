#include <assert.h>
#define BOARD_BOX_86
#include "state/agent_state.h"
#include "ui/companion/assistant_panel.h"

int main() {
    Assistants::Snapshot snapshot = {};
    DashboardState state = {};
    state.reset();
    state.assistants = &snapshot;
    assert(!snapshot.add("future-agent", "ready"));
    auto* muse = snapshot.add("muse", "waiting");
    assert(muse && muse->phase == Assistants::Waiting);
    assert(!snapshot.add("muse", "error"));
    auto* pickle = snapshot.add("pickle", "future-phase");
    assert(pickle && pickle->phase == Assistants::Unknown);
    assert(!snapshot.add("pickle", "answered"));
    assert(state.sessionCount == 0);
    assert(!Assistants::paperMask(*muse));
    Assistants::Peer portrait = *muse;
    portrait.hasTile = true;
    memset(portrait.tile, 0xff, sizeof(portrait.tile));
    portrait.tile[28] = 1;
    portrait.tile[0] = 0;
    const uint64_t mask = Assistants::paperMask(portrait);
    assert(!(mask & 1) && (mask & (uint64_t(1) << 63)));
    assert(mask & (uint64_t(1) << 28));
    assert(!(mask & (uint64_t(1) << 29)));
    Assistants::TaskMark badgeTab = {}, badgeHook = {};
    assert(badgeTab.decode("gemini", "working", false));
    assert(badgeHook.decode("copilot-cli", "working", false));
    portrait.id = Assistants::Id(Assistants::ExternalBase + badgeTab.mark);
    assert(!Assistants::paperMask(portrait));
    const Assistants::Id kinds[] = {Assistants::Muse, portrait.id,
        Assistants::Id(Assistants::ExternalBase + badgeHook.mark)};
    assert(!strcmp(Assistants::heading(kinds, 2), "PERSONAL AGENTS"));
    assert(!strcmp(Assistants::heading(kinds + 1, 2), "LINKED TASKS"));
    assert(!strcmp(Assistants::heading(kinds + 2, 1), "CODING CLI"));
    char text[56];
    Assistants::summary(&snapshot, text, sizeof(text));
    assert(!strcmp(text, "Muse Awaiting reply / Pickle Unconfirmed"));
    char tile[89] = {};
    memset(tile,'A',86);
    tile[86] = tile[87] = '=';
    int reads = 0;
    auto decode = [&](const char*, size_t n, uint8_t* buffer, size_t cap) {
        ++reads;
        assert(n == 88 && cap == 64);
        memset(buffer,0,cap);
        buffer[0] = 0xe0;
        buffer[1] = 0x1c;
        buffer[2] = 3;
        return true;
    };
    muse->readTile(tile, 87, decode);
    assert(!muse->hasTile && reads == 0);
    muse->readTile(tile, 88, decode);
    assert(muse->hasTile && reads == 1);
    int hits = 0;
    Assistants::glyph(*muse, 0, 0, 8, 0, [&](int x, int y, uint32_t rgb) {
        assert(y == 0 && x == hits && hits < 3);
        assert(rgb == (255u << (16 - x * 8)));
        ++hits;
    });
    assert(hits == 3);
    muse->readTile(tile, 88, [](const char*,size_t,uint8_t*,size_t) { return false; });
    assert(!muse->hasTile);
    state.clearSessions();  // Empty sessions and active desktop reports coexist.
    assert(snapshot.count == 2);
    state.markBridgeDisconnected();
    assert(snapshot.count == 0);
    Assistants::summary(&snapshot, text, sizeof(text));
    assert(!text[0]);
    snapshot.add("pickle","blocked");
    assert(snapshot.items[0].phase == Assistants::Blocked && !snapshot.items[0].hasTile);
    snapshot.clear();
    assert(!Assistants::count(&snapshot) && !Assistants::count(nullptr));
    // Wire order follows the most recent activity. Keep both selected browser
    // providers in the same physical slots through a complete overlap.
    struct Frame { const char* duet; const char* gemini; bool geminiFirst; };
    const Frame turns[] = {
        {"watching", "watching", true}, {"working", "watching", false},
        {"working", "working", true}, {"working", "ended", false}, {"ended", "ended", false}
    };
    for (const auto& turn : turns) {
        Assistants::TaskBatch both;
        if (turn.geminiFirst) both.add("0000000000000001", "gemini", turn.gemini, false);
        both.add("0000000000000002", "claude-duet", turn.duet, false);
        if (!turn.geminiFirst) both.add("0000000000000001", "gemini", turn.gemini, false);
        both.apply(snapshot);
        assert(snapshot.count == 2 && !snapshot.hidden);
        assert(!strcmp(snapshot.items[0].name(), "Claude Duet"));
        assert(!strcmp(snapshot.items[1].name(), "Gemini"));
        assert((snapshot.items[0].phase == Assistants::Working) == !strcmp(turn.duet, "working"));
        assert((snapshot.items[1].phase == Assistants::Working) == !strcmp(turn.gemini, "working"));
        snapshot.clear();
    }
    // An urgent hook wins a slot before any tab ordering takes place.
    Assistants::TaskBatch urgent;
    urgent.add("0000000000000001", "gemini", "working", false);
    urgent.add("0000000000000002", "claude-duet", "watching", false);
    urgent.add("0000000000000003", "copilot-cli", "input_requested", false);
    urgent.apply(snapshot);
    assert(snapshot.count == 2 && snapshot.hidden == 1);
    assert(!strcmp(snapshot.items[0].name(), "Gemini"));
    assert(snapshot.items[1].phase == Assistants::InputRequested);
    snapshot.clear();
    // A malformed row is local to that item. Duplicate valid task handles
    // invalidate the task batch without hiding an existing desktop receipt.
    Assistants::TaskBatch pending;
    pending.add("0000000000000001", "gemini", "working", false);
    pending.add("0000000000000001", "copilot-cli", "ended", true);
    pending.add("0000000000000002", "gemini", "watching", false);
    pending.apply(snapshot);
    assert(snapshot.count == 1 && snapshot.hidden == 1 && snapshot.items[0].phase == Assistants::Working);
    snapshot.clear();
    snapshot.add("muse", "waiting");
    pending.add("0000000000000001", "copilot-cli", "input_requested", false);
    pending.apply(snapshot);
    assert(snapshot.count == 1 && !snapshot.hidden && snapshot.items[0].id == Assistants::Muse);
    snapshot.clear();
    snapshot.add("muse", "ready");
    snapshot.add("pickle", "waiting");
    snapshot.offerTask("gemini", "watching", false);
    snapshot.offerTask("gemini", "working", true);
    snapshot.offerTask("claude-duet", "ended", false);
    snapshot.offerTask("future-agent", "working", true);
    snapshot.offerTask("copilot-cli", "unknown", true);
    assert(snapshot.count == 2 && snapshot.hidden == 3 && state.sessionCount == 0);
    assert(snapshot.items[0].hasTile && snapshot.items[0].phase == Assistants::Working);
    Assistants::summary(&snapshot, text, sizeof(text));
    assert(!strcmp(text, "Gemini Working / Pickle Awaiting reply +3"));
    snapshot.offerTask("copilot-cli", "failed", false);
    assert(snapshot.items[0].phase == Assistants::Failed);
    snapshot.clear();
    assert(!snapshot.hidden);
    snapshot.offerTask("claude-duet", "ended", false);
    snapshot.offerTask("copilot-cli", "ended", false);
    assert(!strcmp(snapshot.items[0].name(), "Claude Duet"));
    assert(!strcmp(snapshot.items[1].name(), "Copilot CLI"));
    assert(!strcmp(snapshot.items[1].label(), "Turn ended"));
    assert(Assistants::color(snapshot.items[1].phase) == ProductPalette::UiIdle);
    snapshot.offerTask("copilot-cli", "input_requested", false);
    assert(!strcmp(snapshot.items[1].label(), "Input request"));
    assert(Assistants::color(snapshot.items[1].phase) == ProductPalette::UiAttn);
    snapshot.offerTask("gemini","input_requested",true);
    assert(snapshot.items[0].phase == Assistants::Ended);
    assert(sizeof(snapshot) <= 136);
    // A task-only TTGO shows its two actual statuses and returns immediately
    // to ordinary metrics on detach, offline, or after the first real session.
    const auto a = Assistants::metrics(&snapshot, true, false, 3999);
    const auto b = Assistants::metrics(&snapshot, true, false, 4000);
    assert(!strcmp(a.name, "Claude Duet") && !strcmp(a.label, "Turn ended") && a.number == 1);
    assert(!strcmp(b.name, "Copilot CLI") && !strcmp(b.label, "Input request") && b.number == 2);
    assert(!Assistants::metrics(&snapshot, true, true, 4000).name);
    assert(!Assistants::metrics(&snapshot, false, false, 4000).name);
    assert(!Assistants::metrics(nullptr, true, false, 4000).name);

    // With the round panel's usage card starting at y=228, the former
    // bottom berth hid both reports. Keep space for both marks and the drift.
    Assistants::Placement box;
    auto roundHUD = [](int x, int y, int w, int h) {
        return x >= 0 && x+w <= 360 && y >= 60 && y+h < 228;
    };
    assert(Assistants::placeGroup(2, 360, 360, roundHUD, box));
    assert(box.size == 32 && box.left + box.step + box.size <= 360);
    assert(box.top >= 60 && box.top + box.size + 15 < 228);
    assert(Assistants::placeGroup(2, 360, 360, [](int, int y, int, int h) {
        return y+h < 172;
    }, box) && box.top < 150);
    assert(!Assistants::placeGroup(2, 360, 360, [](int, int, int, int){return false;}, box));
    assert(Assistants::placeGroup(2, 135, 160, [](int x,int y,int w,int h) {
        return x >= 0 && x+w <= 135 && y >= 0 && y+h <= 160;
    }, box) && box.size == 24);

    // Large panels sample the original mark, not a scaled 8x8 binary tile.
    assert(!Assistants::panelPixels(Assistants::Muse) && !ExternalTaskArt::panel(Assistants::MarkCount));
    for (const auto& peer : snapshot.items) {
        int edges = 0, solid = 0;
        Assistants::panelGlyph(peer, 5, 3, 32, 0, [&](int x,int y,uint32_t rgb,uint8_t alpha) {
            assert(x >= 5 && x < 37 && y >= 3 && y < 35 && rgb && alpha);
            if (alpha < 255) ++edges; else ++solid;
        });
        assert(edges && solid);
    }
    Assistants::Entrance motion = {};
    assert(motion.offset(snapshot.items[0], 0, 0) == 8);
    for (int i = 0; i < 12; ++i) motion.offset(snapshot.items[0], .05f, 0);
    assert(motion.offset(snapshot.items[0], .01f, 1) == 0);
    snapshot.offerTask("claude-duet", "working", false);
    assert(motion.offset(snapshot.items[0], .01f, 1) == 2);
    assert(motion.offset(snapshot.items[0], .01f, -1) == -2);
    assert(motion.offset(snapshot.items[1], 0, 0) == 8);
}
