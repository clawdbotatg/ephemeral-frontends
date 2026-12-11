# Findings

What a model needs to write an app Instant Wallet can run. Newest first. Numbers come from `node report.mjs`.

## `find` names the proxy (12-10)

`find` gave the code behind a proxy, not the address people call: five quiet `RailgunSmartWallet`s and no proxy.

Now, for the quiet matches, it searches the last 5000 blocks for their events. A proxy writes the events of the code
it runs. Each contract that wrote them is asked what it runs; one that runs a match goes on top:

| Asked for | Top line now |
|---|---|
| RailgunSmartWallet | `0xfa70…a4b9` PausableUpgradableProxy, 1967 events |
| PoolInstance (Aave) | `0x8787…a4e2`, 7186 events |
| SUsds | `0xa393…7fbd` ERC1967Proxy, 831 events |
| Lido | `0xae7a…fe84` AppProxyUpgradeable, 1514 events |

- One more log search per `find`: 0.4 to 2 seconds in all.
- A proxy that runs other code is left out. Every vault writes `Deposit`, so the first version put Stata and EETH
  proxies above Lido. A wrong address at the top costs more than none.
- Not found this way: a contract with only standard events (`Transfer`, `Approval`), and one nobody used that day.
- Railgun with the address taken out of the note, Qwen with self-test: **6/6** in 19.2 min (one run). It got the
  address from `find`. With the address in the note it took 8 to 12 min, so the note still saves time.

## Scaffold-ETH 2 on the multi-step apps (12-09)

Same setup as the table below (`KIT=se2`), one run each.

| App | SE2, first | SE2, with a batch helper | Vite |
|---|---|---|---|
| swap-eth-usdc | 6/6 (9.9 min) | | 6/6 (4.8, 8.8) |
| aave-usdc | 4/9 | **9/9** (12.9 min) | 9/9 (5.0, 6.5) |
| stake-eth | 2/8 | **8/8** (6.1) | 8/8 (3.4, 3.3) |
| morpho-vaults | 6/7 | **7/7** (18.1) | 7/7 (7.8, 6.3) |
| earn-usdc | | **8/8** (15.6) | 8/8 (10.2, 10.4) |

1. **The first loss was our kit, not Scaffold-ETH.** The Vite kit has `send(calls)`: several calls, one signature.
   The SE2 guide only showed `useTransactor`, one call at a time. Added `~~/utils/safeBatch` (`sendBatch`) and a
   section in `KIT-SE2.md`. All four then pass.
2. **It is about twice as slow.** A build is a minute, and Scaffold-ETH reads things of its own in the background
   (the ETH price pair, an ENS resolver). On the test chain those fail, and the trial run reported them to Qwen
   as the app's problems: two wasted rounds in every run. The trial run now skips failed reads of addresses the
   app's file never names. Not rerun yet with that fix.
3. Decision (Austin, 12-09): a tie goes to Scaffold-ETH, for what it brings. It ties on score. Next: all nine on it.

## Railgun, cold (12-09)

"Shield ETH into Railgun, show the 0zk address and the private balance." Nothing prepared: no note, no helper.
Qwen: **1/6** in 16.5 min. Ours (`gold/railgun-shield.tsx`): 6/6.

What Qwen did:
- **Could not find the contract.** It tried five addresses from memory, none exist, and concluded the chain was a
  mock without Railgun. The `abi` tool needs an address; nothing we give it turns a name into one.
- **Made up the call**: `shieldNative(recipientPublicKey, salt, nonce)`. The real one is
  `shield((preimage, ciphertext)[])` with an encrypted note.
- **Faked the 0zk address** as `0zk1` + 40 hex characters.

What a Railgun app needs (now in the repo):
1. The address (`library/railgun.md`).
2. `kit/src/railgun.ts`, 90 lines: seed → keys → 0zk address, the shield request, and "is this Shield event
   mine". BabyJubJub, Poseidon, ed25519, AES. It matches `@railgun-community/engine` on five random wallets, both
   ways. A model cannot write this from memory, and the official SDK does not bundle for a browser without work.
