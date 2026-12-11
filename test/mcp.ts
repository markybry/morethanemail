import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { db } from "@/lib/db";
import { mcpServer } from "@/lib/mcpServer";

// A user in demo mode: the mail functions answer from built-in sample mail, so
// no test reaches Gmail.
export async function testUser(email = `test-${Math.random().toString(36).slice(2)}@example.com`) {
  return db.user.create({ data: { email, name: "Test User", isDemo: true } });
}

// An MCP client connected straight to the app's MCP server, acting as the user.
export async function connect(userId: string, agent = "Test agent") {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const server = mcpServer({ userId, agent });
  await server.connect(serverSide);
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(clientSide);
  // Calls a tool; returns the parsed JSON answer, or throws with its error text.
  const call = async <T = unknown,>(name: string, args: Record<string, unknown> = {}): Promise<T> => {
    const res = (await client.callTool({ name, arguments: args })) as { content: { type: string; text: string }[]; isError?: boolean };
    const text = res.content.map((c) => c.text).join("\n");
    if (res.isError) throw new Error(text);
    return JSON.parse(text) as T;
  };
  return { client, call, close: () => client.close() };
}
