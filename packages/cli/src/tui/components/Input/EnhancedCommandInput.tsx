/**
 * EnhancedCommandInput Component
 *
 * An enhanced version of CommandInput that supports both slash commands
 * and @ mentions. This component adds @ mention autocomplete alongside
 * the existing slash command system.
 *
 * @module tui/components/Input/EnhancedCommandInput
 */

import { Box, type Key, Text } from "ink";
import { useCallback, useMemo, useRef, useState } from "react";
import { type PastedImage, useImagePaste } from "../../hooks/useImagePaste.js";
import { useInputHistory } from "../../hooks/useInputHistory.js";
import { useMentionAutocomplete } from "../../hooks/useMentionAutocomplete.js";
import { useInput } from "../../hooks/useTerminalInput.js";
import { translate } from "../../i18n/tui-namespace.js";
import type { AutocompleteOption } from "./Autocomplete.js";
import { Autocomplete } from "./Autocomplete.js";
import { MentionAutocomplete } from "./MentionAutocomplete.js";
import { parseSlashCommand, type SlashCommand } from "./slash-command-utils.js";
import { TextInput, type TextInputHandle } from "./TextInput.js";

// =============================================================================
// Types
// =============================================================================

/**
 * Props for the EnhancedCommandInput component.
 */
export interface EnhancedCommandInputProps {
  /** Callback when regular text message is submitted */
  readonly onShell?: (command: string) => void;
  readonly onMessage: (text: string, images?: PastedImage[]) => void;
  /** Callback when a slash command is submitted */
  readonly onCommand: (command: SlashCommand) => void;
  /** Available command names for validation (without slash prefix) */
  readonly commands?: readonly string[] | readonly AutocompleteOption[];
  /** Get subcommands for a command (for two-level autocomplete) */
  readonly getSubcommands?: (commandName: string) => readonly AutocompleteOption[] | undefined;
  /** Get level 3 items for a command and subcommand (for three-level autocomplete) */
  readonly getLevel3Items?: (
    commandName: string,
    arg1: string,
    partial: string
  ) => readonly AutocompleteOption[] | undefined;
  /** Enable grouped display with categories (default: false) */
  readonly groupedCommands?: boolean;
  /** Category display order for grouped mode */
  readonly categoryOrder?: readonly string[];
  /** Category labels for i18n */
  readonly categoryLabels?: Record<string, string>;
  /** Placeholder text shown when input is empty */
  readonly placeholder?: string;
  /** Next-step draft accepted with Tab; never submitted implicitly. */
  readonly suggestion?: string;
  /** Disable input interactions */
  readonly disabled?: boolean;
  /** Whether the input is focused (default: true) */
  readonly focused?: boolean;
  /** Enable multiline mode for regular messages */
  readonly multiline?: boolean;
  /** localStorage key for history persistence */
  readonly historyKey?: string;
  /** Current working directory for @ mention file suggestions */
  readonly cwd?: string;
  /** Enable @ mention support (default: true) */
  readonly enableMentions?: boolean;
}

// =============================================================================
// Helper Functions
// =============================================================================

/**
 * Check if input is a slash command.
 */
function isSlashCommand(input: string): boolean {
  return input.startsWith("/") && input.length > 1 && input[1] !== " ";
}

// =============================================================================
// Component
// =============================================================================

/**
 * EnhancedCommandInput provides a text input with both slash command
 * and @ mention support.
 *
 * Features:
 * - Slash command parsing with argument handling
 * - @ mention autocomplete for files, folders, URLs, etc.
 * - Input history navigation (up/down arrows)
 * - Keyboard-driven autocomplete selection
 *
 * @example
 * ```tsx
 * <EnhancedCommandInput
 *   onMessage={(text) => sendChat(text)}
 *   onCommand={(cmd) => executeCommand(cmd)}
 *   commands={['help', 'clear', 'exit']}
 *   cwd="/project"
 *   placeholder="Type a message, /command, or @mention..."
 * />
 * ```
 */
