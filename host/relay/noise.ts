/**
 * The two Noise handshakes the relay link uses (relay/PROTOCOL.md section 5):
 * IK for a phone this machine knows, IKpsk1 for one that scanned a code.
 * https://noiseprotocol.org/noise.html, revision 34. The primitives are
 * Node's own; only the order they are applied in is written here, and
 * noise.test.ts checks it against published vectors.
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
} from "node:crypto";

export type KeyPair = { publicKey: Buffer; privateKey: Buffer };
export type HandshakeMode = "known" | "code";
export type HandshakeOptions = {
  mode: HandshakeMode;
  prologue: Buffer;
  local: KeyPair;
  /** The code secret; "code" mode only. */
  psk?: Buffer;
  /** Tests only: a fixed ephemeral key makes the output repeatable. */
  ephemeral?: KeyPair;
};
/** One cipher per direction, each with its own counter. */
export type Sealed = { seal(plain: Buffer): Buffer; open(record: Buffer): Buffer };

const KEY_BYTES = 32;
const TAG_BYTES = 16;
const NAMES: Record<HandshakeMode, string> = {
  known: "Noise_IK_25519_ChaChaPoly_SHA256",
  code: "Noise_IKpsk1_25519_ChaChaPoly_SHA256",
};
const PRIVATE_DER = Buffer.from("302e020100300506032b656e04220420", "hex");
const PUBLIC_DER = Buffer.from("302a300506032b656e032100", "hex");
const EMPTY = Buffer.alloc(0);

function privateKey(raw: Buffer) {
  return createPrivateKey({ key: Buffer.concat([PRIVATE_DER, raw]), format: "der", type: "pkcs8" });
}

function publicKey(raw: Buffer) {
  return createPublicKey({ key: Buffer.concat([PUBLIC_DER, raw]), format: "der", type: "spki" });
}

export function newKeyPair(): KeyPair {
  const pair = generateKeyPairSync("x25519");
  return {
    publicKey: pair.publicKey.export({ format: "der", type: "spki" }).subarray(-KEY_BYTES),
    privateKey: pair.privateKey.export({ format: "der", type: "pkcs8" }).subarray(-KEY_BYTES),
  };
}

export function keyPairOf(raw: Buffer): KeyPair {
  if (raw.length !== KEY_BYTES) throw new Error("Invalid key");
  const publicDer = createPublicKey(privateKey(raw)).export({ format: "der", type: "spki" });
  return { publicKey: publicDer.subarray(-KEY_BYTES), privateKey: raw };
}

function agree(local: KeyPair, remote: Buffer): Buffer {
  const shared = diffieHellman({ privateKey: privateKey(local.privateKey), publicKey: publicKey(remote) });
  // A low-order public key gives a shared secret everyone knows.
  if (shared.every((byte) => byte === 0)) throw new Error("Invalid public key");
  return shared;
}

function hmac(key: Buffer, ...parts: Buffer[]): Buffer {
  const mac = createHmac("sha256", key);
  for (const part of parts) mac.update(part);
  return mac.digest();
}

/** Noise's HKDF: 2 or 3 outputs. */
function derive(chain: Buffer, input: Buffer): [Buffer, Buffer, Buffer] {
  const temporary = hmac(chain, input);
  const first = hmac(temporary, Buffer.from([1]));
  const second = hmac(temporary, first, Buffer.from([2]));
  return [first, second, hmac(temporary, second, Buffer.from([3]))];
}

class Cipher {
  private used = 0;

  constructor(private readonly key: Buffer) {}

  private nonce(): Buffer {
    const nonce = Buffer.alloc(12);
    nonce.writeBigUInt64LE(BigInt(this.used), 4);
    return nonce;
  }

  seal(plain: Buffer, associated = EMPTY): Buffer {
    const cipher = createCipheriv("chacha20-poly1305", this.key, this.nonce(), { authTagLength: TAG_BYTES });
    cipher.setAAD(associated, { plaintextLength: plain.length });
    const sealed = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
    this.used++;
    return sealed;
  }

  open(sealed: Buffer, associated = EMPTY): Buffer {
    if (sealed.length < TAG_BYTES) throw new Error("Sealed record is too short");
    const body = sealed.subarray(0, -TAG_BYTES);
    const cipher = createDecipheriv("chacha20-poly1305", this.key, this.nonce(), { authTagLength: TAG_BYTES });
    cipher.setAAD(associated, { plaintextLength: body.length });
    cipher.setAuthTag(sealed.subarray(-TAG_BYTES));
    const plain = Buffer.concat([cipher.update(body), cipher.final()]);
    this.used++;
    return plain;
  }
}

/** Noise's symmetric state, kept through the handshake. */
class Transcript {
  hash: Buffer;
  private chain: Buffer;
  private cipher: Cipher | undefined;

