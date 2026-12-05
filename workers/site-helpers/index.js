// One Worker for the four website helpers, reached only through zone routes on dolphincentrifuge.com (the Worker has no
// public address). Each handler is the same function the Pages project used to run, called with the same context shape
// ({ request, env }); any other path is passed through to the Pages site untouched.
import { onRequest as adsAttribution } from './handlers/api/ads-attribution.js';
import { onRequest as centralAgent } from './handlers/central/agent/[[path]].js';
import { onRequest as centralApi } from './handlers/central/api/[[path]].js';
import { onRequest as mcp } from './handlers/mcp/[[path]].js';

export function pick(pathname) {
  if (pathname === '/api/ads-attribution') return adsAttribution;
  if (pathname === '/central/api' || pathname.startsWith('/central/api/')) return centralApi;
  if (pathname === '/central/agent' || pathname.startsWith('/central/agent/')) return centralAgent;
  if (pathname === '/mcp' || pathname.startsWith('/mcp/')) return mcp;
  return null;
}

export default {
  async fetch(request, env, ctx) {
    const handler = pick(new URL(request.url).pathname);
    if (!handler) return fetch(request);
    const response = await handler({ request, env, waitUntil: (p) => ctx.waitUntil(p), next: () => fetch(request) });
    const out = new Response(response.body, response);
    out.headers.set('x-dolphin-helper', 'worker');
    return out;
  },
};
