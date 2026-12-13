import net from 'node:net';
import { CWS_USB_PORT } from '@cws/contracts';
import {
  connectAdbPort,
  connectUsbTargetSocket,
  connectUsbmuxdPort,
  listAdbUsbSerials,
  listUsbmuxdDevices,
  type OpenedUsbStream,
} from './usbMux';

const listenPort = Number(process.env.CWS_USB_PORT ?? CWS_USB_PORT);

async function openFirstPhoneStream(remotePort: number): Promise<{
  label: string;
  stream: OpenedUsbStream;
}> {
  const explicit = process.env.CWS_USB_TARGET?.trim();
  if (explicit) {
    const stream = await connectUsbTargetSocket(explicit, remotePort);
    return { label: explicit, stream };
  }
  const ios = await listUsbmuxdDevices(800);
  const android = await listAdbUsbSerials(900);
  if (ios.length + android.length > 1) {
    throw new Error(
      'Multiple USB devices; set CWS_USB_TARGET=usb:ios:<serial> or usb:android:<serial>',
    );
  }
  for (const dev of ios) {
    try {
      const stream = await connectUsbmuxdPort(dev.deviceId, remotePort, 1_000);
      return { label: `iOS usbmuxd (${dev.serialNumber})`, stream };
    } catch {
      // Try next device
    }
  }
  for (const serial of android) {
    try {
      const stream = await connectAdbPort(serial, remotePort, 1_200);
      return { label: `Android ADB (${serial})`, stream };
    } catch {
      // Try next device
    }
  }
  throw new Error('No CWS USB listener found on usbmuxd or ADB (start Wired USB mode on the phone)');
}

const server = net.createServer((client) => {
  client.setNoDelay(true);
  const earlyChunks: Buffer[] = [];
  const onEarlyData = (chunk: Buffer) => earlyChunks.push(chunk);
  client.on('data', onEarlyData);

  void openFirstPhoneStream(listenPort)
    .then(({ label, stream }) => {
      client.off('data', onEarlyData);
      process.stdout.write(`[cws-usb-forward] bridged 127.0.0.1:${listenPort} -> ${label}\n`);
      if (stream.initialChunk.length > 0) {
        client.write(Buffer.from(stream.initialChunk));
      }
      for (const c of earlyChunks) {
        stream.socket.write(c);
      }
      client.pipe(stream.socket);
      stream.socket.pipe(client);

      const teardown = () => {
        client.destroy();
        stream.socket.destroy();
        void stream.cleanup?.();
      };
      client.once('close', teardown);
      client.on('error', teardown);
      stream.socket.once('close', teardown);
      stream.socket.on('error', teardown);
    })
    .catch((err) => {
      client.destroy();
      process.stderr.write(`[cws-usb-forward] ${err instanceof Error ? err.message : String(err)}\n`);
    });
});

server.listen(listenPort, '127.0.0.1', () => {
  process.stdout.write(
    `[cws-usb-forward] listening on 127.0.0.1:${listenPort} (forwarding to iOS usbmuxd / Android ADB)\n`,
  );
});

const shutdown = () => {
  server.close(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
