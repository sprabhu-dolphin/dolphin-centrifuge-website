// /mcp on the apex -> dolphin-mcp Worker (remote MCP server for AI agents) over the Pages service binding MCP.
// The binding is the only way in: the Worker has no public address (workers_dev = false in its wrangler.toml).
const PASS = ['content-type', 'accept', 'mcp-protocol-version', 'mcp-session-id', 'last-event-id', 'authorization',
  'user-agent', 'accept-language', 'origin', 'access-control-request-method', 'access-control-request-headers'];
// x-dolphin-client-ip is never in PASS: it is set below only from this request's cf-connecting-ip (set by Cloudflare,
// not choosable by the caller), and the Worker keys its request_quote rate limit on it.
export const CLIENT_IP_HEADER = 'x-dolphin-client-ip';

const unavailable = () => Response.json(
  { error: 'Dolphin MCP server is temporarily unavailable. Contact sales@dolphincentrifuge.com or (248) 522-2573.' },
  { status: 503, headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' } },
);

export async function onRequest(context) {
  const { request } = context;
  const binding = context.env && context.env.MCP;
  if (!binding || typeof binding.fetch !== 'function') return unavailable();
  const url = new URL(request.url);
  const headers = new Headers();
  // The MCP Worker answers 404 to any call without this header; old Pages Functions never send it.
  headers.set('x-dolphin-via', 'site-helpers');
  for (const name of PASS) {
    const v = request.headers.get(name);
    if (v) headers.set(name, v);
  }
  const ray = request.headers.get('cf-ray');
  if (ray) headers.set('x-dolphin-cf-ray', ray);
  const ip = request.headers.get('cf-connecting-ip');
  if (ip) headers.set(CLIENT_IP_HEADER, ip);
  const hasBody = !['GET', 'HEAD', 'OPTIONS'].includes(request.method);
  try {
    // The service binding is the only route to the Worker; the host name in this URL is never resolved publicly.
    const upstream = new Request('https://dolphin-mcp' + url.pathname + url.search, {
      method: request.method, headers, body: hasBody ? request.body : undefined, redirect: 'manual', duplex: 'half',
    });
    const response = await binding.fetch(upstream);
    return new Response(response.body, response);
  } catch {
    return unavailable();
  }
}
