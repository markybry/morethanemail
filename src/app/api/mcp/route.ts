import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { mcpServer } from "@/lib/mcpServer";
import { resourceMetadataUrl, userForToken } from "@/lib/oauth";

// The MCP server (streamable HTTP, stateless): each request carries its OAuth
// token, and runs as that token's user. No token, or a dead one: 401, pointing
// the client at where to sign in.
export const maxDuration = 300;

async function handle(req: Request) {
  const userId = await userForToken(req.headers.get("authorization"));
  if (!userId)
    return Response.json(
      { error: "invalid_token", error_description: "Sign in to More Than Email to connect." },
      { status: 401, headers: { "WWW-Authenticate": `Bearer resource_metadata="${resourceMetadataUrl()}"` } },
    );
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  const server = mcpServer({ userId });
  await server.connect(transport);
  try {
    return await transport.handleRequest(req);
  } finally {
    // Stateless: nothing to keep once the answer is out (JSON responses are complete here).
    void server.close().catch(() => {});
  }
}

export const POST = handle;
export const GET = handle;
export const DELETE = handle;
