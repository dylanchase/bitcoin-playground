# ADR 0029: Old spends are checked with the signature encoding rule of their block

- **Status:** accepted; extended by ADR 0030 (the same lookup now also serves CHECKMULTISIG's extra item, which the engine
  now enforces)
- **Date:** 2027-01-01 (#7)

## Context
Before BIP66 (mainnet height 363,725) a signature only had to parse under OpenSSL's loose rules. The engine always
insisted on strict DER, so "Step through a spend" called some confirmed spends invalid. It also treated a badly encoded
signature as a check that returned false, where consensus fails the whole script, so it accepted scripts such as
`CHECKSIG NOT` that the network refuses.

Checking the signatures of the whole chain was not a reason: nothing here does that.

## Decision
- **Fix both together,** as Bitcoin Core v30.0 does it: every signature is read by the loose parser, and a separate strict
  check (`IsValidSignatureEncoding`) fails the script. noble's DER parser is not used: it also refuses R or S that is zero
  or too large, which the strict check allows.
- **The engine is told the rule, not the height:** `verifySpend` takes `signatureEncoding`, "strict" unless asked. A height
  would be wrong for the sandbox, whose blocks are all below 363,725.
- **The viewer asks for the height only when it matters:** it checks strictly first, and requests
  `/tx/:txid/status` only if a signature was refused for its encoding. If that fails, it says it cannot tell.
- **Visitors see** the spend as valid, with a note saying why that is allowed, and a sample button for one. The page does
  not say what exactly is wrong with the bytes.
- **`NULLDUMMY`,** a second consensus rule the engine does not enforce, is left to its own issue (#32).

## Consequences
- In the sandbox and the script lab a badly encoded signature now fails the script. Their own signatures are strict, so
  this shows only for bytes typed by hand.
- An ordinary spend costs no extra request.
- The other rules are still today's for every spend, whatever its age.
- The engine's option is about one rule. A caller that passes "lax" for a spend after BIP66 gets a wrong answer.

## Revisit if
Something checks old blocks in bulk, which would want the height in hand and every height-dependent rule, not one.
