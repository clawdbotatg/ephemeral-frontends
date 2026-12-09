# The same bench on Scaffold-ETH 2

`KIT=se2 node run.mjs <task> ...` asks for `app/page.tsx` in a stock Scaffold-ETH 2 app and grades it with the same
checks. Runs are filed under levels that start with `se2:`.

Make `.se2` once (2.3 GB, not in git):

```sh
npx create-eth@latest -s foundry se2-tmp          # then: cd se2-tmp && yarn install
cp -R se2-tmp/packages/nextjs .se2
rm -rf .se2/app/debug .se2/app/blockexplorer
cp -R kit-se2/services kit-se2/components kit-se2/utils kit-se2/scaffold.config.ts kit-se2/next.config.ts .se2/
(cd .se2 && npm install --no-save poseidon-lite)   # for utils/railgun.ts
```

What the files here change in the stock app:

- `services/web3/wagmiConfig.tsx`, `safe.ts`: the only wallet is the Safe that frames the app; reads go through it.
- `components/ScaffoldEthAppWithProviders.tsx`: connects to that wallet without asking.
- `utils/safeBatch.ts`: `sendBatch(calls)`, several calls in one signature.
- `utils/railgun.ts`: Railgun keys, 0zk address, shield request (same file as `kit/src/railgun.ts`).
- `scaffold.config.ts`: Ethereum and Base.
- `next.config.ts`: always builds a static site.

The model's guide is `KIT-SE2.md` and its rules are `CONTRACT-SE2.md`. A build takes about a minute (Vite: seconds).
Only one `se2` run at a time: they share `.se2`.
