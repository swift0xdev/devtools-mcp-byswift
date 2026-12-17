import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { PACKAGE_NAME } from "@byswift/devtools-protocol";
import { ExtensionBridge } from "./bridge.js";
import { loadOrCreateConfig } from "./config.js";
import { registerPhase1Tools } from "./tools/register.js";

export interface ServerStartOptions {
  port?: number;
  token?: string;
}

export async function startMcpServer(options: ServerStartOptions = {}): Promise<void> {
  const config = loadOrCreateConfig(options);
  const bridge = new ExtensionBridge({
    host: config.host,
    port: config.port,
    token: config.token,
  });

  await bridge.start();

  const mcpServer = new McpServer({
    name: PACKAGE_NAME,
    version: "0.3.0",
  });

  registerPhase1Tools(mcpServer, bridge);

  const transport = new StdioServerTransport();
  await mcpServer.connect(transport);

  console.error(`[${PACKAGE_NAME}] MCP stdio server ready`);

  const shutdown = async () => {
    console.error(`[${PACKAGE_NAME}] Shutting down...`);
    await mcpServer.close().catch(() => undefined);
    await bridge.stop().catch(() => undefined);
    process.exit(0);
  };

  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
}
