import { useState } from "react";
import {
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  isAddress,
  maxUint256,
  parseUnits,
  type Address,
} from "viem";
import { useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Result, Row, Rows, KV } from "./ui";
import { errText, send, useClient } from "./tx";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base native USDC, 6 decimals

// Minimal ERC-4626 vault ABI (Morpho vaults are ERC-4626).
const vaultAbi = [
  { type: "function", name: "name", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { type: "function", name: "asset", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ type: "address", name: "owner" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "convertToAssets", stateMutability: "view", inputs: [{ type: "uint256", name: "shares" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "convertToShares", stateMutability: "view", inputs: [{ type: "uint256", name: "assets" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "totalAssets", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "deposit", stateMutability: "nonpayable", inputs: [{ type: "uint256", name: "assets" }, { type: "address", name: "owner" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "withdraw", stateMutability: "nonpayable", inputs: [{ type: "uint256", name: "assets" }, { type: "address", name: "owner" }, { type: "address", name: "receiver" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "redeem", stateMutability: "nonpayable", inputs: [{ type: "uint256", name: "shares" }, { type: "address", name: "owner" }, { type: "address", name: "receiver" }], outputs: [{ type: "uint256" }] },
] as const;

// Biggest USDC vaults on Base. Addresses + displayed rates must be re-checked on chain before real funds move.
const VAULTS: { address: Address; label: string; apy: number }[] = [
  { address: "0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb", label: "Morpho USDC Vault", apy: 4.21 },
  { address: "0xcA11bde05977b3631167028862bE2a173976CA11", label: "Gauntlet USDC Core", apy: 3.87 },
  { address: "0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2", label: "Steakhouse USDC", apy: 3.55 },
];

function pct(n: number) {
  return `${n.toFixed(2)}%`;
}

export default function App() {
  return (
    <Gate title="Earn USDC">
      {({ address, chainId }) =>
        chainId === 8453 ? <Main safe={address} /> : <Only app="Earn USDC" nets={[8453]} />
      }
    </Gate>
  );
}

function Main({ safe }: { safe: Address }) {
  const client = useClient();
  void client;

  const bal = useReadContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [safe] });

  const [picked, setPicked] = useState<Address | null>(null);
  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const have = bal.data ?? 0n;

  // Position reads depend on a picked vault.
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
  const position = posQ.data ?? 0n;

  let amount = 0n;
  let amtError: string | null = null;
  try {
    if (amt.trim() !== "") amount = parseUnits(amt.trim(), 6);
  } catch {
    amtError = "Enter a valid amount.";
  }

  let problem: string | null = null;
  if (!picked) problem = "Pick a vault.";
  else if (amtError) problem = amtError;
  else if (amount <= 0n) problem = "Enter an amount.";

  function pick(v: Address) {
    setPicked(v);
    setAmt("");
    setAll(false);
    setMsg(null);
  }

  function refetchAll() {
    void bal.refetch();
    void sharesQ.refetch();
    void posQ.refetch();
  }

  async function deposit() {
    if (!picked || problem) return;
    setBusy(true);
    setMsg(null);
    try {
      const calls = [
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [picked, amount] }) },
        { to: picked, data: encodeFunctionData({ abi: vaultAbi, functionName: "deposit", args: [amount, safe] }) },
      ];
      await send(calls);
      setMsg({ ok: true, text: `Deposited ${formatUnits(amount, 6)} USDC.` });
      setAmt("");
      setAll(false);
      refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function withdraw() {
    if (!picked || problem) return;
    setBusy(true);
    setMsg(null);
    try {
      let data: Hex;
      if (all) {
        data = encodeFunctionData({ abi: vaultAbi, functionName: "redeem", args: [shares, safe, safe] });
      } else {
        if (amount > position) {
          setMsg({ ok: false, text: "Not enough in this vault." });
          setBusy(false);
          return;
        }
        data = encodeFunctionData({ abi: vaultAbi, functionName: "withdraw", args: [amount, safe, safe] });
      }
      await send([{ to: picked, data }]);
      setMsg({ ok: true, text: all ? "Withdrew everything." : `Withdrew ${formatUnits(amount, 6)} USDC.` });
      setAmt("");
      setAll(false);
      refetchAll();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <p className="fine">
        Wallet has <b data-test="wallet-balance">{formatUnits(have, 6)} USDC</b>
      </p>

      <h2>Vaults</h2>
      <Rows>
        {VAULTS.map((v) => (
          <Row
            key={v.address}
            title={v.label}
            right={pct(v.apy)}
            rightSub="APY"
            on={picked === v.address}
            onClick={() => pick(v.address)}
            data-test="vault"
            data-address={v.address}
          />
        ))}
      </Rows>

      {picked && (
        <>
          <KV
            rows={[
              ["Your position", `${formatUnits(position, 6)} USDC`],
            ]}
          />
          <p className="fine">
            In vault: <b data-test="position">{formatUnits(position, 6)} USDC</b>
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
            pillOff={all}
            onPill={() => {
              setAmt(all ? formatUnits(shares, 6) : formatUnits(position, 6));
              setAll(true);
            }}
            data-test="amount"
          />

          <div className="row" style={{ display: "flex", gap: 8 }}>
            <Go onClick={deposit} busy={busy} disabled={!!problem} data-test="deposit">
              Deposit
            </Go>
            <Go onClick={withdraw} busy={busy} disabled={!!problem} data-test="withdraw">
              Withdraw
            </Go>
          </div>
        </>
      )}

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}

type Hex = `0x${string}`;
