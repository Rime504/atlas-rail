import { readFileSync } from 'node:fs';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const NOT_RUNNING = 'Atlas Rail is not running, so nothing was paid. Ask the owner to run "npx atlasrails agent" in their own terminal and leave it open.';

const TOOLS = [
  {
    name: 'pay',
    description:
      "Pay the seller in the owner's rules for one URL, with test money on Solana Devnet. Atlas Rail checks the rules before anything is signed. The answer starts with PAID, NOT PAID, STILL WORKING or NOT KNOWN: only PAID means paid. This makes the payment; it does not fetch the URL. Call spending_rules first.",
    inputSchema: {
      type: 'object' as const,
      properties: {
        amount_usd: { type: 'string', description: 'Dollars, for example "0.50"' },
        url: { type: 'string', description: 'What the payment is for' },
        approval_id: { type: 'string', description: 'Only after the owner signed a waiting payment: the id from that answer' },
      },
      required: ['amount_usd', 'url'],
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
  },
  {
    name: 'payment_status',
    description: 'What happened to a payment that answered STILL WORKING. Never pays.',
    inputSchema: {
      type: 'object' as const,
      properties: { payment_id: { type: 'string', description: 'The id from the STILL WORKING answer' } },
      required: ['payment_id'],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'spending_rules',
    description: 'What the owner allows: how much, to which seller and for which URLs. Only the owner can change it.',
    inputSchema: { type: 'object' as const, properties: {} },
    annotations: { readOnlyHint: true },
  },
];

const ROUTES: Record<string, { method: string; path: string }> = {
  pay: { method: 'POST', path: '/pay' },
  payment_status: { method: 'POST', path: '/status' },
  spending_rules: { method: 'GET', path: '/rules' },
};

/** `endpointFile` is what `atlasrails agent` writes. Read on every call, so the owner can restart it. */
export function createMcpServer(endpointFile: string, version: string): Server {
  const server = new Server({ name: 'atlasrails', version }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const answer = (text: string, isError = false) => ({ content: [{ type: 'text' as const, text }], isError });
    const route = Object.hasOwn(ROUTES, params.name) ? ROUTES[params.name] : undefined;
    if (!route) return answer(`Unknown tool ${params.name}`, true);

    let endpoint: { url: string; token: string };
    try {
      endpoint = JSON.parse(readFileSync(endpointFile, 'utf8')) as typeof endpoint;
    } catch {
      return answer(NOT_RUNNING, true);
    }
    try {
      const response = await fetch(`${endpoint.url}${route.path}`, {
        method: route.method,
        headers: { authorization: `Bearer ${endpoint.token}`, 'content-type': 'application/json' },
        ...(route.method === 'POST' ? { body: JSON.stringify(params.arguments ?? {}) } : {}),
      });
      const { text } = (await response.json()) as { text: string };
      return answer(text, !response.ok);
    } catch (error) {
      // Refused means the request never arrived. Anything else may have cut off a payment.
      const refused = (error as { cause?: { code?: string } }).cause?.code === 'ECONNREFUSED';
      if (refused || params.name !== 'pay') return answer(NOT_RUNNING, true);
      return answer('NOT KNOWN. Atlas Rail stopped while it was paying. Do not pay again. Ask the owner to check the chain.', true);
    }
  });
  return server;
}

/** Talks MCP on stdin and stdout until the assistant closes them. */
export async function runMcpServer(endpointFile: string, version: string): Promise<void> {
  await createMcpServer(endpointFile, version).connect(new StdioServerTransport());
}
