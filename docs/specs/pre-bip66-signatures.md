# Signatures from before BIP66 (lax DER)

Issue #7. Plan agreed 2027-01-01. Decisions: ADR 0029.

## Why
"Step through a spend" calls some real, confirmed spends invalid. Before BIP66 a signature only had to parse under
OpenSSL's loose rules, and the engine insists on strict DER. Seen in the browser on 2027-01-01, with both of these showing
"Not valid: scriptPubKey finished with a false or empty stack":

- `23b397edccd3740a74adb603c9756370fafcde9bcc4483eb271ecad09a94dd63`, block 165,084: bare 1-of-2 multisig.
- `f7fdd091fa6d8f5e7a8c2458f5c38faffff2d3f1406b6e4fe2c99dcc0d2d1cbb`, block 156,401: P2PKH, two inputs.

In both, a number inside the signature is missing its leading zero byte, so strict DER reads it as negative.

## The rule
Read on 2027-01-01 from Bitcoin Core's `v30.0` tag: `pubkey.cpp`, `script/interpreter.cpp`, `kernel/chainparams.cpp`,
`validation.cpp`, `deploymentstatus.h`.

- Core **always parses loosely** (`ecdsa_signature_parse_der_lax`). Strictness is a separate check made before that
  (`CheckSignatureEncoding`).
- The loose parser does not check the sequence length, allows long-form lengths, skips leading zeros, never reads a number as
  negative and ignores bytes after S. An R or S that is too large gives a signature that does not verify. High S is allowed.
- The strict check (`IsValidSignatureEncoding`) looks at the signature with its hash type byte: 9 to 73 bytes, exact
  lengths, no negative or padded numbers. It does **not** check that R and S are in range: R = 0 passes it.
- An empty signature passes the strict check and then verifies as false.
- Failing the strict check **fails the whole script**; it does not push false. It happens before the public key is looked at.
  In `CHECKMULTISIG` it applies to each signature as it is tried, not to ones never reached.
- On mainnet it applies from height **363,725** (`BIP66Height`, `>=`). The last block under the loose rule is 363,724.
  Issue #7 says "before 363,724", one block off, as `CORE_VECTORS.md` did.

## What changes

### A. Engine
- Port the loose parser and `IsValidSignatureEncoding`. Verify every ECDSA signature through the loose parser, and gate it
  with the strict check, as Core does. noble's DER parser is no longer used: it also refuses R or S of zero or at least the
  curve order, which Core's strict check lets through (the signature is then only false).
- `verifySpend` takes an option for the encoding rule, **strict by default**. The engine exports the mainnet
  height and a function for it, so the boundary is tested there.
- The trace says when a script failed on the encoding, and when a loose signature was accepted.

### B. Data
- Check strictly first. Only if that failed on the encoding, ask for the block height
  (`GET /tx/:txid/status`, through the shared queue). Below 363,725, run again loosely.
- The logic is a function in `data/`, so a test can count its requests.

| Case | Requests added | Result shown |
| --- | --- | --- |
| passes strictly, or fails for another reason | 0 | the strict one |
| bad encoding, confirmed below 363,725 | 1 | the loose one, with a note |
| bad encoding, confirmed at or above it | 1 | invalid |
| bad encoding, unconfirmed | 1 | invalid: it can only go into a later block |
| bad encoding, height could not be fetched | 1 | "can't tell", saying why |

### C. What visitors see
The spend shows as valid, with a note that a signature is not strict DER, which was allowed until block 363,725,
and the block this spend is in. One sample button for the P2PKH spend above. All text in `app/src/content/`.

## Behaviour that changes today
A badly encoded signature fails the script in the sandbox and the script lab too,
where it now gives "false". Wallets and presets only make strict signatures, so this shows only for bytes typed by hand.
The sandbox's explanation of script errors must not call this "a signature did not match".

## Not in scope
- `NULLDUMMY` (BIP147): a consensus rule since SegWit that the engine does not enforce, and that the harness and
  `CORE_VECTORS.md` wrongly list as policy. Its own issue, #32.
- `CHECKLOCKTIMEVERIFY` and `CHECKSEQUENCEVERIFY` before their heights, and Core's two exception blocks (P2SH, Taproot).
- Checking the signatures of the whole chain, or of a block.

## Tests
- **Core's vectors** (our copies are identical to Core's `master` on 2027-01-01, not to `v30.0`). Strict when `DERSIG`,
  `LOW_S` or `STRICTENC` is on (in `tx_valid.json`, whose flags are the ones left out: loose only when all three are).
  Remove `SIG_DER` from the policy list. Expected, as measured with a throwaway copy of the engine:

  | File | Now: match / skipped / gaps | After |
  | --- | --- | --- |
  | `script_tests.json` | 1,108 / 167 / 9 | 1,137 / 147 / 0 |
  | `tx_valid.json` | 115 / 0 / 7 | 122 / 0 / 0 |
  | `tx_invalid.json` | 72 / 26 / 0 | 69 / 29 / 0 |

  The three that move to skipped (53, 55, 57) are `NULLDUMMY` cases that today are refused for their encoding.
- **Real spends:** the two above, as fixtures with their heights. Valid loosely, invalid strictly.
- **Strict check:** Core's vectors, plus hand-built boundary cases (labelled): R = 0, R = the curve order, 9 and 73 bytes.
- **Negative:** a wrong signature in loose form still fails; heights 363,724 and 363,725; ordinary spends add no request.
- One existing test calls the signature checker with garbage and expects no throw. It stays true if the gate sits in the
  interpreter.

## Records to update in the same PR
ADR 0029. PLAN.md: #7 out of "Decisions to make", "Known limits", M1, T1's counts. `CORE_VECTORS.md`: counts, the height, the
gaps section (only 3 of the 16 are over-padded), and the `NULLDUMMY` sentence.

## Done when
Both real spends step through as valid with the note, heights from 363,725 up stay strict, `known-gaps.json` is empty,
and an ordinary spend asks for nothing new.
