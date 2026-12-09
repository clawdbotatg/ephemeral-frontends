import { useState } from "react";
import { encodeFunctionData, erc20Abi, formatUnits, parseUnits, type Address } from "viem";
import { useBalance, useReadContract } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import { Box, Gate, Go, KV, Only, Result, Row, Rows, White } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

const ERC4626 = [
  { type: "function", name: "asset", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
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

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base, 6 decimals

type Vault = { address: Address; name: string; apy: number | null; tvl: number | null };

const usd = (v: bigint) => `${Number(formatUnits(v, 6)).toFixed(2)} USDC`;
const rate = (apy: number | null) => (apy == null || !isFinite(apy) ? "—" : `${(apy * 100).toFixed(2)}%`);
const money = (n: number | null) =>
  n == null ? "" : n >= 1_000_000 ? `$${(n / 1_000_000).toFixed(1)}M` : `$${Math.round(n).toLocaleString("en-US")}`;

export default function App() {
  return (
    <Gate title="Earn USDC">
      {({ address, chainId }) =>
        chainId === 8453 ? (
          <Earn safe={address} chainId={chainId} />
        ) : (
          <Only app="Earn USDC" nets={[8453]} />
        )
      }
    </Gate>
  );
}

function Earn({ safe, chainId }: { safe: Address; chainId: number }) {
  const usdc = USDC;
  const client = useClient();

  const bal = useReadContract({ address: usdc, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const have = bal.data ?? 0n;
  const eth = useBalance({ address: safe });
  const ethValue = eth.data?.value ?? 0n;
  const ethText = `${Number(formatUnits(ethValue, 18)).toFixed(4)} ETH`;

  const [picked, setPicked] = useState<string | undefined>(undefined);
  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  // The list of USDC vaults comes from Morpho's API; each one is then checked on chain.
  const vaults = useQuery<Vault[]>({
    queryKey: ["usdc-vaults", chainId, usdc],
    queryFn: async () => {
      const query = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}`;
      const res = await fetch("https://api.morpho.org/graphql", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query, variables: { c: [chainId], a: [usdc], n: 6 } }),
      });
      if (!res.ok) throw new Error("Morpho API unreachable");
      const items: Array<any> = (await res.json())?.data?.vaults?.items ?? [];
      const kept: Vault[] = [];
      for (const it of items) {
        const asset = await client.readContract({
          address: it.address as Address,
          abi: ERC4626,
          functionName: "asset",
        });
        if (asset.toLowerCase() !== usdc.toLowerCase()) continue;
        kept.push({
          address: it.address as Address,
          name: String(it.name ?? "Vault"),
          apy: typeof it.state?.netApy === "number" ? it.state.netApy : null,
          tvl: typeof it.state?.totalAssetsUsd === "number" ? it.state.totalAssetsUsd : null,
        });
      }
      return kept;
    },
  });

  const vault = vaults.data?.find((v) => v.address === picked);

  // shares -> assets, two reads in a row
  const pos = useQuery({
    queryKey: ["position", vault?.address, safe],
    enabled: !!vault,
    queryFn: async () => {
      const shares = await client.readContract({
        address: vault!.address,
        abi: ERC4626,
        functionName: "balanceOf",
        args: [safe],
      });
      const assets = await client.readContract({
        address: vault!.address,
        abi: ERC4626,
        functionName: "convertToAssets",
        args: [shares],
      });
      return { shares, assets };
    },
  });

  const inVault = pos.data?.assets ?? 0n;
  const hasPos = inVault > 0n;

  let amount = 0n;
  let parseProblem: string | null = null;
  const typed = amt.trim();
  if (typed) {
    try {
      amount = parseUnits(typed, 6);
    } catch {
      parseProblem = "Use a number with at most 6 decimals.";
    }
  }

  const depositProblem =
    !vault
      ? "Pick a vault."
      : parseProblem
        ? parseProblem
        : !typed
          ? "Enter an amount."
          : amount <= 0n
            ? "Enter an amount above zero."
            : amount > have
              ? "Not enough USDC in the wallet."
              : null;

  const withdrawProblem =
    !vault
      ? "Pick a vault."
      : parseProblem
        ? parseProblem
        : !typed && !all
          ? "Enter an amount."
          : !hasPos
            ? "Nothing deposited in this vault."
            : !all && amount > inVault
              ? "More than you have in this vault."
              : null;

  const refresh = async () => {
    await Promise.all([bal.refetch(), eth.refetch(), pos.refetch()]);
  };

  async function act(kind: "deposit" | "withdraw") {
    if (!vault) return;
    const problem = kind === "deposit" ? depositProblem : withdrawProblem;
    if (problem) {
      setMsg({ ok: false, text: problem });
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      let calls: Call[] = [];
      if (kind === "deposit") {
        calls = [
          { to: usdc, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [vault.address, amount] }) },
          { to: vault.address, data: encodeFunctionData({ abi: ERC4626, functionName: "deposit", args: [amount, safe] }) },
        ];
      } else if (all || amount >= inVault) {
        // read the share balance just before sending, then redeem all of it
        const shares = await client.readContract({
          address: vault.address,
          abi: ERC4626,
          functionName: "balanceOf",
          args: [safe],
        });
        calls = [{ to: vault.address, data: encodeFunctionData({ abi: ERC4626, functionName: "redeem", args: [shares, safe, safe] }) }];
      } else {
        calls = [{ to: vault.address, data: encodeFunctionData({ abi: ERC4626, functionName: "withdraw", args: [amount, safe, safe] }) }];
      }
      await send(calls);
      const shown = all && kind === "withdraw" ? usd(inVault) : usd(amount);
      setMsg({ ok: true, text: `${kind === "deposit" ? "Deposited" : "Withdrew"} ${shown}.` });
      setAmt("");
      setAll(false);
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <p className="fine">
        In your wallet <b data-test="wallet-balance">{usd(have)}</b> · <b data-test="eth-balance">{ethText}</b>
      </p>

      <h2>Vaults</h2>
      {vaults.isLoading && <p className="fine">Loading vaults…</p>}
      {vaults.isError && <p className="err">Could not load the vault list.</p>}
      {vaults.data && vaults.data.length === 0 && <p className="fine">No USDC vaults found.</p>}
      <Rows>
        {(vaults.data ?? []).map((v) => (
          <Row
            key={v.address}
            title={v.name}
            sub={v.tvl != null ? `size ${money(v.tvl)}` : undefined}
            right={rate(v.apy)}
            rightSub="yearly"
            on={picked === v.address}
            onClick={() => {
              setPicked(v.address);
              setAmt("");
              setAll(false);
              setMsg(null);
            }}
            data-test="vault"
            data-address={v.address}
          />
        ))}
      </Rows>

      {vault && (
        <>
          <h2>{vault.name}</h2>
          <KV
            rows={[
              ["Yearly rate", rate(vault.apy)],
              [
                "You have",
                <b data-test="position" key="p">
                  {usd(inVault)}
                </b>,
              ],
            ]}
          />
          <Box
            placeholder="0.00"
            inputMode="decimal"
            unit="USDC"
            value={amt}
            onChange={(e) => {
              setAmt(e.target.value);
              setAll(false);
            }}
            pill="Max"
            pillOff={!hasPos || busy}
            onPill={() => {
              setAmt(formatUnits(inVault, 6));
              setAll(true);
            }}
            data-test="amount"
          />
          {all && <p className="fine">Max: your whole position. Withdrawing leaves nothing behind.</p>}
          {(typed || withdrawProblem) && withdrawProblem && <p className="fine">{withdrawProblem}</p>}
          {depositProblem && <p className="fine">{depositProblem}</p>}
          <div className="row2">
            <Go onClick={() => act("deposit")} busy={busy} disabled={!!depositProblem || busy} data-test="deposit">
              Deposit
            </Go>
            <White onClick={() => act("withdraw")} data-test="withdraw">
              Withdraw
            </White>
          </div>
        </>
      )}
      {!vault && !vaults.isLoading && <p className="fine">Tap a vault to deposit or withdraw.</p>}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}
