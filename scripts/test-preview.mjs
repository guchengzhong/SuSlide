import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import fs from 'node:fs';

const config = JSON.parse(fs.readFileSync('/home/gujing/.config/suslide-connect/default.json', 'utf8'));
const client = new Client({ name: 'suslide-preview-subagent', version: '1.0.0' });

await client.connect(new StreamableHTTPClientTransport(new URL(config.mcpUrl), {
  requestInit: {
    headers: {
      Authorization: `Bearer ${config.token}`
    }
  }
}));

const res = await client.callTool({
  name: 'slide_preview',
  arguments: {
    deckId: config.deckId,
    slideId: 'slide_40439043b48342cb9a95',
    proposalId: 'proposal_f8bab88a93594a57bc6d'
  }
});

console.log('Preview call result isError:', res.isError);
console.log('Content items:', res.content?.map(c => ({ type: c.type, mimeType: c.mimeType, textPreview: c.text?.slice(0, 100) })));

await client.close();
