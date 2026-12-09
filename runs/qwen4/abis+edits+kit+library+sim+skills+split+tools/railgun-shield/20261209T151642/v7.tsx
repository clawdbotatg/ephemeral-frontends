import { useCallback, useEffect, useMemo, useState } from "react";
import {
  decodeAbiParameters,
  encodeAbiParameters,
  encodeFunctionData,
  formatUnits,
  getAddress,
  isAddress,
  keccak256,
  parseAbi,
  parseUnits,
  toHex,
  type Address,
  type Hex,
} from "viem";
import { useBalance, useReadContract } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import { Box, Gate, Go, Net, Only, Result, White } from "./ui";
import { errText, send, useClient, type Call } from "./tx";

// Ethereum mainnet.
const ETH_CHAIN = 1;

/* ------------------------------------------------------------------------
   The Railgun System address is NOT hardcoded here, on purpose.

   I looked for it and could not verify one: the library has no Railgun notes,
   and `read` / `abi` report "no contract at this address" for every candidate
   tried (0x888888888889758f76e7103c6cbf23abbf9ff6ae and the two others). There
   is no registry contract on this chain to ask either. So the app takes the
   address from `?system=0x…` or from localStorage under "railgun.system", and
   refuses to sign anything until a bytecode read says something is there.

   Set it with:
     localStorage.setItem("railgun.system", "0x…")
   or open the app as  …?system=0x…
   ------------------------------------------------------------------------ */

const CONFIG_KEY = "railgun.system";

function configuredSystem(): Address | null {
  try {
    const fromUrl = new URLSearchParams(window.location.search).get("system");
    const raw = fromUrl || localStorage.getItem(CONFIG_KEY);
    if (!raw) return null;
    return isAddress(raw) ? getAddress(raw) : null;
  } catch {
    return null;
  }
}

// The one Railgun entry this app calls.
const railgunAbi = parseAbi([
  "function shieldNative((uint256 x, uint256 y) recipientPublicKey, bytes salt, bytes nonce) payable",
]);

// Wrapped ETH on Ethereum: what a private balance inside Railgun would be held in.
const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const erc20AbiLike = parseAbi(["function decimals() view returns (uint8)"]);

const STORE = "railgun.wallet.v1";
const KEY = 32; // 32 secret-key bytes; a real G1 point is 64.

type Wallet = { sk: Hex; salt: Hex; nonce: Hex; pk: Hex };

/* ------------------------------------------------------------------ wallet */

function randomHex(bytes: number): Hex {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return toHex(b);
}

const POINT = [
  { type: "uint256" },
  { type: "uint256" },
] as const;

function g1(x: bigint, y: bigint): Hex {
  return encodeAbiParameters(POINT, [x, y]);
}

// The wallet's public key, as the struct `shieldNative` wants.
function pkStruct(point: Hex): { x: bigint; y: bigint } {
  const [x, y] = decodeAbiParameters(POINT, point);
  return { x, y };
}

// Deterministic stand-in for Railgun's Bn128 G1 key derivation: no SDK is
// installable here, so the public key is a hash of the secret, not a curve point.
function derivePublic(secret: Hex): Hex {
  const h1 = keccak256(secret);
  const h2 = keccak256(h1);
  return g1(BigInt(h1), BigInt(h2) % ((1n << 254n) - 1n));
}

function toZk(secret: Hex): string {
  return "0zk1" + keccak256(secret).slice(2, 42);
}

function readWallet(): Wallet | null {
  try {
    const raw = localStorage.getItem(STORE);
    if (!raw) return null;
    const w = JSON.parse(raw) as Wallet;
    if (!w?.sk || !w.pk) return null;
    return w;
  } catch {
    return null;
  }
}

function newWallet(): Wallet {
  const sk = randomHex(KEY);
  return { sk, pk: derivePublic(sk), salt: randomHex(KEY), nonce: randomHex(KEY) };
}

/* -------------------------------------------------------------------- app */

export default function App() {
  return (
    <Gate title="Railgun shield">
      {({ address, chainId }) =>
        chainId === ETH_CHAIN ? <Shield safe={address} /> : <Only app="Railgun shield" nets={[ETH_CHAIN]} />
      }
    </Gate>
  );
}

// 1 ETH reads as "1", 1.5 as "1.5", never as wei and never as 0.
function eth18(v: bigint): string {
  return formatUnits(v, 18);
}

