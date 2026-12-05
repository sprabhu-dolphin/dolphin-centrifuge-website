// Rate-limit key for request_quote, and the hashed caller id handed to the contact-form Worker.
//
// Why x-dolphin-client-ip can be trusted here: this Worker has no public address (wrangler.toml: workers_dev = false, no routes),
// so the only way in is the Pages service binding MCP used by workers/site-helpers/handlers/mcp/[[path]].js. That Function never copies an incoming
// x-dolphin-client-ip; it sets the header itself from Cloudflare's cf-connecting-ip, which a caller cannot choose.

// IPv4 or IPv6 text (hex digits, dots, colons; an optional %zone is not expected from Cloudflare), at most 45 characters.
const IP_RE = /^(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9a-fA-F:]*:[0-9a-fA-F:.]*)$/;

export function wellFormedIp(value) {
  const v = String(value || '').trim();
  return v.length > 0 && v.length <= 45 && IP_RE.test(v) ? v : '';
}

/** x-dolphin-client-ip (set by the Pages Function) when well formed, else CF-Connecting-IP, else 'unknown'. */
export function clientKey(request) {
  return wellFormedIp(request.headers.get('x-dolphin-client-ip'))
    || String(request.headers.get('CF-Connecting-IP') || '').trim()
    || 'unknown';
}

/** First 16 hex characters of SHA-256 of the key; the literal 'unknown' stays 'unknown'. The raw address never leaves this Worker. */
export async function clientHash(key) {
  if (!key || key === 'unknown') return 'unknown';
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)));
  return Array.from(digest.slice(0, 8), (b) => b.toString(16).padStart(2, '0')).join('');
}