3. The note: the batch (wrap, approve, shield), and that the private balance is a scan of `Shield` events.

With the note and the helper, Qwen: **6/6 twice**, in 5.7 and 4.7 min.

Not covered: private send and unshield (they need a proof), and where the seed should live (now `localStorage`).

General gap this showed: **name → address**. Searching the local ABI copy by contract name finds
`RailgunSmartWallet` implementations, but the address people use is a proxy named `PausableUpgradableProxy`.

## Pass rates, and four fixes for time (12-09)

Qwen4-35B, local, no cheat sheet in the prompt, test failures never shown to it, 20-minute cap.
Full passes out of runs:

| App | before (3 runs) | after (2 runs) | time after |
|---|---|---|---|
| send-eth | 3/3 | 2/2 | 2.5, 6.0 min |
| wrap-eth | 3/3 | 2/2 | 3.0, 3.9 |
| stake-eth | 3/3 | 2/2 | 3.4, 3.3 |
| aave-usdc | 3/3 | 2/2 | 5.0, 6.5 |
| morpho-vaults | 2/3 | 2/2 | 7.8, 6.3 |
| borrow-usdc | 2/3 | 2/2 | 14.2, 16.1 |
| swap-eth-usdc | 1/3 | 2/2 | 4.8, 8.8 |
| earn-usdc | 0/3 (timed out) | 2/2 | 10.2, 10.4 |
| ens-register | 0/3 | 0/2, then 1/2 after a note fix (6/7 and 7/7) | 12.4, 16.9 |

"After" is `--with kit,skills,tools,abis,sim,library,split,edits --think 4000 --types 2 --repair 0`.
One borrow run was regraded by hand: grading still ran the type check that `--types` had switched off (fixed).

Most failures before were the clock, not ability. What ate the time, and the fix:

1. **Thinking with no end.** One reply thought for 14 minutes (142,000 characters) and then answered nothing.
   llama-server takes `thinking_budget_tokens` per request; `--think 4000` sends it. First write: 17 min → 4 min.
   (`reasoning_budget` in the request does nothing. `reasoning_effort: "low"` also works but is coarser.)
2. **Every fix rewrote the whole file.** A 16 KB app takes 2–4 minutes to write out again, for a three-line fix.
   `--with edits`: a fix can be `<<<<<<< SEARCH / ======= / >>>>>>> REPLACE` blocks. The runner applies them and
   puts the whole new file back in the chat. A fix round: 2–4 min → under 1 min. Qwen's blocks matched every time.
3. **Type errors that do not matter.** `string is not assignable to Kind` cost round after round. `--types 2`:
   after two type-error rounds the app is built without the type check. The trial run and the test still judge it.
4. **A broken tool call stayed in the chat.** Qwen wrote an amount as 30,000 digits. We answered "bad arguments"
   but kept its message, and llama-server then refused every later request (500). The arguments are now
   replaced with `{}`.

Two things that were ability, both ENS:

5. **Its own notes replaced ours.** In split mode the writer saw only Qwen's research notes. Those dropped steps
   from the library note (the `setName` call). The writer now also gets every library note the research step
   read, whole, marked as the one to trust.
6. **It "simplifies" a constant.** The note said `BigInt("0x" + "1".repeat(64))`. Qwen's notes turned that into
   `2n ** 64n - 1n` both times, which reverts. The note now names the constant, says what it is, and says what it
   is not. A note must not leave a value to be worked out.

Also new: `simulate` takes `"wait": "65"` on a call and moves the clock, so commit → wait → register can be
tried. Qwen used it in research on its own ("fails at 55 s, works at 65 s").

Still open: ENS is the slowest and least sure (12–17 min). Borrow is slow (14–16 min).

## All ten on Scaffold-ETH (12-09)

