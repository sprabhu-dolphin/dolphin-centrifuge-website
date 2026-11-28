// Owner ruling 2026-11-28: only dolphincentrifuge.com answers for search engines.
// The production Pages address (dolphin-centrifuge-website.pages.dev) was indexed as a
// copy of the real site. Every request on that exact host gets a permanent redirect to
// the same path on the real domain. Every other host (dolphincentrifuge.com, www, branch
// and commit preview addresses) passes straight through untouched.
// Preview addresses keep working for agent testing; Cloudflare already sends
// X-Robots-Tag: noindex on them.
// Second job (owner go-ahead 2026-11-28): a malformed "<page>/1000" or "<page>//1000"
// address gets a permanent redirect to the real page when that page exists; anything else
// falls through to the normal 404.
// To undo: delete this file and set public/_routes.json back to its previous include list
// (see the vault note "Dolphin Website - Built-in Work That Must Not Be Lost").
const PRODUCTION_PAGES_HOST = 'dolphin-centrifuge-website.pages.dev';
const CANONICAL_ORIGIN = 'https://dolphincentrifuge.com';
const STRAY_1000 = /^(\/.*[^/])\/+1000\/?$/;

export async function onRequest(context) {
  const url = new URL(context.request.url);
  const idempotent = context.request.method === 'GET' || context.request.method === 'HEAD';
  if (url.hostname === PRODUCTION_PAGES_HOST) {
    return Response.redirect(`${CANONICAL_ORIGIN}${url.pathname}${url.search}`, idempotent ? 301 : 308);
  }
  const stray = idempotent && context.env && context.env.ASSETS ? STRAY_1000.exec(url.pathname) : null;
  if (stray) {
    const target = new URL(`${stray[1]}/`, url);
    const page = await context.env.ASSETS.fetch(new Request(target, { method: 'HEAD' }));
    if (page.status === 200) return Response.redirect(target.href, 301);
  }
  return context.next();
}
