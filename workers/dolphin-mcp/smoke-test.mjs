// Minimal MCP client smoke test: node smoke-test.mjs [endpoint]
// Runs initialize, tools/list and the read-only tools. Never calls request_quote.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const endpoint = process.argv[2] || 'http://127.0.0.1:8787/mcp';
const client = new Client({ name: 'dolphin-mcp-smoke', version: '1.0.0' });
// The Worker answers 404 unless x-dolphin-via is set; the zone route (dolphin-site-helpers) sets it on the real domain,
// so this header is only needed when talking straight to a local wrangler dev instance.
await client.connect(new StreamableHTTPClientTransport(new URL(endpoint), { requestInit: { headers: { 'x-dolphin-via': 'site-helpers' } } }));
const info = client.getServerVersion();
console.log('server:', info.name, info.version);
console.log('instructions:', client.getInstructions());
const { tools } = await client.listTools();
console.log('tools:', tools.map((t) => t.name).join(', '));

const calls = [
  ['get_centrifuge_specs', { model: 'MOPX 207' }],
  ['list_centrifuge_models', { type: 'decanter' }],
  ['check_dolphin_stock', {}],
  ['size_centrifuge', { bowl_diameter_m: 0.4064, rpm: 6000 }],
  ['list_alfa_laval_published_documents', {}],
  ['get_alfa_laval_published_figures', { model: 'MAB 204' }],
  ['get_alfa_laval_published_figures', { model: 'MOPX 207' }],
  ['get_alfa_laval_published_figures', { model: 'WHPX 999' }],
  ['get_machine_datasheet', { model: 'MOPX 207' }],
  ['get_machine_datasheet', { model: 'MOPX' }],
  ['get_machine_datasheet', { model: 'MOPX 999' }],
  ['list_machines', { type: 'manual-clean' }],
  ['get_buyer_question_answer', { question: 'how much does an industrial centrifuge cost' }],
];
for (const [name, args] of calls) {
  const res = await client.callTool({ name, arguments: args });
  const text = res.content?.[0]?.text ?? '';
  console.log(`\n== ${name} ${JSON.stringify(args)} isError=${Boolean(res.isError)}\n${text.slice(0, 700)}${text.length > 700 ? '\n...' : ''}`);
  if (res.isError) process.exitCode = 1;
}
await client.close();
