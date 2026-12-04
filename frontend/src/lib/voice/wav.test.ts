import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeWav, TARGET_RATE } from "./wav.ts";

test("encodes 48 kHz float audio as 16 kHz mono 16-bit WAV", async () => {
  const input = new Float32Array(48_000).map((_, i) => Math.sin(i / 10) * 0.5); // 1 s
  const blob = encodeWav(input, 48_000);
  const buf = new DataView(await blob.arrayBuffer());
  const tag = (o: number) => String.fromCharCode(...[0, 1, 2, 3].map((k) => buf.getUint8(o + k)));
  assert.equal(tag(0), "RIFF");
  assert.equal(tag(8), "WAVE");
  assert.equal(buf.getUint16(22, true), 1); // mono
  assert.equal(buf.getUint32(24, true), TARGET_RATE);
  assert.equal(buf.getUint16(34, true), 16);
  assert.equal(buf.getUint32(40, true), 16_000 * 2); // 1 s of 16-bit samples
  assert.equal(blob.type, "audio/wav");
});

test("clips out-of-range samples instead of wrapping", async () => {
  const blob = encodeWav(new Float32Array([2, -2, 0]), TARGET_RATE);
  const pcm = new Int16Array((await blob.arrayBuffer()).slice(44));
  assert.deepEqual([...pcm], [32767, -32768, 0]);
});
