/**
 * Where an `/agent endpoint` may point.
 *
 * The bot POSTs to the URL from the host machine and shows errors to the user,
 * so an unrestricted URL lets any user reach — and probe — the host's own
 * network: localhost services, the router, a cloud metadata endpoint, other
 * machines on the LAN or tailnet. Everyone but the bot owner must use https to
 * a public address. Checked when the endpoint is saved and again before every
 * request, since DNS can change in between.
 *
 * Side-effect free; exported for tests.
 */
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

function ipv4Private(ip) {
  const [a, b] = ip.split('.').map(Number);
  return a === 0 || a === 10 || a === 127
    || (a === 100 && b >= 64 && b <= 127) // CGNAT, incl. Tailscale
    || (a === 169 && b === 254) // link-local, cloud metadata
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 192 && b === 0)
    || (a === 198 && (b === 18 || b === 19))
    || a >= 224; // multicast, reserved, broadcast
}

/** True for any address that isn't a plain public unicast one. Pure. */
export function isPrivateAddress(ip) {
  const v = isIP(ip);
  if (v === 4) return ipv4Private(ip);
  if (v !== 6) return true;
  const s = ip.toLowerCase();
  // IPv4-mapped/compatible, dotted (::ffff:127.0.0.1) or hex (::ffff:7f00:1, how URL() writes it)
  const dotted = s.match(/^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) return ipv4Private(dotted[1]);
  const hex = s.match(/^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const n = (parseInt(hex[1], 16) << 16 >>> 0) + parseInt(hex[2], 16);
    return ipv4Private([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.'));
  }
  return s === '::' || s === '::1'
    || /^f[cd]/.test(s) // unique local fc00::/7
    || /^fe[89ab]/.test(s) // link-local fe80::/10
    || /^ff/.test(s) // multicast
    || s.startsWith('64:ff9b:') || s.startsWith('2001:db8:');
}

/**
 * { ok: true } or { ok: false, reason } for a user-supplied endpoint URL.
 * `resolve(host)` returns the host's addresses; injectable for tests.
 */
export async function checkEndpointUrl(raw, { isOwner = false, resolve = (h) => lookup(h, { all: true }).then((r) => r.map((x) => x.address)) } = {}) {
  let url;
  try { url = new URL(String(raw)); } catch { return { ok: false, reason: 'That isn\'t a valid URL.' }; }
  if (isOwner) return url.protocol === 'https:' || url.protocol === 'http:' ? { ok: true } : { ok: false, reason: 'Use an http(s) URL.' };
  if (url.protocol !== 'https:') return { ok: false, reason: 'Use an https:// URL.' };
  if (url.username || url.password) return { ok: false, reason: 'Don\'t put credentials in the URL; pass the key as the last argument.' };
  const host = url.hostname.replace(/^\[|\]$/g, '');
  let addrs;
  try { addrs = isIP(host) ? [host] : await resolve(host); } catch { return { ok: false, reason: `Couldn't resolve ${host}.` }; }
  if (!addrs?.length) return { ok: false, reason: `Couldn't resolve ${host}.` };
  if (addrs.some(isPrivateAddress)) return { ok: false, reason: `${host} points at a private or local address, which only the bot owner may use.` };
  return { ok: true };
}

/** A URL safe to print in logs: scheme, host and port only. */
export function urlForLog(raw) {
  try { const u = new URL(String(raw)); return `${u.protocol}//${u.host}`; } catch { return '(invalid url)'; }
}