Qwen, same flags (`edits`, `--think 4000`, `--types 2`, `--repair 0`), `KIT=se2`. First pass, then a rerun of what failed.

| App | First pass | After the fix | Minutes |
|---|---|---|---|
| send | 7/7 | | 4.3 |
| wrap | 6/6 | | 4.4 |
| stake | 8/8 | | 4.0 |
| swap | 6/6 | | 10.6 |
| borrow | 7/7 | | 14.1 |
| morpho | 1/7 | 7/7 | 11.0 |
| earn | 7/8 | 8/8 | 10.7 |
| aave | 6/9 | 5/9, then 9/9 | 7.2 |
| railgun | | 6/6, 6/6 | 8.8, 8.4 |
| ENS | did not build | 4/7 | 18.8 |

What failed, and the fix:

- **Morpho:** read `.data` from `useReadContracts` (it is `.result`), so no vault passed its own check. Both guides now say it.
- **Earn:** showed a rate as 0.03 for 3.19%. The three rate notes now say "times 100 to show a percent".
- **Aave, run 1:** its own trailing-zero trim turned 1000 into 1. Guides: `formatUnits` already trims; do not.
- **Aave, run 2:** the ABI was a list of plain strings, never through `parseAbi`. Every button threw. The
  open-and-look step now names any such list and Qwen fixes it.
- **ENS, run 1:** bench bug. `--types` did not turn off Next's own type check. Fixed (`NEXT_PUBLIC_IGNORE_BUILD_ERROR`).
- **ENS, run 2:** Finish is on but pressing it does nothing (the handler returns early on a guard the button does not
  share). Not fixed. ENS is the one app Qwen does not reliably get on Scaffold-ETH.
- **Railgun:** the helper is now `utils/railgun.ts` in the Scaffold-ETH kit. Passed twice.

A bench gap this showed: on Scaffold-ETH, a failed read of an address that came from an API is hidden by the
background-read filter. Not fixed.

## One command, one-line requests, your own node (12-10)

- `node make.mjs "what you want"` builds the app and opens it in a test wallet (`--open <name>` again, `--check` says
  what is missing). Proven end to end with Qwen (12-10): "I want to wrap ETH into WETH and unwrap it" built in 14 min and
  opened. In its own test it wrapped 0.25 ETH and unwrapped it, one signature each. One run, on Alchemy.
- **`find` hung a reth node (fixed 12-10; a second node showed the same and was not checked).** A common name (`WETH`: 150 matches) sent 600 requests at once: 150
  balances and 450 log scans over 5000 blocks. On reth v2.5.0 that took all 512 read slots and they never came back:
  the node kept syncing but answered no balance, code or call until restarted. Seen on the node: 492 stuck threads made
  in the minute the run started. `find` now sends at most 6 at a time (WETH: 10 s through Alchemy). It also used to call
  a contract with too many events to return "quiet"; it now says "more than 10000", so WETH9 comes out on top.
- The chain is read from your own node (`RPC_URL_1` in `.env`), else Alchemy. Fork, `find`, `simulate` all checked on it.
- `kit-se2/setup.sh` makes the Scaffold-ETH project in one step. Tested in a clean folder: builds a Qwen page.
- `--with ask`: the request is one line (`tasks/<name>/ask.md`), no parts listed, no test names. Qwen names its own
  elements; a second small call maps them to the check's names so the same check can grade. One run each, self-test on:

| App | Score | Minutes |
|---|---|---|
| Rocket Pool | 8/8 | 14.3 |
| wrap | 6/6 | 9.2 |
| Sky savings | 7/10 | 14.0 |
| Aave USDC | 6/9 | 12.9 |

  Savings and Aave lost steps mostly to the check, not the app: Qwen gave deposit and withdraw a box each
  (`amount`, `amount-withdraw`) and the check types into one shared box. The check needs to follow the app's layout
  before these numbers mean much. Savings also left dust on Max (a real miss).