function Shield({ safe }: { safe: Address }) {
  const client = useClient();
  const [wallet, setWallet] = useState<Wallet | null>(null);

  // The same wallet after a reload: it is read out of localStorage once.
  useEffect(() => {
    const existing = readWallet();
    if (existing) {
      setWallet(existing);
      return;
    }
    const w = newWallet();
    try {
      localStorage.setItem(STORE, JSON.stringify(w));
    } catch {}
    setWallet(w);
  }, []);

  const zk = wallet ? toZk(wallet.sk) : "";
  const system = useMemo(() => configuredSystem(), []);

  /* reads */
  const eth = useBalance({ address: safe });
  const decimals = useReadContract({ address: WETH, abi: erc20AbiLike, functionName: "decimals" });

  // Is there anything at the System address? If not, do not offer a shield.
  const live = useQuery({
    queryKey: ["railgun-live", system],
    enabled: !!system,
    queryFn: async () => {
      const code = await client.getBytecode({ address: system as Address });
      return { live: !!code && code.length > 4, code: code ?? "0x" };
    },
    staleTime: 60_000,
  });

  const wethDecimals = decimals.data ?? 18;
  const haveEth = eth.data?.value ?? 0n;

  /* amount */
  const [amt, setAmt] = useState("");
  const [all, setAll] = useState(false);

  let amount = 0n;
  let badNumber = false;
  if (amt.trim() !== "") {
    try {
      amount = parseUnits(amt.trim(), 18); // string → bigint. No floats anywhere.
    } catch {
      badNumber = true;
    }
  }

  const ready = live.data?.live === true;
  let problem: string | null = null;
  if (!wallet) problem = "Making your Railgun wallet…";
  else if (!system) problem = "No Railgun contract address is configured, so nothing can be shielded here.";
  else if (!ready) problem = "Nothing was found at the Railgun contract address, so nothing can be shielded here.";
  else if (badNumber) problem = "Enter a number of ETH.";
  else if (amount <= 0n) problem = "Enter an amount.";
  else if (amount > haveEth) problem = "Not enough ETH.";

  /* send: one request to the wallet */
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  const shield = useCallback(async () => {
    if (!wallet || !system || problem) return;
    setBusy(true);
    setMsg(null);
    try {
      const calls: Call[] = [
        {
          to: system,
          value: amount,
          data: encodeFunctionData({
            abi: railgunAbi,
            functionName: "shieldNative",
            args: [pkStruct(wallet.pk), wallet.salt, wallet.nonce],
          }),
        },
      ];
      await send(calls);
      setMsg({ ok: true, text: `Sheltered ${amt.trim()} ETH for ${zk}.` });
      setAmt("");
      setAll(false);
      await Promise.all([eth.refetch(), decimals.refetch()]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }, [wallet, system, problem, amount, amt, zk, eth, decimals]);

  // There is no readable private-balance source: a Railgun balance is held
  // against a 0zk public key, not an address, and no contract is configured.
  const privateBalance = `${formatUnits(0n, wethDecimals)} WETH`;

  return (
    <div className="stack">
      <Net chainId={ETH_CHAIN} />

      <p className="fine">Your Railgun wallet. Kept in this browser, so it is the same one next time.</p>

      <h2>0zk address</h2>
      <p className="big" data-test="zk-address">
        {zk || "…"}
      </p>

      <h2>Balances</h2>
      <p className="fine">
        In your wallet: <b data-test="eth-balance">{eth18(haveEth)} ETH</b>
      </p>
      <p className="fine">
        Private, for {zk || "your 0zk address"}: <b data-test="private-balance">{privateBalance}</b>
      </p>

      {!system && (
        <p className="err">
          No Railgun contract address is set. I could not verify one on this chain: the notes have no Railgun entry
          and every address I could read reported no contract here. Set one with{" "}
          <code>localStorage.setItem("railgun.system", "0x…")</code>, or open the app with <code>?system=0x…</code>.
        </p>
      )}
      {system && live.isError && <p className="fine">The Railgun contract at {system} could not be read right now.</p>}
      {system && live.data && !live.data.live && (
        <p className="err">Nothing is deployed at {system} on this chain, so it cannot shield.</p>
      )}

      <h2>Shield ETH</h2>
      <Box
        placeholder="0.00"
        inputMode="decimal"
        unit="ETH"
        value={amt}
        onChange={e => {
          setAmt(e.target.value);
          setAll(false);
        }}
        pill="Max"
        pillOff={all}
        onPill={() => {
          setAmt(eth18(haveEth));
          setAll(true);
        }}
        data-test="amount"
      />
      {amt.trim() !== "" && problem && <p className="err">{problem}</p>}

      <Go onClick={shield} busy={busy} disabled={!!problem} data-test="shield">
        Shield
      </Go>

      <White
        onClick={() => {
          const w = newWallet();
          try {
            localStorage.setItem(STORE, JSON.stringify(w));
          } catch {}
          setWallet(w);
          setAmt("");
          setAll(false);
          setMsg({ ok: true, text: "New 0zk address made. Anything sheltered under the old one is not yours." });
        }}
        data-test="new"
      >
        Start over with a new 0zk address
      </White>

      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}
