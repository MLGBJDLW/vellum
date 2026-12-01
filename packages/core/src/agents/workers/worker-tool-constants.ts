// ============================================
// Worker Tool Constants
// ============================================
// Shared tool set definitions for worker agents

const read = [
  "read_file",
  "read_many_files",
  "glob",
  "search_files",
  "codebase_search",
  "list_dir",
];
const edit = ["write_file", "multi_edit", "apply_diff", "search_and_replace"];
const shellTools = ["bash", "shell", "shell_session"];
const inspect = ["lsp_hover", "lsp_definition", "lsp_references", "lsp_symbols", "lsp_diagnostics"];

/**
 * Allowed tool names for each worker type.
 * Workers can only use tools from their allowed set.
 */
export const WORKER_TOOL_SETS: Record<string, readonly string[]> = {
  analyst: [...read, ...inspect],
  architect: [...read, ...edit],
  coder: [...read, ...edit, ...inspect, "apply_patch", ...shellTools],
  devops: [...read, ...edit, ...shellTools],
  qa: [...read, ...edit, ...inspect, ...shellTools],
  researcher: [...read, "web_fetch", "web_search", "doc_lookup"],
  security: [...read, ...inspect],
  writer: [...read, ...edit],
} as const;
