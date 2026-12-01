import { useTUITranslation } from "../../i18n/tui-namespace.js";
/**
 * SessionPicker Component (T056)
 *
 * Modal dialog for selecting a session from the session list.
 * Triggered by Ctrl+S keybinding.
 *
 * @module tui/components/session/SessionPicker
 */

import { getIcons } from "@vellum/shared";
import { Box, type DOMElement, Text } from "ink";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMouseScroll } from "../../hooks/useMouseScroll.js";
import { useInput } from "../../hooks/useTerminalInput.js";
import { useTheme } from "../../theme/index.js";
import { truncateToDisplayWidth } from "../../utils/index.js";
import { Clickable, getVisibleClickBounds } from "../common/Clickable.js";
import { SessionPreview } from "./SessionPreview.js";
import type { SessionMetadata, SessionPickerProps, SessionPreviewMessage } from "./types.js";

// =============================================================================
// Constants
// =============================================================================

/** Maximum height for the session list */
const LIST_MAX_HEIGHT = 12;

/** Maximum height for the preview panel */
const PREVIEW_MAX_HEIGHT = 6;

/** Page size for navigation */
const PAGE_SIZE = 5;

// =============================================================================
// Helper Functions
// =============================================================================

/**
 * Format timestamp for session item display.
 */
