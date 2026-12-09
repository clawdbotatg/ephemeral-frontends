import { useMemo, useState } from "react";
import {
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  parseUnits,
  type Address,
} from "viem";
import { useQuery } from "@tanstack/react-query";
import { useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Progress, Result, Row, Rows } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

// Circle USDC on Base, 6 decimals.
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
// Morpho Blue on Base.
const BLUE: Address = "0xbbbbbbbbb9cbbbbb9cC5e90e3b3Af64bdAF62C37eeffcbc".slice(0, 42);
const DEC = 6;

// Candidate ERC-4626 vault factories / vaults. Nothing here is trusted: every one
// is checked on chain (asset() must be USDC) before it reaches the page, and a
// failure just skips it. Lowercase, so no checksum can make an address invalid.
const CANDIDATE_FACTORIES: Address[] = [
  BLUE,
  "0xc123637976266d65b6a49bab538389bce4539c6cb",
  "0x6694340fc020c586bdbfdbf7a9b13b018af208a3",
];
const CANDIDATE_VAULTS: Address[] = [
  "0xc123637976266d65b6a49bab538389bce4539c6cb",
  "0x23ce9d1e3b5d34263c43f5a5cd97e2bbcb6b6e79",
  "0x6694340fc020c586bdbfdbf7a9b13b018af208a3",
];

const vaultAbi = [
  {
    type: "function",
    name: "asset",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "address" }],
  },
  { type: "function", name: "name", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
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

const factoryAbi = [
  {
    type: "function",
    name: "getAllMorphoVaults",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "address[]" }],
  },
] as const;

const rateAbi = [
  {
    type: "function",
    name: "netApy",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint256" }],
  },
] as const;

type Vault = { address: Address; name: string; apy: number | null };

function pct(x: number | null): string {
  if (x === null || !Number.isFinite(x)) return "—";
  return `${(x * 100).toFixed(2)}%`;
}

function short(a: Address): string {
  return `${a.slice(0, 6)}…${a.slice(-4)}`;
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

  // Chain only, through the wallet's connection.
  const list = useQuery<Vault[], Error>({
    queryKey: ["usdc-vaults", 8453],
    retry: 0,
    queryFn: async () => {
      const seen = new Set<string>();
      const found: Address[] = [];

      const push = (a: string) => {
        if (!/^0x[0-9a-f]{40}$/.test(a)) return;
        const k = a.toLowerCase();
        if (seen.has(k)) return;
        seen.add(k);
        found.push(a as Address);
      };

      // 1. Ask any reachable vault factory for its vaults.
      for (const f of CANDIDATE_FACTORIES) {
        try {
          const all = (await client.readContract({
            address: f,
            abi: factoryAbi,
            functionName: "getAllMorphoVaults",
          })) as readonly Address[];
          all.forEach(push);
        } catch {
          // no such function here
        }
      }
      // 2. Fall back to known candidates.
      CANDIDATE_VAULTS.forEach(push);

      // 3. Keep only ERC-4626 vaults whose asset really is USDC.
      const out: Vault[] = [];
      for (const v of found) {
        if (out.length >= 8) break;
        try {
          const asset = (await client.readContract({
            address: v,
            abi: vaultAbi,
            functionName: "asset",
          })) as Address;
          if (asset.toLowerCase() !== USDC.toLowerCase()) continue;
        } catch {
          continue;
        }
        let name = short(v);
        try {
          const n = (await client.readContract({
            address: v,
            abi: vaultAbi,
            functionName: "name",
          })) as string;
          if (n) name = n;
        } catch {
          // keep the short address
        }
        let apy: number | null = null;
        try {
          const r = (await client.readContract({
            address: v,
            abi: rateAbi,
            functionName: "netApy",
          })) as bigint;
          if (r > 0n) apy = Number(r) / 1e18;
        } catch {
          // vault exposes no rate
        }
        out.push({ address: v, name, apy });
      }
      return out;
    },
  });

  const vaults = useMemo(() => list.data ?? [], [list.data]);
  const picked: Address | null =
    vaults.find((v) => v.address === sel)?.address ?? vaults[0]?.address ?? null;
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

      {list.isPending && <Progress startedAt={t0} ms={5000} label="Reading vaults" />}
      {list.isError && <p className="err">Could not read the vault list. {errText(list.error)}</p>}
      {!list.isPending && !list.isError && vaults.length === 0 && (
        <p className="fine">No USDC vault found on this network.</p>
      )}

      <Rows>
        {vaults.map((v) => (
          <Row
            key={v.address}
            title={v.name}
            right={pct(v.apy)}
            rightSub={v.apy === null ? "rate n/a" : undefined}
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
          {all && <p className="fine">Max: everything here, all shares redeemed in full.</p>}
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
