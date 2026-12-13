# Bitcoin Playground

Learn Bitcoin by doing: explore the real chain, then build and break things in a
private sandbox chain that runs entirely in your browser.

**Live site: https://dylanchase.github.io/bitcoin-playground/** (rebuilt and redeployed on every push to `main`, only if the tests pass)

## Layout

```
engine/   Protocol logic. No UI, no network. Hand-written and tested against
          Bitcoin Core's own test vectors. Only the elliptic-curve math and hash
          functions come from vetted libraries (@noble/*).
sim/      The sandbox's node: mempool, miner and wallets. Everything a node does
          that is not consensus. Builds on engine. (Planned, milestone M4.)
data/     Read-only sources of chain data behind one `ChainSource` interface.
          Today: the public mempool.space API. Later: a simulated sandbox chain.
app/      The UI (Vite + React). An "Explore" section and a "Sandbox" section.
```

Dependencies point one way: `app` -> `data` -> `sim` -> `engine`. `engine` depends on
nothing in this repo.

## Commands

```bash
npm install        # once
npm run dev        # start the app
npm test           # run all tests
npm run typecheck  # type-check all packages
npm run build      # production build of the app
```

## Roadmap

See [docs/PLAN.md](docs/PLAN.md) for the milestones, design decisions and open questions.

## License

MIT. See [LICENSE](LICENSE).
