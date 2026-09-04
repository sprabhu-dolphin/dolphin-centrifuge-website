import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const read = (relativePath) => readFileSync(path.join(root, relativePath), 'utf8');

test('OpenAI Ads Pixel is env-driven, production-guarded, and uses the official loader', () => {
  const layout = read('src/layouts/BaseLayout.astro');
  const pixelBootstrap = layout.match(
    /const openAIAdsPixelId[\s\S]*?const contactWorkerBaseUrl/,
  )?.[0];

  assert.ok(pixelBootstrap, 'BaseLayout must define one OpenAI Ads Pixel bootstrap');
  assert.match(pixelBootstrap, /PUBLIC_OPENAI_ADS_PIXEL_ID/);
  assert.match(pixelBootstrap, /productionHosts\.indexOf\(window\.location\.hostname\) === -1/);
  assert.match(pixelBootstrap, /https:\/\/bzrcdn\.openai\.com\/sdk\/oaiq\.min\.js/);
  assert.match(pixelBootstrap, /oaiq\("init",\s*\{\s*pixelId:/);
  assert.doesNotMatch(pixelBootstrap, /debug\s*:/);
  assert.doesNotMatch(pixelBootstrap, /page_viewed|oppref|\buser\s*:/);
});

test('only confirmed quote-request leads emit the standard opted-out conversion', () => {
  const layout = read('src/layouts/BaseLayout.astro');
  const contactPage = read('src/pages/contact-for-alfa-laval-centrifuges.astro');
  const usedOilPage = read('src/pages/used-oil.astro');
  const contactSuccessIndex = contactPage.indexOf('if (result.success)');
  const contactLeadDispatchIndex = contactPage.indexOf("new CustomEvent('dolphin:generate-lead'");
  const usedOilSuccessIndex = usedOilPage.indexOf('if (response.ok && result.success)');
  const usedOilLeadDispatchIndex = usedOilPage.indexOf("new CustomEvent('dolphin:generate-lead'");

  assert.ok(contactSuccessIndex >= 0, 'contact form must retain its confirmed-success branch');
  assert.ok(contactLeadDispatchIndex > contactSuccessIndex, 'contact lead event must remain after confirmed success');
  assert.ok(usedOilSuccessIndex >= 0, 'used-oil form must retain its confirmed-success branch');
  assert.ok(usedOilLeadDispatchIndex > usedOilSuccessIndex, 'used-oil lead event must remain after confirmed success');
  assert.match(layout, /if \(detail\.lead_type !== 'quote_request'\) return;/);
  assert.match(
    layout,
    /window\.oaiq\('measure', 'lead_created', \{ type: 'customer_action' \}, \{ opt_out: true \}\);/,
  );
  assert.match(
    layout,
    /try \{\s*if \(typeof window\.oaiq !== 'function'\) return;[\s\S]*?\} catch \(e\) \{\}/,
  );
});

test('privacy policy discloses OpenAI Ads measurement and browser controls', () => {
  const privacy = read('src/pages/dolphin-centrifuge-privacy-policy.astro');

  assert.match(privacy, /"dateModified": "2026-09-04"/);
  assert.match(privacy, /OpenAI Ads Measurement Pixel/);
  assert.match(privacy, /<code>__oppref<\/code>/);
  assert.match(privacy, /automatic advanced matching is enabled/);
  assert.match(privacy, /hash it in your browser/);
  assert.match(privacy, /block or delete cookies using your browser controls/);
});
