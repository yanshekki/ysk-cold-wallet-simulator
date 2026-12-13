const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

function hostnameOfHost(host: string): string {
  const value = host.trim().toLowerCase();
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    return end > 1 ? value.slice(1, end) : '';
  }
  return value.split(':')[0] ?? '';
}

export function loopbackTcpHost(host: string): boolean {
  return LOOPBACK.has(host.replace(/^\[|\]$/g, '').trim().toLowerCase());
}

export function parseUsbTcpTarget(
  targetId: string,
  defaultPort = 21326,
): { host: string; port: number } | null {
  if (!targetId.startsWith('usb:tcp:')) {
    return null;
  }
  const rest = targetId.slice('usb:tcp:'.length).trim();
  if (!rest) {
    return { host: '127.0.0.1', port: defaultPort };
  }
  const idx = rest.lastIndexOf(':');
  const host = idx > 0 ? rest.slice(0, idx) : rest;
  const port = idx > 0 ? Number(rest.slice(idx + 1)) : defaultPort;
  if (!host || !Number.isInteger(port) || port <= 0 || port > 65535) {
    return null;
  }
  return { host, port };
}

export function usbTcpTargetAllowed(targetId: string, defaultPort = 21326): boolean {
  const parsed = parseUsbTcpTarget(targetId, defaultPort);
  return parsed !== null && loopbackTcpHost(parsed.host);
}

export function bleSelectIdAllowed(
  id: string,
  nearbyIds: readonly string[],
  lockId: string | null | undefined,
  bookmarkIds: readonly string[],
): boolean {
  return nearbyIds.includes(id) || lockId === id || bookmarkIds.includes(id);
}

export function sanitizeOpenAppName(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > 32) {
    return null;
  }
  if (!/^[\x20-\x7E]+$/.test(trimmed)) {
    return null;
  }
  return trimmed;
}

export function loopbackHost(host: string | undefined): boolean {
  if (!host) {
    return false;
  }
  return LOOPBACK.has(hostnameOfHost(host));
}

export function loopbackOrigin(origin: string | undefined): boolean {
  if (!origin) {
    return true;
  }
  try {
    return LOOPBACK.has(new URL(origin).hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** Browser-set site. Absent means a non-browser client on the machine. */
export function browserSiteAllowed(site: string | undefined): boolean {
  if (!site) {
    return true;
  }
  return site === 'same-origin' || site === 'none';
}

export function mutationAllowed(headers: {
  host?: string;
  origin?: string;
  'sec-fetch-site'?: string;
  'x-cws-proxy'?: string;
}): boolean {
  return (
    loopbackHost(headers.host) &&
    loopbackOrigin(headers.origin) &&
    browserSiteAllowed(headers['sec-fetch-site']) &&
    headers['x-cws-proxy'] === '1'
  );
}