- New app cold, with names (`split-send`: USDC to several addresses, one signature): 7/7, 13.5 min.
- ENS with self-test: 4/7 and 3/7. First the tool's `wait` moved only the chain's clock (fixed: up to 120 s is a real
  wait). Then Qwen's app showed "Start failed" and hid the reason (fixed in the guide's example: show the real
  message). Rerun after both: **7/7**, 21 min (one run).
- `find` now counts events that name the contract too (a gateway or router writes none itself) and ranks all matches:
  it picks Aave's live `WrappedTokenGatewayV3` out of 40+.

## Qwen tests its own app: `use_app` and `--with selftest` (12-09)

All twelve apps again on Scaffold-ETH after the day's fixes, one run each, no self-test: **9 of 12**. ENS passed for the
first time (7/7). Morpho (3/7), borrow (1/7) and savings (5/10) failed, all with buttons that stayed off, and all three
had passed hours before. So a pass was worth about 3 in 4, and fixing one bug per app by hand was not closing that.

What closes it: after the app builds and opens, Qwen gets a `use_app` tool and is told to use its app as the user would.
It gives the test wallet tokens, types, presses, and reads back what every named element shows after each step and
whether the wallet signed. No test from us: it writes its own from the request.

| | No self-test | Self-test |
|---|---|---|
| send | 7/7 | 7/7 |
| wrap | 6/6 | 6/6 |
| stake | 8/8 | 8/8 |
| aave | 9/9 | 9/9 |
| swap | 6/6 | ran out of 25 min, then 6/6 |
| morpho | 3/7 | 7/7 |
| earn | 8/8 | 8/8 |
| borrow | 1/7 | 7/7 |
| railgun | 6/6 | 6/6 |
| savings | 5/10 | 10/10, 10/10 |
| rocket pool | 8/8 | 8/8 |
| ENS | 7/7 | ran out of 25 min, 4/7, 3/7, then 7/7 after two fixes (12-10) |
| **passed** | **9 of 12** | **12 of 12** (swap and ENS on a later run) |

- First pass: 10 of 12, none wrong; swap and ENS ran out of time in the self-test round. Swap passed on its second run.
  ENS then failed twice (4/7, 3/7), and passed 7/7 in 21 min once the tool's `wait` was a real wait and the guide's
  example showed the real error (one run).
- It costs time: 8 to 19 minutes an app, where it was 4 to 14.
- Qwen's first calls to the tool had the arguments wrong three times. The tool now answers a bad step with the input
  names on the page and an example.

## A new app, cold: Rocket Pool, and the `find` tool (12-09)

One line: "I want to stake ETH with Rocket Pool and get rETH, on Ethereum." No note, then or now. Scaffold-ETH.

| Run | Score | Minutes |
|---|---|---|
| Qwen cold | 5/8 | 10.1 |
| Fable (`gold/rocketpool-stake.tsx`) | 8/8 | |
| Qwen with `find` | 8/8, 2/8 | 7.3, 10.9 |
| Qwen with `find` that says which is in use | 8/8, 8/8 | 9.2, 6.0 |

- Cold, Qwen knew rETH but not the deposit contract. It typed RocketStorage's address from memory twice, right in the
  first nine characters and wrong after. Then it invented a route through Lido and decided "no rETH can be minted".
- This is the name-to-address gap, and a note per protocol does not close it. The fix is a tool: `find` (part of
  `--with abis`) searches the local Sourcify copy by contract name and gives addresses on this network.
- First version listed four `RocketDepositPool`s. One run tried one old one and gave up. Now each line says how many
  events the contract wrote in the last 5000 blocks, most first: "IN USE: 4 events in the last day" or "quiet".
- What `find` did not solve then: a proxy. Search "RailgunSmartWallet" and you got five quiet implementations; the
  proxy people call has another name. Fixed 12-10, see the top.

## A new app, cold: Sky savings (12-09)