  constructor(options: HandshakeOptions, machineKey: Buffer) {
    const name = Buffer.from(NAMES[options.mode]);
    this.hash = name.length <= KEY_BYTES
      ? Buffer.concat([name, Buffer.alloc(KEY_BYTES - name.length)])
      : createHash("sha256").update(name).digest();
    this.chain = this.hash;
    this.add(options.prologue);
    this.add(machineKey);
  }

  add(data: Buffer): void {
    this.hash = createHash("sha256").update(this.hash).update(data).digest();
  }

  mix(secret: Buffer): void {
    const [chain, key] = derive(this.chain, secret);
    this.chain = chain;
    this.cipher = new Cipher(key);
  }

  mixCode(psk: Buffer): void {
    const [chain, hashed, key] = derive(this.chain, psk);
    this.chain = chain;
    this.add(hashed);
    this.cipher = new Cipher(key);
  }

  /** The "e" step. With a code the ephemeral key also goes into the key chain. */
  ephemeral(key: Buffer, mode: HandshakeMode): void {
    this.add(key);
    if (mode === "code") this.mix(key);
  }

  seal(plain: Buffer): Buffer {
    const sealed = this.cipher!.seal(plain, this.hash);
    this.add(sealed);
    return sealed;
  }

  open(sealed: Buffer): Buffer {
    const plain = this.cipher!.open(sealed, this.hash);
    this.add(sealed);
    return plain;
  }

  /** The phone seals with the first key, the machine with the second. */
  split(side: "phone" | "machine"): Sealed {
    const [first, second] = derive(this.chain, EMPTY).map((key) => new Cipher(key));
    const [out, incoming] = side === "phone" ? [first, second] : [second, first];
    return { seal: (plain) => out.seal(plain), open: (record) => incoming.open(record) };
  }
}

function codeOf(options: HandshakeOptions): Buffer | undefined {
  if (options.mode === "known") return undefined;
  if (options.psk?.length !== KEY_BYTES) throw new Error("Invalid code secret");
  return options.psk;
}

/** The phone's side. The engine only uses it in tests; the app has its own. */
export function startHandshake(options: HandshakeOptions, machineKey: Buffer, payload: Buffer) {
  const code = codeOf(options);
  const transcript = new Transcript(options, machineKey);
  const ephemeral = options.ephemeral ?? newKeyPair();
  transcript.ephemeral(ephemeral.publicKey, options.mode);
  transcript.mix(agree(ephemeral, machineKey));
  const identity = transcript.seal(options.local.publicKey);
  transcript.mix(agree(options.local, machineKey));
  if (code) transcript.mixCode(code);
  const message = Buffer.concat([ephemeral.publicKey, identity, transcript.seal(payload)]);
  return {
    message,
    finish(answer: Buffer): { payload: Buffer; sealed: Sealed; hash: Buffer } {
      if (answer.length < KEY_BYTES + TAG_BYTES) throw new Error("Handshake answer is too short");
      const remote = answer.subarray(0, KEY_BYTES);
      transcript.ephemeral(remote, options.mode);
      transcript.mix(agree(ephemeral, remote));
      transcript.mix(agree(options.local, remote));
      const opened = transcript.open(answer.subarray(KEY_BYTES));
      return { payload: opened, sealed: transcript.split("phone"), hash: transcript.hash };
    },
  };
}

/**
 * The machine's side. Throws when the message was not made for this machine
 * (or, with a code, by someone who has it). `phoneKey` is proven only once the
 * phone's first sealed record opens: message 1 can be a replay.
 */
export function answerHandshake(options: HandshakeOptions, message: Buffer) {
  const code = codeOf(options);
  if (message.length < KEY_BYTES + KEY_BYTES + TAG_BYTES + TAG_BYTES) throw new Error("Handshake is too short");
  const transcript = new Transcript(options, options.local.publicKey);
  const remote = message.subarray(0, KEY_BYTES);
  transcript.ephemeral(remote, options.mode);
  transcript.mix(agree(options.local, remote));
  const split = KEY_BYTES + KEY_BYTES + TAG_BYTES;
  const phoneKey = transcript.open(message.subarray(KEY_BYTES, split));
  transcript.mix(agree(options.local, phoneKey));
  if (code) transcript.mixCode(code);
  const payload = transcript.open(message.subarray(split));
  return {
    phoneKey,
    payload,
    reply(answer: Buffer): { message: Buffer; sealed: Sealed; hash: Buffer } {
      const ephemeral = options.ephemeral ?? newKeyPair();
      transcript.ephemeral(ephemeral.publicKey, options.mode);
      transcript.mix(agree(ephemeral, remote));
      transcript.mix(agree(ephemeral, phoneKey));
      const sealed = transcript.seal(answer);
      return {
        message: Buffer.concat([ephemeral.publicKey, sealed]),
        sealed: transcript.split("machine"),
        hash: transcript.hash,
      };
    },
  };
}