export function EnhancedCommandInput({
  onMessage,
  onShell,
  onCommand,
  commands,
  getSubcommands,
  getLevel3Items,
  groupedCommands = false,
  categoryOrder,
  categoryLabels,
  placeholder = "Type a message, /command, or @mention...",
  suggestion,
  disabled = false,
  focused = true,
  multiline = false,
  historyKey,
  cwd = process.cwd(),
  enableMentions = true,
}: EnhancedCommandInputProps): React.ReactElement {
  const [shellMode, setShellMode] = useState(false);
  const shellModeRef = useRef(false);
  const [value, setValue] = useState("");

  const [dismissedAutocompleteValue, setDismissedAutocompleteValue] = useState<string | null>(null);

  // Refs to track current autocomplete selection (avoids state delay on Enter/Tab)
  const slashSelectionRef = useRef<{
    index: number;
    hasOptions: boolean;
    selectedOption?: AutocompleteOption;
  }>({
    index: 0,
    hasOptions: false,
    selectedOption: undefined,
  });
  const mentionSelectionRef = useRef<{ index: number; hasOptions: boolean }>({
    index: 0,
    hasOptions: false,
  });

  // The editor owns its synchronous value/cursor, including completion edits.
  const inputRef = useRef<TextInputHandle>(null);

  // Slash autocomplete state
  const slashAutocomplete = useMemo(() => {
    if (shellMode || !value.startsWith("/")) {
      return {
        visible: false,
        active: false,
        query: "",
        level: 1 as const,
        commandName: "",
        arg1: "",
      };
    }

    const withoutSlash = value.slice(1);
    const spaceIndex = withoutSlash.indexOf(" ");

    if (spaceIndex === -1) {
      // Level 1: command name completion
      return {
        visible: true,
        active: true,
        query: withoutSlash,
        level: 1 as const,
        commandName: "",
        arg1: "",
      };
    }

    // Level 2 or 3: subcommand/arg completion
    const commandName = withoutSlash.slice(0, spaceIndex);
    const afterSpace = withoutSlash.slice(spaceIndex + 1);
    // Check if there's a second space (potential level 3)
    const secondSpaceIndex = afterSpace.indexOf(" ");

    if (secondSpaceIndex === -1) {
      // Level 2: subcommand completion (only one space so far)
      return {
        visible: true,
        active: true,
        query: afterSpace,
        level: 2 as const,
        commandName,
        arg1: "",
      };
    }

    // Level 3: third-level completion (two spaces)
    const arg1 = afterSpace.slice(0, secondSpaceIndex);
    const afterSecondSpace = afterSpace.slice(secondSpaceIndex + 1);
    // Check if there's a third space (args after level 3)
    const thirdSpaceIndex = afterSecondSpace.indexOf(" ");
    const level3Query =
      thirdSpaceIndex === -1 ? afterSecondSpace : afterSecondSpace.slice(0, thirdSpaceIndex);
    // Only active if we're still typing the level 3 item (no third space yet)
    const isActive = thirdSpaceIndex === -1;

    return {
      visible: true,
      active: isActive,
      query: level3Query,
      level: 3 as const,
      commandName,
      arg1,
    };
  }, [value, shellMode]);

  // @ Mention autocomplete state
  const mentionAutocomplete = useMentionAutocomplete(shellMode ? "" : value, { cwd });

  // Slash autocomplete options (computed early for activeAutocomplete check)
  const slashOptions = useMemo(() => {
    if (slashAutocomplete.level === 1) {
      return commands ?? [];
    }
    // Level 2: get subcommands for the command
    if (slashAutocomplete.level === 2) {
      if (getSubcommands && slashAutocomplete.commandName) {
        return getSubcommands(slashAutocomplete.commandName) ?? [];
      }
      return [];
    }
    // Level 3: get third-level items (e.g., providers for auth set, models for model command)
    if (slashAutocomplete.level === 3) {
      if (getLevel3Items && slashAutocomplete.commandName && slashAutocomplete.arg1) {
        return (
          getLevel3Items(
            slashAutocomplete.commandName,
            slashAutocomplete.arg1,
            slashAutocomplete.query
          ) ?? []
        );
      }
      return [];
    }
    return [];
  }, [
    slashAutocomplete.level,
    slashAutocomplete.commandName,
    slashAutocomplete.arg1,
    slashAutocomplete.query,
    commands,
    getSubcommands,
    getLevel3Items,
  ]);

  // Determine which autocomplete is active (priority: slash > mention)
  const activeAutocomplete = useMemo(() => {
    if (dismissedAutocompleteValue === value) return null;
    // Only consider slash active if there are actually options to show
    if (slashAutocomplete.visible && slashAutocomplete.active) {
      // Level 1 always shows command list, level 2/3 need actual subcommands
      if (slashAutocomplete.level === 1 || slashOptions.length > 0) {
        return "slash" as const;
      }
    }
    if (enableMentions && mentionAutocomplete.state.visible && mentionAutocomplete.state.active) {
      return "mention" as const;
    }
    return null;
  }, [
    slashAutocomplete,
    slashOptions.length,
    mentionAutocomplete.state,
    enableMentions,
    dismissedAutocompleteValue,
    value,
  ]);

  // History navigation
  const restoringHistoryRef = useRef(false);
  const chatHistory = useInputHistory({
    maxItems: 100,
    persistKey: historyKey,
  });

  const shellHistory = useInputHistory();
  const { navigateHistory, resetNavigation } = shellMode ? shellHistory : chatHistory;
  const attachments = useImagePaste();
  const handleEditorKey = (input: string, key: Key, draft: string) => {
    if (!shellModeRef.current && (key.ctrl || key.meta) && input.toLowerCase() === "v") {
      void attachments.pasteClipboard();
      return true;
    }
    if (
      !draft &&
      (attachments.images.length || attachments.error) &&
      (key.escape || key.backspace)
    ) {
      attachments.take();
      return true;
    }
    const toggle = onShell && !draft && input === "~" && !key.ctrl && !key.meta;
    if (!toggle && !(shellModeRef.current && key.escape)) return false;
    shellModeRef.current = Boolean(toggle && !shellModeRef.current);
    setShellMode(shellModeRef.current);
    inputRef.current?.replaceValue("");
    shellHistory.resetNavigation();
    chatHistory.resetNavigation();
    return true;
  };

  const handleHistory = useCallback(
    (direction: "up" | "down") => {
      const entry = navigateHistory(direction, inputRef.current?.getValue() ?? value);
      if (entry === null) return;
      restoringHistoryRef.current = true;
      inputRef.current?.replaceValue(entry);
      restoringHistoryRef.current = false;
    },
    [navigateHistory, value]
  );

  const handleChange = useCallback(
    (newValue: string) => {
      if (!restoringHistoryRef.current) resetNavigation();
      setValue(newValue);
    },
    [resetNavigation]
  );

  const handleSubmit = useCallback(
    (submittedValue: string) => {
      const trimmed = submittedValue.trim();

      if (trimmed.length === 0 && !attachments.images.length) {
        return;
      }

      if (shellModeRef.current) {
        shellHistory.addToHistory(trimmed);
        inputRef.current?.replaceValue("");
        onShell?.(submittedValue);
        return;
      }
      chatHistory.addToHistory(trimmed);

      // Commit the empty editor before dispatch. A command may change sessions
      // or start asynchronous work; neither should retain the submitted text or
      // clear a newer draft when it finishes.
      inputRef.current?.replaceValue("");
      setDismissedAutocompleteValue(null);

      if (isSlashCommand(trimmed)) {
        const command = parseSlashCommand(trimmed);
        onCommand(command);
      } else {
        const images = attachments.take();
        if (images.length) onMessage(trimmed || "[Image attachment]", images);
        else onMessage(trimmed);
      }
    },
    [
      attachments,
      chatHistory.addToHistory,
      shellHistory.addToHistory,
      onShell,
      onCommand,
      onMessage,
    ]
  );

  // History navigation only when no autocomplete is active
  useInput(
    (input, key) => {
      // ↑ or Ctrl+P - previous history
      if (key.upArrow || (key.ctrl && input === "p")) {
        handleHistory("up");
      }
      // ↓ or Ctrl+N - next history
      else if (key.downArrow || (key.ctrl && input === "n")) {
        handleHistory("down");
      }
    },
    { isActive: focused && !disabled && !multiline && activeAutocomplete === null }
  );

  // Handle slash autocomplete selection
  const handleSlashSelect = useCallback(
    (selected: string) => {
      if (slashAutocomplete.level === 1) {
        // Level 1: selected is command name
        inputRef.current?.replaceValue(`/${selected} `);
      } else if (slashAutocomplete.level === 2) {
        // Level 2: selected is subcommand name, preserve command
        inputRef.current?.replaceValue(`/${slashAutocomplete.commandName} ${selected} `);
      } else {
        // Level 3: selected is third-level item (e.g., provider), preserve command and arg1
        inputRef.current?.replaceValue(
          `/${slashAutocomplete.commandName} ${slashAutocomplete.arg1} ${selected} `
        );
      }
    },
    [slashAutocomplete.level, slashAutocomplete.commandName, slashAutocomplete.arg1]
  );

  // Enter/Tab interception when autocomplete is active
  useInput(
    (_input, key) => {
      if (key.return || key.tab) {
        if (activeAutocomplete === "slash") {
          const { hasOptions, selectedOption } = slashSelectionRef.current;
          const query = slashAutocomplete.query.toLowerCase();
          const isComplete =
            selectedOption?.name.toLowerCase() === query ||
            selectedOption?.aliases?.some((alias) => alias.toLowerCase() === query);
          const currentValue = inputRef.current?.getValue() ?? value;
          // Enter submits an already complete token (or an unknown command so
          // the executor can explain the error). A menu from an earlier render
          // must not replace or resubmit text typed in the same stdin chunk.
          // Tab always remains completion.
          if (
            key.return &&
            (currentValue !== value || !hasOptions || slashOptions.length === 0 || isComplete)
          ) {
            handleSubmit(currentValue);
            return;
          }
          if (hasOptions && selectedOption) {
            handleSlashSelect(selectedOption.name);
          }
        } else if (activeAutocomplete === "mention") {
          // Mention selection is handled internally by MentionAutocomplete
          // This is a fallback that shouldn't normally trigger
        }
      }
    },
    { isActive: focused && !disabled && activeAutocomplete !== null }
  );

  // Handle @ mention autocomplete selection
  const handleMentionSelect = useCallback(
    (selectedValue: string, mode: "type" | "value") => {
      const newValue = mentionAutocomplete.handleSelect(selectedValue, mode);
      inputRef.current?.replaceValue(newValue);
    },
    [mentionAutocomplete]
  );

  // Handle autocomplete cancel
  const handleAutocompleteCancel = useCallback(() => {
    setDismissedAutocompleteValue(value);
  }, [value]);

  // Track slash autocomplete selection state
  const handleSlashSelectionChange = useCallback(
    (index: number, hasOptions: boolean, selectedOption?: AutocompleteOption) => {
      slashSelectionRef.current = { index, hasOptions, selectedOption };
    },
    []
  );

  // Track mention autocomplete selection state
  const handleMentionSelectionChange = useCallback((index: number, hasOptions: boolean) => {
    mentionSelectionRef.current = { index, hasOptions };
  }, []);

  // Determine what to show
  const showSlashAutocomplete = activeAutocomplete === "slash" && slashOptions.length > 0;
  const showMentionAutocomplete =
    activeAutocomplete === "mention" &&
    (mentionAutocomplete.state.mode === "type" ||
      mentionAutocomplete.fileSuggestions.suggestions.length > 0);

  return (
    <Box flexDirection="column" width="100%">
      {!!attachments.images.length && (
        <Text>{attachments.images.length} image(s) attached · Esc on an empty prompt clears</Text>
      )}
      {!!attachments.error && <Text>{attachments.error}</Text>}
      <TextInput
        onPasteContent={shellMode ? undefined : attachments.pasteDataUri}
        ref={inputRef}
        value={value}
        onChange={handleChange}
        onSubmit={handleSubmit}
        onEditorKey={handleEditorKey}
        promptSymbol={shellMode ? "$" : undefined}
        placeholder={shellMode ? translate("input.shell") : placeholder}
        suggestion={!shellMode && activeAutocomplete === null ? suggestion : undefined}
        disabled={disabled}
        focused={focused}
        multiline={multiline}
        suppressEnter={activeAutocomplete !== null}
        suppressTab={activeAutocomplete !== null}
      />

      {/* Slash command autocomplete */}
      {showSlashAutocomplete && (
        <Autocomplete
          input={slashAutocomplete.query}
          options={slashOptions}
          onSelect={handleSlashSelect}
          onCancel={handleAutocompleteCancel}
          onSelectionChange={handleSlashSelectionChange}
          visible={slashAutocomplete.visible}
          active={focused && !disabled && slashAutocomplete.active}
          grouped={slashAutocomplete.level === 1 && groupedCommands}
          categoryOrder={slashAutocomplete.level === 1 ? categoryOrder : undefined}
          categoryLabels={slashAutocomplete.level === 1 ? categoryLabels : undefined}
        />
      )}

      {/* @ Mention autocomplete */}
      {showMentionAutocomplete && (
        <MentionAutocomplete
          input={mentionAutocomplete.state.filterText}
          mode={mentionAutocomplete.state.mode}
          mentionType={mentionAutocomplete.state.mentionType ?? undefined}
          fileSuggestions={mentionAutocomplete.fileSuggestions.suggestions}
          onSelect={handleMentionSelect}
          onCancel={handleAutocompleteCancel}
          onSelectionChange={handleMentionSelectionChange}
          visible={mentionAutocomplete.state.visible}
          active={focused && !disabled && mentionAutocomplete.state.active}
        />
      )}
    </Box>
  );
}
