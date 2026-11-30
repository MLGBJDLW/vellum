/**
 * MarkdownRenderer Component (T020)
 *
 * Renders markdown content with theme-aware styling for TUI display.
 * Supports headers, bold, italic, inline code, code blocks, lists, and links.
 *
 * @module tui/components/Messages/MarkdownRenderer
 */

import { Box, Text, useStdout } from "ink";
import { Lexer, type Tokens } from "marked";
import type React from "react";
import { memo, useEffect, useId, useMemo, useRef } from "react";
import { useLayoutPositionContext } from "../../context/LayoutPositionContext.js";
import { useDiffMode } from "../../hooks/useDiffMode.js";
import { useTheme } from "../../theme/index.js";
import { openUrl } from "../../utils/open-url.js";
import { sanitize } from "../../utils/textSanitizer.js";
import { Clickable } from "../common/Clickable.js";
import { CodeBlock } from "./CodeBlock.js";
import { DiffView } from "./DiffView.js";
import { StreamingCursor } from "./StreamingText.js";

// =============================================================================
// Types
// =============================================================================

/**
 * Props for the MarkdownRenderer component.
 */
export interface MarkdownRendererProps {
  /** The markdown content to render */
  readonly content: string;
  /** Reduce spacing for compact display (default: false) */
  readonly compact?: boolean;
  /** Override base text color (optional) */
  readonly textColor?: string;
  /** Whether content is currently streaming (optional) */
  readonly isStreaming?: boolean;
  /** Cursor character while streaming (default: '▊') */
  readonly cursorChar?: string;
  /** Whether cursor should blink while streaming (default: true) */
  readonly cursorBlink?: boolean;
}

/**
 * Parsed markdown node types
 */
type MarkdownNodeType =
  | "table"
  | "quote"
  | "text"
  | "header"
  | "bold"
  | "italic"
  | "inline-code"
  | "code-block"
  | "list-item"
  | "link"
  | "paragraph";

/**
 * Parsed markdown node
 */
interface MarkdownNode {
  readonly type: MarkdownNodeType;
  readonly content: string;
  readonly level?: number; // For headers (1-6)
  readonly language?: string; // For code blocks
  readonly unfinished?: boolean;
  readonly table?: Tokens.Table;
  readonly url?: string; // For links
  readonly ordered?: boolean; // For list items
  readonly index?: number; // For ordered list items
}

// =============================================================================
// Parsing Functions
// =============================================================================

interface ParsedMessage {
  content: string;
  nodes: MarkdownNode[];
  stableOffset: number;
  stableNodes: number;
}

