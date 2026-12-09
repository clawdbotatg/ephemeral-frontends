import { useState } from "react";
import { encodeFunctionData, erc20Abi, formatUnits, type Address } from "viem";
import { useReadContract } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import { Box, Gate, Go, KV, Only, Result, Row, Rows, White, fmtUsd } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base native USDC, 6 decimals
const DEC = 6;
const ZERO: Address = "0x0000000000000000000000000000000000000000";
const GRAPHQL = "https://api.morpho.org/graphql";

const vaultAbi = [
  { type: "function", name: "asset", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "owner", type: "address" }],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "convertToAssets",
    stateMutability: "view",
    inputs: [{ name: "shares", type: "uint256" }],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "deposit",
    stateMutability: "nonpayable",
    inputs: [
      { name: "assets", type: "uint256" },
      { name: "receiver", type: "address" },
    ],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "withdraw",
    stateMutability: "nonpayable",
    inputs: [
      { name: "assets", type: "uint256" },
      { name: "receiver", type: "address" },
      { name: "owner", type: "address" },
    ],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "redeem",
    stateMutability: "nonpayable",
    inputs: [
      { name: "shares", type: "uint256" },
      { name: "receiver", type: "address" },
      { name: "owner", type: "address" },
    ],
    outputs: [{ type: "uint256" }],
  },
] as const;

type Vault = { address: Address; name: string; apy: number | null; tvl: number | null };

/** Whole coins ("1.5") -> base units. String math only; never a float, never parseUnits on guesses. */
function parseUsdc(input: string): bigint | null {
  const t = input.trim();
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  const [whole, frac = ""] = t.split(".");
  if (frac.length > DEC) return null;
  return BigInt(whole) * 10n ** BigInt(DEC) + BigInt(frac.padEnd(DEC, "0").slice(0, DEC));
}

function rateText(apy: number | null): string {
  return apy == null || !Number.isFinite(apy) ? "—" : `${(apy * 100).toFixed(2)}%`;
}

export default function App() {
  return (
    <Gate title="USDC Yield">
      {({ address, chainId }) =>
        chainId === 8453 ? <Yield safe={address} /> : <Only app="USDC Yield" nets={[8453]} />
      }
    </Gate>
  );
}

