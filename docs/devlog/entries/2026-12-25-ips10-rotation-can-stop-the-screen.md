# 2026-12-25 — One skipped driver workaround can stop the IPS 10.1" screen

In one boot in [#920](https://github.com/puritysb/AgentDeck/issues/920) the screen loop
stopped while the network side kept working. That loop has only two waits without a
limit: the state lock and the hardware rotation of each block.

ESP-IDF 5.5.5 has a known bug in that rotation
([espressif/esp-idf#19023](https://github.com/espressif/esp-idf/issues/19023), fixed in
`e106b16b9`). The DMA can miss the end of a rotation whose last unit is smaller than its
FIFO. ESP-IDF has a workaround, but it checks the block before the 90-degree turn. With
our draw buffer LVGL can ask for 56,381 block sizes, and 12,173 of them (21.6%) go
through without the workaround.

The upstream report rotates straight into the live frame buffer. We rotate into internal
memory, so it was open whether we are affected. A temporary build ran our own path on an
IPS 10.1" (P4 rev 1.3) while the panel copied the previous block:

| Block | Result |
|---|---|
| 1280×8, the usual strip | 5,000 rotations finished, 382 µs on average, 7.0 ms at worst |
| 1280×5, not covered by the workaround | the first took 355 µs, the second had not finished after a second |

We are affected. The released firmware would wait for that second rotation forever.
Normal use rarely gets there: the same board had run the previous build for 9.9 hours and
its loop was still going. Whether this is what stopped the loop in #920 is not known.

The fix turns those sizes on the processor and gives the hardware a second for the rest.
The loop is about as fast as before: an LVGL pass took 41–74 ms in the first minute, against
33–63 ms in the first minute of the build before and 60–114 ms after its 9.9 hours.

- The processor turns small blocks sooner than the hardware does. It could overwrite the
  buffer while the panel still copies the last block, so the flush now waits for that
  copy first.
- Rejected here: pioarduino 55.03.313, which has the driver fix. It also brings a new
  toolchain and new libraries, and that needs a test round of its own. The guard can go
  when we move.
- Rejected: turning everything on the processor. After the stall the test build did that,
  and the loop times stayed in the same range, but nobody compared the two on equal
  content.