function parseMarkdown(content: string, previous?: ParsedMessage): ParsedMessage {
  const cached = previous && content.startsWith(previous.content) ? previous : undefined;
  let stableOffset = cached?.stableOffset ?? 0;
  let stableNodes = cached?.stableNodes ?? 0;
  const nodes = cached?.nodes.slice(0, stableNodes) ?? [];
  const lines = content.slice(stableOffset).split("\n");
  let offset = stableOffset;

  let fence = "";
  let codeBlockLanguage = "";
  let codeBlockContent: string[] = [];

  for (let row = 0; row < lines.length; row++) {
    const line = lines[row] ?? "";
    offset += line.length + 1;
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker?.[1]?.startsWith(fence) && !marker[2]?.trim()) {
        nodes.push({
          type: "code-block",
          content: codeBlockContent.join("\n"),
          language: codeBlockLanguage,
        });
        fence = "";
        codeBlockContent = [];
      } else {
        codeBlockContent.push(line);
      }
      continue;
    }
    if (marker?.[1]) {
      fence = marker[1];
      codeBlockLanguage = marker[2]?.trim().split(/\s+/, 1)[0] ?? "";
      continue;
    }

    const separator = lines[row + 1];
    if (
      line.includes("|") &&
      separator?.includes("-") &&
      /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/.test(separator)
    ) {
      // Confirm the header and delimiter agree before consuming any body rows.
      const header = Lexer.lex(`${line}\n${separator}`)[0];
      if (header?.type === "table") {
        const start = row;
        row++;
        while (
          lines[row + 1]?.includes("|") &&
          !/^ {0,3}(?:`{3,}|~{3,}|#{1,6}\s|>|[-+*]\s|\d+[.)]\s)/.test(lines[row + 1] ?? "")
        )
          row++;
        const table = Lexer.lex(lines.slice(start, row + 1).join("\n"))[0];
        if (table?.type === "table") {
          const raw = table.raw.trimEnd();
          nodes.push({ type: "table", content: raw, table: table as Tokens.Table });
          row = start + raw.split("\n").length - 1;
          for (let skipped = start + 1; skipped <= row; skipped++) {
            offset += (lines[skipped]?.length ?? 0) + 1;
          }
          continue;
        }
        row = start;
      }
    }

    // Empty line - paragraph break
    if (line.trim() === "") {
      // A complete blank line outside a fence closes the preceding blocks.
      // The active paragraph can still become a table when the next line arrives.
      if (row < lines.length - 1) {
        stableOffset = offset;
        stableNodes = nodes.length;
      }
      continue;
    }

    const quoted = /^ {0,3}> ?(.*)$/.exec(line);
    if (quoted) {
      nodes.push({ type: "quote", content: quoted[1] ?? "" });
      continue;
    }

    // Headers
    const headerMatch = line.match(/^(#{1,6})\s+(.+)$/);
    if (headerMatch?.[1] && headerMatch[2]) {
      nodes.push({
        type: "header",
        content: headerMatch[2],
        level: headerMatch[1].length,
      });
      continue;
    }

    // Unordered list items
    const unorderedListMatch = line.match(/^(\s*)[-*+]\s+(.+)$/);
    if (unorderedListMatch?.[2]) {
      nodes.push({
        type: "list-item",
        content: unorderedListMatch[2],
        ordered: false,
        level: Math.floor((unorderedListMatch[1]?.length ?? 0) / 2),
      });
      continue;
    }

    // Ordered list items
    const orderedListMatch = line.match(/^(\s*)(\d+)\.\s+(.+)$/);
    if (orderedListMatch?.[2] && orderedListMatch[3]) {
      nodes.push({
        type: "list-item",
        content: orderedListMatch[3],
        ordered: true,
        index: Number.parseInt(orderedListMatch[2], 10),
        level: Math.floor((orderedListMatch[1]?.length ?? 0) / 2),
      });
      continue;
    }

    // Regular paragraph
    nodes.push({
      type: "paragraph",
      content: line,
    });
  }

  // Handle unclosed code block
  if (fence) {
    nodes.push({
      type: "code-block",
      content: codeBlockContent.join("\n"),
      language: codeBlockLanguage,
      unfinished: true,
    });
  }

  return { content, nodes, stableOffset, stableNodes };
}

/**
 * Parse inline markdown elements (bold, italic, code, links)
 */
interface InlineElement {
  readonly type: "text" | "bold" | "italic" | "inline-code" | "link";
  readonly content: string;
  readonly url?: string;
}

/** Process a regex match and return the corresponding inline element */
function processInlineMatch(match: RegExpMatchArray): InlineElement {
  if (match[1] || match[3]) {
    return { type: "bold", content: match[2] ?? match[4] ?? "" };
  }
  if (match[5] || match[7]) {
    return { type: "italic", content: match[6] ?? match[8] ?? "" };
  }
  if (match[9]) {
    return { type: "inline-code", content: match[10] ?? "" };
  }
  if (match[11]) {
    return { type: "link", content: match[12] ?? "", url: match[13] ?? "" };
  }
  return { type: "text", content: match[0] };
}

function parseInline(text: string): InlineElement[] {
  const elements: InlineElement[] = [];
  const inlineRegex =
    /(\*\*(.+?)\*\*)|(__(.+?)__)|(\*(.+?)\*)|(_([^_]+)_)|(`([^`]+)`)|(\[([^\]]+)\]\(([^)]+)\))/g;

  let lastIndex = 0;
  const matches = [...text.matchAll(inlineRegex)];

  for (const match of matches) {
    const matchIndex = match.index ?? 0;

    if (matchIndex > lastIndex) {
      elements.push({ type: "text", content: text.slice(lastIndex, matchIndex) });
    }

    elements.push(processInlineMatch(match));
    lastIndex = matchIndex + match[0].length;
  }

  if (lastIndex < text.length) {
    elements.push({ type: "text", content: text.slice(lastIndex) });
  }

  if (elements.length === 0) {
    elements.push({ type: "text", content: text });
  }

  return elements;
}

// =============================================================================
// Rendering Components
// =============================================================================

/**
 * Render inline elements with appropriate styling
 */
function InlineRenderer({
  elements,
  textColor,
  codeColor,
  codeBgColor,
  linkColor,
}: {
  readonly elements: InlineElement[];
  readonly textColor: string;
  readonly codeColor: string;
  readonly codeBgColor: string;
  readonly linkColor: string;
}): React.JSX.Element {
  return (
    <Text>
      {elements.map((element, index) => {
        // Use a composite key since elements are static after parsing
        const elementKey = `${element.type}-${index}`;
        switch (element.type) {
          case "bold":
            return (
              <Text key={elementKey} bold color={textColor}>
                {element.content}
              </Text>
            );
          case "italic":
            return (
              <Text key={elementKey} italic color={textColor}>
                {element.content}
              </Text>
            );
          case "inline-code":
            return (
              <Text key={elementKey} backgroundColor={codeBgColor} color={codeColor}>
                {` ${element.content} `}
              </Text>
            );
          case "link":
            return (
              <Text key={elementKey} color={linkColor} underline>
                {element.content}
                {element.url && <Text color={codeColor}> ({element.url})</Text>}
              </Text>
            );
          default:
            return (
              <Text key={elementKey} color={textColor}>
                {element.content}
              </Text>
            );
        }
      })}
    </Text>
  );
}

/** Render GFM cells at their actual terminal width, stacking wide tables in narrow panes. */
const MarkdownTable = memo(
  function MarkdownTable({
    table,
    textColor,
  }: {
    readonly table: Tokens.Table;
    readonly textColor: string;
  }): React.JSX.Element {
    const { theme } = useTheme();
    const componentId = useId();
    const layout = useLayoutPositionContext();
    const { stdout } = useStdout();
    const width = (layout?.contentBounds.width ?? stdout.columns ?? 80) - 4;
    const stacked = width < table.header.length * 8 && table.rows.length > 0;
    const rows = stacked ? table.rows : [table.header, ...table.rows];
    return (
      <Box flexDirection="column" width="100%">
        {rows.map((cells, rowIndex) => (
          <Box
            // biome-ignore lint/suspicious/noArrayIndexKey: rows retain their positions as streamed text is appended.
            key={rowIndex}
            flexDirection={stacked ? "column" : "row"}
            marginTop={stacked && rowIndex > 0 ? 1 : 0}
          >
            {cells.map((cell, column) => {
              const elements = parseInline(cell.text);
              const link = elements.find((element) => element.type === "link")?.url;
              const body = (
                <Text bold={cell.header} color={textColor}>
                  {stacked && <Text bold>{table.header[column]?.text} </Text>}
                  <InlineRenderer
                    elements={elements}
                    textColor={textColor}
                    codeColor={theme.semantic.syntax.keyword}
                    codeBgColor={theme.semantic.background.code}
                    linkColor={theme.colors.info}
                  />
                </Text>
              );
              return (
                <Box
                  // biome-ignore lint/suspicious/noArrayIndexKey: column position identifies a table cell.
                  key={column}
                  width={stacked ? "100%" : `${100 / table.header.length}%`}
                  paddingRight={!stacked && column < cells.length - 1 ? 1 : 0}
                  justifyContent={
                    !stacked && cell.align === "right"
                      ? "flex-end"
                      : !stacked && cell.align === "center"
                        ? "center"
                        : "flex-start"
                  }
                >
                  {link ? (
                    <Clickable
                      id={`${componentId}-${rowIndex}-${column}`}
                      onClick={() => openUrl(link)}
                      height={1}
                    >
                      {body}
                    </Clickable>
                  ) : (
                    body
                  )}
                </Box>
              );
            })}
          </Box>
        ))}
      </Box>
    );
  },
  (previous, next) => previous.table.raw === next.table.raw && previous.textColor === next.textColor
);

/**
 * Detect if content looks like a unified diff.
 * Checks for diff language marker, hunk headers (@@), or file headers (--- / +++).
 */
function isDiffContent(content: string, language?: string): boolean {
  if (language === "diff") {
    return true;
  }
  // Check for unified diff patterns: @@ hunk headers or file headers
  return /^@@\s+-\d+/m.test(content) || (/^---/m.test(content) && /^\+\+\+/m.test(content));
}

// =============================================================================
// Main Component
// =============================================================================

/**
 * MarkdownRenderer displays markdown content with theme-aware styling.
 *
 * Features:
 * - Headers (# ## ###) with bold styling and size indication
 * - Bold (**text**) with bold styling
 * - Italic (*text* or _text_) with dim styling
 * - Inline code (`code`) with inverse styling
 * - Code blocks (```) with border and optional language label
 * - Lists (- or 1.) with proper indentation
 * - Links [text](url) with underline styling
 *
 * @example
 * ```tsx
 * // Basic usage
 * <MarkdownRenderer content="# Hello **world**" />
 *
 * // Compact mode
 * <MarkdownRenderer content={markdown} compact />
 * ```
 */
export const MarkdownRenderer = memo(function MarkdownRenderer({
  content,
  compact = false,
  textColor: textColorOverride,
  isStreaming = false,
  cursorChar = "▊",
  cursorBlink = true,
}: MarkdownRendererProps): React.JSX.Element {
  const { theme } = useTheme();
  const { mode: diffMode } = useDiffMode();
  const componentId = useId();

  // Theme colors
  const textColor = textColorOverride ?? theme.semantic.text.primary;
  const mutedColor = theme.semantic.text.muted;
  const codeColor = theme.semantic.syntax.keyword;
  const codeBgColor = theme.semantic.background.code;
  const linkColor = theme.colors.info;

  // Sanitize content before parsing (normalize line endings, strip dangerous ANSI)
  const sanitizedContent = useMemo(() => sanitize(content), [content]);

  // Parse markdown content
  const previous = useRef<ParsedMessage | undefined>(undefined);
  const parsed = useMemo(
    () => parseMarkdown(sanitizedContent, previous.current),
    [sanitizedContent]
  );
  useEffect(() => {
    previous.current = isStreaming ? parsed : undefined;
  }, [parsed, isStreaming]);
  const nodes = parsed.nodes;

  const cursor = isStreaming ? <StreamingCursor glyph={cursorChar} blink={cursorBlink} /> : null;
  const lastNodeIndex = nodes.length - 1;

  if (nodes.length === 0) {
    return <Box flexDirection="column">{cursor && <Text color={textColor}>{cursor}</Text>}</Box>;
  }

  return (
    <Box flexDirection="column">
      {nodes.map((node, index) => {
        const key = `${node.type}-${index}`;
        const isLastNode = index === lastNodeIndex;

        switch (node.type) {
          case "header": {
            // Headers: bold, with visual indicator for level
            const prefix = "─".repeat(Math.max(1, 4 - (node.level ?? 1)));
            return (
              <Box key={key} marginTop={compact ? 0 : 1} marginBottom={compact ? 0 : 1}>
                <Text bold color={textColor}>
                  {prefix} {node.content}
                  {isLastNode && cursor}
                </Text>
              </Box>
            );
          }

          case "table":
            return (
              <Box key={key} flexDirection="column">
                {node.table && <MarkdownTable table={node.table} textColor={textColor} />}
                {isLastNode && cursor && <Text color={textColor}>{cursor}</Text>}
              </Box>
            );

          case "code-block": {
            // Check if this is a diff and render with DiffView
            if (isDiffContent(node.content, node.language)) {
              return (
                <Box key={key} marginTop={compact ? 0 : 1} marginBottom={compact ? 0 : 1}>
                  <DiffView diff={node.content} compact={compact} mode={diffMode} />
                  {isLastNode && cursor && <Text color={textColor}>{cursor}</Text>}
                </Box>
              );
            }
            return (
              <Box
                key={key}
                flexDirection="column"
                marginTop={compact ? 0 : 1}
                marginBottom={compact ? 0 : 1}
              >
                <CodeBlock
                  code={node.content}
                  language={node.language}
                  streaming={isStreaming && node.unfinished}
                />
                {isLastNode && cursor && <Text color={textColor}>{cursor}</Text>}
              </Box>
            );
          }

          case "list-item": {
            const indent = "  ".repeat(node.level ?? 0);
            const bullet = node.ordered ? `${node.index ?? 1}.` : "•";
            const inlineElements = parseInline(node.content);
            const firstListLink = inlineElements.find((el) => el.type === "link" && el.url);

            const listContent = (
              <Text>
                <Text color={mutedColor}>
                  {indent}
                  {bullet}{" "}
                </Text>
                <InlineRenderer
                  elements={inlineElements}
                  textColor={textColor}
                  codeColor={codeColor}
                  codeBgColor={codeBgColor}
                  linkColor={linkColor}
                />
                {isLastNode && cursor && <Text color={textColor}>{cursor}</Text>}
              </Text>
            );

            return (
              <Box key={key} marginLeft={1}>
                {firstListLink?.url ? (
                  <Clickable
                    id={`${componentId}-link-${index}`}
                    onClick={() => {
                      const u = firstListLink.url;
                      if (u) openUrl(u);
                    }}
                    height={1}
                  >
                    {listContent}
                  </Clickable>
                ) : (
                  listContent
                )}
              </Box>
            );
          }

          default: {
            const inlineElements = parseInline(node.content);
            const firstLink = inlineElements.find((el) => el.type === "link" && el.url);

            const textContent = (
              <Text wrap="wrap">
                {node.type === "quote" && <Text color={mutedColor}>│ </Text>}
                <InlineRenderer
                  elements={inlineElements}
                  textColor={textColor}
                  codeColor={codeColor}
                  codeBgColor={codeBgColor}
                  linkColor={linkColor}
                />
                {isLastNode && cursor && <Text color={textColor}>{cursor}</Text>}
              </Text>
            );

            return (
              <Box key={key}>
                {firstLink?.url ? (
                  <Clickable
                    id={`${componentId}-link-${index}`}
                    onClick={() => {
                      const u = firstLink.url;
                      if (u) openUrl(u);
                    }}
                    height={1}
                  >
                    {textContent}
                  </Clickable>
                ) : (
                  textContent
                )}
              </Box>
            );
          }
        }
      })}
    </Box>
  );
});