function Yield({ safe }: { safe: Address }) {
  const client = useClient();
  const bal = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });

  const [picked, setPicked] = useState<Address | null>(null);
  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<null | "deposit" | "withdraw">(null);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  // Vault list: one non-chain fetch (Morpho's own API), then every address is checked on chain
  // with asset() before it is shown, so nothing is taken from memory.
  const q = useQuery({
    queryKey: ["morpho-usdc-vaults"],
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const res = await fetch(GRAPHQL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          query: `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy apy}}}}`,
          variables: { c: [8453], a: [USDC], n: 6 },
        }),
      });
      if (!res.ok) throw new Error(`Morpho API ${res.status}`);
      const json: any = await res.json();
      const items: any[] = json?.data?.vaults?.items ?? [];
      const out: Vault[] = [];
      for (const it of items) {
        const address = String(it?.address ?? "") as Address;
        if (!address) continue;
        try {
          const asset = (await client.readContract({
            address,
            abi: vaultAbi,
            functionName: "asset",
          })) as Address;
          if (asset.toLowerCase() !== USDC.toLowerCase()) continue; // not a USDC vault
          const st = it?.state ?? {};
          const apy = typeof st.netApy === "number" ? st.netApy : typeof st.apy === "number" ? st.apy : null;
          out.push({
            address,
            name: String(it?.name ?? "Vault"),
            apy,
            tvl: typeof st.totalAssetsUsd === "number" ? st.totalAssetsUsd : null,
          });
        } catch {
          continue; // not a contract we can read
        }
      }
      return out;
    },
  });

  const list = q.data ?? [];
  const pickedVault: Vault | null =
    picked == null
      ? null
      : list.find((v) => v.address.toLowerCase() === picked.toLowerCase()) ?? {
          address: picked,
          name: "Selected vault",
          apy: null,
          tvl: null,
        };
  const vault = picked ?? ZERO;

  // Position: shares first, then USDC value of those shares, in one query so one refetch refreshes both.
  const pos = useQuery({
    queryKey: ["pos", vault, safe],
    enabled: picked != null,
    queryFn: async () => {
      const shares = (await client.readContract({
        address: vault,
        abi: vaultAbi,
        functionName: "balanceOf",
        args: [safe],
      })) as bigint;
      const [assets, shareDec] = (await Promise.all([
        client.readContract({
          address: vault,
          abi: vaultAbi,
          functionName: "convertToAssets",
          args: [shares],
        }) as Promise<bigint>,
        client.readContract({ address: vault, abi: vaultAbi, functionName: "decimals" }) as Promise<number>,
      ])) as [bigint, number];
      return { shares, assets, shareDec: Number.isFinite(shareDec) ? shareDec : DEC };
    },
  });

  const have = bal.data ?? 0n;
  const assets = pos.data?.assets ?? 0n;
  const shares = pos.data?.shares ?? 0n;
  const amount = parseUsdc(amt);

  const depProblem =
    picked == null
      ? "Pick a vault."
      : amount === null
        ? amt !== ""
          ? "Use up to 6 decimal places."
          : "Enter an amount."
        : amount <= 0n
          ? "Enter an amount."
          : amount > have
            ? "Not enough USDC."
            : null;

  const fullWithdraw = all || (amount !== null && amount >= assets && assets > 0n);
  const wdProblem =
    picked == null
      ? "Pick a vault."
      : fullWithdraw
        ? assets <= 0n
          ? "Nothing to withdraw."
          : null
        : amount === null
          ? amt !== ""
            ? "Use up to 6 decimal places."
            : "Enter an amount."
          : amount <= 0n
            ? "Enter an amount."
            : amount > assets
              ? "More than your position."
              : null;

  function choose(address: Address) {
    if (picked === address) return;
    setPicked(address);
    setAmt("");
    setAll(false);
    setMsg(null);
  }

  async function submit(kind: "deposit" | "withdraw") {
    if (picked == null || busy !== null) return;
    if (kind === "deposit" && depProblem) return;
    if (kind === "withdraw" && wdProblem) return;
    const v = picked;
    setBusy(kind);
    setMsg(null);
    try {
      if (kind === "deposit") {
        const value = amount as bigint;
        // Exact amount approval + deposit, in ONE request to the wallet.
        const calls: Call[] = [
          {
            to: USDC,
            data: encodeFunctionData({
              abi: erc20Abi,
              functionName: "approve",
              args: [v, value],
            }),
          },
          {
            to: v,
            data: encodeFunctionData({
              abi: vaultAbi,
              functionName: "deposit",
              args: [value, safe],
            }),
          },
        ];
        await send(calls);
        setMsg({ ok: true, text: `Deposited ${amt} USDC.` });
      } else if (fullWithdraw) {
        // Whole position: redeem every share read fresh, right before signing. No dust left.
        const live = (await client.readContract({
          address: v,
          abi: vaultAbi,
          functionName: "balanceOf",
          args: [safe],
        })) as bigint;
        if (live <= 0n) {
          setMsg({ ok: false, text: "No shares left to redeem." });
          return;
        }
        await send([
          {
            to: v,
            data: encodeFunctionData({
              abi: vaultAbi,
              functionName: "redeem",
              args: [live, safe, safe],
            }),
          },
        ]);
        setMsg({ ok: true, text: "Withdrew your whole position." });
      } else {
        const value = amount as bigint;
        await send([
          {
            to: v,
            data: encodeFunctionData({
              abi: vaultAbi,
              functionName: "withdraw",
              args: [value, safe, safe],
            }),
          },
        ]);
        setMsg({ ok: true, text: `Withdrew ${amt} USDC.` });
      }
      setAmt("");
      setAll(false);
      await bal.refetch();
      await pos.refetch();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  }

  const yearly =
    pickedVault?.apy != null && assets > 0n
      ? formatUnits((assets * BigInt(Math.round(pickedVault.apy * 10_000))) / 10_000n, DEC)
      : null;

  return (
    <div className="stack">
      <p className="fine">
        You have <b data-test="wallet-balance">{formatUnits(have, DEC)} USDC</b>
      </p>

      <h2>USDC vaults on Base</h2>
      {q.isPending && <p className="fine">Loading vaults…</p>}
      {q.isError && (
        <>
          <p className="err">Could not load the vault list.</p>
          <White onClick={() => q.refetch()} data-test="retry">
            Try again
          </White>
        </>
      )}
      {q.data && q.data.length === 0 && !q.isError && <p className="err">No listed USDC vaults found.</p>}

      <Rows>
        {list.map((v) => (
          <Row
            key={v.address}
            title={v.name}
            sub={v.tvl != null ? `${fmtUsd(v.tvl)} in vault` : undefined}
            right={rateText(v.apy)}
            rightSub="net APY"
            on={picked?.toLowerCase() === v.address.toLowerCase()}
            onClick={() => choose(v.address)}
            data-test="vault"
            data-address={v.address}
          />
        ))}
      </Rows>

      {pickedVault && (
        <>
          <h2>{pickedVault.name}</h2>
          <p className="fine">
            In this vault <b data-test="position">{formatUnits(assets, DEC)} USDC</b>
          </p>
          <KV
            rows={[
              ["Net APY", rateText(pickedVault.apy)],
              [
                "Shares",
                pos.isPending ? "…" : `${formatUnits(shares, pos.data?.shareDec ?? DEC)}`,
              ],
              ["Yearly", yearly == null ? "—" : `${yearly} USDC`],
              ["1 USDC ≈", "$1.00"],
            ]}
          />
          <Box
            placeholder="0.00"
            inputMode="decimal"
            unit="USDC"
            value={amt}
            onChange={(e) => {
              setAmt((e.target as HTMLInputElement).value);
              setAll(false);
            }}
            pill="Max"
            pillOff={assets <= 0n}
            onPill={() => {
              setAmt(formatUnits(assets, DEC));
              setAll(true);
            }}
            data-test="amount"
          />
          <p className="fine">
            Max fills your whole position ({formatUnits(assets, DEC)} USDC); withdrawing it redeems every share.
          </p>
          {(depProblem || wdProblem) && <p className="err">{depProblem ?? wdProblem}</p>}
          <Go onClick={() => submit("deposit")} busy={busy === "deposit"} disabled={!!depProblem || busy !== null} data-test="deposit">
            Deposit
          </Go>
          <Go onClick={() => submit("withdraw")} busy={busy === "withdraw"} disabled={!!wdProblem || busy !== null} data-test="withdraw">
            Withdraw
          </Go>
        </>
      )}
      {!pickedVault && q.data && q.data.length > 0 && <p className="fine">Pick a vault to deposit or withdraw.</p>}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}
