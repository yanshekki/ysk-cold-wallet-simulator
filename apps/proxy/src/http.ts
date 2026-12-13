import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Brand } from '@cws/contracts';
import { collectDiagnostics, type ProxyDiagnostics } from './diagnostics';
import { parseLabBrand, type LabCatalog, type LabDraftInput } from './lab';
import {
  bleSelectIdAllowed,
  loopbackHost,
  mutationAllowed,
  sanitizeOpenAppName,
  usbTcpTargetAllowed,
} from './origin';
import type { PairingGate } from './pairing';
import { redactSecrets } from './status';
import {
  defaultProxySettings,
  type ProxySettings,
  type ProxySettingsPatch,
} from './proxySettings';
import type { StatusBus } from './status';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const UI_CSP = "frame-ancestors 'none'; default-src 'self'; connect-src 'self'";
const MAX_SSE_CLIENTS = 8;

const FILES: Record<string, string> = {
  '/': 'index.html',
  '/index.html': 'index.html',
  '/styles.css': 'styles.css',
  '/i18n.js': 'i18n.js',
  '/app.js': 'app.js',
};

export type BookmarkMutation =
  | {
      action?: 'save';
      id: string;
      alias?: string;
      name?: string;
      brand?: Brand | null;
      modelId?: string | null;
    }
  | {
      action: 'delete';
      id: string;
    };

export type UiCommands = {
  start(): void;
  stop(): void;
  labCatalog(requested?: Brand): LabCatalog;
  runLab(actionId: string, draft?: LabDraftInput): Promise<string>;
  runRawApdu?(hexInput: string): Promise<string>;
  setOpenAppName(name: string): void;
  selectBle(id: string): void;
  unlockBle(): void;
  rescanBle(): void;
  getSettings?(): ProxySettings;
  updateSettings?(patch: ProxySettingsPatch): ProxySettings;
  resetSettings?(): ProxySettings;
  mutateBookmark?(mutation: BookmarkMutation): ProxySettings;
  diagnostics?(boundPort: number): ProxyDiagnostics;
};

export type UiServer = {
  port: number;
  url: string;
  close(): Promise<void>;
};

function uiDirFromImportMeta(): string | undefined {
  try {
    const url = import.meta.url;
    if (!url) {
      return undefined;
    }
    return fileURLToPath(new URL('../ui', url));
  } catch {
    return undefined;
  }
}

export function defaultUiDir(): string {
  const execDir = path.dirname(process.execPath);
  const fromEnv = process.env.CWS_UI_DIR?.trim();
  const fromMeta = uiDirFromImportMeta();
  const candidates = [
    ...(fromEnv ? [fromEnv] : []),
    path.join(execDir, 'ui'),
    path.join(execDir, '..', 'Resources', 'ui'),
    path.join(execDir, '..', '..', '..', '..', 'Resources', 'ui'),
    ...(fromMeta ? [fromMeta] : []),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) {
      return dir;
    }
  }
  return candidates[0];
}

