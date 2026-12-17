import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const deckId = process.argv[2];
const newText = process.argv[3] ?? '与 Agent 一起，让想法成为演示。';
if (!deckId || !process.env.SUSLIDE_AGENT_TOKEN) throw new Error('Usage: node --env-file=.env --import tsx scripts/mcp-probe.ts DECK_ID [TEXT]');
const client = new Client({ name: 'suslide-protocol-probe', version: '0.1.0' });
await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:3001/mcp'), {
  requestInit: { headers: { Authorization: `Bearer ${process.env.SUSLIDE_AGENT_TOKEN}` } },
}));
async function tool(name: string, args: Record<string, unknown>): Promise<any> {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) throw new Error(JSON.stringify(result));
  return JSON.parse((result.content as { type: string; text: string }[]).find(item => item.type === 'text')!.text);
}
try {
  const snapshot = await tool('presentation_inspect', { deckId });
  const target = snapshot.objects.find((object: any) => object.type === 'text' && object.name === '标题') ?? snapshot.objects.find((object: any) => object.type === 'text');
  if (!target) throw new Error('文稿中还没有文本框');
  const object = await tool('object_get', { deckId, slideId: target.slideId, objectId: target.objectId });
  const proposal = await tool('proposal_create', {
    deckId, title: '更新标题，保留其他页面与对象', idempotencyKey: `probe_${crypto.randomUUID()}`,
    readSet: [object.textDependency, ...(object.groupId ? [object.groupsDependency] : [])], ops: [object.object.paragraphs
      ? { type: 'setRichText', slideId: target.slideId, objectId: target.objectId, paragraphs: [{ ...object.object.paragraphs[0], runs: [{ text: newText, style: object.object.paragraphs[0].runs[0]?.style }] }] }
      : { type: 'setText', slideId: target.slideId, objectId: target.objectId, text: newText }],
  });
  console.log(JSON.stringify(proposal));
} finally { await client.close(); }
