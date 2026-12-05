# Findings

What a model needs to write an app Instant Wallet can run. Newest first. Numbers come from `node report.mjs`.

## Before any Qwen run (12-05)

Qwen 4 was busy, so these come from building the bench and from Fable writing the reference answers.

**Already fixed in the kit, because they would trip any model:**

- wagmi's `usePublicClient()` does not type-check as viem's `PublicClient` (Base's transaction types differ). Our own
  apps cast it. The kit now has `send(calls)`, which needs no client, and `useClient()`.
- `sendCalls` then `waitReceipt` was two steps and two imports. `send(calls)` is one.
- tsc's "not assignable" errors run to pages. The model gets one short line per error.
- Kit buttons could not carry a `data-test` name. `Go`, `White`, `Row` now pass it on.

**What Fable had to work out that the prompt did not say** (now in `KIT.md`, "Things that go wrong"):

- Max needs a flag: a typed number can't mean "everything", and a position that earns grows while you type.
- A read that depends on another read (`shares`, then `convertToAssets(shares)`).
- Refetch every read after a transaction.
- How many decimals to show.

**What only facts can give** (no model can know these):

- ENS v2 (October 2026): paid in USDC, a resolver per name. Older than the model's training = the old flow, which fails.
- Which contract is live on which network, and the "take everything" call for each protocol.

## What to look for in the first Qwen runs

1. Bare: does it know the Safe Apps SDK at all, or does it reach for `window.ethereum`?
2. Kit: does it use the parts, or write its own buttons and a public RPC?
3. Does it fix a type error when told, or loop on it?
4. Does it fix a failed step when told in plain words?
5. Where the facts are given and it still fails, the gap is skill, not knowledge. That is what training would be for.
