# Bitcoin Playground

Learn Bitcoin by doing: explore the real chain, then build and break things in a
private sandbox chain that runs entirely in your browser.

## Layout

```
engine/   Protocol logic. No UI, no network. Hand-written and tested against
          Bitcoin Core's own test vectors. Only the elliptic-curve math and hash
          functions come from vetted libraries (@noble/*).
data/     Read-only sources of chain data behind one `ChainSource` interface.
          Today: the public mempool.space API. Later: a simulated sandbox chain.
app/      The UI (Vite + React). An "Explore" section and a "Sandbox" section.
```

Dependencies point one way: `app` -> `data`, `engine`. `engine` depends on nothing
in this repo.

## Commands

```bash
npm install        # once
npm run dev        # start the app
npm test           # run all tests
npm run typecheck  # type-check all packages
npm run build      # production build of the app
```

## Roadmap

1. Engine v0: parse/serialize transactions, txid, P2PKH signature verification.
2. First screen: decode a transaction at three levels (plain English, fields, raw hex).
3. Script stepper: walk through a spend one opcode at a time.
4. Mini chain: keys, UTXOs, mempool, "mine block", first guided experiment.
5. Multisig, then SegWit and Taproot, each with an experiment.

## License

MIT. See [LICENSE](LICENSE).
