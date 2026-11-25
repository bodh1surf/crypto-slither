# Chance elements

Outcomes in Snake Arena are decided by player decisions: steering, boosting, when to fight, and when to cash out. There is no random draw that decides who gets paid, and no random-payout mechanic anywhere in the product.

The game does have a few small random elements. They are all listed below. Each one is drawn from a single seeded PRNG (`packages/shared/src/chance.ts`). Each decision uses its own derived seed, and that seed is logged and written to the replay file, so any outcome can be reproduced exactly. Lint forbids `Math.random` everywhere in the codebase.

| Stream       | What it decides                                                                                                                              | Effect on value                                                                                 | Logged                                       |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `spawn`      | Which candidate point and heading a new snake gets, among the ones that pass the safety rules (clearance, wall margin, heading constraints). | None. Every spawn gets the same stake and the same protection.                                  | Seed per spawn                               |
| `pellet`     | Where food pellets appear.                                                                                                                   | None. Pellets add length only, never value.                                                     | Seed per refill batch                        |
| `headOnTie`  | Which snake survives when two snakes of exactly equal mass meet head-on. A larger snake always wins without a draw.                          | Indirect: the loser's value spills as gold for anyone to collect. It is not paid to the winner. | Seed, both snake ids and the winner, per tie |
| `orbScatter` | How spilled gold orbs are scattered within one body radius of the dead snake's body.                                                         | None. The total value spilled is exact and fixed. Scatter only affects placement.               | Seed per death                               |
| `botNoise`   | Steering noise for practice-arena bots. Bots never play in paid arenas.                                                                      | None. Practice pays nothing.                                                                    | Seed per bot                                 |

Equal-mass head-on collisions are rare because mass changes with every pellet eaten.
