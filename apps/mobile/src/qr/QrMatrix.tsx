import { useEffect, useMemo, useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import QRCode from 'qrcode';
import { QR_QUIET_MODULES, payloadForQr, qrPngDataUri } from './qrPng';

type Props = {
  value: string;
  parts?: string[];
  size?: number;
  /** Pause multi-frame animation (keeps iPhone cool; frees the JS thread for taps). */
  paused?: boolean;
  /**
   * When true (e.g. `ur:crypto-seed` or `SeedQR`), renders row-coalesced View bars
   * directly on a `#ffffff` canvas instead of a native `<Image>` data URI so secret
   * QR bitmaps are never retained in native image caches.
   */
  sensitive?: boolean;
};

type RunBar = {
  key: string;
  left: number;
  top: number;
  width: number;
  height: number;
};

function buildSensitiveBars(value: string, size: number): RunBar[] {
  if (!value) {
    return [];
  }
  const qr = QRCode.create(payloadForQr(value), { errorCorrectionLevel: 'M' });
  const n = qr.modules.size;
  const totalModules = n + QR_QUIET_MODULES * 2;
  const scale = size / totalModules;
  const bars: RunBar[] = [];

  for (let r = 0; r < n; r++) {
    const top = Math.round((QR_QUIET_MODULES + r) * scale);
    const bottom = Math.round((QR_QUIET_MODULES + r + 1) * scale);
    const height = Math.max(1, bottom - top);
    let c = 0;
    while (c < n) {
      if (!qr.modules.get(r, c)) {
        c++;
        continue;
      }
      const start = c;
      while (c < n && qr.modules.get(r, c)) {
        c++;
      }
      const left = Math.round((QR_QUIET_MODULES + start) * scale);
      const right = Math.round((QR_QUIET_MODULES + c) * scale);
      bars.push({
        key: `${r}-${start}`,
        left,
        top,
        width: Math.max(1, right - left),
        height,
      });
    }
  }
  return bars;
}

/**
 * Draw standard QRs as one native Image for smooth UR animation.
 * For `sensitive` seed QRs, render coalesced View runs on an explicit `#ffffff`
 * frame to avoid native `<Image>` bitmap caching.
 */
export function QrMatrix({ value, parts, size = 280, paused = false, sensitive = false }: Props) {
  const frames = parts && parts.length > 0 ? parts : [value];
  const frameKey = frames.join('\n');
  const [index, setIndex] = useState(0);

  const uris = useMemo(
    () => (sensitive ? [] : frames.map((frame) => qrPngDataUri(frame))),
    // frames is derived from frameKey; listing frames would churn the memo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [frameKey, sensitive],
  );

  useEffect(() => {
    setIndex(0);
  }, [frameKey]);

  useEffect(() => {
    if (paused || frames.length < 2) {
      return;
    }
    const timer = setInterval(() => {
      setIndex((current) => (current + 1) % frames.length);
    }, 300);
    return () => clearInterval(timer);
  }, [paused, frames.length, frameKey]);

  const activeFrame = frames[Math.min(index, Math.max(frames.length - 1, 0))] ?? frames[0] ?? '';
  const sensitiveBars = useMemo(
    () => (sensitive ? buildSensitiveBars(activeFrame, size) : []),
    [activeFrame, sensitive, size],
  );

  if (sensitive) {
    return (
      <View
        testID="device-qr-sensitive"
        accessibilityRole="image"
        accessibilityLabel="Secret QR code"
        style={[styles.frame, { width: size, height: size, position: 'relative' }]}
        collapsable={false}
      >
        {sensitiveBars.map((bar) => (
          <View
            key={bar.key}
            style={{
              position: 'absolute',
              left: bar.left,
              top: bar.top,
              width: bar.width,
              height: bar.height,
              backgroundColor: '#000000',
            }}
          />
        ))}
      </View>
    );
  }

  const uri = uris[Math.min(index, Math.max(uris.length - 1, 0))] ?? uris[0];
  if (!uri) {
    return <View style={[styles.frame, { width: size, height: size }]} />;
  }

  return (
    <View style={[styles.frame, { width: size, height: size }]} collapsable={false}>
      <Image
        testID="device-qr-image"
        accessibilityRole="image"
        accessibilityLabel="QR code"
        source={{ uri }}
        style={{ width: size, height: size, backgroundColor: '#ffffff' }}
        resizeMode="contain"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  frame: {
    backgroundColor: '#ffffff',
    alignSelf: 'center',
    overflow: 'hidden',
  },
});
