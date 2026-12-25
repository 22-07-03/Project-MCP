// MCP server endpoint (Streamable HTTP). /mcp is the public address; /api/mcp is an alias.
// All logic lives in src/lib/mcp/http.ts.
import { handleMcpOptions, handleMcpRequest } from "@/lib/mcp/http";

export async function POST(request: Request) {
  return handleMcpRequest(request);
}

export async function GET(request: Request) {
  return handleMcpRequest(request);
}

export async function DELETE(request: Request) {
  return handleMcpRequest(request);
}

export async function OPTIONS() {
  return handleMcpOptions();
}
