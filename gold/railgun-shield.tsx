// Railgun without the SDK: keys, 0zk address, shield request, reading shields back.
import { blake512 } from "@noble/hashes/blake1";
import { sha256, sha512 } from "@noble/hashes/sha2";
import { hmac } from "@noble/hashes/hmac";
import { bytesToHex, hexToBytes, concatBytes, randomBytes, utf8ToBytes } from "@noble/hashes/utils";
import { ed25519 } from "@noble/curves/ed25519";
import { babyjubjub } from "@noble/curves/misc";
import { gcm, ctr } from "@noble/ciphers/aes";
import { bech32m } from "@scure/base";
import { generateMnemonic, mnemonicToSeedSync } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english";
import { poseidon1, poseidon2, poseidon3 } from "poseidon-lite";

const big = (b: Uint8Array) => BigInt("0x" + bytesToHex(b));
const b32 = (n: bigint) => hexToBytes(n.toString(16).padStart(64, "0"));
const BASE8 = babyjubjub.ExtendedPoint.fromAffine({
  x: 5299619240641551281634865583518297030282874472190772894086521144482721001553n,
  y: 16950150798460657717958625567821834550301663161624707787222815936182638968203n,
});

function node(seed: Uint8Array, path: number[]) {
  let I = hmac(sha512, utf8ToBytes("babyjubjub seed"), seed);
  for (const i of path) {
    const idx = new Uint8Array(4);
    new DataView(idx.buffer).setUint32(0, i + 0x80000000);
    I = hmac(sha512, I.slice(32), concatBytes(new Uint8Array([0]), I.slice(0, 32), idx));
  }
  return I.slice(0, 32);
}

export const newMnemonic = () => generateMnemonic(wordlist);

export type Zk = { address: string; masterPublicKey: bigint; viewPriv: Uint8Array; viewPub: Uint8Array };
export function wallet(mnemonic: string): Zk {
  const seed = mnemonicToSeedSync(mnemonic);
  const spendPriv = node(seed, [44, 1984, 0, 0, 0]), viewPriv = node(seed, [420, 1984, 0, 0, 0]);
  const h = blake512(spendPriv).slice(0, 32);
  h[0] &= 0xf8; h[31] &= 0x7f; h[31] |= 0x40;
  const A = BASE8.multiply(big(h.slice().reverse()) >> 3n).toAffine();
  const viewPub = ed25519.getPublicKey(viewPriv);
  const masterPublicKey = poseidon3([A.x, A.y, poseidon1([big(viewPriv)])]);
  const networkId = hexToBytes("ffffffffffffffff").map((b: number, i: number) => b ^ (utf8ToBytes("railgun")[i] ?? 0));
  const address = bech32m.encode("0zk", bech32m.toWords(concatBytes(new Uint8Array([1]), b32(masterPublicKey), networkId, viewPub)), 127);
  return { address, masterPublicKey, viewPriv, viewPub };
}

// the key both sides can make: sha256(theirPublic * myScalar)
function shared(priv: Uint8Array, pub: Uint8Array) {
  const h = sha512(priv).slice(0, 32);
  h[0] &= 0xf8; h[31] &= 0x7f; h[31] |= 0x40;
  const s = big(h.slice().reverse()) % ed25519.CURVE.n;
  return sha256(ed25519.ExtendedPoint.fromHex(pub).multiply(s).toRawBytes());
}

/** One entry for RailgunSmartWallet.shield(requests). value is in the token's smallest unit. */
export function shieldRequest(w: Zk, token: `0x${string}`, value: bigint) {
  const random = randomBytes(16), shieldPriv = randomBytes(32), iv = randomBytes(16), iv2 = randomBytes(16);
  const sealed = gcm(shared(shieldPriv, w.viewPub), iv).encrypt(random); // 16 data + 16 tag
  const receiver = ctr(shieldPriv, iv2).encrypt(w.viewPub);
  const hex = (b: Uint8Array) => ("0x" + bytesToHex(b)) as `0x${string}`;
  return {
    preimage: { npk: hex(b32(poseidon2([w.masterPublicKey, big(random)]))), token: { tokenType: 0, tokenAddress: token, tokenSubID: 0n }, value },
    ciphertext: { encryptedBundle: [hex(concatBytes(iv, sealed.slice(16))), hex(concatBytes(sealed.slice(0, 16), iv2)), hex(receiver)] as const, shieldKey: hex(ed25519.getPublicKey(shieldPriv)) },
  };
}

