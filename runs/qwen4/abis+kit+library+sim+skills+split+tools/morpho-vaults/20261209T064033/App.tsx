import { useState } from "react";
import { encodeFunctionData, erc20Abi, formatUnits, isAddress, parseUnits, type Address, type Hex } from "viem";
import { useReadContract } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import { Box, Gate, Go, KV, Only, Result, Row, Rows, White } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base native USDC, 6 decimals
const DEC = 6;

// ERC-4626 vault (Morpho). Only what we read or call.
const vaultAbi = [
  { type: "function", name: "asset", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "owner", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "convertToAssets", stateMutability: "view", inputs: [{ name: "shares", type: "uint256" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "deposit", stateMutability: "nonpayable", inputs: [{ name: "assets", type: "uint256" }, { name: "receiver", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "withdraw", stateMutability: "nonpayable", inputs: [{ name: "assets", type: "uint256" }, { name: "receiver", type: "address" }, { name: "owner", type: "address" }], outputs: [] },
  { type: "function", name: "redeem", stateMutability: "nonpayable", inputs: [{ name: "shares", type: "uint256" }, { name: "receiver", type: "address" }, { name: "owner", type: "address" }], outputs: [{ type: "uint256" }] },
] as const;

type Vault = { address: Address; name: string; tvl: number | null; apy: number | null };

export default function App() {
  return (
    <Gate title="Morpho USDC vaults">
      {({ address, chainId }) =>
        chainId === 8453 ? <Main safe={address} /> : <Only app="Morpho USDC vaults" nets={[8453]} />
      }
    </Gate>
  );
}

/* ---------- vault list: Morpho API, then verified on chain through the wallet ---------- */

const GRAPHQL = `query($c:[Int!],$a:[String!],$n:Int){
  vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){
    items{ address name state{ totalAssetsUsd netApy } }
  }
}`;

async function fetchVaults(client: ReturnType<typeof useClient>): Promise<Vault[]> {
  let json: any;
  try {
    const res = await fetch("https://api.morpho.org/graphql", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: GRAPHQL, variables: { c: [8453], a: [USDC.toLowerCase()], n: 8 } }),
    });
    json = await res.json();
  } catch {
    return [];
  }
  const items: any[] = json?.data?.vaults?.items ?? [];
  const checked = await Promise.all(
    items.map(async (it): Promise<Vault | null> => {
      if (!it?.address || !isAddress(it.address)) return null;
      try {
        // The address is only real if the contract itself says its asset is USDC.
        const asset = (await client.readContract({
          address: it.address as Address,
          abi: vaultAbi,
          functionName: "asset",
        })) as Address;
        if (asset.toLowerCase() !== USDC.toLowerCase()) return null;
        return {
          address: it.address as Address,
          name: typeof it.name === "string" && it.name.length > 0 ? it.name : "USDC vault",
          tvl: typeof it?.state?.totalAssetsUsd === "number" ? it.state.totalAssetsUsd : null,
          apy: typeof it?.state?.netApy === "number" ? it.state.netApy : null,
        };
      } catch {
        return null; // not on this chain / not readable → drop silently
      }
    }),
  );
  return checked.filter((v): v is Vault => v !== null);
}

function apyText(apy: number | null) {
  return apy === null ? "—" : `${(apy * 100).toFixed(2)}%`;
}

function usdText(v: number | null) {
  return v === null ? "" : `TVL $${Math.round(v).toLocaleString("en-US")}`;
}

/* ---------- app ---------- */

function Main({ safe }: { safe: Address }) {
  const client = useClient();

  const bal = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });

  const q = useQuery({
    queryKey: ["morpho-vaults", safe],
    queryFn: () => fetchVaults(client),
    staleTime: 60_000,
  });

  const [picked, setPicked] = useState<Address | null>(null);
  const vaults = q.data ?? [];
  const vault = picked && vaults.some((v) => v.address === picked) ? picked : (vaults[0]?.address ?? null);
  const chosen = vaults.find((v) => v.address === vault) ?? null;

  const shares = useReadContract({
    address: vault ?? undefined,
    abi: vaultAbi,
    functionName: "balanceOf",
    args: [safe],
    query: { enabled: vault !== null },
  });

  const pos = useReadContract({
    address: vault ?? undefined,
    abi: vaultAbi,
    functionName: "convertToAssets",
    args: [shares.data ?? 0n],
    query: { enabled: vault !== null },
  });

  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const have = bal.data ?? 0n;
  const position = pos.data ?? 0n;

  // "1.5" → 1500000n. String math only; no float ever reaches the chain.
  let amount = 0n;
  let amountErr: string | null = null;
  if (amt.trim() === "") {
    if (all) amount = position;
  } else if (!/^\d*\.?\d*$/.test(amt.trim()) || amt.trim() === "." || (amt.split(".")[1]?.length ?? 0) > DEC) {
    amountErr = `Use at most ${DEC} decimals.`;
  } else {
    try {
      amount = parseUnits(amt.trim() === "" || amt.trim() === "." ? "0" : amt.trim(), DEC);
    } catch {
      amountErr = "Not a valid amount.";
    }
  }
  if (all && amt.trim() === "") amount = position;

  const depositProblem =
    vault === null
      ? "Pick a vault."
      : amountErr
        ? amountErr
        : amount <= 0n
          ? "Enter an amount."
          : amount > have
            ? "Not enough USDC in the wallet."
            : null;

  const withdrawProblem =
    vault === null
      ? "Pick a vault."
      : position <= 0n
        ? "Nothing deposited in this vault yet."
        : all
          ? null
          : amountErr
            ? amountErr
            : amount <= 0n
              ? "Enter an amount."
              : amount > position
                ? "More than your position."
                : null;

  async function refresh() {
    await Promise.all([bal.refetch(), shares.refetch(), pos.refetch(), q.refetch()]);
  }

  async function deposit() {
    if (busy || vault === null || depositProblem) return;
    setBusy(true);
    setMsg(null);
    try {
      const calls: Call[] = [
        // exact amount, never unlimited
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [vault, amount] }) },
        { to: vault, data: encodeFunctionData({ abi: vaultAbi, functionName: "deposit", args: [amount, safe] }) },
      ];
      await send(calls); // one signature for both
      setMsg({ ok: true, text: `Deposited ${formatUnits(amount, DEC)} USDC.` });
      setAmt("");
      setAll(false);
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function withdraw() {
    if (busy || vault === null || withdrawProblem) return;
    setBusy(true);
    setMsg(null);
    try {
      let data: Hex;
      if (all) {
        // read the share balance right before sending, then exit the whole position
        const sh = (await client.readContract({
          address: vault,
          abi: vaultAbi,
          functionName: "balanceOf",
          args: [safe],
        })) as bigint;
        if (sh === 0n) throw new Error("Nothing to withdraw.");
        data = encodeFunctionData({ abi: vaultAbi, functionName: "redeem", args: [sh, safe, safe] });
      } else {
        data = encodeFunctionData({ abi: vaultAbi, functionName: "withdraw", args: [amount, safe, safe] });
      }
      await send([{ to: vault, data }]);
      setMsg({ ok: true, text: all ? "Withdrew your whole position." : `Withdrew ${formatUnits(amount, DEC)} USDC.` });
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
        USDC in your wallet <b data-test="wallet-balance">{formatUnits(have, DEC)} USDC</b>
      </p>

      <h2>Vaults</h2>
      {q.isPending || q.isFetching
        ? vaults.length === 0 && <p className="fine">Loading vaults…</p>
        : null}
      {vaults.length === 0 && !q.isFetching ? (
        <p className="err">No USDC vaults found. Pull to try again.</p>
      ) : null}
      <Rows>
        {vaults.map((v) => (
          <Row
            key={v.address}
            data-test="vault"
            data-address={v.address}
            title={v.name}
            sub={usdText(v.tvl)}
            right={apyText(v.apy)}
            rightSub="APY"
            on={v.address === vault}
            onClick={() => {
              setPicked(v.address);
              setMsg(null);
              setAmt("");
              setAll(false);
            }}
          />
        ))}
      </Rows>

      {chosen ? (
        <>
          <h2>{chosen.name}</h2>
          <KV
            rows={[
              ["Yearly rate", apyText(chosen.apy)],
              [
                "You have",
                `${formatUnits(position, DEC)} USDC`,
              ],
              ["Vault address", `${chosen.address.slice(0, 6)}…${chosen.address.slice(-4)}`],
            ]}
          />
          <p className="fine">
            In this vault <b data-test="position">{formatUnits(position, DEC)} USDC</b>
          </p>
        </>
      ) : (
        <p className="fine">Pick a vault above.</p>
      )}

      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="USDC"
        value={amt}
        onChange={(e) => {
          setAmt(e.target.value);
          setAll(false);
          setMsg(null);
        }}
        pill="Max"
        pillOff={position <= 0n}
        onPill={() => {
          setAmt(formatUnits(position, DEC));
          setAll(true);
          setMsg(null);
        }}
        data-test="amount"
      />
      {all && <p className="fine">Max: everything you have in this vault, shares redeemed in full.</p>}

      <div className="stack">
        <Go onClick={deposit} busy={busy} disabled={!!depositProblem || !chosen} data-test="deposit">
          Deposit
        </Go>
        <White
          onClick={withdraw}
          disabled={!!withdrawProblem || !chosen}
          data-test="withdraw"
        >
          Withdraw
        </White>
      </div>
      {(amt !== "" || all) && (depositProblem || withdrawProblem) ? (
        <p className="fine">{depositProblem ?? withdrawProblem}</p>
      ) : null}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}
