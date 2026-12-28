#pragma once

#include <stdint.h>
#include <stddef.h>
#include <string.h>
#include "external_task_art_generated.h"

// Local desktop actions have no session identity or controls. Only a complete
// sessions_list replaces this snapshot, including absence on older daemons.
namespace Assistants {
constexpr uint8_t Capacity = 2;
constexpr uint8_t Side = 8;
constexpr uint8_t TileBytes = Side * Side;
constexpr uint8_t EncodedBytes = (TileBytes + 2) / 3 * 4;
constexpr uint8_t MarkCount = sizeof(ExternalTaskArt::marks) / sizeof(ExternalTaskArt::marks[0]);
enum Id : uint8_t { Muse, Pickle, ExternalBase };
enum Phase : uint8_t { Ready, Opening, Waiting, Answered, Blocked, Unknown, Error, Linked, Working, Ended, Failed, InputRequested };

inline uint8_t priority(Phase phase) {
    switch (phase) {
        case InputRequested: return 6;
        case Error: case Blocked: case Failed: return 5;
        case Opening: case Waiting: case Working: return 4;
        case Answered: case Ended: return 3;
        case Unknown: return 2;
        case Linked: return 1;
        default: return 0;
    }
}

struct Peer {
    Id id;
    Phase phase;
    bool hasTile;
    uint8_t tile[TileBytes];
    const char* name() const { return nameOf(id); }
    const char* label() const { return id >= ExternalBase && phase == Unknown ? "Unknown" : labelOf(phase); }
    static const char* nameOf(Id id) {
        if (id == Muse) return "Muse";
        if (id == Pickle) return "Pickle";
        if (id >= ExternalBase && id < ExternalBase + MarkCount) return ExternalTaskArt::marks[id - ExternalBase].name;
        return "Unknown";
    }
    static const char* labelOf(Phase phase) {
        switch (phase) {
            case Ready: return "Ready";
            case Opening: return "Opening";
            case Waiting: return "Awaiting reply";
            case Answered: return "Replied";
            case Blocked: return "Blocked";
            case Error: return "Error";
            case Linked: return "Tab linked";
            case Working: return "Working";
            case Ended: return "Turn ended";
            case InputRequested: return "Input request";
            case Failed: return "Failed";
            default: return "Unconfirmed";
        }
    }
    template<typename Decode>
    void readTile(const char* text, size_t len, Decode decode) {
        hasTile = false;
        if (!text || len != EncodedBytes || text[len-1] != '=' || text[len-2] != '=') return;
        if (!decode(text, len, tile, sizeof(tile))) return;
        for (uint8_t pixel : tile) if (pixel) { hasTile = true; break; }
    }
};

// Tab services and desktop companions are personal agents. Hook providers
// keep the CLI label even when they share the same two physical slots.
inline bool personal(Id id) {
    return id < ExternalBase || (id < ExternalBase + MarkCount && ExternalTaskArt::marks[id - ExternalBase].tab);
}

inline const char* heading(const Id* ids, uint8_t count) {
    bool hasPersonal = false, hasCLI = false;
    for (uint8_t i = 0; i < count; ++i) {
        if (personal(ids[i])) hasPersonal = true;
        else hasCLI = true;
    }
    if (!hasPersonal) return "CODING CLI";
    return hasCLI ? "LINKED TASKS" : "PERSONAL AGENTS";
}

// Only the 8-byte outline crosses the paper display lock. Each RGB332 tile
// comes from the installed app, and zero is transparent. Keep the interior
// light enough for facial features to survive one-bit output.
inline uint64_t paperMask(const Peer& peer) {
    if (!peer.hasTile || peer.id >= ExternalBase) return 0;
    uint64_t mask = 0;
    for (int i = 0; i < TileBytes; i++) {
        const uint8_t rgb = peer.tile[i];
        if (!rgb) continue;
        const bool edge = i < Side || i >= TileBytes - Side || i % Side == 0 || i % Side == Side - 1 ||
            !peer.tile[i - 1] || !peer.tile[i + 1] || !peer.tile[i - Side] || !peer.tile[i + Side];
        const int brightness = 3 * (rgb >> 5) + 6 * ((rgb >> 2) & 7) + 2 * (rgb & 3);
        if (edge || brightness < 16) mask |= uint64_t(1) << i;
    }
    return mask;
}

struct TaskMark {
    uint8_t mark;
    Phase phase;
    bool decode(const char* provider, const char* state, bool canFocus) {
        if (!provider || !state) return false;
        mark = 0;
        while (mark < MarkCount && strcmp(provider, ExternalTaskArt::marks[mark].id)) ++mark;
        if (mark == MarkCount) return false;
        const auto& art = ExternalTaskArt::marks[mark];
        if (!art.tab && canFocus) return false;
        if (!strcmp(state,"working")) phase = Working;
        else if (!strcmp(state,"ended")) phase = Ended;
        else if (art.tab && !strcmp(state,"watching")) phase = Linked;
        else if (!art.tab && !strcmp(state,"input_requested")) phase = InputRequested;
        else if (!art.tab && !strcmp(state,"failed")) phase = Failed;
        else if (!art.tab && !strcmp(state,"unknown")) phase = Unknown;
        else return false;
        return true;
    }
};

struct Snapshot {
    uint8_t count;
    Peer items[Capacity];
    uint8_t hidden;
    void clear() { count = 0; hidden = 0; }
    // Two display slots are all some boards can afford. A shared provider
    // uses one slot with its highest-priority state. Account for hidden rows.
    void offerTask(const char* provider, const char* state, bool canFocus) {
        TaskMark task;
        if (task.decode(provider, state, canFocus)) offerTask(task);
    }
    void offerTask(TaskMark task) {
        if (task.mark >= MarkCount) return;
        const auto& art = ExternalTaskArt::marks[task.mark];
        const Phase phase = task.phase;
        const Id kind = static_cast<Id>(ExternalBase + task.mark);
        uint8_t least = 0;
        for (uint8_t i = 0; i < count; ++i) {
            if (items[i].id == kind) {
                if (priority(phase) > priority(items[i].phase)) items[i].phase = phase;
                ++hidden;
                return;
            }
            if (priority(items[i].phase) < priority(items[least].phase)) least = i;
        }
        if (count == Capacity) {
            ++hidden;
            if (priority(phase) <= priority(items[least].phase)) return;
        } else least = count++;
        auto& peer = items[least];
        peer.id = kind;
        peer.phase = phase;
        peer.hasTile = true;
        memcpy(peer.tile, art.pixels, sizeof(peer.tile));
    }
    Peer* add(const char* id, const char* phase) {
        if (!id || !phase || count >= Capacity) return nullptr;
        Id kind;
        if (!strcmp(id,"muse")) kind = Muse;
        else if (!strcmp(id,"pickle")) kind = Pickle;
        else return nullptr;
        for (uint8_t i = 0; i < count; ++i) if (items[i].id == kind) return nullptr;
        auto& peer = items[count++];
        peer.id = kind;
        peer.hasTile = false;
        memset(peer.tile, 0, sizeof(peer.tile));
        peer.phase = !strcmp(phase,"ready") ? Ready : !strcmp(phase,"opening") ? Opening :
            !strcmp(phase,"waiting") ? Waiting : !strcmp(phase,"answered") ? Answered :
            !strcmp(phase,"blocked") ? Blocked : !strcmp(phase,"error") ? Error : Unknown;
        return &peer;
    }
};
static_assert(sizeof(Snapshot) <= 136, "Keep assistant snapshots bounded on no-PSRAM boards");
// Only live while decoding one sessions_list. Borrow the JSON strings, then
// discard them before leaving the parser. No handles in persistent board state.
struct TaskBatch {
    const char* ids[ExternalTaskArt::Limit];
    TaskMark rows[ExternalTaskArt::Limit];
    uint8_t used = 0;
    bool ambiguous = false;

