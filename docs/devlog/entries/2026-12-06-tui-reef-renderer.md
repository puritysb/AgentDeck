# 2026-12-06 — The TUI aquarium becomes a reef

### What a 20 fps terminal frame costs

The aquarium used to draw at 4 fps and rewrite every row. The reef renderer
draws two truecolor pixels per cell and animates at 20 fps, so output volume
became the constraint. Measured on a 158×41 full-screen reef (`z`): a full
frame is about 75 KB. The cell differ alone brought the average frame to about
19.5 KB. Switching single layers off showed where the rest came from: marine
snow about 5 KB per frame (every moving speck rewrites two fully styled cells),
the shoal about 3 KB, light shafts about 3.5 KB. Halving the snow and moving
the ambient layers to a coarse clock (shafts 2 Hz; surface, caustics, plants
and snow 6 Hz) brought it to about 11 KB, roughly 230 KB/s at 20 fps. The rate
drops to 10 fps over SSH. A live run in a 160×45 pseudo-terminal averaged
about 400 KB/s, before the snow and shaft change, with the reef view open half
the time.

### Rejected: real images through Kitty graphics or sixel

Either protocol would draw a smooth picture. Terminal support is uneven, and
tmux and SSH multiplexers drop or mangle it. Half-block pixels with a glyph
layer work in every truecolor terminal and fall back to the xterm-256 cube.

### Rejected: hand-drawn creatures in ASCII shading ramps

ascii-reef shades procedural bodies with glyph ramps. Our agents are brand
marks that every surface derives from `OFFICIAL_DOT_GLYPHS`, so the TUI still
area-samples those marks. Only the environment and the motion are new.
