import { useState } from "react";
import { encodeFunctionData, erc20Abi, formatUnits, type Address } from "viem";
import { useReadContract } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import { Box, Gate, Go, KV, Only, Result, Row, Rows, White } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base, 6 decimals
const AAVE: Address = "0xA238Dd80C259a72e81d7e4664a9801593F98d1c5"; // Aave v3 Pool
const A_USDC: Address = "0x4e65fE4DbA92790696d040ac24Aa414708F5c0AB"; // aBasUSDC
const COMET: Address = "0xb125E6687d4313864e53df431d5425969c15Eb2F"; // Compound v3 USDC
const MAX_UINT =
  115792089237316195423570985008687907853269984665640564039457584007913129639935n;
const SECONDS_PER_YEAR = 31_536_000;

const MORPHO_API = "https://api.morpho.org/graphql";
const MORPHO_QUERY = `query($n:Int!,$c:[Int!],$a:[String!]){
  vaults(first:$n,orderBy:TotalAssetsUsd,orderDirection:Desc,
    where:{chainId_in:$c,assetAddress_in:$a,listed:true}){
    items{address name state{totalAssetsUsd netApy}}
  }
}`;

const vaultAbi = [
  { type: "function", name: "asset", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  {
    type: "function", name: "balanceOf", stateMutability: "view",
    inputs: [{ name: "owner", type: "address" }], outputs: [{ type: "uint256" }],
  },
  {
    type: "function", name: "convertToAssets", stateMutability: "view",
    inputs: [{ name: "shares", type: "uint256" }], outputs: [{ type: "uint256" }],
  },
  {
    type: "function", name: "deposit", stateMutability: "nonpayable",
    inputs: [{ name: "assets", type: "uint256" }, { name: "owner", type: "address" }],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function", name: "withdraw", stateMutability: "nonpayable",
    inputs: [
      { name: "assets", type: "uint256" },
      { name: "receiver", type: "address" },
      { name: "owner", type: "address" },
    ],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function", name: "redeem", stateMutability: "nonpayable",
    inputs: [
      { name: "shares", type: "uint256" },
      { name: "receiver", type: "address" },
      { name: "owner", type: "address" },
    ],
    outputs: [{ type: "uint256" }],
  },
] as const;

const aaveAbi = [
  {
    type: "function", name: "getReserveData", stateMutability: "view",
    inputs: [{ name: "asset", type: "address" }],
    outputs: [
      {
        name: "", type: "tuple", components: [
          { name: "configuration", type: "uint256" },
          { name: "liquidityIndex", type: "uint128" },
          { name: "currentLiquidityRate", type: "uint128" },
          { name: "variableBorrowIndex", type: "uint128" },
          { name: "currentVariableBorrowRate", type: "uint128" },
          { name: "currentStableBorrowRate", type: "uint128" },
          { name: "lastUpdateTimestamp", type: "uint40" },
          { name: "id", type: "uint16" },
          { name: "aTokenAddress", type: "address" },
          { name: "stableDebtTokenAddress", type: "address" },
          { name: "variableDebtTokenAddress", type: "address" },
          { name: "interestRateStrategyAddress", type: "address" },
          { name: "accruedToTreasury", type: "uint128" },
          { name: "unbacked", type: "uint128" },
          { name: "isolationModeTotalDebt", type: "uint128" },
        ],
      },
    ],
  },
  {
    type: "function", name: "supply", stateMutability: "nonpayable",
    inputs: [
      { name: "asset", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "onBehalfOf", type: "address" },
      { name: "referralCode", type: "uint16" },
    ],
    outputs: [],
  },
  {
    type: "function", name: "withdraw", stateMutability: "nonpayable",
    inputs: [
      { name: "asset", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "to", type: "address" },
    ],
    outputs: [{ type: "uint256" }],
  },
] as const;

const cometAbi = [
  {
    type: "function", name: "balanceOf", stateMutability: "view",
    inputs: [{ name: "account", type: "address" }], outputs: [{ type: "uint256" }],
  },
  {
    type: "function", name: "getUtilization", stateMutability: "view",
    inputs: [], outputs: [{ type: "uint256" }],
  },
  {
    type: "function", name: "getSupplyRate", stateMutability: "view",
    inputs: [{ name: "utilization", type: "uint256" }], outputs: [{ type: "uint256" }],
  },
  {
    type: "function", name: "supply", stateMutability: "nonpayable",
    inputs: [{ name: "asset", type: "address" }, { name: "amount", type: "uint256" }],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function", name: "withdraw", stateMutability: "nonpayable",
    inputs: [{ name: "asset", type: "address" }, { name: "amount", type: "uint256" }],
    outputs: [{ type: "uint256" }],
  },
] as const;

/* whole coins in, base units out. No floats anywhere near the chain. */
function parseAmount(s: string, dec = 6): bigint | null {
  const t = s.trim();
  if (t === "" || t === ".") return null;
  if (!/^\d*(\.\d*)?$/.test(t)) return null;
  const [whole, frac = ""] = t.split(".");
  if (frac.length > dec) return null;
  return BigInt((whole === "" ? "0" : whole) + frac.padEnd(dec, "0"));
}

function pct(fraction: number) {
  return `${(fraction * 100).toFixed(2)}%`;
}

type Source = {
  id: string; // "aave" | "compound" | vault address
  name: string;
  sub: string;
  rate: number; // fraction, e.g. 0.0421
  known: boolean;
};

type Position = { assets: bigint; shares: bigint; allowance: bigint };

export default function App() {
  return (
    <Gate title="Best USDC rate">
      {({ address, chainId }) =>
        chainId === 8453 ? (
          <Main safe={address} />
        ) : (
          <Only app="Best USDC rate" nets={[8453]} />
        )
      }
    </Gate>
  );
}

function Main({ safe }: { safe: Address }) {
  const client = useClient();
  const [selected, setSelected] = useState<string | null>(null);
  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const bal = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });

  const rates = useQuery({
    queryKey: ["rates"],
    queryFn: async (): Promise<{ sources: Source[]; morphoError: boolean }> => {
      const out: Source[] = [];
      try {
        const d = await client.readContract({
          address: AAVE,
          abi: aaveAbi,
          functionName: "getReserveData",
          args: [USDC],
        });
        out.push({ id: "aave", name: "Aave v3", sub: "aUSDC savings", rate: Number(d[2]) / 1e27, known: true });
      } catch {}
      try {
        const util = await client.readContract({ address: COMET, abi: cometAbi, functionName: "getUtilization" });
        const perSecond = await client.readContract({
          address: COMET,
          abi: cometAbi,
          functionName: "getSupplyRate",
          args: [util],
        });
        out.push({
          id: "compound",
          name: "Compound v3",
          sub: "Comet USDC",
          rate: (Number(perSecond) / 1e18) * SECONDS_PER_YEAR,
          known: true,
        });
      } catch {}

      let morphoError = false;
      try {
        const res = await fetch(MORPHO_API, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            query: MORPHO_QUERY,
            variables: { c: [8453], a: [USDC.toLowerCase()], n: 6 },
          }),
        });
        const json: any = await res.json();
        const items: any[] = json?.data?.vaults?.items ?? [];
        for (const it of items) {
          const addr = String(it.address) as Address;
          try {
            const asset = await client.readContract({ address: addr, abi: vaultAbi, functionName: "asset" });
            if (asset.toLowerCase() !== USDC.toLowerCase()) continue;
            const apy = it?.state?.netApy;
            out.push({
              id: addr,
              name: String(it.name ?? "Morpho vault"),
              sub: "Morpho Vault",
              rate: typeof apy === "number" ? apy : 0,
              known: typeof apy === "number",
            });
          } catch {}
        }
      } catch {
        morphoError = true;
      }

      out.sort((a, b) => b.rate - a.rate);
      return { sources: out, morphoError };
    },
  });

  const sources = rates.data?.sources ?? [];
  const sel = sources.find((s) => s.id === selected) ?? null;

  const pos = useQuery({
    queryKey: ["position", sel?.id, safe],
    enabled: !!sel,
    queryFn: async (): Promise<Position> => {
      if (!sel) throw new Error("no selection");
      if (sel.id === "aave") {
        const [b, allow] = await Promise.all([
          client.readContract({ address: A_USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] }),
          client.readContract({ address: USDC, abi: erc20Abi, functionName: "allowance", args: [safe, AAVE] }),
        ]);
        return { assets: b, shares: b, allowance: allow };
      }
      if (sel.id === "compound") {
        const [b, allow] = await Promise.all([
          client.readContract({ address: COMET, abi: cometAbi, functionName: "balanceOf", args: [safe] }),
          client.readContract({ address: USDC, abi: erc20Abi, functionName: "allowance", args: [safe, COMET] }),
        ]);
        return { assets: b, shares: b, allowance: allow };
      }
      const addr = sel.id as Address;
      const [shares, allow] = await Promise.all([
        client.readContract({ address: addr, abi: vaultAbi, functionName: "balanceOf", args: [safe] }),
        client.readContract({ address: USDC, abi: erc20Abi, functionName: "allowance", args: [safe, addr] }),
      ]);
      const assets = await client.readContract({
        address: addr,
        abi: vaultAbi,
        functionName: "convertToAssets",
        args: [shares],
      });
      return { assets, shares, allowance: allow };
    },
  });

  const have = bal.data ?? 0n;
  const assets = pos.data?.assets ?? 0n;
  const amount = parseAmount(amt);
  const amountKnown = amt.trim() !== "";
  const isVault = !!sel && sel.id !== "aave" && sel.id !== "compound";

  let depProblem: string | null = null;
  if (!sel) depProblem = "Pick a place to deposit.";
  else if (amount === null) depProblem = amountKnown ? "Enter a number with 6 decimals or fewer." : "Enter an amount.";
  else if (amount <= 0n) depProblem = "Enter an amount.";
  else if (amount > have) depProblem = "Not enough USDC in the wallet.";

  let wdProblem: string | null = null;
  if (!sel) wdProblem = "Pick a place.";
  else if (amount === null) wdProblem = amountKnown ? "Enter a number with 6 decimals or fewer." : "Enter an amount.";
  else if (amount <= 0n) wdProblem = "Enter an amount.";
  else if (!all && amount > assets) wdProblem = "More than you have there.";
  else if (all && assets <= 0n) wdProblem = "Nothing to withdraw.";

  function pick(id: string) {
    if (id === selected) return;
    setSelected(id);
    setAmt("");
    setAll(false);
    setMsg(null);
  }

  async function refresh() {
    await Promise.all([bal.refetch(), pos.refetch(), rates.refetch()]);
  }

  async function run(calls: Call[], done: string) {
    setBusy(true);
    setMsg(null);
    try {
      await send(calls);
      setMsg({ ok: true, text: done });
      setAmt("");
      setAll(false);
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function deposit() {
    if (!sel || depProblem || amount === null) return;
    const spender: Address = (sel.id === "aave" ? AAVE : sel.id === "compound" ? COMET : sel.id) as Address;
    const calls: Call[] = [];
    // USDC dislikes changing a non-zero allowance, so clear it first when needed.
    if ((pos.data?.allowance ?? 0n) > 0n) {
      calls.push({
        to: USDC,
        data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, 0n] }),
      });
    }
    calls.push({
      to: USDC,
      data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, amount] }),
    });
    if (sel.id === "aave") {
      calls.push({
        to: AAVE,
        data: encodeFunctionData({ abi: aaveAbi, functionName: "supply", args: [USDC, amount, safe, 0] }),
      });
    } else if (sel.id === "compound") {
      calls.push({
        to: COMET,
        data: encodeFunctionData({ abi: cometAbi, functionName: "supply", args: [USDC, amount] }),
      });
    } else {
      calls.push({
        to: spender,
        data: encodeFunctionData({ abi: vaultAbi, functionName: "deposit", args: [amount, safe] }),
      });
    }
    await run(calls, `Deposited ${formatUnits(amount, 6)} USDC into ${sel.name}.`);
  }

  async function withdraw() {
    if (!sel || wdProblem || amount === null) return;
    if (isVault && all) {
      // shares drift every second: take the whole share balance, read just before sending
      const shares = await client.readContract({
        address: sel.id as Address,
        abi: vaultAbi,
        functionName: "balanceOf",
        args: [safe],
      });
      await run(
        [
          {
            to: sel.id as Address,
            data: encodeFunctionData({
              abi: vaultAbi,
              functionName: "redeem",
              args: [shares, safe, safe],
            }),
          },
        ],
        `Withdrew everything from ${sel.name}.`,
      );
      return;
    }
    const out = !all && sel.id !== "aave" && sel.id !== "compound" ? amount : MAX_UINT;
    let call: Call;
    if (sel.id === "aave") {
      call = {
        to: AAVE,
        data: encodeFunctionData({ abi: aaveAbi, functionName: "withdraw", args: [USDC, out, safe] }),
      };
    } else if (sel.id === "compound") {
      call = {
        to: COMET,
        data: encodeFunctionData({ abi: cometAbi, functionName: "withdraw", args: [USDC, out] }),
      };
    } else {
      call = {
        to: sel.id as Address,
        data: encodeFunctionData({ abi: vaultAbi, functionName: "withdraw", args: [amount, safe, safe] }),
      };
    }
    await run(
      [call],
      all ? `Withdrew everything from ${sel.name}.` : `Withdrew ${formatUnits(amount, 6)} USDC from ${sel.name}.`,
    );
  }

  const loading = rates.isPending;

  return (
    <div className="stack">
      <h2>Best USDC rate on Base</h2>
      <p className="fine">
        Wallet <b data-test="wallet-balance">{formatUnits(have, 6)} USDC</b>
      </p>

      {loading && <p className="fine">Reading rates…</p>}
      {!loading && sources.length === 0 && <p className="err">No places found. Try again.</p>}
      {rates.data?.morphoError && (
        <p className="fine">Morpho list unavailable — showing Aave and Compound only.</p>
      )}

      {sources.length > 0 && (
        <Rows>
          {sources.map((s) => (
            <Row
              key={s.id}
              title={s.name}
              sub={s.known ? s.sub : `${s.sub} · rate unavailable`}
              right={pct(s.rate)}
              rightSub="yearly"
              on={selected === s.id}
              onClick={() => pick(s.id)}
              data-test="source"
              data-id={s.id}
            />
          ))}
        </Rows>
      )}

      {sel && (
        <>
          <KV
            rows={[
              ["Place", sel.name],
              ["Rate", pct(sel.rate)],
              [
                "You have there",
                `${formatUnits(assets, 6)} USDC`,
              ],
            ]}
          />
          <p className="fine">
            Deposited <b data-test="position">{formatUnits(assets, 6)} USDC</b>
          </p>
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
            onPill={() => {
              setAmt(formatUnits(assets, 6));
              setAll(true);
              setMsg(null);
            }}
            data-test="amount"
          />
          {amountKnown && (depProblem || wdProblem) && (
            <p className="err">{depProblem ?? wdProblem}</p>
          )}
          {all && <p className="fine">Max: the whole position will come back out.</p>}
          <Go onClick={deposit} busy={busy} disabled={!!depProblem} data-test="deposit">
            Deposit
          </Go>
          <White onClick={withdraw} data-test="withdraw">
            {busy ? "Sign in your wallet…" : "Withdraw"}
          </White>
        </>
      )}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}
