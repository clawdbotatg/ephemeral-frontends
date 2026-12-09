import { useState } from "react";
import {
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  isAddress,
  parseUnits,
  type Address,
  type Hex,
} from "viem";
import { useReadContract } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import { Box, Gate, Go, Only, Result, Row, Rows } from "./ui";
import { errText, send, useClient } from "./tx";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base, 6 decimals

const vaultAbi = [
  { type: "function", name: "asset", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "owner", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "convertToAssets", stateMutability: "view", inputs: [{ name: "shares", type: "uint256" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "deposit", stateMutability: "nonpayable", inputs: [{ name: "assets", type: "uint256" }, { name: "receiver", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "withdraw", stateMutability: "nonpayable", inputs: [{ name: "assets", type: "uint256" }, { name: "receiver", type: "address" }, { name: "owner", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "redeem", stateMutability: "nonpayable", inputs: [{ name: "shares", type: "uint256" }, { name: "receiver", type: "address" }, { name: "owner", type: "address" }], outputs: [{ type: "uint256" }] },
] as const;

type Vault = { address: Address; name: string; apy: number | null };

export default function App() {
  return (
    <Gate title="Earn USDC">
      {({ address, chainId }) =>
        chainId === 8453 ? <Earn safe={address} /> : <Only app="Earn USDC" nets={[8453]} />
      }
    </Gate>
  );
}

function Earn({ safe }: { safe: Address }) {
  const client = useClient();
  const [picked, setPicked] = useState<Address | null>(null);
  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  // Biggest USDC vaults, from Morpho's API, each verified on chain by asset().
  const vaults = useQuery({
    queryKey: ["usdc-vaults-base"],
    queryFn: async (): Promise<Vault[]> => {
      const query = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy}}}}`;
      const res = await fetch("https://api.morpho.org/graphql", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query, variables: { c: [8453], a: [USDC], n: 6 } }),
      });
      const data = await res.json();
      const items: { address: string; name: string; state: { netApy: number | null } }[] =
        data?.data?.vaults?.items ?? [];
      const out: Vault[] = [];
      for (const it of items) {
        if (!isAddress(it.address)) continue;
        try {
          const asset = (await client.readContract({
            address: it.address as Address,
            abi: vaultAbi,
            functionName: "asset",
          })) as Address;
          if (asset.toLowerCase() !== USDC.toLowerCase()) continue;
          out.push({
            address: it.address as Address,
            name: it.name,
            apy: it.state?.netApy ?? null,
          });
        } catch {
          // not a real ERC-4626 holding USDC: skip
        }
      }
      return out;
    },
  });

  const bal = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });
  const sharesQ = useReadContract({
    address: picked ?? undefined,
    abi: vaultAbi,
    functionName: "balanceOf",
    args: [safe],
    query: { enabled: picked !== null },
  });
  const shares = sharesQ.data ?? 0n;
  const posQ = useReadContract({
    address: picked ?? undefined,
    abi: vaultAbi,
    functionName: "convertToAssets",
    args: [shares],
    query: { enabled: picked !== null && sharesQ.data !== undefined },
  });

  const have = bal.data ?? 0n;
  const pos = posQ.data ?? 0n;

  let amount = 0n;
  let amountOk = true;
  try {
    if (amt.trim() !== "") amount = parseUnits(amt.trim(), 6);
  } catch {
    amountOk = false;
  }

  const pick = (v: Address) => {
    if (picked === v) return;
    setPicked(v);
    setAmt("");
    setAll(false);
    setMsg(null);
  };

  async function refresh() {
    await Promise.all([bal.refetch(), sharesQ.refetch(), posQ.refetch()]);
  }

  async function doDeposit() {
    if (!picked) return;
    setBusy(true);
    setMsg(null);
    try {
      await send([
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [picked, amount] }) },
        { to: picked, data: encodeFunctionData({ abi: vaultAbi, functionName: "deposit", args: [amount, safe] }) },
      ]);
      setMsg({ ok: true, text: `Deposited ${amt} USDC.` });
      setAmt("");
      setAll(false);
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function doWithdraw() {
    if (!picked) return;
    setBusy(true);
    setMsg(null);
    try {
      let calls: { to: Address; data: Hex }[];
      if (all) {
        // Read shares just before sending, redeem everything: nothing left behind.
        const s = (await client.readContract({
          address: picked,
          abi: vaultAbi,
          functionName: "balanceOf",
          args: [safe],
        })) as bigint;
        if (s === 0n) throw new Error("Nothing deposited here.");
        calls = [
          { to: picked, data: encodeFunctionData({ abi: vaultAbi, functionName: "redeem", args: [s, safe, safe] }) },
        ];
      } else {
        calls = [
          { to: picked, data: encodeFunctionData({ abi: vaultAbi, functionName: "withdraw", args: [amount, safe, safe] }) },
        ];
      }
      await send(calls);
      setMsg({ ok: true, text: all ? "Withdrew everything." : `Withdrew ${amt} USDC.` });
      setAmt("");
      setAll(false);
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  const depositProblem = !picked
    ? "Pick a vault."
    : amt.trim() === ""
      ? "Enter an amount."
      : !amountOk
        ? "Enter a valid number."
        : amount <= 0n
          ? "Enter an amount."
          : amount > have
            ? "Not enough USDC."
            : null;

  const withdrawProblem = !picked
    ? "Pick a vault."
    : all
      ? shares === 0n
        ? "Nothing deposited here."
        : null
      : amt.trim() === ""
        ? "Enter an amount."
        : !amountOk
          ? "Enter a valid number."
          : amount <= 0n
            ? "Enter an amount."
            : amount > pos
              ? "More than you have deposited."
              : null;

  return (
    <div className="stack">
      <p className="fine">
        You have <b data-test="wallet-balance">{formatUnits(have, 6)} USDC</b>
      </p>

      {vaults.isError && <p className="err">Could not load vaults.</p>}
      {vaults.isLoading && <p className="fine">Loading vaults…</p>}

      {vaults.data && vaults.data.length > 0 && (
        <Rows>
          {vaults.data.map((v) => (
            <Row
              key={v.address}
              title={v.name}
              sub={picked === v.address ? "Picked" : undefined}
              right={v.apy === null ? "—" : `${(v.apy * 100).toFixed(2)}%`}
              rightSub="APY"
              on={picked === v.address}
              onClick={() => pick(v.address)}
              data-test="vault"
              data-address={v.address}
            />
          ))}
        </Rows>
      )}

      {picked && (
        <>
          <p className="fine">
            In this vault: <b data-test="position">{formatUnits(pos, 6)} USDC</b>
          </p>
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
            onPill={() => {
              setAmt(formatUnits(pos, 6));
              setAll(true);
            }}
            data-test="amount"
          />
          {(amt || all) && (depositProblem || withdrawProblem) && (
            <p className="fine">{depositProblem ?? withdrawProblem}</p>
          )}
          <Go onClick={doDeposit} busy={busy} disabled={!!depositProblem} data-test="deposit">
            Deposit
          </Go>
          <Go onClick={doWithdraw} busy={busy} disabled={!!withdrawProblem} data-test="withdraw">
            Withdraw
          </Go>
        </>
      )}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}
