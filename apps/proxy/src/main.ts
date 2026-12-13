import readline from 'node:readline';
import { ALL_MODELS } from '@cws/contracts';
import { defaultBleLockPath, readBleLock } from './bleLock';
import { type ProxyIo } from './daemon';
import { collectDiagnostics } from './diagnostics';
import { startUiServer } from './http';
import { createLog } from './log';
import { createVirtualHid, identifyBle, nativeOk, openBle, scanBle } from './native';
import { openBrowser } from './open';
import { createPairingGate } from './pairing';
import { createSettingsStore, defaultProxySettingsPath, sanitizePort, sanitizeScanMs } from './proxySettings';
import { createRuntime } from './runtime';
import { createStatusBus } from './status';
import { withUsbDiscovery } from './usbTransport';

const log = createLog();

function usage(): string {
  return `cws-proxy — USB HID gadget that pipes to the phone over Wired USB (iOS usbmuxd / Android ADB) or BLE

Usage:
  cws-proxy [--model <id>] [--scan-ms 4000] [--trezord-port 21325] [--ui-port 8788] [--no-hid] [--no-ui]
  yarn proxy [same flags]

Opens http://127.0.0.1:8788 and waits for Start (unless auto-start is enabled in Settings).
Pick a phone to lock the connection. --no-ui scans immediately (headless) and
auto-connects only when no lock file is saved.

Ubuntu: package hk.ysk.cws.proxy installs this command and the uhid udev rule.
From a git checkout on Linux, copy apps/proxy/udev/99-cws-uhid.rules to /etc/udev/rules.d and log in again.
macOS HID: open the signed CWS Proxy app (apps/proxy/macos/CWSProxy), not yarn proxy.
Windows: virtual HID is not implemented. yarn proxy does not create a USB HID device.

Models: ${ALL_MODELS.map((model) => model.id).join(', ')}
Env: CWS_PAIRING_CODE`;
}

function argValue(argv: string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index < 0) {
    return undefined;
  }
  return argv[index + 1];
}