The loop on an app with no note. The request was one line ("I want to earn the Sky savings rate on my USDS, on
Ethereum. Put USDS in, take it out, see the rate.") plus the test names. Scaffold-ETH.

| Run | Score | Minutes |
|---|---|---|
| Qwen cold | 8/10, really 9/10 | 10.7 |
| Fable (`gold/susds-save.tsx`) | 10/10 | |
| Qwen with the note | 9/10, 10/10 | 5.0, 6.3 |
| Qwen, Max spelled out in the note | 10/10, 10/10 | 6.2, 6.4 |

- Cold, Qwen knew both addresses and checked them on chain. It got deposit, withdraw and Max right.
- Its one real miss: the rate. It summed a per-second rate over a year (3.73%) where it compounds (3.80%).
- One failed step was the bench: the test wallet gave 1.3x the gas estimate and this vault needed more. Now 2x.
- **The simulate tool had the same bug, and worse.** It sent with anvil's own estimate, so a right deposit came back
  "FAILS when sent". Qwen spent its research on it and wrote "I never saw a deposit complete". Older logs show the same
  line for a plain ETH send and for swaps. Now it sends with 2x the estimate.
- With the note (`library/sky-susds.md`): half the time. One run still withdrew Max with `withdraw` and left dust; the
  note now spells Max out instead of pointing at the ERC-4626 note.

ENS on Scaffold-ETH, run again after the gas fix: ran out its 20 minutes. Still the one app that does not pass there.

What a savings or vault app needs, then: the two addresses, how to turn the rate into a yearly percent, and Max.

## Qwen with tools instead of a cheat sheet (12-08)

Qwen4-35B, local. One run per cell, test failures never shown to it (`--repair 0`), 20-minute cap.

| App | facts in the prompt | tools only (read, abi) | + simulate + lookup |
|---|---|---|---|
| send-eth | 7/7 | 7/7 | |
| wrap-eth | 6/6 | 6/6 | |
| stake-eth | 8/8 | 6/8 | **8/8** (2.4 min) |
| aave-usdc | 9/9 | 7/9 | **9/9** (14.8 min) |
| morpho-vaults | 7/7 | 1/7 | **7/7** (5.4 min) |
| earn-usdc | 8/8 | did not compile | **8/8** (10.9 min) |
| borrow-usdc | 7/7 | 1/7 | 5/7, then ran out of time on a rerun |
| ens-register | 7/7 | 3/7 | 4/7 |

What this says:

1. **Qwen can write the app. It lacks facts.** With the facts in the prompt it passes all eight.
2. **A notes library it can search works almost as well as facts in the prompt** and does not need us to know the
   app ahead of time. `lookup` is that search; `library/` is the notes.
3. **It must be able to try a transaction.** On Stake it called Lido and got stETH when the task wanted wstETH.
   One `simulate` call shows what the wallet ends up with.
4. **It overuses tools.** Given 40 calls it used 40 (half of them simulate), then wrote a tool call as text instead
   of code: a wasted 10 minutes. Now: 30 calls before the first answer, 10 after each report, a warning at 5 left,
   and a plain "write the app now" when they run out. (Before this fix later rounds had no tool calls at all.)
5. **It mangles addresses.** It typed 43-digit addresses and tried them 20 times. The tools now say "not an
   address, N characters, do not retype" and refuse the same call a third time.
6. **Small things it gets wrong again and again:** `useQuery` from wagmi (it is in react-query), `bigint` where a hex
   string goes, named fields on a tuple that has none. These cost a round each. The kit guide now names the first.
7. **Borrow and ENS are the limit today.** Many steps, long thinking (13 minutes before the first answer). These are
   the apps to split into pieces.

## All nine apps, one run each, final setup (12-08)

`--with kit,skills,tools,abis,sim,library,split --repair 0`, 20-minute cap. No facts in the prompt.

| App | Score | Time |
|---|---|---|
| send-eth | 7/7 | 6.6 min |
| wrap-eth | 6/6 | 5.2 min |
| stake-eth | 8/8 | 3.9 min |
| aave-usdc | 9/9 | 3.8 min |
| morpho-vaults | 7/7 | 6.4 min |
| borrow-usdc | 7/7 | 11.5 min |
| swap-eth-usdc | 4/6 | 8.4 min (passed 6/6 the run before) |
| ens-register | 5/7 | 15.2 min (passed 7/7 the run before) |
| earn-usdc | ran out of time | 20 min (passed 8/8 without split) |

Six of nine pass. The other three each passed in an earlier run: what is left is luck from run to run, not something
Qwen cannot do. Split costs the two easy apps time (send 2.7 → 6.6 min) and buys the hard ones.

Next:
- Run each app 3 times to get real pass rates. One run per cell says little.
- A failed build could be thrown away and started fresh (5 minutes) instead of repaired.
- `simulate` sometimes says "FAILS when sent" for calls that worked a moment before. Qwen noticed. Find out why.
- Custom errors come back as bare selectors (`0x47bc4b2c`). Decode them from the local ABIs.

## A new app, and splitting the job (12-08)

**Swap ETH for USDC on Uniswap** (`swap-eth-usdc`): no library note, nobody had built it here.

| Run | Score | What went wrong |
|---|---|---|
| tools, one chat | 3/6 (5.8 min) | swap worked; 5 ETH shown as 500000000000000 (`formatUnits(v, 4)`) |
| + look step | 4/6 (10.4 min) | numbers right; the swap reverted: `simulate` could not take a struct, so it never tried it |
| + struct fix + split | **6/6 (4.9 min)** | |

**Borrow** (`borrow-usdc`), the hardest that passes: one chat gave 5/7, a timeout, 1/7. Split gave **7/7** (17.9 min).

What was added, each for a failure seen above:

- **Look.** After the app opens, the model gets the page's text beside what the test wallet holds (1 ETH, no
  tokens) and fixes what is wrong, or says OK. Catches wrong decimals. Needs no knowledge of the app.
