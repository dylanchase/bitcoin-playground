# ADR 0030: CHECKMULTISIG's extra item must be empty, except in blocks before SegWit

- **Status:** accepted
- **Date:** 2027-01-01 (#32)

## Context
`CHECKMULTISIG` takes one item more off the stack than it uses. Since SegWit (BIP147, mainnet height 481,824) that item
must be empty, and this is consensus. The engine ignored it, so the script lab and the sandbox accepted spends the network
refuses, and Core's vectors for the rule were skipped as if it were policy.

## Decision
This extends ADR 0029.

- **The engine is told the rule,** as for signature encoding (ADR 0029): `verifySpend` takes `multisigDummy`, "empty"
  unless asked. As in Core, the item must be there before the signatures are looked at, and its emptiness is checked after
  them.
- **One height lookup serves both old rules.** `checkSpend` asks only when today's rules refuse a spend on either, and then
  sets each rule from the height on its own, since their heights differ.
- **Visitors see** such an old spend as valid, with a note. The script lab says the dummy must be empty and has a button
  that shows the refusal. There is no sample button: no mainnet example has been found.
- **The real test spend is from testnet3** (`013b1d2d…0462`, block 180,683, named in Core's pull request #3843). Searching
  the web, BIP147, the mailing list thread that proposed it and that pull request gave no mainnet one. BIP147 says only that
  none broke the rule since at least August 2015.

## Consequences
- The sandbox and the script lab now refuse a non-empty item.
- A spend that today's rules accept still costs no extra request.
- That a mainnet block before 481,824 is accepted rests on Core's rule and its vectors, not on a mainnet spend seen here.

## Revisit if
A mainnet spend with a non-empty item turns up: it would make a better fixture, and could be a sample button. One place to
look: in March 2014 a comment on pull request #3843 said bitcoinj was producing such transactions.
