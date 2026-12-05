import * as Crypto from 'expo-crypto';
import { sha512 } from '@noble/hashes/sha2';
import {
  MultiSourceEntropySession,
  runEntropyHealthChecks,
  type EntropyHealthReport,
} from '@cws/sdk';

/**
 * Pulls two independent 64-byte OS CSPRNG buffers (`1024 bits` total) across async + sync native
 * paths and validates NIST SP 800-90B continuous health checks before seeding an entropy session.
 */
export async function createHardwareSeededSession(): Promise<{
  session: MultiSourceEntropySession;
  commitmentHex: string;
  health: EntropyHealthReport;
}> {
  const rawAsync = await Crypto.getRandomBytesAsync(64);
  const primary = rawAsync instanceof Uint8Array ? rawAsync : new Uint8Array(rawAsync);
  const rawSync = Crypto.getRandomBytes(64);
  const secondary = rawSync instanceof Uint8Array ? rawSync : new Uint8Array(rawSync);
  const session = new MultiSourceEntropySession();
  try {
    const { commitmentHex, health } = session.commitSystemTrng(primary, secondary);
    return { session, commitmentHex, health };
  } finally {
    primary.fill(0);
    secondary.fill(0);
  }
}

/**
 * Harvests high-frequency (`100Hz`) physical thermal & Brownian MEMS noise from
 * uncalibrated magnetometer, gyroscope, and accelerometer sensors plus arrival-time jitter.
 */
export async function harvestMemsThermalNoise(ms = 1400): Promise<{
  bytes: Uint8Array;
  sampleCount: number;
  estimatedBits: number;
}> {
  const samples: number[] = [Date.now(), performance.now()];
  const subs: Array<{ remove: () => void }> = [];
  try {
    const sensors = await import('expo-sensors');
    await new Promise<void>((resolve) => {
      try {
        sensors.MagnetometerUncalibrated.setUpdateInterval(12);
        subs.push(
          sensors.MagnetometerUncalibrated.addListener((d) => {
            samples.push(d.x, d.y, d.z, performance.now());
          }),
        );
      } catch {
        // Sensor unavailable on this handset
      }
      try {
        sensors.Gyroscope.setUpdateInterval(12);
        subs.push(
          sensors.Gyroscope.addListener((d) => {
            samples.push(d.x, d.y, d.z, performance.now());
          }),
        );
      } catch {
        // Sensor unavailable on this handset
      }
      try {
        sensors.Accelerometer.setUpdateInterval(15);
        subs.push(
          sensors.Accelerometer.addListener((d) => {
            samples.push(d.x, d.y, d.z, performance.now());
          }),
        );
      } catch {
        // Sensor unavailable on this handset
      }
      setTimeout(() => {
        for (const sub of subs) {
          try {
            sub.remove();
          } catch {
            // ignore
          }
        }
        resolve();
      }, ms);
    });
  } catch {
    samples.push(Date.now(), performance.now());
  }

  const floatBuf = new Float64Array(samples);
  const rawView = new Uint8Array(floatBuf.buffer, floatBuf.byteOffset, floatBuf.byteLength);
  const digest = sha512(rawView);
  const sampleCount = Math.max(1, Math.floor(samples.length / 4));
  floatBuf.fill(0);
  samples.length = 0;
  // Conservative physical noise credit: ~1.2 bits per multi-axis uncalibrated sample, capped at 192 bits
  const estimatedBits = Math.min(192, Math.floor(sampleCount * 1.2));
  return { bytes: digest, sampleCount, estimatedBits };
}

/**
 * Extracts CMOS photon shot-noise & dark-current thermal noise from raw camera capture base64/bytes,
 * verifies byte variance (rejecting flat synthetic frames), and wipes pixel buffers immediately.
 */
export function digestCameraSensorNoise(base64Frame: string): {
  digest: Uint8Array;
  estimatedBits: number;
} {
  const clean = base64Frame.replace(/^data:image\/[a-z]+;base64,/i, '');
  const binary = globalThis.atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  try {
    if (bytes.length < 256) {
      throw new Error('camera frame too small');
    }
    const checkSlice = bytes.subarray(Math.floor(bytes.length / 3), Math.min(bytes.length, Math.floor(bytes.length / 3) + 512));
    const health = runEntropyHealthChecks(checkSlice);
    const digest = sha512(bytes);
    const estimatedBits = health.shannonBitsPerByte >= 5.5 ? 256 : Math.floor(health.shannonBitsPerByte * 24);
    return { digest, estimatedBits };
  } finally {
    bytes.fill(0);
  }
}
