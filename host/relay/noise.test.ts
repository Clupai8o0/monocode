import { describe, expect, it } from "vitest";
import { answerHandshake, keyPairOf, newKeyPair, startHandshake, type HandshakeMode } from "./noise";
import published from "./noise-vectors.json";

const hex = (value: string) => Buffer.from(value, "hex");
const room = Buffer.from("monocode-relay/1\n1\nroom");

describe("published Noise vectors", () => {
  it.each(published.vectors)("$protocol_name", (vector) => {
    const mode: HandshakeMode = vector.protocol_name.includes("psk1") ? "code" : "known";
    const psk = mode === "code" ? hex((vector as { init_psks: string[] }).init_psks[0]) : undefined;
    const prologue = hex(vector.init_prologue);
    const machine = keyPairOf(hex(vector.resp_static));
    expect(machine.publicKey.toString("hex")).toBe(vector.init_remote_static);
    const [first, second, ...rest] = vector.messages;
    const phone = startHandshake({
      mode, prologue, psk, local: keyPairOf(hex(vector.init_static)), ephemeral: keyPairOf(hex(vector.init_ephemeral)),
    }, machine.publicKey, hex(first.payload));
    expect(phone.message.toString("hex")).toBe(first.ciphertext);
    const answer = answerHandshake({
      mode, prologue, psk, local: machine, ephemeral: keyPairOf(hex(vector.resp_ephemeral)),
    }, phone.message);
    expect(answer.payload.toString("hex")).toBe(first.payload);
    expect(answer.phoneKey).toEqual(keyPairOf(hex(vector.init_static)).publicKey);
    const reply = answer.reply(hex(second.payload));
    expect(reply.message.toString("hex")).toBe(second.ciphertext);
    const done = phone.finish(reply.message);
    expect(done.payload.toString("hex")).toBe(second.payload);
    expect(done.hash.toString("hex")).toBe(vector.handshake_hash);
    expect(reply.hash).toEqual(done.hash);
    expect(rest.length).toBeGreaterThan(2);
    rest.forEach((message, index) => {
      const [from, to] = index % 2 === 0 ? [done.sealed, reply.sealed] : [reply.sealed, done.sealed];
      const record = from.seal(hex(message.payload));
      expect(record.toString("hex")).toBe(message.ciphertext);
      expect(to.open(record).toString("hex")).toBe(message.payload);
    });
  });
});

describe("refusals", () => {
  const machine = newKeyPair();
  const local = newKeyPair();
  const psk = Buffer.alloc(32, 7);
  const start = (mode: HandshakeMode, secret = psk, prologue = room) =>
    startHandshake({ mode, prologue, local, psk: secret }, machine.publicKey, Buffer.from("{}")).message;

  it("needs the right code, the right room and the right machine", () => {
    expect(() => answerHandshake({ mode: "code", prologue: room, local: machine, psk: Buffer.alloc(32, 8) }, start("code"))).toThrow();
    expect(() => answerHandshake({ mode: "code", prologue: Buffer.from("other"), local: machine, psk }, start("code"))).toThrow();
    expect(() => answerHandshake({ mode: "known", prologue: room, local: newKeyPair() }, start("known"))).toThrow();
    expect(() => answerHandshake({ mode: "known", prologue: room, local: machine }, start("code"))).toThrow();
    expect(answerHandshake({ mode: "code", prologue: room, local: machine, psk }, start("code")).phoneKey).toEqual(local.publicKey);
  });

  it("refuses a public key that gives an all-zero secret", () => {
    const message = Buffer.concat([Buffer.alloc(32), start("known").subarray(32)]);
    expect(() => answerHandshake({ mode: "known", prologue: room, local: machine }, message)).toThrow();
  });

  it("refuses short, changed, replayed and out of order records", () => {
    const phone = startHandshake({ mode: "known", prologue: room, local }, machine.publicKey, Buffer.from("{}"));
    const reply = answerHandshake({ mode: "known", prologue: room, local: machine }, phone.message).reply(Buffer.from("{}"));
    const { sealed } = phone.finish(reply.message);
    const [one, two] = [sealed.seal(Buffer.from("one")), sealed.seal(Buffer.from("two"))];
    expect(() => reply.sealed.open(two)).toThrow();
    expect(() => reply.sealed.open(Buffer.alloc(3))).toThrow();
    const changed = Buffer.from(one);
    changed[0] ^= 1;
    expect(() => reply.sealed.open(changed)).toThrow();
    // A refused record leaves the counter alone.
    expect(reply.sealed.open(one).toString()).toBe("one");
    expect(() => reply.sealed.open(one)).toThrow();
    expect(reply.sealed.open(two).toString()).toBe("two");
  });
});