/** Is this commitment from a Shield event ours? commitment = args.commitments[i], ciphertext = args.shieldCiphertext[i]. */
export function isMine(w: Zk, commitment: { npk: string }, ciphertext: { encryptedBundle: readonly string[]; shieldKey: string }) {
  try {
    const b0 = hexToBytes(ciphertext.encryptedBundle[0].slice(2)), b1 = hexToBytes(ciphertext.encryptedBundle[1].slice(2));
    const random = gcm(shared(w.viewPriv, hexToBytes(ciphertext.shieldKey.slice(2))), b0.slice(0, 16)).decrypt(concatBytes(b1.slice(0, 16), b0.slice(16)));
    return "0x" + bytesToHex(b32(poseidon2([w.masterPublicKey, big(random)]))) === commitment.npk.toLowerCase();
  } catch { return false; }
}

// ───────────────────────── the app ─────────────────────────
import { useEffect, useState } from "react";
import { encodeFunctionData, formatEther, parseAbi, parseEther, type Address } from "viem";
import { useBalance } from "wagmi";
import { Box, Gate, Go, Only, Result } from "./ui";
import { errText, send, useClient } from "./tx";

const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const RAILGUN: Address = "0xFA7093CDD9EE6932B4eb2c9e1cde7CE00B1FA4b9";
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
  return <Gate title="Railgun">{({ address, chainId }) => (chainId === 1 ? <Shield safe={address} /> : <Only app="Railgun" nets={[1]} />)}</Gate>;
}

function Shield({ safe }: { safe: Address }) {
  const client = useClient();
  const eth = useBalance({ address: safe });
  const [zk, setZk] = useState<{ w: Zk; from: bigint } | null>(null);
  const [priv, setPriv] = useState<bigint | null>(null);
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text?: string } | null>(null);

  // the Railgun wallet lives in this browser: made once, the same after a reload
  useEffect(() => {
    (async () => {
      const key = "railgun-wallet:" + safe.toLowerCase();
      let saved = JSON.parse(localStorage.getItem(key) || "null") as { mnemonic: string; from: string } | null;
      if (!saved) {
        saved = { mnemonic: newMnemonic(), from: (await client.getBlockNumber()).toString() };
        localStorage.setItem(key, JSON.stringify(saved));
      }
      setZk({ w: wallet(saved.mnemonic), from: BigInt(saved.from) });
    })();
  }, [safe, client]);

  // Private balance = Shield events (from the block this wallet was created) that isMine() accepts.
  async function scan(z = zk) {
    if (!z) return;
    const logs = await client.getContractEvents({ address: RAILGUN, abi, eventName: "Shield", fromBlock: z.from, toBlock: "latest" });
    let sum = 0n;
    for (const l of logs)
      l.args.commitments?.forEach((c, i) => {
        const ct = l.args.shieldCiphertext?.[i];
        if (ct && c.token.tokenAddress.toLowerCase() === WETH.toLowerCase() && isMine(z.w, c, ct)) sum += c.value;
      });
    setPriv(sum);
  }
  useEffect(() => {
    scan().catch(() => setPriv(0n));
  }, [zk]);

  let amount = 0n;
  try {
    amount = parseEther(amt);
  } catch {}
  const have = eth.data?.value ?? 0n;

  async function go() {
    if (!zk) return;
    setBusy(true);
    setMsg(null);
    try {
      await send([
        { to: WETH, data: encodeFunctionData({ abi, functionName: "deposit" }), value: amount },
        { to: WETH, data: encodeFunctionData({ abi, functionName: "approve", args: [RAILGUN, amount] }) },
        { to: RAILGUN, data: encodeFunctionData({ abi, functionName: "shield", args: [[shieldRequest(zk.w, WETH, amount)]] }) },
      ]);
      setMsg({ ok: true, text: `Shielded ${amt} ETH.` });
      await Promise.all([eth.refetch(), scan()]);
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <p className="fine">
        <b data-test="eth-balance">{formatEther(have)} ETH</b> in the wallet
      </p>
      <p className="fine" style={{ wordBreak: "break-all" }}>
        Your Railgun address: <b data-test="zk-address">{zk?.w.address ?? "…"}</b>
      </p>
      <p className="fine">
        Private balance: <b data-test="private-balance">{priv === null ? "…" : formatEther(priv)} WETH</b>
      </p>
      <Box placeholder="0.0" inputMode="decimal" value={amt} onChange={e => setAmt(e.target.value)} data-test="amount" />
      <Go onClick={go} busy={busy} disabled={busy || !zk || amount <= 0n || amount > have} data-test="shield">
        Shield
      </Go>
      <div data-test="result">
        <Result msg={msg} />
      </div>
    </div>
  );
}
