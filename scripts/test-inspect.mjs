import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import fs from 'node:fs';

const config = JSON.parse(fs.readFileSync('/home/gujing/.config/suslide-connect/default.json', 'utf8'));
console.log('Loaded config:', {
  deckId: config.deckId,
  mcpUrl: config.mcpUrl,
  tokenPrefix: config.token.slice(0, 8) + '...'
});

const client = new Client({ name: 'suslide-subagent-client', version: '1.0.0' });

await client.connect(new StreamableHTTPClientTransport(new URL(config.mcpUrl), {
  requestInit: {
    headers: {
      Authorization: `Bearer ${config.token}`
    }
  }
}));

console.log('Connected successfully to SuSlide MCP server.');

// List tools
const tools = await client.listTools();
console.log('Available tools:', tools.tools.map(t => t.name));

// Inspect presentation
const inspectRes = await client.callTool({
  name: 'presentation_inspect',
  arguments: { deckId: config.deckId }
});

const inspectText = inspectRes.content?.find(c => c.type === 'text')?.text;
const inspectData = JSON.parse(inspectText);
console.log('Presentation Inspect Summary:');
console.log('Title:', inspectData.title);
console.log('Revision:', inspectData.revision);
console.log('Slides count:', inspectData.slides?.length);
console.log('Slides:', JSON.stringify(inspectData.slides, null, 2));
console.log('Total objects:', inspectData.totalObjects);
console.log('Objects:', JSON.stringify(inspectData.objects, null, 2));

await client.close();
