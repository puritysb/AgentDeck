# 2026-12-19 — TypeScript coverage on twelve successful master builds

The last twelve successful CI pushes to master, from
[9685ac55](https://github.com/puritysb/AgentDeck/actions/runs/49076372830/job/150961238090)
through [95363dbf](https://github.com/puritysb/AgentDeck/actions/runs/49921563338/job/153861274956),
used the same [Vitest configuration](vitest.config.ts). The measurements come
from the Linux test job’s `All files` row, using the last attempt of each
run from December 13–16 UTC. One [run](https://github.com/puritysb/AgentDeck/actions/runs/49624353109/job/152875309053)
took four attempts. This sample describes successful runs only.

| Metric | Minimum | Maximum | Prior floor | New floor |
|---|---:|---:|---:|---:|
| Statements | 66.62% | 66.69% | 55% | 63% |
| Branches | 63.37% | 63.42% | 52% | 60% |
| Functions | 69.51% | 69.56% | 57% | 66% |
| Lines | 67.92% | 67.99% | 56% | 64% |

For each metric, subtract three percentage points from the minimum and round
down to a whole percent. Using the minimum keeps a small variation in the most
recent build from setting the floor. The September baseline left more than
eleven points of headroom. We kept the [measured files](docs/testing.md#coverage-scope)
unchanged so a change in scope cannot explain the increase.