- **Split** (`--with split`). Step 1: tools only, answer with notes (addresses, signatures, the order of calls seen
  to work). Step 2: a new chat with the kit, the task and the notes; no tool chatter. In one chat the model writes
  the app with 40–50k tokens of tool output above it, and the code gets worse.
- **Test names.** A name from the task that is on no element is reported before the test.
- **simulate** takes structs (JSON object when the signature names the fields), `WALLET` for the wallet's address,
  and `reads` to see state after the calls.
- **Our own false alarms cost the most time.** The trial run called the zero address "no contract here"; ENS uses it
  on purpose, and Qwen spent two 20-minute runs chasing it. A wrong hint is worse than none.
- **Endless hex.** Asked to simulate a call with long calldata, Qwen writes zeros until the token limit; the server
  then rejects the tool call (HTTP 500). Twice in a turn now takes the tools away for that turn.

## Scaffold-ETH 2 or the small Vite kit? (12-08)

Same apps, same facts in the prompt, same checks. Scaffold-ETH is stock (`KIT=se2`, see `kit-se2/`), with a guide of
the same length as the Vite kit's. One run each: a first look, not a verdict.

| App | Vite kit | Scaffold-ETH 2 |
|---|---|---|
| send-eth | 7/7 | 7/7 (2.0 min) |
| wrap-eth | 6/6 | 6/6, after one type error (3.8 min) |
| stake-eth | 4/8 first try (8/8 once shown the test report) | 5/8 first try: the Stake button never reached the wallet |

- About even. Scaffold-ETH does not confuse it on simple apps. It used `useTransactor`, daisyUI and wagmi correctly.
- On Stake it invented a hook (`useTransactorSafe`) and called it inside a click handler. More parts = more to
  misuse.
- A Scaffold-ETH build takes about a minute; Vite takes seconds. In a fix loop that adds up.
- Scaffold-ETH sends one call per signature (wagmi's senders). The Vite kit batches approve + deposit into one. Apps
  that need a batch were not compared.
- The test wallet now takes hex `value`, which wagmi's own senders give.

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
