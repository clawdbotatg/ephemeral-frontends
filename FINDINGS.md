# Findings

What a model needs to write an app Instant Wallet can run. Newest first. Numbers come from `node report.mjs`.

## One test: Aave with no facts (12-05)

Qwen 4, kit + ethskills, nothing written by hand about Aave. One run each.

| Setup | Result | Time |
|---|---|---|
| no tools | 6/9 after 4 tries, with the test's own failures fed back | 27 min |
| `read` tool + trial run (`--with kit,skills,tools --repair 0`) | 9/9, test failures never shown | 8 min |
| the same + `abi` tool from a local Sourcify copy (`--with kit,skills,tools,abis --repair 0`) | 9/9 on the first try, 5 tool calls | 2.3 min |

| the same without ethskills (`--with kit,tools,abis --repair 0`) | 8/9 on the first try: Max left dust in Aave | 1.3 min |

Without ethskills Qwen knew the Aave pool's address from memory and it was right. That is luck we should not count
on: a wrong one costs tries. One run each, so the 9/9 against 8/9 gap is not proven.

**Try them (12-06):** `node site.mjs` builds every app that ran into `site/`; `cd site && vercel deploy --prod --yes`
puts them at https://ephemeral-frontends.vercel.app. Open one in Instant Wallet: Apps, paste its link.

**Local ABIs (12-06):** `abis/pull.sh` pulls only the ABI, name, address and network columns from Sourcify's public
download for our 14 networks: 44.6 million contracts, 1.3 million different ABIs, 11 GB, 17 minutes. A lookup takes
about 120 ms and follows proxies (`node abis/try.mjs 8453 <address>`). Nothing is asked per contract, so nothing
leaks. With it Qwen stopped guessing: it asked for the pool's functions, read the token's address from the pool,
and wrote the app.

Why it failed without tools: it made up the aUSDC address. The made-up address had a bad checksum, so the read
failed with no error and the position showed 0.

With the tool it guessed about ten more addresses. The tool said "no contract" to each. It then read the token's
address from the pool when the app runs, which is right.

What Qwen needs:

1. **A `read` tool** (call a view function on a fork, say when there is no contract). Without it, it guesses.
2. **A trial run** before the user sees the app: type-check, every address in the code is real and has code, no
   failed reads, no console errors, no outside hosts. `smoke()` in `host/lib.mjs`. Needs no knowledge of the app.
3. **Room to think**: 24,000 tokens ran out mid-thought on about 1 try in 3. Now 32,000. With the tool it thinks
   far less (300 to 9,000 tokens a try, down from 15,000 to 24,000).
4. **The kit and the contract** (one file, fixed parts). With these it never reached for a key or a public RPC.

Not tested yet: the other seven apps with tools, an app nobody has built, and a tool to look up an address or ABI
by name (it used all 40 reads, mostly on guessed addresses).

With the hand-written facts and no tools, Qwen passed all 8 apps (15 of 15 runs finished), often in 2 to 7 tries.
Fable passed all 8 in one try each.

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
