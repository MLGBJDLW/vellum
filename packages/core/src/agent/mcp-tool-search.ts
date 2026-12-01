import type { ToolDefinition } from "@vellum/provider";

/** Keep large remote inventories out of the initial provider request. */
export function mcpToolSearch(tools: ToolDefinition[], loaded: Set<string>) {
  const catalog = tools.filter((tool) => tool.name.startsWith("mcp:"));
  if (catalog.length <= 15) return undefined;
  const search: ToolDefinition = {
    name: "mcp_tool_search",
    description: `Search ${catalog.length} connected MCP tools by keywords in their names or descriptions. Selected tools become available on the next turn. Use an exact tool name to load a specific schema.`,
    inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  };
  return {
    tools: [
      ...tools.filter((tool) => !tool.name.startsWith("mcp:") || loaded.has(tool.name)),
      search,
    ],
    search(query: unknown) {
      if (typeof query !== "string" || !query.trim()) return { error: "Provide search keywords." };
      const terms = query.toLowerCase().trim().split(/\s+/);
      const matches = catalog
        .map((tool) => {
          const name = tool.name.toLowerCase();
          const description = tool.description.toLowerCase();
          const score =
            name === query.toLowerCase().trim()
              ? Infinity
              : terms.reduce(
                  (total, term) =>
                    total + (name.includes(term) ? 3 : description.includes(term) ? 1 : 0),
                  0
                );
          return { tool, score };
        })
        .filter(({ score }) => score > 0)
        .sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name));
      const selected = matches.slice(0, 5).map(({ tool }) => tool.name);
      for (const name of selected) loaded.add(name);
      return { selected, totalMatches: matches.length };
    },
  };
}