function askStdin(): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  return new Promise((resolve) => {
    rl.question('cws-proxy: pairing code shown on the phone: ', (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

function waitForAbort(signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    signal.addEventListener('abort', () => resolve(), { once: true });
  });
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(`${usage()}\n`);
    return;
  }
  const noUi = argv.includes('--no-ui');
  const ready = nativeOk();
  const macSockets = Boolean(process.env.CWS_HID_SOCKET && process.env.CWS_BLE_SOCKET);
  if (noUi && !ready && !macSockets) {
    throw new Error(
      'native-proxy is not built. Install Rust, then: yarn workspace @cws/native-proxy build',
    );
  }
  const settingsStore = createSettingsStore({ file: defaultProxySettingsPath() });
  const initialSettings = settingsStore.snapshot();
  const cliScanMs = argValue(argv, '--scan-ms');
  const cliTrezordPort = argValue(argv, '--trezord-port');
  const cliNoHid = argv.includes('--no-hid');

  const parent = new AbortController();
  const pairing = createPairingGate();
  const bus = createStatusBus(ready || macSockets, initialSettings.logCap);
  const provided = process.env.CWS_PAIRING_CODE;
  const io: ProxyIo = withUsbDiscovery(
    {
      scan: scanBle,
      openBle,
      identify: identifyBle,
      createHid: createVirtualHid,
      askPairingCode: async () => {
        if (provided) {
          return provided;
        }
        if (noUi) {
          return askStdin();
        }
        bus.patch({ pairing: true });
        try {
          return await pairing.wait(parent.signal);
        } finally {
          bus.patch({ pairing: false });
        }
      },
    },
    log,
  );
  const bleLockFile = defaultBleLockPath();
  const picker = !noUi || readBleLock(bleLockFile) !== null;
  const effectiveSkipHid = cliNoHid || initialSettings.skipHid;
  const effectiveScanMs =
    cliScanMs === undefined
      ? initialSettings.scanMs
      : sanitizeScanMs(Number(cliScanMs), initialSettings.scanMs);
  const effectiveTrezordPort =
    cliTrezordPort === undefined
      ? initialSettings.trezordPort
      : sanitizePort(Number(cliTrezordPort), initialSettings.trezordPort);

  const runtime = createRuntime(
    io,
    log,
    bus,
    parent.signal,
    {
      scanMs: effectiveScanMs,
      modelId: argValue(argv, '--model'),
      trezordPort: effectiveTrezordPort,
      skipHid: effectiveSkipHid,
      nativeReady: ready || macSockets,
      picker,
      bleLockFile,
      bookmarkIds: () => settingsStore.snapshot().bookmarks.map((item) => item.id),
    },
    pairing,
  );
  const stop = () => {
    runtime.stop();
    parent.abort();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  if (noUi) {
    runtime.start();
    await runtime.wait();
    return;
  }

  const uiPort = Number(argValue(argv, '--ui-port') ?? 8788);
  const server = await startUiServer({
    bus,
    pairing,
    commands: {
      start: () => runtime.start(),
      stop: () => runtime.stop(),
      labCatalog: (brand) => runtime.labCatalog(brand),
      runLab: (actionId, draft) => runtime.runLab(actionId, draft),
      runRawApdu: (hex) => runtime.runRawApdu(hex),
      setOpenAppName: (name) => runtime.setOpenAppName(name),
      selectBle: (id) => runtime.selectBle(id),
      unlockBle: () => runtime.unlockBle(),
      rescanBle: () => runtime.rescanBle(),
      getSettings: () => settingsStore.snapshot(),
      updateSettings: (patch) => {
        const next = settingsStore.update(patch);
        bus.setLogCap(next.logCap);
        runtime.reconfigure({
          scanMs:
            cliScanMs === undefined ? next.scanMs : sanitizeScanMs(Number(cliScanMs), next.scanMs),
          skipHid: cliNoHid || next.skipHid,
          trezordPort:
            cliTrezordPort === undefined
              ? next.trezordPort
              : sanitizePort(Number(cliTrezordPort), next.trezordPort),
        });
        return next;
      },
      resetSettings: () => {
        const next = settingsStore.reset();
        bus.setLogCap(next.logCap);
        runtime.reconfigure({
          scanMs:
            cliScanMs === undefined ? next.scanMs : sanitizeScanMs(Number(cliScanMs), next.scanMs),
          skipHid: cliNoHid || next.skipHid,
          trezordPort:
            cliTrezordPort === undefined
              ? next.trezordPort
              : sanitizePort(Number(cliTrezordPort), next.trezordPort),
        });
        return next;
      },
      mutateBookmark: (mutation) => {
        if (mutation.action === 'delete') {
          return settingsStore.deleteBookmark(mutation.id);
        }
        return settingsStore.saveBookmark(mutation);
      },
      diagnostics: (boundPort) => {
        const snapSettings = settingsStore.snapshot();
        return collectDiagnostics({
          status: bus.snapshot(),
          uiPort: boundPort,
          trezordPort:
            cliTrezordPort === undefined
              ? snapSettings.trezordPort
              : sanitizePort(Number(cliTrezordPort), snapSettings.trezordPort),
          skipHid: cliNoHid || snapSettings.skipHid,
        });
      },
    },
    port: uiPort,
  });
  // Emit a deterministic bound URL line so macOS NodeProcess.swift and scripts can read dynamic ports
  log(`ui ${server.url}`);
  if (initialSettings.autoStart) {
    runtime.start();
  }
  if (process.env.CWS_NO_OPEN !== '1') {
    openBrowser(server.url);
  }
  await waitForAbort(parent.signal);
  runtime.stop();
  await runtime.wait();
  await server.close();
}

main().catch((error) => {
  log(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