export function startUiServer(opts: {
  bus: StatusBus;
  commands: UiCommands;
  pairing: PairingGate;
  port: number;
  uiDir?: string;
}): Promise<UiServer> {
  const uiDir = opts.uiDir ?? defaultUiDir();
  const clients = new Set<http.ServerResponse>();
  let boundPort = opts.port;

  const server = http.createServer((req, res) => {
    const method = req.method ?? 'GET';
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const host = typeof req.headers.host === 'string' ? req.headers.host : undefined;
    if (!loopbackHost(host)) {
      res.statusCode = 403;
      res.end('forbidden');
      return;
    }
    setUiSecurityHeaders(res);
    if (
      method === 'POST' &&
      !mutationAllowed({
        host,
        origin: typeof req.headers.origin === 'string' ? req.headers.origin : undefined,
        'sec-fetch-site':
          typeof req.headers['sec-fetch-site'] === 'string'
            ? req.headers['sec-fetch-site']
            : undefined,
        'x-cws-proxy':
          typeof req.headers['x-cws-proxy'] === 'string' ? req.headers['x-cws-proxy'] : undefined,
      })
    ) {
      res.statusCode = 403;
      res.end('forbidden');
      return;
    }
    if (method === 'GET' && url.pathname === '/events') {
      if (clients.size >= MAX_SSE_CLIENTS) {
        res.statusCode = 503;
        res.end('too many event clients');
        return;
      }
      writeSse(res, opts.bus, clients);
      return;
    }
    if (method === 'GET' && url.pathname === '/status') {
      json(res, 200, opts.bus.snapshot());
      return;
    }
    if (method === 'GET' && url.pathname === '/settings') {
      const settings = opts.commands.getSettings
        ? opts.commands.getSettings()
        : defaultProxySettings();
      json(res, 200, settings);
      return;
    }
    if (method === 'GET' && url.pathname === '/diagnostics') {
      const settings = opts.commands.getSettings
        ? opts.commands.getSettings()
        : defaultProxySettings();
      const report = opts.commands.diagnostics
        ? opts.commands.diagnostics(boundPort)
        : collectDiagnostics({
            status: opts.bus.snapshot(),
            uiPort: boundPort,
            trezordPort: settings.trezordPort,
            skipHid: settings.skipHid,
          });
      json(res, 200, report);
      return;
    }
    if (method === 'GET' && url.pathname === '/lab/catalog') {
      json(res, 200, opts.commands.labCatalog(parseLabBrand(url.searchParams.get('brand'))));
      return;
    }
    if (method === 'POST' && url.pathname === '/settings') {
      void readBody(req)
        .then((body) => {
          let patch: ProxySettingsPatch = {};
          try {
            const parsed = body ? (JSON.parse(body) as unknown) : {};
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
              json(res, 400, { ok: false, error: 'invalid settings payload' });
              return;
            }
            patch = parsed as ProxySettingsPatch;
          } catch {
            json(res, 400, { ok: false, error: 'invalid json' });
            return;
          }
          const updated = opts.commands.updateSettings
            ? opts.commands.updateSettings(patch)
            : defaultProxySettings();
          json(res, 200, { ok: true, settings: updated });
        })
        .catch((error) => {
          if (!res.writableEnded) {
            json(res, 413, { ok: false, error: error instanceof Error ? error.message : 'bad body' });
          }
        });
      return;
    }
    if (method === 'POST' && url.pathname === '/settings/reset') {
      drainBody(req);
      const updated = opts.commands.resetSettings
        ? opts.commands.resetSettings()
        : defaultProxySettings();
      json(res, 200, { ok: true, settings: updated });
      return;
    }
    if (method === 'POST' && url.pathname === '/ble/bookmark') {
      void readBody(req)
        .then((body) => {
          let parsed: Record<string, unknown>;
          try {
            const raw = body ? (JSON.parse(body) as unknown) : {};
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
              json(res, 400, { ok: false, error: 'invalid bookmark payload' });
              return;
            }
            parsed = raw as Record<string, unknown>;
          } catch {
            json(res, 400, { ok: false, error: 'invalid json' });
            return;
          }
          const id = typeof parsed.id === 'string' ? parsed.id.trim() : '';
          if (!id) {
            json(res, 400, { ok: false, error: 'device id required' });
            return;
          }
          if (id.startsWith('usb:tcp:') && !usbTcpTargetAllowed(id)) {
            json(res, 400, { ok: false, error: 'usb tcp host must be loopback' });
            return;
          }
          const action = parsed.action === 'delete' ? 'delete' : 'save';
          const settings = opts.commands.mutateBookmark
            ? opts.commands.mutateBookmark(
                action === 'delete'
                  ? { action: 'delete', id }
                  : {
                      action: 'save',
                      id,
                      alias: typeof parsed.alias === 'string' ? parsed.alias : undefined,
                      name: typeof parsed.name === 'string' ? parsed.name : undefined,
                      brand: parseLabBrand(typeof parsed.brand === 'string' ? parsed.brand : null) ?? null,
                      modelId: typeof parsed.modelId === 'string' ? parsed.modelId : null,
                    },
              )
            : defaultProxySettings();
          json(res, 200, { ok: true, settings });
        })
        .catch((error) => {
          if (!res.writableEnded) {
            json(res, 413, { ok: false, error: error instanceof Error ? error.message : 'bad body' });
          }
        });
      return;
    }
    if (method === 'POST' && url.pathname === '/lab/run') {
      void readBody(req)
        .then(async (body) => {
          let actionId = '';
          let draft: LabDraftInput = {};
          try {
            const parsed = body
              ? (JSON.parse(body) as { actionId?: unknown; draft?: LabDraftInput })
              : {};
            actionId = typeof parsed.actionId === 'string' ? parsed.actionId : '';
            if (parsed.draft && typeof parsed.draft === 'object') {
              draft = parsed.draft;
            }
          } catch {
            json(res, 400, { ok: false, error: 'invalid json' });
            return;
          }
          if (!actionId) {
            json(res, 400, { ok: false, error: 'actionId required' });
            return;
          }
          try {
            const result = await opts.commands.runLab(actionId, draft);
            json(res, 200, { ok: true, result: redactSecrets(result) });
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            json(res, 409, { ok: false, error: message });
          }
        })
        .catch((error) => {
          if (!res.writableEnded) {
            json(res, 413, { ok: false, error: error instanceof Error ? error.message : 'bad body' });
          }
        });
      return;
    }
    if (method === 'POST' && url.pathname === '/lab/raw-apdu') {
      void readBody(req)
        .then(async (body) => {
          let hex = '';
          try {
            const parsed = body ? (JSON.parse(body) as { hex?: unknown }) : {};
            hex = typeof parsed.hex === 'string' ? parsed.hex.trim() : '';
          } catch {
            json(res, 400, { ok: false, error: 'invalid json' });
            return;
          }
          if (!hex) {
            json(res, 400, { ok: false, error: 'hex required' });
            return;
          }
          if (!opts.commands.runRawApdu) {
            json(res, 409, { ok: false, error: 'Raw APDU unavailable' });
            return;
          }
          try {
            const result = await opts.commands.runRawApdu(hex);
            json(res, 200, { ok: true, result: redactSecrets(result) });
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            json(res, 409, { ok: false, error: message });
          }
        })
        .catch((error) => {
          if (!res.writableEnded) {
            json(res, 413, { ok: false, error: error instanceof Error ? error.message : 'bad body' });
          }
        });
      return;
    }
    if (method === 'POST' && url.pathname === '/ble/select') {
      void readBody(req)
        .then((body) => {
          let id = '';
          try {
            const parsed = body ? (JSON.parse(body) as { id?: unknown }) : {};
            id = typeof parsed.id === 'string' ? parsed.id.trim() : '';
          } catch {
            json(res, 400, { ok: false, error: 'invalid json' });
            return;
          }
          if (!id) {
            json(res, 400, { ok: false, error: 'device id required' });
            return;
          }
          if (id.startsWith('usb:tcp:') && !usbTcpTargetAllowed(id)) {
            json(res, 400, { ok: false, error: 'usb tcp host must be loopback' });
            return;
          }
          const snap = opts.bus.snapshot();
          const bookmarks = (opts.commands.getSettings?.().bookmarks ?? []).map((item) => item.id);
          if (
            !bleSelectIdAllowed(
              id,
              snap.nearby.map((item) => item.id),
              snap.targetId,
              bookmarks,
            )
          ) {
            json(res, 400, { ok: false, error: 'device is not nearby or bookmarked' });
            return;
          }
          try {
            opts.commands.selectBle(id);
            json(res, 200, { ok: true, id });
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            json(res, 409, { ok: false, error: message });
          }
        })
        .catch((error) => {
          if (!res.writableEnded) {
            json(res, 413, { ok: false, error: error instanceof Error ? error.message : 'bad body' });
          }
        });
      return;
    }
    if (method === 'POST' && url.pathname === '/ble/unlock') {
      drainBody(req);
      try {
        opts.commands.unlockBle();
        json(res, 200, { ok: true, locked: false });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        json(res, 409, { ok: false, error: message });
      }
      return;
    }
    if (method === 'POST' && url.pathname === '/ble/rescan') {
      drainBody(req);
      try {
        opts.commands.rescanBle();
        json(res, 200, { ok: true });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        json(res, 409, { ok: false, error: message });
      }
      return;
    }
    if (method === 'POST' && url.pathname === '/start') {
      drainBody(req);
      opts.commands.start();
      json(res, 200, { ok: true, running: true });
      return;
    }
    if (method === 'POST' && url.pathname === '/ledger/app-name') {
      void readBody(req)
        .then((body) => {
          try {
            const parsed = body ? (JSON.parse(body) as { name?: unknown }) : {};
            const raw = typeof parsed.name === 'string' ? parsed.name : '';
            const name = sanitizeOpenAppName(raw);
            if (!name) {
              json(res, 400, { ok: false, error: 'name required' });
              return;
            }
            opts.commands.setOpenAppName(name);
            json(res, 200, { ok: true, name });
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            json(res, 409, { ok: false, error: message });
          }
        })
        .catch((error) => {
          if (!res.writableEnded) {
            json(res, 413, { ok: false, error: error instanceof Error ? error.message : 'bad body' });
          }
        });
      return;
    }
    if (method === 'POST' && url.pathname === '/stop') {
      drainBody(req);
      opts.commands.stop();
      json(res, 200, { ok: true, running: false });
      return;
    }
    if (method === 'POST' && url.pathname === '/logs/clear') {
      drainBody(req);
      opts.bus.clearLogs();
      json(res, 200, { ok: true });
      return;
    }
    if (method === 'POST' && url.pathname === '/pairing') {
      void readBody(req)
        .then((body) => {
          let code = '';
          try {
            const parsed = body ? (JSON.parse(body) as { code?: unknown }) : {};
            code = typeof parsed.code === 'string' ? parsed.code : '';
          } catch {
            json(res, 400, { ok: false, error: 'invalid json' });
            return;
          }
          const digits = code.replace(/\D/g, '');
          if (digits.length !== 6) {
            json(res, 400, { ok: false, error: 'pairing code must be 6 digits' });
            return;
          }
          if (!opts.pairing.isWaiting() || !opts.pairing.submit(digits)) {
            json(res, 409, { ok: false, error: 'pairing is not pending' });
            return;
          }
          json(res, 200, { ok: true });
        })
        .catch((error) => {
          if (!res.writableEnded) {
            json(res, 413, { ok: false, error: error instanceof Error ? error.message : 'bad body' });
          }
        });
      return;
    }
    if (method === 'GET') {
      const name = FILES[url.pathname];
      if (!name) {
        res.statusCode = 404;
        res.end('not found');
        return;
      }
      const file = path.join(uiDir, name);
      fs.readFile(file, (error, data) => {
        if (error) {
          res.statusCode = 404;
          res.end('not found');
          return;
        }
        res.setHeader('Content-Type', MIME[path.extname(name)] ?? 'application/octet-stream');
        res.setHeader('Cache-Control', 'no-store');
        res.end(data);
      });
      return;
    }
    res.statusCode = 405;
    res.end('method not allowed');
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, '127.0.0.1', () => {
      const address = server.address();
      const bound = typeof address === 'object' && address ? address.port : opts.port;
      boundPort = bound;
      resolve({
        port: bound,
        url: `http://127.0.0.1:${bound}`,
        close() {
          for (const client of clients) {
            client.end();
          }
          clients.clear();
          return new Promise((done, fail) => {
            server.close((error) => (error ? fail(error) : done()));
          });
        },
      });
    });
  });
}

function writeSse(
  res: http.ServerResponse,
  bus: StatusBus,
  clients: Set<http.ServerResponse>,
): void {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': UI_CSP,
  });
  res.write('\n');
  clients.add(res);
  const ping = setInterval(() => {
    res.write(': ping\n\n');
  }, 15_000);
  const unsubscribe = bus.subscribe((status) => {
    res.write(`data: ${JSON.stringify(status)}\n\n`);
  });
  const cleanup = () => {
    clearInterval(ping);
    unsubscribe();
    clients.delete(res);
  };
  res.on('close', cleanup);
  res.on('error', cleanup);
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  setUiSecurityHeaders(res);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

function drainBody(req: http.IncomingMessage): void {
  req.resume();
}

function setUiSecurityHeaders(res: http.ServerResponse): void {
  if (res.headersSent) {
    return;
  }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', UI_CSP);
}

const MAX_UI_BODY_BYTES = 262_144;

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk) => {
      const buf = Buffer.from(chunk);
      total += buf.length;
      if (total > MAX_UI_BODY_BYTES) {
        req.destroy();
        reject(new Error('request body too large'));
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