    void add(const char* id, const char* provider, const char* state, bool canFocus) {
        if (ambiguous || !id) return;
        TaskMark task;
        if (!task.decode(provider, state, canFocus)) return;
        for (uint8_t i = 0; i < used; ++i) {
            if (!strcmp(ids[i], id)) { ambiguous = true; return; }
        }
        if (used >= ExternalTaskArt::Limit) { ambiguous = true; return; }
        ids[used] = id;
        rows[used++] = task;
    }

    void apply(Snapshot& snapshot) const {
        if (ambiguous) return;
        for (uint8_t i = 0; i < used; ++i) snapshot.offerTask(rows[i]);
        // Choose the two highest-priority providers before ordering their
        // marks. Never move a CLI alert or a desktop companion to a new slot.
        if (snapshot.count != 2) return;
        auto& a = snapshot.items[0];
        auto& b = snapshot.items[1];
        if (a.id < ExternalBase || b.id < ExternalBase || !personal(a.id) || !personal(b.id)) return;
        if (strcmp(ExternalTaskArt::marks[a.id - ExternalBase].id,
                   ExternalTaskArt::marks[b.id - ExternalBase].id) > 0) {
            const Peer first = a;
            a = b;
            b = first;
        }
    }
};

inline uint8_t count(const Snapshot* snapshot) { return snapshot ? snapshot->count : 0; }

// Zero is transparent. Preserve the upstream app artwork without recoloring or
// animation. Missing art falls back to a text initial, never another app's mark.
template<typename Pixel>
inline void glyph(const Peer& peer, int x, int y, int size, uint32_t textColor, Pixel pixel) {
    static constexpr uint8_t initials[2][8] = {
        {0,0x42,0x66,0x5a,0x42,0x42,0x42,0}, {0,0x7c,0x42,0x42,0x7c,0x40,0x40,0}
    };
    for (int dy = 0; dy < size; ++dy) for (int dx = 0; dx < size; ++dx) {
        const int col = dx * Side / size, row = dy * Side / size;
        if (!peer.hasTile) {
            if (peer.id < ExternalBase && (initials[peer.id][row] & (0x80 >> col))) pixel(x+dx,y+dy,textColor);
            continue;
        }
        const uint8_t value = peer.tile[row * Side + col];
        if (!value) continue;
        const uint32_t r = ((value >> 5) * 255 + 3) / 7;
        const uint32_t g = (((value >> 2) & 7) * 255 + 3) / 7;
        const uint32_t b = (value & 3) * 255 / 3;
        pixel(x+dx, y+dy, (r << 16) | (g << 8) | b);
    }
}
} // namespace Assistants
