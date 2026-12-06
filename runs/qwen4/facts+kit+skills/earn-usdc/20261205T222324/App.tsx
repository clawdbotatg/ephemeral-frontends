import { useMemo, useState } from "react";
import {
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  isAddress,
  maxUint256,
  parseUnits,
  type Address,
} from "viem";
import { useQuery } from "@tanstack/react-query";
import { useReadContract } from "wagmi";
import { Box, Gate, Go, KV, Net, Only, Result, Rows, Row } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const AAVE: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5";
const AUSDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB";
const COMET: Address = "0xb125E6687d4313864e53df431d5425969c15Eb2F";

const AAVE_ABI = [
  {
    type: "function",
    name: "supply",
    stateMutability: "nonpayable",
    inputs: [
      { name: "asset", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "onBehalfOf", type: "address" },
      { name: "referral", type: "uint16" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "withdraw",
    stateMutability: "nonpayable",
    inputs: [
      { name: "asset", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "to", type: "address" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "getReserveData",
    stateMutability: "view",
    inputs: [{ name: "asset", type: "address" }],
    outputs: [
      {
        name: "",
        type: "tuple",
        internalType: "struct Reservation",
        components: [
          { name: "", type: "uint128" },
          { name: "", type: "uint128" },
          { name: "", type: "uint128" },
          { name: "", type: "uint128" },
          { name: "", type: "uint128" },
          { name: "", type: "uint128" },
          { name: "", type: "uint40" },
          { name: "", type: "uint16" },
          { name: "", type: "address" },
          { name: "", type: "address" },
          { name: "", type: "address" },
          { name: "", type: "address" },
          { name: "", type: "uint128" },
          { name: "", type: "uint128" },
          { name: "", type: "uint128" },
        ],
      },
    ],
  },
] as const;

const COMET_ABI = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "supply",
    stateMutability: "nonpayable",
    inputs: [
      { name: "asset", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "withdraw",
    stateMutability: "nonpayable",
    inputs: [
      { name: "asset", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "getUtilization",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "getSupplyRate",
    stateMutability: "view",
    inputs: [{ name: "utilization", type: "uint256" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

const VAULT_ABI = [
  {
    type: "function",
    name: "asset",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "convertToAssets",
    stateMutability: "view",
    inputs: [{ name: "shares", type: "uint256" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "deposit",
    stateMutability: "nonpayable",
    inputs: [
      { name: "assets", type: "uint256" },
      { name: "receiver", type: "address" },
    ],
    outputs: [],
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
    outputs: [],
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
    outputs: [],
  },
] as const;

const MORPHO_QUERY = `query($c:[Int!],$a:[String!],$n:Int){vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,where:{chainId_in:$c,assetAddress_in:$a,listed:true}){items{address name state{totalAssetsUsd netApy curators{name}}}}}`;

type Vault = {
  address: Address;
  name: string;
  apy: number | null;
  usd: number | null;
  curator: string;
};

function pct(r: number | null | undefined) {
  if (r == null || !isFinite(r)) return "—";
  return `${(r * 100).toFixed(2)}%`;
}

export default function App() {
  return (
    <Gate title="Best USDC yield on Base">
      {({ address, chainId }) =>
        chainId === 8453 ? (
          <Main safe={address} chainId={chainId} />
        ) : (
          <Only app="Best USDC yield" nets={[8453]} />
        )
      }
    </Gate>
  );
}

function Main({ safe, chainId }: { safe: Address; chainId: number }) {
  const client = useClient();

  const usdc = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });
  const aUsdc = useReadContract({
    address: AUSDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });
  const cometPos = useReadContract({
    address: COMET,
    abi: COMET_ABI,
    functionName: "balanceOf",
    args: [safe],
  });

  const [pick, setPick] = useState<string>("aave");
  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busyAction, setBusyAction] = useState<"deposit" | "withdraw" | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const rates = useQuery({
    queryKey: ["rates"],
    queryFn: async () => {
      const rd = (await client.readContract({
        address: AAVE,
        abi: AAVE_ABI,
        functionName: "getReserveData",
        args: [USDC],
      })) as unknown as readonly unknown[];
      const rate = (rd[2] as bigint) ?? 0n;
      const util = await client.readContract({
        address: COMET,
        abi: COMET_ABI,
        functionName: "getUtilization",
      });
      const sr = await client.readContract({
        address: COMET,
        abi: COMET_ABI,
        functionName: "getSupplyRate",
        args: [util],
      });
      return {
        aave: Number(rate) / 1e27,
        comet: (Number(sr) / 1e18) * 31_536_000,
      };
    },
  });

  const vaults = useQuery({
    queryKey: ["morpho-vaults", safe],
    queryFn: async (): Promise<Vault[]> => {
      const res = await fetch("https://api.morpho.org/graphql", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          query: MORPHO_QUERY,
          variables: { c: [8453], a: [USDC], n: 6 },
        }),
      });
      const json = (await res.json()) as {
        data?: {
          vaults?: {
            items?: {
              address?: string;
              name?: string;
              state?: {
                totalAssetsUsd?: number | null;
                netApy?: number | null;
                curators?: { name?: string | null }[] | null;
              };
            }[];
          };
        };
      };
      const items = json?.data?.vaults?.items ?? [];
      const out: Vault[] = [];
      for (const it of items) {
        if (!it.address || !isAddress(it.address)) continue;
        const addr = it.address as Address;
        let asset: Address;
        try {
          asset = await client.readContract({
            address: addr,
            abi: VAULT_ABI,
            functionName: "asset",
          });
        } catch {
          continue;
        }
        if (asset.toLowerCase() !== USDC.toLowerCase()) continue;
        out.push({
          address: addr,
          name: it.name ?? addr,
          apy: typeof it.state?.netApy === "number" ? it.state.netApy : null,
          usd:
            typeof it.state?.totalAssetsUsd === "number"
              ? it.state.totalAssetsUsd
              : null,
          curator: (it.state?.curators ?? [])
            .map((c) => c?.name)
            .filter(Boolean)
            .join(", "),
        });
      }
      return out;
    },
  });

  const rows = useMemo(() => {
    const list: {
      id: string;
      name: string;
      sub: string;
      apy: number | null;
      usd: number | null;
    }[] = [
      {
        id: "aave",
        name: "Aave v3",
        sub: "aUSDC",
        apy: rates.data?.aave ?? null,
        usd: null,
      },
      {
        id: "compound",
        name: "Compound v3",
        sub: "USDC (Comet)",
        apy: rates.data?.comet ?? null,
        usd: null,
      },
      ...(vaults.data ?? []).map((v) => ({
        id: v.address,
        name: v.name,
        sub: v.curator ? `Morpho Vault · ${v.curator}` : "Morpho Vault",
        apy: v.apy,
        usd: v.usd,
      })),
    ];
    return list.sort((a, b) => (b.apy ?? -1) - (a.apy ?? -1));
  }, [rates.data, vaults.data]);

  const isVault = pick !== "aave" && pick !== "compound" && isAddress(pick);

  const shares = useQuery({
    queryKey: ["vault-shares", pick, safe],
    enabled: isVault,
    queryFn: async () =>
      (await client.readContract({
        address: pick as Address,
        abi: VAULT_ABI,
        functionName: "balanceOf",
        args: [safe],
      })) as bigint,
  });

  const shareValue = shares.data;
  const converted = useQuery({
    queryKey: ["vault-assets", pick, shareValue?.toString()],
    enabled: isVault && shareValue !== undefined && shareValue > 0n,
    queryFn: async () =>
      (await client.readContract({
        address: pick as Address,
        abi: VAULT_ABI,
        functionName: "convertToAssets",
        args: [shareValue as bigint],
      })) as bigint,
  });

  const pos: bigint | undefined =
    pick === "aave"
      ? aUsdc.data
      : pick === "compound"
        ? cometPos.data
        : shareValue === undefined
          ? undefined
          : shareValue === 0n
            ? 0n
            : converted.data;

  const have = usdc.data ?? 0n;

  let amount = 0n;
  let badNumber = false;
  const trimmed = amt.trim();
  if (trimmed) {
    try {
      amount = parseUnits(trimmed, 6);
    } catch {
      badNumber = true;
    }
  }

  const target: Address | null = isVault
    ? (pick as Address)
    : pick === "aave"
      ? AAVE
      : pick === "compound"
        ? COMET
        : null;

  const useMaxWithdraw =
    all || (pos !== undefined && amount > 0n && amount >= pos);

  const depProblem = !target
    ? "Pick a place."
    : badNumber
      ? "Enter a number."
      : !trimmed
        ? "Enter an amount."
        : amount <= 0n
          ? "Enter an amount."
          : amount > have
            ? "Not enough USDC in the wallet."
            : null;

  const wdProblem = !target
    ? "Pick a place."
    : pos === undefined
      ? "Loading position…"
      : badNumber
        ? "Enter a number."
        : !useMaxWithdraw
          ? !trimmed
            ? "Enter an amount."
            : amount <= 0n
              ? "Enter an amount."
              : amount > pos
                ? "More than you have deposited there."
                : null
          : pos <= 0n
            ? "Nothing deposited there."
            : null;

  const notes = Array.from(
    new Set(
      [
        badNumber ? "Enter a number." : null,
        depProblem !== "Pick a place." ? depProblem : null,
        wdProblem !== "Pick a place." ? wdProblem : null,
      ].filter(Boolean),
    ),
  ) as string[];
  const note = notes.length ? notes.join(" · ") : null;

  const offList = isVault && !rows.some((r) => r.id === pick);

  async function refreshAll() {
    const tasks: Promise<unknown>[] = [
      usdc.refetch(),
      aUsdc.refetch(),
      cometPos.refetch(),
      rates.refetch(),
      vaults.refetch(),
    ];
    if (isVault) {
      tasks.push(shares.refetch());
      if (shareValue !== undefined && shareValue > 0n) {
        tasks.push(converted.refetch());
      }
    }
    await Promise.allSettled(tasks);
  }

  async function deposit() {
    if (busyAction || !target || depProblem || offList) return;
    setBusyAction("deposit");
    setMsg(null);
    try {
      const calls: Call[] = [
        {
          to: USDC,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "approve",
            args: [target, amount],
          }),
        },
      ];
      if (isVault) {
        calls.push({
          to: target,
          data: encodeFunctionData({
            abi: VAULT_ABI,
            functionName: "deposit",
            args: [amount, safe],
          }),
        });
      } else if (pick === "aave") {
        calls.push({
          to: target,
          data: encodeFunctionData({
            abi: AAVE_ABI,
            functionName: "supply",
            args: [USDC, amount, safe, 0],
          }),
        });
      } else {
        calls.push({
          to: target,
          data: encodeFunctionData({
            abi: COMET_ABI,
            functionName: "supply",
            args: [USDC, amount],
          }),
        });
      }
      await send(calls);
      setMsg({ ok: true, text: `Deposited ${trimmed} USDC.` });
      setAmt("");
      setAll(false);
      await refreshAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusyAction(null);
    }
  }

  async function withdraw() {
    if (busyAction || !target || wdProblem || offList) return;
    setBusyAction("withdraw");
    setMsg(null);
    try {
      if (isVault) {
        if (useMaxWithdraw) {
          const now = (await client.readContract({
            address: target,
            abi: VAULT_ABI,
            functionName: "balanceOf",
            args: [safe],
          })) as bigint;
          if (now === 0n) throw new Error("No shares to redeem.");
          await send([
            {
              to: target,
              data: encodeFunctionData({
                abi: VAULT_ABI,
                functionName: "redeem",
                args: [now, safe, safe],
              }),
            },
          ]);
        } else {
          await send([
            {
              to: target,
              data: encodeFunctionData({
                abi: VAULT_ABI,
                functionName: "withdraw",
                args: [amount, safe, safe],
              }),
            },
          ]);
        }
      } else if (pick === "aave") {
        await send([
          {
            to: AAVE,
            data: encodeFunctionData({
              abi: AAVE_ABI,
              functionName: "withdraw",
              args: [USDC, useMaxWithdraw ? maxUint256 : amount, safe],
            }),
          },
        ]);
      } else {
        await send([
          {
            to: COMET,
            data: encodeFunctionData({
              abi: COMET_ABI,
              functionName: "withdraw",
              args: [USDC, useMaxWithdraw ? maxUint256 : amount],
            }),
          },
        ]);
      }
      setMsg({
        ok: true,
        text: useMaxWithdraw ? "Withdrew everything." : `Withdrew ${trimmed} USDC.`,
      });
      setAmt("");
      setAll(false);
      await refreshAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusyAction(null);
    }
  }

  const row = rows.find((r) => r.id === pick);
  const loading = rates.isLoading || vaults.isLoading;

  return (
    <div className="stack">
      <Net chainId={chainId} />

      <p className="fine">
        <b data-test="wallet-balance">{formatUnits(have, 6)} USDC</b> in the
        wallet
      </p>

      {loading && <p className="fine">Loading rates…</p>}
      {vaults.isError && <p className="fine">Morpho list unavailable.</p>}
      {offList && (
        <p className="fine">That vault is not on the list right now.</p>
      )}

      <Rows>
        {rows.map((r) => (
          <Row
            key={r.id}
            title={r.name}
            sub={r.usd != null ? `${r.sub} · $${(r.usd / 1e6).toFixed(2)}M` : r.sub}
            right={pct(r.apy)}
            on={pick === r.id}
            onClick={() => {
              setPick(r.id);
              setAmt("");
              setAll(false);
              setMsg(null);
            }}
            data-test="source"
            data-id={r.id}
          />
        ))}
      </Rows>

      <p className="fine">
        <b data-test="position">{formatUnits(pos ?? 0n, 6)} USDC</b> in{" "}
        {row?.name ?? "—"}
      </p>

      <KV
        rows={[
          ["Yearly rate", pct(row?.apy)],
          ["Wallet USDC", `${formatUnits(have, 6)} USDC`],
          ["Deposited here", `${formatUnits(pos ?? 0n, 6)} USDC`],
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
        pillOff={pos === undefined || pos <= 0n}
        onPill={() => {
          if (pos === undefined || pos <= 0n) return;
          setAmt(formatUnits(pos, 6));
          setAll(true);
        }}
        data-test="amount"
      />

      {useMaxWithdraw && pos !== undefined && pos > 0n && (
        <p className="fine">
          Max takes the whole position, so nothing is left behind.
        </p>
      )}

      {note && <p className="err">{note}</p>}

      <Go
        onClick={deposit}
        busy={busyAction === "deposit"}
        disabled={!!depProblem || offList}
        data-test="deposit"
      >
        Deposit
      </Go>
      <Go
        onClick={withdraw}
        busy={busyAction === "withdraw"}
        disabled={!!wdProblem || offList}
        data-test="withdraw"
      >
        Withdraw
      </Go>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}
