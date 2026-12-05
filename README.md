# Ephemeral Frontends

Describe an app or an onchain action. A local model writes it. It runs inside [Instant Wallet](https://instantwallet.io).

This repo is the bench that gets us there: the same apps we built by hand
([instant-wallet-apps](https://github.com/clawdbotatg/instant-wallet-apps)), written again by Qwen 4 on this Mac and
by Fable, graded by a test wallet on a fork. Where Qwen fails tells us what to add: a better kit, facts, skills, a
tool, or training.

## How it works

1. The model gets `CONTRACT.md` (the rules), a task (`tasks/<name>/task.md`), and whatever `--with` adds.
2. It answers with ONE file, `src/App.tsx`. Everything else is the kit (`kit/`): the wallet connection, sending,
   the wallet's look. The kit is instant-wallet-apps' own `safe.ts`, `wagmi.ts`, `tx.ts`, `ui.tsx`, `style.css`.
3. `host/lib.mjs` type-checks and builds it, frames it the way the wallet does (the Safe Apps protocol), and runs
   what it signs on an anvil fork. `tasks/<name>/check.mjs` uses the app like a person: types, taps, then reads the
   chain.
4. Type errors go back to the model (`--fix`, 4 rounds). Failed steps go back in plain words (`--repair`, 2 rounds).
5. Everything is kept in `runs/<who>/<with>/<task>/<time>/`: the prompt, every answer, every result.

## What `--with` adds

| | The model also gets |
| --- | --- |
| (nothing) | only the rules and the task. It must know the Safe Apps SDK, the addresses and the ABIs itself. |
| `kit` | `KIT.md`: how to use the kit, with one whole example app |
| `facts` | `tasks/<name>/facts.md`: this app's addresses, functions and traps, checked on chain |
| `skills` | [ethskills](https://ethskills.com): frontend-ux, frontend-playbook, building-blocks, addresses, wallets. A fresh copy in `.ethskills` (`npm run skills`). |

`./all.sh` runs six levels: `kit,facts,skills`, `kit,facts`, `kit,skills`, `kit`, `skills`, nothing. With and without
ethskills side by side shows what it adds, and whether it can stand in for our hand-written facts.

## Tasks

| Task | What | Network |
| --- | --- | --- |
| `send-eth` | send ETH | Base |
| `wrap-eth` | wrap and unwrap WETH | Base |
| `aave-usdc` | deposit and withdraw USDC in Aave | Base |
| `morpho-vaults` | list Morpho vaults, deposit, withdraw (our `/morpho`) | Base |
| `earn-usdc` | best USDC rate across Aave, Compound, Morpho (our `/earn`) | Base |
| `stake-eth` | stake ETH with Lido (our `/stake`, Lido only) | Ethereum |
| `borrow-usdc` | borrow USDC against ETH on Aave (our `/borrow`, one pair) | Base |
| `ens-register` | register a .eth name, ENS v2 (our `/ens`) | Ethereum |

`gold/<task>.tsx` is a reference answer that passes every step. It proves the check is fair.

## Run

```sh
npm run setup                     # once. Needs anvil (foundry) and ALCHEMY_API_KEY in .env
node run.mjs                      # lists the tasks

node run.mjs aave-usdc --model qwen4 --with kit,facts
node run.mjs aave-usdc --app gold/aave-usdc.tsx --as gold --with kit,facts   # grade a file
node run.mjs aave-usdc --prompt --with kit                                   # print what the model is told
node report.mjs                   # the newest run of everything, one table
./all.sh qwen4                    # every task at every level (hours on a local model)
```

Models are in `models.json` (any OpenAI-style endpoint). Qwen 4: `http://127.0.0.1:8089/v1`, started by
`qwen4/serve.sh` in clawd-research.

## Add a task

`tasks/<name>/task.md` (what a person would ask for, then the test names), `facts.md`, `check.mjs`
(`chain`, `setup`, `steps`), then write `gold/<name>.tsx` and make it pass. A check that no reference passes
is not a check.

## What we know so far

`FINDINGS.md`.
