# ADR 0001: No connection to a real bitcoind in this project

- **Status:** accepted
- **Date:** 2026-12-13
- **Supersedes:** the earlier decision "Real node path: yes" (formerly in docs/PLAN.md, decision 7 and "Decided with the author"; the data-source part is now ADR 0008)

## Context
M8 originally included an optional connection to a real regtest `bitcoind`, as another `ChainSource`, for a developer
audience. While scoping it we found:

- A browser cannot talk to a node directly: the node does not send cross-site headers and needs a password. Using it
  needs a local bridge script, a node running in regtest with `txindex=1`, and the project's code on the user's machine.
- A shared hosted node is not an option: cost, abuse, and it would end the "private chain in your own browser" property.
- Letting wallets spend from a node's chain (not just broadcast a pasted transaction) would need a large change,
  because wallets only work against the in-memory `SandboxChain` today.
- The site's audience is curious beginners. Very few of them would run a node, so most of this work would serve a small
  group the site is not for.

## Decision
Leave node connectivity out of this project. M8 is the live fee-market work (issues #1 to #5) and nothing else.

## Consequences
- No bridge script, no "My node" source, no write access to a node, and no `bitcoind` needed to develop or test.
- `ChainSource` stays as it is, with the read methods it has now. It is still small and implementation-neutral, so a node
  source could be added later (here or in another project) without redesign. The write methods that decision 7
  anticipated (broadcast, mine) are **not** being added.
- A developer tool, if wanted, is a **separate project** that can reuse `engine/` (and `sim/`).
- **Conformance testing** (sending the same transactions to our chain and to Core and comparing the verdicts) is the one
  idea worth keeping. It would find places where the chain-level rules we wrote ourselves (maturity, timelocks, RBF,
  block assembly) differ from Core's, which Core's test vectors do not cover. It is not a site feature, so it is parked
  as a possible one-off script or part of that separate project.

## Revisit if
Real demand appears from developers using the site, or a hosted regtest node becomes cheap and safe to offer.
