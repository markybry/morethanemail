import { appUrl } from "@/lib/google";
import { mcpUrl } from "@/lib/oauth";

// Where an MCP client learns who signs it in for /api/mcp (also asked for at
// /.well-known/oauth-protected-resource/api/mcp).
export function GET() {
  return Response.json(
    { resource: mcpUrl(), authorization_servers: [appUrl()], bearer_methods_supported: ["header"], resource_name: "More Than Email" },
    { headers: { "Access-Control-Allow-Origin": "*" } },
  );
}