function formatTimestamp(date: Date): string {
  const now = new Date();
  const isToday =
    date.getDate() === now.getDate() &&
    date.getMonth() === now.getMonth() &&
    date.getFullYear() === now.getFullYear();

  if (isToday) {
    return date.toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

/**
 * Truncate text with ellipsis.
 * Uses string-width for accurate CJK/Emoji handling.
 */
function truncateText(text: string, maxLength: number): string {
  return truncateToDisplayWidth(text, maxLength);
}

/**
 * Build a minimal preview from session metadata.
 * Used as a graceful fallback when message preview data is unavailable.
 */
function buildFallbackPreviewMessages(session: SessionMetadata): SessionPreviewMessage[] {
  const messages: SessionPreviewMessage[] = [];

  messages.push({
    id: `${session.id}-preview-fallback-title`,
    role: "user",
    content: session.title,
    timestamp: new Date(Math.max(0, session.timestamp.getTime() - 60000)),
  });

  if (session.lastMessage) {
    messages.push({
      id: `${session.id}-preview-fallback-last`,
      role: "assistant",
      content: session.lastMessage,
      timestamp: session.timestamp,
    });
  }

  return messages;
}

// =============================================================================
// Sub-Components
// =============================================================================

/**
 * Session list item in the picker.
 */
interface PickerItemProps {
  readonly session: SessionMetadata;
  readonly isSelected: boolean;
  readonly isActive: boolean;
  readonly primaryColor: string;
  readonly textColor: string;
  readonly mutedColor: string;
  readonly successColor: string;
}

function PickerItem({
  session,
  isSelected,
  isActive,
  primaryColor,
  textColor,
  mutedColor,
  successColor,
}: PickerItemProps): React.JSX.Element {
  const indicator = isSelected ? "▶" : isActive ? "●" : " ";
  const indicatorColor = isSelected ? primaryColor : isActive ? successColor : mutedColor;
  const displayTitle = truncateText(session.title, 35);

  return (
    <Box flexDirection="row" paddingX={1}>
      <Text color={indicatorColor}>{indicator} </Text>
      <Box flexDirection="row" justifyContent="space-between" flexGrow={1}>
        <Text color={isSelected ? primaryColor : textColor} bold={isSelected}>
          {displayTitle}
        </Text>
        <Box flexDirection="row" gap={1}>
          <Text dimColor>({session.messageCount})</Text>
          <Text color={mutedColor}>{formatTimestamp(session.timestamp)}</Text>
        </Box>
      </Box>
    </Box>
  );
}

// =============================================================================
// Main Component
// =============================================================================

/**
 * SessionPicker is a modal dialog for selecting sessions.
 *
 * Features:
 * - j/k or arrow keys for navigation
 * - Enter to select session
 * - Escape or q to close
 * - Preview panel shows selected session messages
 * - Page up/down for faster navigation
 * - g/G to jump to first/last
 *
 * @example
 * ```tsx
 * <SessionPicker
 *   sessions={sessionList}
 *   activeSessionId="current-session"
 *   onSelect={(id) => switchToSession(id)}
 *   onClose={() => setPickerOpen(false)}
 *   isOpen={pickerOpen}
 * />
 * ```
 */
export function SessionPicker({
  sessions,
  activeSessionId,
  loadPreviewMessages,
  onSelect,
  onClose,
  isOpen,
}: SessionPickerProps): React.JSX.Element | null {
  const { t } = useTUITranslation();
  const { theme } = useTheme();

  // Track selection index
  const [selectedIndex, setSelectedIndex] = useState(0);

  // Track scroll offset
  const [scrollOffset, setScrollOffset] = useState(0);
  const listRef = useRef<DOMElement>(null);

  // Prevent double-handling of input
  const handledRef = useRef(false);

  // Calculate visible sessions
  const maxVisible = LIST_MAX_HEIGHT - 4; // Account for header, footer, borders
  useEffect(() => {
    setSelectedIndex((index) => Math.min(index, Math.max(0, sessions.length - 1)));
    setScrollOffset((offset) => Math.min(offset, Math.max(0, sessions.length - maxVisible)));
  }, [sessions.length, maxVisible]);

  const visibleSessions = useMemo(
    () => sessions.slice(scrollOffset, scrollOffset + maxVisible),
    [sessions, scrollOffset, maxVisible]
  );

  // Get selected session
  const selectedSession = sessions[selectedIndex];

  // Preview messages cache and state (performance: cache per session id)
  const previewCacheRef = useRef<Map<string, readonly SessionPreviewMessage[]>>(new Map());
  const [previewMessages, setPreviewMessages] = useState<readonly SessionPreviewMessage[]>([]);
  const previewRequestIdRef = useRef(0);

  // Keep preview messages in sync with selected session.
  // Uses cache when available; otherwise loads via loadPreviewMessages and stores per id.
  useEffect(() => {
    if (!isOpen) {
      return;
    }

    if (!selectedSession) {
      setPreviewMessages([]);
      return;
    }

    const cached = previewCacheRef.current.get(selectedSession.id);
    if (cached) {
      setPreviewMessages(cached);
      return;
    }

    previewRequestIdRef.current += 1;
    const requestId = previewRequestIdRef.current;

    const load = async () => {
      if (!loadPreviewMessages) {
        const fallback = buildFallbackPreviewMessages(selectedSession);
        previewCacheRef.current.set(selectedSession.id, fallback);
        if (previewRequestIdRef.current === requestId) {
          setPreviewMessages(fallback);
        }
        return;
      }

      try {
        const loaded = await loadPreviewMessages(selectedSession.id);
        const messages = loaded ?? buildFallbackPreviewMessages(selectedSession);
        previewCacheRef.current.set(selectedSession.id, messages);
        if (previewRequestIdRef.current === requestId) {
          setPreviewMessages(messages);
        }
      } catch {
        const fallback = buildFallbackPreviewMessages(selectedSession);
        previewCacheRef.current.set(selectedSession.id, fallback);
        if (previewRequestIdRef.current === requestId) {
          setPreviewMessages(fallback);
        }
      }
    };

    void load();
  }, [isOpen, selectedSession, loadPreviewMessages]);

  // Scroll indicators
  const canScrollUp = scrollOffset > 0;
  const canScrollDown = scrollOffset + maxVisible < sessions.length;

  /**
   * Navigate to a specific index.
   */
  const navigateToIndex = useCallback(
    (newIndex: number) => {
      const clampedIndex = Math.max(0, Math.min(newIndex, sessions.length - 1));
      setSelectedIndex(clampedIndex);

      // Adjust scroll to keep selection visible
      if (clampedIndex < scrollOffset) {
        setScrollOffset(clampedIndex);
      } else if (clampedIndex >= scrollOffset + maxVisible) {
        setScrollOffset(clampedIndex - maxVisible + 1);
      }
    },
    [sessions.length, scrollOffset, maxVisible]
  );

  useMouseScroll({
    enabled: isOpen,
    bounds: () => {
      const bounds = getVisibleClickBounds(listRef.current);
      return bounds ? { ...bounds, top: bounds.top - 1, left: bounds.left - 1 } : null;
    },
    onScroll: (delta) =>
      setScrollOffset((offset) =>
        Math.max(0, Math.min(offset + delta, Math.max(0, sessions.length - maxVisible)))
      ),
  });

  /**
   * Handle close action with double-handling prevention.
   */
  const handleClose = useCallback(() => {
    if (handledRef.current) return false;
    handledRef.current = true;
    onClose();
    setTimeout(() => {
      handledRef.current = false;
    }, 0);
    return true;
  }, [onClose]);

  /**
   * Handle select action with double-handling prevention.
   */
  const handleSelect = useCallback(
    (session = selectedSession) => {
      if (handledRef.current || !session) return false;
      handledRef.current = true;
      onSelect(session.id);
      setTimeout(() => {
        handledRef.current = false;
      }, 0);
      return true;
    },
    [onSelect, selectedSession]
  );

  /**
   * Check navigation direction from key input.
   */
  const getNavDirection = (
    input: string,
    key: {
      downArrow: boolean;
      upArrow: boolean;
      pageDown?: boolean;
      pageUp?: boolean;
      ctrl?: boolean;
    }
  ): number | null => {
    if (input === "j" || key.downArrow) return 1;
    if (input === "k" || key.upArrow) return -1;
    if (key.pageDown || (key.ctrl && input === "d")) return PAGE_SIZE;
    if (key.pageUp || (key.ctrl && input === "u")) return -PAGE_SIZE;
    if (input === "g") return -selectedIndex; // Jump to 0
    if (input === "G") return sessions.length - 1 - selectedIndex; // Jump to end
    return null;
  };

  // Handle keyboard input
  useInput(
    (input, key) => {
      if (handledRef.current) return;

      // Close: Escape or q
      if (key.escape || input.toLowerCase() === "q") {
        handleClose();
        return;
      }

      // Select: Enter
      if (key.return) {
        handleSelect();
        return;
      }

      // Navigation
      const delta = getNavDirection(input, key);
      if (delta !== null) {
        navigateToIndex(selectedIndex + delta);
      }
    },
    { isActive: isOpen }
  );

  // Don't render if not open
  if (!isOpen) {
    return null;
  }

  const textColor = theme.semantic.text.primary;
  const mutedColor = theme.semantic.text.muted;
  const primaryColor = theme.colors.primary;
  const successColor = theme.colors.success;

  // Empty state
  if (sessions.length === 0) {
    return (
      <Box
        flexDirection="column"
        borderStyle="double"
        borderColor={primaryColor}
        paddingX={2}
        paddingY={1}
      >
        <Text color={textColor} bold>
          {getIcons().plan} {t("sessionPicker.heading")}
        </Text>
        <Box marginY={1}>
          <Text color={mutedColor} italic>
            {t("sessionPicker.empty")}
          </Text>
        </Box>
        <Clickable id="session-picker-empty-close" onClick={handleClose} enabled={isOpen}>
          <Text color={mutedColor} dimColor>
            {t("sessionPicker.closeHint")}
          </Text>
        </Clickable>
      </Box>
    );
  }

  return (
    <Box flexDirection="column">
      {/* Main modal */}
      <Box
        flexDirection="column"
        borderStyle="double"
        borderColor={primaryColor}
        paddingX={1}
        paddingY={0}
      >
        {/* Header */}
        <Box flexDirection="row" justifyContent="space-between" marginBottom={1}>
          <Text color={textColor} bold>
            {getIcons().plan} {t("sessionPicker.heading")} ({sessions.length})
          </Text>
          <Box flexDirection="row" gap={1}>
            {canScrollUp && <Text color={mutedColor}>↑</Text>}
            {canScrollDown && <Text color={mutedColor}>↓</Text>}
          </Box>
        </Box>

        {/* Session list */}
        <Box ref={listRef} flexDirection="column">
          {visibleSessions.map((session, visibleIndex) => {
            const actualIndex = scrollOffset + visibleIndex;
            return (
              <Clickable
                key={session.id}
                id={`session-picker-${session.id}`}
                enabled={isOpen}
                onClick={() => {
                  navigateToIndex(actualIndex);
                  handleSelect(session);
                }}
              >
                <PickerItem
                  session={session}
                  isSelected={actualIndex === selectedIndex}
                  isActive={session.id === activeSessionId}
                  primaryColor={primaryColor}
                  textColor={textColor}
                  mutedColor={mutedColor}
                  successColor={successColor}
                />
              </Clickable>
            );
          })}
        </Box>

        {/* Footer with keybindings */}
        <Box marginTop={1} flexDirection="row" gap={2}>
          <Text color={mutedColor} dimColor>
            <Text bold>j/k</Text> {t("sessionPicker.navigate")}
          </Text>
          <Clickable
            id="session-picker-select"
            width="auto"
            enabled={isOpen && !!selectedSession}
            onClick={() => handleSelect()}
          >
            <Text color={mutedColor} dimColor>
              <Text bold>Enter</Text> {t("sessionPicker.select")}
            </Text>
          </Clickable>
          <Clickable id="session-picker-close" width="auto" enabled={isOpen} onClick={handleClose}>
            <Text color={mutedColor} dimColor>
              <Text bold>Esc/q</Text> {t("sessionPicker.close")}
            </Text>
          </Clickable>
        </Box>
      </Box>

      {/* Preview panel */}
      {selectedSession && (
        <Box marginTop={1}>
          <SessionPreview
            messages={previewMessages}
            title={selectedSession.title}
            maxHeight={PREVIEW_MAX_HEIGHT}
          />
        </Box>
      )}
    </Box>
  );
}

export default SessionPicker;
