#include "ui/terrarium/mask_blit.h"
#include <array>
#include <cassert>
#include <vector>

namespace {
constexpr int W = 8, H = 6;
constexpr uint16_t Back = 0x1234, Ink = 0xFFFF;

struct White { constexpr uint32_t operator()(int) const { return 0xFFFFFF; } };

// A 4x4 opaque mask drawn 1:1 at (x0, y0); returns the canvas.
constexpr std::array<uint16_t, W * H> blit(int x0, int y0) {
    std::array<uint16_t, W * H> canvas{};
    uint16_t* px = &std::get<0>(canvas);
    for (int i = 0; i < W * H; ++i) px[i] = Back;
    uint8_t mask[16] = {};
    for (int i = 0; i < 16; ++i) mask[i] = 255;
    blitAlphaMask(px, W, H, mask, 4, 4, x0, y0, 4, 4, 255, White{});
    return canvas;
}

// Clipped off the top-left corner: row 0 with x0 < 0 must not form a pointer in
// front of the canvas. A constant expression rejects that at compile time.
constexpr auto TopLeft = blit(-2, -1);
static_assert(std::get<0>(TopLeft) == Ink && std::get<1>(TopLeft) == Ink, "visible part painted");
static_assert(std::get<2>(TopLeft) == Back, "right of the box untouched");
}  // namespace

int main() {
    // Heap canvas and mask, so an ASan build also sees every access.
    std::vector<uint8_t> mask(16, 255);
    const int offsets[][2] = {{-2, -1}, {-3, 0}, {0, -3}, {6, 4}, {-4, 0}, {W, H}};
    for (const auto& o : offsets) {
        std::vector<uint16_t> canvas(W * H, Back);
        blitAlphaMask(canvas.data(), W, H, mask.data(), 4, 4, o[0], o[1], 4, 4, 255, White{});
        for (int y = 0; y < H; ++y)
            for (int x = 0; x < W; ++x) {
                const bool inside = x >= o[0] && x < o[0] + 4 && y >= o[1] && y < o[1] + 4;
                assert(canvas[y * W + x] == (inside ? Ink : Back));
            }
    }
}
