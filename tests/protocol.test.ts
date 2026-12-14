import { describe, expect, it } from 'vitest';
import { createSHA256 } from 'hash-wasm';
import {
  BINARY_HEADER_SIZE,
  DEFAULT_CHUNK_SIZE,
  MAX_CHUNK_SIZE,
  bytesToUuid,
  computeChunkRange,
  computeResumePlan,
  decodeChunkPacket,
  encodeChunkPacket,
  uuidToBytes,
} from '../src/shared/protocol.ts';

describe('PROTOCOL.md 24-byte binary header codec', () => {
  it('encodes and decodes UUID in Big-Endian (MSB 8 bytes, LSB 8 bytes)', () => {
    const uuid = '01234567-89ab-cdef-fedc-ba9876543210';
    const bytes = uuidToBytes(uuid);

    expect(bytes).toHaveLength(16);
    expect(Array.from(bytes)).toEqual([
      0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef,
      0xfe, 0xdc, 0xba, 0x98, 0x76, 0x54, 0x32, 0x10,
    ]);
    expect(bytesToUuid(bytes)).toBe(uuid);
  });

  it('encodes 24-byte header + payload for offsets above 4 GB (up to 15 GB)', () => {
    const transferId = 'f47ac10b-58cc-4372-a567-0e02b2c3d479';
    const offset14Gb = 14 * 1024 * 1024 * 1024 + 12345; // 15,032,397,881 bytes (> 32-bit)
    const payload = new Uint8Array([10, 20, 30, 40, 255]);

    const packet = encodeChunkPacket(transferId, offset14Gb, payload);
    expect(packet.byteLength).toBe(BINARY_HEADER_SIZE + payload.byteLength);

    // Check uint64 Big-Endian bytes [16..23]
    const dv = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
    expect(dv.getBigUint64(16, false)).toBe(BigInt(offset14Gb));

    const decoded = decodeChunkPacket(packet);
    expect(decoded.transferId).toBe(transferId);
    expect(decoded.byteOffset).toBe(offset14Gb);
    expect(Array.from(decoded.payload)).toEqual([10, 20, 30, 40, 255]);
  });

  it('uses safe 32 KB default chunks (< 64 KiB SCTP) and accepts up to 64 KB payloads for back-compat', () => {
    expect(DEFAULT_CHUNK_SIZE).toBe(32768);
    expect(MAX_CHUNK_SIZE).toBe(65536);

    const transferId = '550e8400-e29b-41d4-a716-446655440000';

    // Default 32 KB outgoing chunk + 24B header = 32792 bytes (safely under 65536 SCTP limit)
    const defaultChunk = new Uint8Array(DEFAULT_CHUNK_SIZE).fill(0x5a);
    const defaultPacket = encodeChunkPacket(transferId, 0, defaultChunk);
    expect(defaultPacket.byteLength).toBe(BINARY_HEADER_SIZE + 32768);
    expect(defaultPacket.byteLength).toBeLessThan(65536);
    const decodedDefault = decodeChunkPacket(defaultPacket);
    expect(decodedDefault.payload.byteLength).toBe(32768);
    expect(decodedDefault.payload[0]).toBe(0x5a);

    // Backward-compatible 64 KB chunk decoding
    const maxChunk = new Uint8Array(MAX_CHUNK_SIZE).fill(0xab);
    const maxPacket = encodeChunkPacket(transferId, 0, maxChunk);
    expect(maxPacket.byteLength).toBe(BINARY_HEADER_SIZE + MAX_CHUNK_SIZE);

    const decodedMax = decodeChunkPacket(maxPacket);
    expect(decodedMax.payload.byteLength).toBe(MAX_CHUNK_SIZE);
    expect(decodedMax.payload[0]).toBe(0xab);

    const oversized = new Uint8Array(MAX_CHUNK_SIZE + 1);
    expect(() => encodeChunkPacket(transferId, 0, oversized)).toThrow();
    expect(() => decodeChunkPacket(new Uint8Array(BINARY_HEADER_SIZE + MAX_CHUNK_SIZE + 1))).toThrow();
    expect(() => decodeChunkPacket(new Uint8Array(23))).toThrow();
  });
});

describe('Resume offset and chunking calculation', () => {
  it('computes accurate resume plan from partial progress', () => {
    const fileSize = 15 * 1024 * 1024 * 1024; // 15 GB
    const existing = 5 * 1024 * 1024 * 1024 + 512; // 5 GB + 512 bytes
    const plan = computeResumePlan(fileSize, existing, DEFAULT_CHUNK_SIZE);

    expect(plan.resumeOffset).toBe(existing);
    expect(plan.remainingBytes).toBe(fileSize - existing);
    expect(plan.alreadyComplete).toBe(false);
    expect(plan.remainingChunks).toBe(Math.ceil((fileSize - existing) / DEFAULT_CHUNK_SIZE));
  });

  it('clamps out-of-range existing bytes safely', () => {
    expect(computeResumePlan(1000, -50).resumeOffset).toBe(0);
    const complete = computeResumePlan(1000, 1500);
    expect(complete.resumeOffset).toBe(1000);
    expect(complete.remainingBytes).toBe(0);
    expect(complete.alreadyComplete).toBe(true);
  });

  it('computes chunk ranges accurately to EOF', () => {
    const total = 150000;
    const c1 = computeChunkRange(0, total, 65536);
    expect(c1).toEqual({ start: 0, end: 65536, length: 65536 });
    const c2 = computeChunkRange(65536, total, 65536);
    expect(c2).toEqual({ start: 65536, end: 131072, length: 65536 });
    const c3 = computeChunkRange(131072, total, 65536);
    expect(c3).toEqual({ start: 131072, end: 150000, length: 18928 });
  });

  it('produces identical SHA-256 when resuming from prefix + streaming tail via hash-wasm', async () => {
    const data = new Uint8Array(200_000);
    for (let i = 0; i < data.length; i++) {
      data[i] = (i * 31) & 0xff;
    }

    const fullHasher = await createSHA256();
    fullHasher.init();
    fullHasher.update(data);
    const fullDigest = fullHasher.digest('hex');

    // Simulate resume at offset 70_000: hash prefix 0..70_000, then stream remaining chunks
    const resumeOffset = 70_000;
    const resumeHasher = await createSHA256();
    resumeHasher.init();
    for (let off = 0; off < resumeOffset; off += DEFAULT_CHUNK_SIZE) {
      const end = Math.min(off + DEFAULT_CHUNK_SIZE, resumeOffset);
      resumeHasher.update(data.subarray(off, end));
    }
    for (let off = resumeOffset; off < data.length; off += DEFAULT_CHUNK_SIZE) {
      const end = Math.min(off + DEFAULT_CHUNK_SIZE, data.length);
      resumeHasher.update(data.subarray(off, end));
    }
    const resumedDigest = resumeHasher.digest('hex');

    expect(resumedDigest).toBe(fullDigest);
  });
});
