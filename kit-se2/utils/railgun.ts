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
