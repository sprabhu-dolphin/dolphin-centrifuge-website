// Owner ruling 2026-11-28: only dolphincentrifuge.com answers for search engines.
// The production Pages address (dolphin-centrifuge-website.pages.dev) was indexed as a
// copy of the real site. Every request on that exact host gets a permanent redirect to
// the same path on the real domain. Every other host (dolphincentrifuge.com, www, branch
// and commit preview addresses) passes straight through untouched.
// Preview addresses keep working for agent testing; Cloudflare already sends
// X-Robots-Tag: noindex on them.
// To undo: delete this file and set public/_routes.json back to its previous include list
// (see the vault note "Dolphin Website - Built-in Work That Must Not Be Lost").
const PRODUCTION_PAGES_HOST = 'dolphin-centrifuge-website.pages.dev';
const CANONICAL_ORIGIN = 'https://dolphincentrifuge.com';

export async function onRequest(context) {
  const url = new URL(context.request.url);
  if (url.hostname === PRODUCTION_PAGES_HOST) {
    const idempotent = context.request.method === 'GET' || context.request.method === 'HEAD';
    return Response.redirect(`${CANONICAL_ORIGIN}${url.pathname}${url.search}`, idempotent ? 301 : 308);
  }
  return context.next();
}
