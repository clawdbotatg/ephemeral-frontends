import { useState } from "react";
import {
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  parseUnits,
  type Address,
  type Hex,
} from "viem";
import { useReadContract } from "wagmi";
import { Box, Gate, Go, Only, Result, Row, Rows, KV } from "./ui";
import { errText, send } from "./tx";

const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"; // Base native USDC, 6 decimals

// Verified to exist on this network: Morpho Blue (the lending primitive).
// NOT an ERC-4626 vault, so it is not listed below.
export const MORPHO_BLUE: Address = "0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb";

// ── Vault list ───────────────────────────────────────────────────────────────
// EMPTY ON PURPOSE. Morpho vaults are curated off chain; there is no registry
// contract on this network that I could read, and every candidate address I
// probed returned "no contract". Rather than ship addresses I could not verify,
// this stays empty and the UI says so.
//
// Fill each entry with an address confirmed by `code` + `name()` + `asset()`
// + `decimals()` on THIS chain, and an `apy` from the vault's own metadata:
//   { address: "0x…", label: "Vault name", apy: 4.21 }
type VaultEntry = { address: Address; label: string; apy: number };
const VAULTS: VaultEntry[] = [];

// Minimal ERC-4626 ABI.
const vaultAbi = [
  { type: "function", name: "name", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { type: "function", name: "asset", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "convertToAssets", stateMutability: "view", inputs: [{ type: "uint256" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "totalAssets", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "deposit", stateMutability: "nonpayable", inputs: [{ type: "uint256" }, { type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "withdraw", stateMutability: "nonpayable", inputs: [{ type: "uint256" }, { type: "address" }, { type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "redeem", stateMutability: "nonpayable", inputs: [{ type: "uint256" }, { type: "address" }, { type: "address" }], outputs: [{ type: "uint256" }] },
] as const;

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
  const bal = useReadContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [safe],
  });

  const [picked, setPicked] = useState<Address | null>(null);
  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const have = bal.data ?? 0n;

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
  if (amt.trim() !== "") {
    try {
      amount = parseUnits(amt.trim(), 6);
    } catch {
      amtError = "Enter a valid amount.";
    }
  }

  let problem: string | null = null;
  if (!picked) problem = "Pick a vault.";
  else if (amtError) problem = amtError;
  else if (amount <= 0n && !all) problem = "Enter an amount.";
  else if (!all && amount > position) problem = "Not enough in this vault.";

  const canDeposit = !problem && !all;
  const canWithdraw = picked !== null && position > 0n && !busy && (all || (!problem && amount > 0n));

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
      // Exact amount, approve + deposit in ONE wallet request.
      await send([
        { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [picked, amount] }) },
        { to: picked, data: encodeFunctionData({ abi: vaultAbi, functionName: "deposit", args: [amount, safe] }) },
      ]);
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
    if (!picked) return;
    if (!all && (amount <= 0n || amount > position)) return;
    setBusy(true);
    setMsg(null);
    try {
      // Max: redeem the whole share balance read just now, so nothing is left behind.
      const data = all
        ? encodeFunctionData({ abi: vaultAbi, functionName: "redeem", args: [shares, safe, safe] })
        : encodeFunctionData({ abi: vaultAbi, functionName: "withdraw", args: [amount, safe, safe] });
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
        You have <b data-test="wallet-balance">{formatUnits(have, 6)} USDC</b>
      </p>

      <h2>Vaults</h2>
      {VAULTS.length === 0 ? (
        <p className="err">
          No vaults configured. Vault addresses are curated off chain and I could not verify any on this
          network, so none are listed. Add verified addresses to <code>VAULTS</code>.
        </p>
      ) : (
        <Rows>
          {VAULTS.map((v) => (
            <Row
              key={v.address}
              title={v.label}
              right={`${v.apy.toFixed(2)}%`}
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
          <KV rows={[["Vault", formatUnits(position, 6) + " USDC deposited"]]} />
          <p className="fine">
            In this vault: <b data-test="position">{formatUnits(position, 6)} USDC</b>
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
              // Max fills with the whole deposited position, not the wallet balance.
              setAmt(formatUnits(position, 6));
              setAll(true);
            }}
            data-test="amount"
          />

          <div style={{ display: "flex", gap: 8 }}>
            <Go onClick={deposit} busy={busy} disabled={!canDeposit} data-test="deposit">
              Deposit
            </Go>
            <Go onClick={withdraw} busy={busy} disabled={!canWithdraw} data-test="withdraw">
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
