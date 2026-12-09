import { useMemo, useState } from "react";
import { encodeFunctionData, formatUnits, parseAbi, type Address } from "viem";
import { useBalance } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import { Box, Gate, Go, KV, Net, Only, Progress, Result, White } from "./ui";
import { errText, send, useClient } from "./tx";
import { newMnemonic, shieldRequest, wallet, isMine, type Zk } from "./railgun";

const RAILGUN: Address = "0xFA7093CDD9EE6932B4eb2c9e1cde7CE00B1FA4b9";
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const FEE_BPS = 25n; // 0.25%

const abi = parseAbi([
  "function deposit() payable",
  "function approve(address spender, uint256 amount) returns (bool)",
  "struct Token { uint8 tokenType; address tokenAddress; uint256 tokenSubID; }",
  "struct Preimage { bytes32 npk; Token token; uint120 value; }",
  "struct Ciphertext { bytes32[3] encryptedBundle; bytes32 shieldKey; }",
  "struct Request { Preimage preimage; Ciphertext ciphertext; }",
  "function shield(Request[] requests)",
  "event Shield(uint256 treeNumber, uint256 startPosition, Preimage[] commitments, Ciphertext[] shieldCiphertext, uint256[] fees)",
]);

export default function App() {
  return (
    <Gate title="Shield">
      {({ address, chainId }) =>
        chainId === 1 ? <Shield safe={address} chainId={chainId} /> : <Only app="Shield" nets={[1]} />
      }
    </Gate>
  );
}

function weiString(s: string): bigint | null {
  const t = s.trim();
  if (t === "" || !/^\d*\.?\d*$/.test(t) || t === ".") return null;
  const [whole, frac] = t.split(".");
  if ((frac ?? "").length > 18) return null;
  const f = (frac ?? "").padEnd(18, "0");
  return BigInt(whole === "" ? "0" : whole) * 10n ** 18n + BigInt(f === "" ? "0" : f);
}

function Shield({ safe, chainId }: { safe: Address; chainId: number }) {
  const client = useClient();
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [showSeed, setShowSeed] = useState(false);
  const [t0] = useState(() => Date.now());
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  // The Railgun wallet is made in this browser and kept there, so it is the same after a reload.
  const made = useQuery({
    queryKey: ["railgun-wallet", safe],
    queryFn: async () => {
      const key = "railgun-wallet:" + safe.toLowerCase();
      const raw = localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw) as { mnemonic: string; from: string };
        if (parsed.mnemonic) return parsed;
      }
      const bn = await client.getBlockNumber();
      const saved = { mnemonic: newMnemonic(), from: bn.toString() };
      localStorage.setItem(key, JSON.stringify(saved));
      return saved;
    },
  });

  const saved = made.data;
  const zk: Zk | null = useMemo(() => (saved ? wallet(saved.mnemonic) : null), [saved]);

  const bal = useBalance({ address: safe });
  const have = bal.data?.value ?? 0n;

  const priv = useQuery({
    queryKey: ["railgun-private", safe, saved?.from ?? "x"],
    enabled: !!saved && !!zk,
    queryFn: async () => {
      if (!saved || !zk) return 0n;
      const logs = await client.getContractEvents({
        address: RAILGUN,
        abi,
        eventName: "Shield",
        fromBlock: BigInt(saved.from),
        toBlock: "latest",
      });
      let sum = 0n;
      for (const l of logs) {
        const cs = l.args.commitments ?? [];
        const cts = l.args.shieldCiphertext ?? [];
        cs.forEach((c, i) => {
          const ct = cts[i];
          if (ct && c.token.tokenAddress.toLowerCase() === WETH.toLowerCase() && isMine(zk, c, ct)) sum += c.value;
        });
      }
      return sum;
    },
  });

  const amount = weiString(amt);
  const gasPad = 1000000000000000n; // 0.0001 ETH left for gas
  let problem: string | null = null;
  if (!zk) problem = made.error ? "Could not set up a Railgun wallet." : "Making your Railgun wallet…";
  else if (amt.trim() === "") problem = "Enter an amount of ETH.";
  else if (amount === null) problem = "Use a number with at most 18 decimals.";
  else if (amount === 0n) problem = "Enter an amount above zero.";
  else if (amount + gasPad > have) problem = have - amount < gasPad ? "Leave a little ETH for gas." : "Not enough ETH.";

  const fee = amount === null ? null : (amount * FEE_BPS) / 10000n;
  const net = amount === null || fee === null ? null : amount - fee;

  async function go() {
    if (!zk || amount === null) return;
    setBusy(true);
    setMsg(null);
    try {
      // Randomness is fresh, so build the request now, at the press of the button.
      const req = shieldRequest(zk, WETH, amount);
      await send([
        { to: WETH, data: encodeFunctionData({ abi, functionName: "deposit" }), value: amount },
        { to: WETH, data: encodeFunctionData({ abi, functionName: "approve", args: [RAILGUN, amount] }) },
        { to: RAILGUN, data: encodeFunctionData({ abi, functionName: "shield", args: [[req]] }) },
      ]);
      setMsg({ ok: true, text: `Shilded ${amt} ETH.` });
      setAmt("");
      await Promise.all([bal.refetch(), priv.refetch()]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  if (made.isPending)
    return (
      <div className="stack">
        <Net chainId={chainId} />
        <Progress startedAt={t0} label="Making your Railgun wallet" ms={3000} />
      </div>
    );

  return (
    <div className="stack">
      <p className="fine">
        Wallet <b data-test="eth-balance">{Number(formatUnits(have, 18)).toFixed(4)} ETH</b> on mainnet
      </p>

      <h2>Your Railgun address</h2>
      <p className="fine" style={{ wordBreak: "break-all" }}>
        <b data-test="zk-address">{zk ? zk.address : "…"}</b>
      </p>
      <White onClick={() => setShowSeed(!showSeed)} data-test="seed">
        {showSeed ? "Hide seed phrase" : "Show seed phrase"}
      </White>
      {showSeed && saved && (
        <p className="fine" style={{ wordBreak: "break-word" }}>
          <b>{saved.mnemonic}</b> — this phrase alone controls the private balance. Anyone with it can spend it. Keep it
          private; there is no recovery.
        </p>
      )}

      <h2>Shield ETH</h2>
      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="ETH"
        value={amt}
        onChange={e => setAmt(e.target.value)}
        data-test="amount"
      />
      {fee !== null && net !== null && amount !== null && amount > 0n && (
        <KV
          rows={[
            ["You shield", `${Number(formatUnits(amount, 18)).toFixed(4)} ETH`],
            ["Railgun fee (0.25%)", `-${Number(formatUnits(fee, 18)).toFixed(6)} WETH`],
            ["Held privately after", `${Number(formatUnits(net, 18)).toFixed(6)} WETH`],
          ]}
        />
      )}
      {problem && amt.trim() !== "" && <p className="err">{problem}</p>}
      <Go onClick={go} busy={busy} disabled={!!problem} data-test="shield">
        Shield
      </Go>

      <h2>Private balance</h2>
      {priv.error ? (
        <p className="err">Could not read your private balance.</p>
      ) : (
        <p className="fine">
          <b data-test="private-balance">{Number(formatUnits(priv.data ?? 0n, 18)).toFixed(6)} WETH</b> inside Railgun
        </p>
      )}
      <p className="fine">
        Scanned from block {saved?.from ?? "…"} forward. It counts what was shielded; private sends and unshields need a
        proof this app does not make.
      </p>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}
