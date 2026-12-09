import { useMemo, useState } from "react";
import {
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  isAddress,
  parseUnits,
  type Address,
} from "viem";
import { useQuery } from "@tanstack/react-query";
import { useReadContract, useReadContracts } from "wagmi";
import { Box, fmtUsd, Gate, Go, Only, Progress, Result, Row, Rows } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

// Circle USDC on Base, 6 decimals.
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const DEC = 6;

const vaultAbi = [
  { type: "function", name: "asset", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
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

type ApiVault = {
  address: string;
  name: string | null;
  state: { totalAssetsUsd: number | null; netApy: number | null } | null;
};

type ApiResp = { data?: { vaults?: { items?: ApiVault[] } } };

type Vault = {
  address: Address;
  name: string;
  apy: number | null;
  usd: number | null;
};

async function fetchVaults(): Promise<ApiVault[]> {
  const query = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy}}}}`;
  const res = await fetch("https://api.morpho.org/graphql", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query, variables: { c: [8453], a: [USDC], n: 6 } }),
  });
  if (!res.ok) throw new Error(`Morpho API: ${res.status}`);
  const json = (await res.json()) as ApiResp;
  return json.data?.vaults?.items ?? [];
}

function pct(x: number | null): string {
  if (x === null || !Number.isFinite(x)) return "—";
  return `${(x * 100).toFixed(2)}%`;
}

export default function App() {
  return (
    <Gate title="USDC yield">
      {({ address, chainId }) =>
        chainId === 8453 ? <Earn safe={address} /> : <Only app="USDC yield" nets={[8453]} />
      }
    </Gate>
  );
}

function Earn({ safe }: { safe: Address }) {
  const client = useClient();

  const bal = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });

  const [sel, setSel] = useState<Address | null>(null);
  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);
  const [t0] = useState<number>(() => Date.now());

  const list = useQuery<ApiVault[], Error>({
    queryKey: ["morpho-usdc-vaults"],
    queryFn: fetchVaults,
    retry: 1,
  });

  const raw: ApiVault[] = useMemo(
    () => (list.data ?? []).filter((v: ApiVault) => isAddress(v.address)),
    [list.data],
  );

  const contracts = useMemo(
    () =>
      raw.map((v: ApiVault) => ({
        address: v.address as Address,
        abi: vaultAbi,
        functionName: "asset" as const,
      })),
    [raw],
  );

  const assetChecks = useReadContracts({
    contracts,
    query: { enabled: contracts.length > 0 },
  });

  const vaults: Vault[] = useMemo(() => {
    const out: Vault[] = [];
    raw.forEach((v: ApiVault, i: number) => {
      const r = assetChecks.data?.[i];
      if (!r || r.status !== "success") return;
      if ((r.result as Address).toLowerCase() !== USDC.toLowerCase()) return;
      out.push({
        address: v.address as Address,
        name: v.name ?? "Vault",
        apy: v.state?.netApy ?? null,
        usd: v.state?.totalAssetsUsd ?? null,
      });
    });
    return out;
  }, [raw, assetChecks.data]);

  const picked: Address | null = useMemo(
    () => vaults.find((v: Vault) => v.address === sel)?.address ?? vaults[0]?.address ?? null,
    [vaults, sel],
  );
  const on = picked !== null;

  const sharesQ = useReadContract({
    address: picked ?? USDC,
    abi: vaultAbi,
    functionName: "balanceOf",
    args: [safe],
    query: { enabled: on },
  });
  const shares = sharesQ.data ?? 0n;

  const posQ = useReadContract({
    address: picked ?? USDC,
    abi: vaultAbi,
    functionName: "convertToAssets",
    args: [shares],
    query: { enabled: on && sharesQ.data !== undefined },
  });

  const have = bal.data ?? 0n;
  const pos = posQ.data ?? 0n;

  const typed = amt.trim();
  let amount = 0n;
  let bad = false;
  if (typed !== "") {
    try {
      amount = parseUnits(typed, DEC);
    } catch {
      bad = true;
    }
  }

  const depProblem: string | null = !on
    ? "Pick a vault."
    : bad
      ? "Enter a number."
      : amount <= 0n
        ? "Enter an amount."
        : amount > have
          ? "That is more USDC than you have."
          : null;

  const wdProblem: string | null = !on
    ? "Pick a vault."
    : bad
      ? "Enter a number."
      : amount <= 0n
        ? "Enter an amount."
        : amount > pos
          ? "That is more than you have in this vault."
          : null;

  function pick(a: Address) {
    if (a === sel) return;
    setSel(a);
    setAmt("");
    setAll(false);
    setMsg(null);
  }

  async function deposit() {
    if (!picked || depProblem) return;
    setBusy(true);
    setMsg(null);
    try {
      await send([
        {
          to: USDC,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "approve",
            args: [picked, amount],
          }),
        },
        {
          to: picked,
          data: encodeFunctionData({
            abi: vaultAbi,
            functionName: "deposit",
            args: [amount, safe],
          }),
        },
      ]);
      setMsg({ ok: true, text: `Deposited ${typed} USDC.` });
      setAmt("");
      setAll(false);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
      await Promise.all([bal.refetch(), sharesQ.refetch(), posQ.refetch()]);
    }
  }

  async function withdraw() {
    if (!picked || wdProblem) return;
    setBusy(true);
    setMsg(null);
    try {
      let calls: Call[];
      if (all) {
        const sh = await client.readContract({
          address: picked,
          abi: vaultAbi,
          functionName: "balanceOf",
          args: [safe],
        });
        if (sh === 0n) {
          setMsg({ ok: false, text: "You have nothing in this vault." });
          return;
        }
        calls = [
          {
            to: picked,
            data: encodeFunctionData({
              abi: vaultAbi,
              functionName: "redeem",
              args: [sh, safe, safe],
            }),
          },
        ];
      } else {
        calls = [
          {
            to: picked,
            data: encodeFunctionData({
              abi: vaultAbi,
              functionName: "withdraw",
              args: [amount, safe, safe],
            }),
          },
        ];
      }
      await send(calls);
      setMsg({ ok: true, text: all ? "Withdrew everything." : `Withdrew ${typed} USDC.` });
      setAmt("");
      setAll(false);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
      await Promise.all([bal.refetch(), sharesQ.refetch(), posQ.refetch()]);
    }
  }

  return (
    <div className="stack">
      <p className="fine">
        You have <b data-test="wallet-balance">{formatUnits(have, DEC)} USDC</b>
      </p>

      {list.isPending && <Progress startedAt={t0} ms={4000} label="Loading vaults" />}
      {list.isError && (
        <p className="err">Could not load the vault list. Check your connection, then reload.</p>
      )}
      {!list.isPending && !list.isError && vaults.length === 0 && (
        <p className="fine">No listed USDC vaults found.</p>
      )}

      <Rows>
        {vaults.map((v: Vault) => (
          <Row
            key={v.address}
            title={v.name}
            sub={v.usd != null ? `TVL ${fmtUsd(v.usd)}` : undefined}
            right={pct(v.apy)}
            on={picked === v.address}
            onClick={() => pick(v.address)}
            data-test="vault"
            data-address={v.address}
          />
        ))}
      </Rows>

      {on && (
        <>
          <p className="fine">
            In this vault <b data-test="position">{formatUnits(pos, DEC)} USDC</b>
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
              setAmt(formatUnits(pos, DEC));
              setAll(true);
            }}
            data-test="amount"
          />
          {all && <p className="fine">Max: everything in this vault, shares redeemed in full.</p>}
          {typed !== "" && bad && <p className="err">Enter a number.</p>}
          {typed !== "" && !bad && amount > 0n && amount > have && (
            <p className="fine">More USDC than you have.</p>
          )}
          {typed !== "" && !bad && !all && amount > 0n && amount > pos && (
            <p className="fine">More than you have in this vault.</p>
          )}
          <Go onClick={deposit} busy={busy} disabled={!!depProblem} data-test="deposit">
            Deposit
          </Go>
          <Go onClick={withdraw} busy={busy} disabled={!!wdProblem} data-test="withdraw">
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
