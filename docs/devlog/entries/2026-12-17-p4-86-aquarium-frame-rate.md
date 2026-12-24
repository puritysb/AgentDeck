# 2026-12-17 — Waveshare P4 86 aquarium: 3 → 11.8 fps

The 720×720 scene took 331 ms per frame. Measured on the board with the
`IPS10_PERF_PROFILE` probes and a fixed load (four sessions sent over serial by a
script standing in for the daemon; with the daemon merely paused the connection
scrim hides the scene and the profiler reads `view 0 us`).

| Step | fps |
|---|---|
| Start | 3.0 |
| Cached static layers, float-only `fastSin` | 6.2 |
| Light-ray rows inside the renderer, `-O2` | 7.4 |
| Backdrop bands on both cores | 9.6 |
| DMA2D framebuffer copy | 10.5 |
| Fixed-point silhouette blit | 11.1 |
| 32-line LVGL draw buffers (was 16) | 11.8 |

Tried and rejected, both slower than what they replaced:

- LVGL PPA draw unit (`LV_USE_PPA`, `LV_USE_PPA_IMG`): flush 42 → 54 ms. It also
  needs `CONFIG_LV_DRAW_BUF_ALIGN` defined by hand in an `lv_conf.h` build.
- Two LVGL software draw units with two display tiles: flush 33 → 51 ms and about
  20 KiB more internal RAM.

The larger draw buffers cost about 46 KiB of internal RAM; Wi-Fi still joined and no
allocation errors appeared in the measured run (that run used a different Wi-Fi
stack than this branch; it was not repeated on it). Long-running behaviour was not
measured. Other aquarium boards share the `fastSin`, ray and blit changes; their
frame rate was not measured.

### Later findings

- `-O3` instead of `-O2` for `ws_p4_86` measured 11.6 fps against 11.8 fps. Not kept.
- `esp_lcd_panel_draw_bitmap` with `use_dma2d` copies the source as a contiguous w*h block. LVGL partial buffers keep a full-width stride (720 px), so every area narrower than the screen came out skewed ("snow" on the splash status, Settings labels and the brightness slider). Full-width aquarium frames hid it. Narrow areas are now packed into an aligned PSRAM buffer first.
- Open lever with no measurement yet: skipping every second backdrop frame (about 30 ms of the frame), which changes how rays and caustics look. Not part of this change.
- The cached base lost the rocks, shadows and sand ripples: `Draw::pixelA` always writes the live canvas, not the buffer passed to `Terrain::render`, so the band copy erased them. A host comparison of cached against uncached backdrops (720×720, both bands serial, t = 1.5 s) showed 13,616 differing pixels; after caching only the gradients and painting details and caustics once both cores are done, 64 of 64 time samples matched. The fps table above was measured with the details missing and caustics on both cores. Re-measured on the board (same ESP-Hosted 3.1.0 build and four-session load, median of 27 two-second windows): 11.8 fps before, 9.9 fps with the fix; backdrop 30.1 ms before against 22.1 ms copy and rays, 7.8 ms terrain details and 17.9 ms caustics on one core after. IPS10 builds its cache with the same `Terrain::render` call and still has the defect.
