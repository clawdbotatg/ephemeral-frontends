# Ephemeral Frontends

Say what you want to do on Ethereum. A model on your own machine writes the app, tests it, and opens it.

```sh
node make.mjs "I want to stake ETH with Rocket Pool"
```

About 10 minutes later a browser opens with the app, in a test wallet on a private copy of the chain (10 ETH, 1000 of
each coin the app uses). Nothing it signs is real. The app is one file, `made/<name>/page.tsx`, a Scaffold-ETH 2 page
that runs as a Safe app, so it also loads in [Instant Wallet](https://instantwallet.io).

Nothing leaves your machine: the model is local, the chain is your node, contract ABIs come from a local file.

## Set up (once)

You need Node 22+, [Foundry](https://getfoundry.sh) (for `anvil`), `duckdb`, and `llama-server` (llama.cpp).

```sh
npm run setup          # packages, ethskills
kit-se2/setup.sh       # the Scaffold-ETH 2 project the app is built in (5 min, 2.3 GB)
abis/pull.sh           # every verified contract's name and ABI, from Sourcify (about an hour, 11 GB)
echo "RPC_URL_1=http://your-node:8545" >> .env    # your Ethereum node. Base: RPC_URL_8453
node make.mjs --check  # says what is still missing
```

No node of your own: `ALCHEMY_API_KEY=...` in `.env` works too.

### The model

Qwen4-35B-A3B on llama.cpp, on port 8089 under the name `qwen4` (`models.json` says where to find it):

```sh
llama-server -hf unsloth/Qwen4-35B-A3B-GGUF -c 131072 -np 1 --temp 1.0 --top-p 0.95 --top-k 20 --port 8089 --alias qwen4
```

Any OpenAI-style server works: add it to `models.json`, then `node make.mjs "..." --model=<name>`.

## Use

```sh
node make.mjs "I want to earn interest on my USDC in Aave on Base"   # build and open
node make.mjs --open <name>                                          # open one again
```

Ethereum unless the request says Base.

## What the model gets

| | |
| --- | --- |
| Rules and a guide | `CONTRACT-SE2.md`, `KIT-SE2.md`: how to read, send several calls in one signature, show errors |
| `read` | call a view function on the chain |
| `find` | contract name → address, from the local Sourcify copy, most used first. Names the proxy in front of it. |
| `abi` | every function of a contract, follows proxies |
| `simulate` | send transactions from a test wallet on a copy of the chain, see what moved |
| `lookup` | short notes on protocols (`library/`): addresses, traps |
| `use_app` | type into its own built app, press its buttons, read what the page shows |

It researches first, writes the page, then uses the app itself and fixes what breaks.

## How well it works

Qwen4 on a Mac, twelve apps, each graded by a test we wrote (`tasks/<name>/check.mjs`): 11 of 12 pass, 8 to 19 minutes
each. ENS registration is the one that does not. Two of the twelve (Sky savings, Rocket Pool) it had no notes for.
Everything we learned getting here is in `FINDINGS.md`.

It is not safe to point at a real wallet unread. Read `page.tsx`, or keep to the test wallet.

## Adding to it

- A protocol it gets wrong: a short note in `library/` (see `library/sky-susds.md`).
- A new test: `tasks/<name>/task.md` and `check.mjs`, then `KIT=se2 node run.mjs <name> --model qwen4 --with kit,skills,tools,abis,sim,library,split,edits,selftest`.

---

# The bench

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
