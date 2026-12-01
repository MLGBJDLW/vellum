/**
 * SettingsPanel Component
 *
 * Interactive TUI component for viewing and saving default preferences.
 * Provides category-based navigation with keyboard controls.
 *
 * @module tui/components/SettingsPanel
 */

import type { CodingMode } from "@vellum/core";
import { loadConfig } from "@vellum/core";
import { reasoningEffortSchema } from "@vellum/provider";
import { getThemeNames, themes } from "@vellum/shared";
import { Box, type DOMElement, Text } from "ink";
import type React from "react";
import { useCallback, useMemo, useRef, useState } from "react";
import { getModeCommandsManager } from "../../commands/mode.js";
import { getModelCommandConfig } from "../../commands/model.js";
import {
  getThinkingEffortOptions,
  getThinkingState,
  setThinkingEffort,
} from "../../commands/think.js";
import { useMouseScroll } from "../hooks/useMouseScroll.js";
import { useInput } from "../hooks/useTerminalInput.js";
import {
  type DiffViewMode,
  getAlternateBufferEnabled,
  getDiffViewMode,
  getModeFromSettings,
  getModelSettings,
  getSavedLanguage,
  getThemeFromSettings,
  setAlternateBufferEnabled,
  setDiffViewMode,
  setModeInSettings,
  setThemeInSettings,
} from "../i18n/index.js";
import { useTUITranslation } from "../i18n/tui-namespace.js";
import { type ThemeName, useTheme } from "../theme/index.js";
import { Clickable, getVisibleClickBounds } from "./common/Clickable.js";
import { TextInput } from "./Input/TextInput.js";

// =============================================================================
// Types
// =============================================================================

/**
 * Settings category.
 */
export type SettingCategory = "general" | "model" | "mode" | "theme" | "diff" | "thinking";

/**
 * Setting item definition.
 */
export interface SettingItem {
  readonly key: string;
  readonly label: string;
  readonly value: string | number | boolean;
  readonly type: "string" | "number" | "boolean" | "select";
  readonly options?: readonly string[];
  readonly editable: boolean;
  readonly onChange?: (value: string | number | boolean) => void | Promise<void>;
}

/**
 * Props for the SettingsPanel component.
 */
export interface SettingsPanelProps {
  /** Whether the panel is currently active/focused */
  readonly isActive?: boolean;
  /** Callback when user wants to close the panel */
  readonly onClose?: () => void;
  /** Initial category to display */
  readonly initialCategory?: SettingCategory;
}

// =============================================================================
// Constants
// =============================================================================

/**
 * Available categories.
 */
const CATEGORIES: readonly SettingCategory[] = [
  "general",
  "model",
  "mode",
  "theme",
  "diff",
  "thinking",
] as const;

/**
 * Category icons.
 */
const CATEGORY_ICONS: Record<SettingCategory, string> = {
  general: "⚙️",
  model: "🤖",
  mode: "📋",
  theme: "🎨",
  diff: "📄",
  thinking: "💭",
};

/**
 * Category labels.
 */
// =============================================================================
// Helper Hooks
// =============================================================================

/**
 * Get settings items for a category.
 */
function useSettingsItems(category: SettingCategory, revision: number): SettingItem[] {
  const themeContext = useTheme();
  const { t } = useTUITranslation();
  // biome-ignore lint/correctness/useExhaustiveDependencies: Reload persisted values after a successful settings edit.
  return useMemo(() => {
    // Load config
    const configResult = loadConfig({ suppressDeprecationWarnings: true });
    const config = configResult.ok ? configResult.value : null;

    // Get user settings
    const modelSettings = getModelSettings();
    const savedLanguage = getSavedLanguage();
    const diffViewMode = getDiffViewMode();
    const alternateBuffer = getAlternateBufferEnabled();
    const themeFromSettings = themeContext.themeName ?? getThemeFromSettings();
    const modeFromSettings = getModeCommandsManager()?.getCurrentMode() ?? getModeFromSettings();

    switch (category) {
      case "general":
        return [
          {
            key: "workingDir",
            label: t("settingsPanel.working_directory"),
            value: config?.workingDir ?? process.cwd(),
            type: "string",
            editable: false,
          },
          {
            key: "debug",
            label: t("settingsPanel.debug_mode"),
            value: config?.debug ?? false,
            type: "boolean",
            editable: false,
          },
          {
            key: "logLevel",
            label: t("settingsPanel.log_level"),
            value: config?.logLevel ?? "info",
            type: "select",
            options: ["debug", "info", "warn", "error"],
            editable: false,
          },
          {
            key: "alternateBuffer",
            label: t("settingsPanel.alternate_buffer"),
            value: alternateBuffer ?? true,
            type: "boolean",
            editable: true,
            onChange: (v) => setAlternateBufferEnabled(v as boolean),
          },
          {
            key: "language",
            label: t("settingsPanel.language"),
            value: savedLanguage ?? "auto",
            type: "string",
            editable: false,
          },
        ];

      case "model":
        return [
          {
            key: "provider",
            label: t("settingsPanel.provider"),
            value: modelSettings?.provider ?? config?.llm?.provider ?? "anthropic",
            type: "string",
            editable: false,
          },
          {
            key: "model",
            label: t("settingsPanel.model"),
            value: modelSettings?.modelId ?? config?.llm?.model ?? "claude-sonnet-4-6",
            type: "string",
            editable: false,
          },
          {
            key: "maxTokens",
            label: t("settingsPanel.max_tokens"),
            value: config?.llm?.maxTokens ?? 4096,
            type: "number",
            editable: false,
          },
          {
            key: "temperature",
            label: t("settingsPanel.temperature"),
            value: config?.llm?.temperature ?? 0.7,
            type: "number",
            editable: false,
          },
        ];

      case "mode":
        return [
          {
            key: "codingMode",
            label: t("settingsPanel.coding_mode"),
            value: modeFromSettings ?? "orch",
            type: "select",
            options: ["orch", "vibe", "plan", "spec"],
            editable: true,
            onChange: async (v) => {
              const mode = v as CodingMode;
              const manager = getModeCommandsManager();
              if (
                !manager ||
                (await manager.switchMode(mode, { skipConfirmation: mode === "spec" })).success
              )
                setModeInSettings(mode);
            },
          },
        ];

      case "theme":
        return [
          {
            key: "theme",
            label: t("settingsPanel.theme"),
            value: themeFromSettings ?? config?.theme ?? "dark",
            type: "select",
            options: getThemeNames(),
            editable: true,
            onChange: (v) => {
              themeContext.setTheme(themes[v as ThemeName]);
              setThemeInSettings(v as string);
            },
          },
          {
            key: "vimMode",
            label: t("settingsPanel.vim_mode"),
            value: false, // Vim mode is managed via /vim command
            type: "boolean",
            editable: false,
          },
        ];

      case "diff":
        return [
          {
            key: "viewMode",
            label: t("settingsPanel.diff_view_mode"),
            value: diffViewMode ?? config?.diffViewMode ?? "unified",
            type: "select",
            options: ["unified", "side-by-side"],
            editable: true,
            onChange: (v) => setDiffViewMode(v as DiffViewMode),
          },
        ];

      case "thinking": {
        const model = getModelCommandConfig();
        const choices = model ? getThinkingEffortOptions(model.provider, model.model) : [];
        return [
          {
            key: "reasoningEffort",
            label: t("settingsPanel.reasoning_effort"),
            type: "select",
            value: getThinkingState().reasoningEffort ?? "auto",
            options: ["auto", ...choices],
            editable: choices.length > 0,
            onChange: (value) => setThinkingEffort(reasoningEffortSchema.safeParse(value).data),
          },
        ];
      }

      default:
        return [];
    }
  }, [category, revision, themeContext, t]);
}

// =============================================================================
// Sub-Components
// =============================================================================

/**
 * Category tab component.
 */
function CategoryTab({
  category,
  isSelected,
}: {
  category: SettingCategory;
  isSelected: boolean;
}): React.ReactElement {
  const { theme } = useTheme();
  const { t } = useTUITranslation();

  return (
    <Box paddingX={1}>
      <Text
        color={isSelected ? theme.colors.primary : theme.colors.muted}
        bold={isSelected}
        underline={isSelected}
      >
        {CATEGORY_ICONS[category]} {t(`settingsPanel.categories.${category}`)}
      </Text>
    </Box>
  );
}

/**
 * Setting row component.
 */
function SettingRow({
  item,
  isSelected,
  isEditing,
  editValue,
  isActive,
  onEditChange,
  onEditSubmit,
}: {
  item: SettingItem;
  isSelected: boolean;
  isEditing: boolean;
  editValue?: string;
  isActive: boolean;
  onEditChange: (value: string) => void;
  onEditSubmit: (value: string) => void;
}): React.ReactElement {
  const { theme } = useTheme();

  const displayValue = useMemo(() => {
    if (isEditing && editValue !== undefined) {
      return editValue;
    }

    if (typeof item.value === "boolean") {
      return item.value ? "✓ On" : "✗ Off";
    }

    return String(item.value);
  }, [item.value, isEditing, editValue]);

  const editableIndicator = item.editable ? " ✏️" : "";

  return (
    <Box paddingY={0} width="100%">
      <Box width={24} flexShrink={0}>
        <Text color={isSelected ? theme.colors.primary : theme.colors.muted} bold={isSelected}>
          {isSelected ? "▶ " : "  "}
          {item.label}
        </Text>
      </Box>
      <Box flexGrow={1} flexShrink={1} minWidth={0}>
        {isEditing ? (
          <TextInput
            value={editValue ?? ""}
            onChange={onEditChange}
            onSubmit={onEditSubmit}
            focused={isActive}
            showBorder={false}
          />
        ) : (
          <Text color={theme.colors.muted} wrap="truncate">
            {displayValue}
            {editableIndicator}
          </Text>
        )}
      </Box>
    </Box>
  );
}

// =============================================================================
// Main Component
// =============================================================================

/**
 * SettingsPanel - Interactive settings management component.
 *
 * Features:
 * - Category navigation with left/right arrows or Tab
 * - Setting navigation with up/down arrows or j/k
 * - Enter to edit (for editable settings)
 * - Esc closes the panel or cancels editing
 * - Saved defaults for future sessions; current session controls remain in the footer
 *
 * @example
 * ```tsx
 * function App() {
 *   const [showSettings, setShowSettings] = useState(false);
 *
 *   return (
 *     <>
 *       {showSettings && (
 *         <SettingsPanel
 *           isActive
 *           onClose={() => setShowSettings(false)}
 *         />
 *       )}
 *     </>
 *   );
 * }
 * ```
 */
export function SettingsPanel({
  isActive = true,
  onClose,
  initialCategory = "general",
}: SettingsPanelProps): React.ReactElement {
  const { theme } = useTheme();
  const { t } = useTUITranslation();

  // State
  const [categoryIndex, setCategoryIndex] = useState(() =>
    Math.max(0, CATEGORIES.indexOf(initialCategory))
  );
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [isEditing, setIsEditing] = useState(false);
  const [editValue, setEditValue] = useState("");
  const [settingsRevision, refreshSettings] = useState(0);
  const listRef = useRef<DOMElement>(null);

  const currentCategory = CATEGORIES[categoryIndex] ?? "general";
  const items = useSettingsItems(currentCategory, settingsRevision);
  useMouseScroll({
    enabled: isActive && !isEditing,
    scrollSpeed: 1,
    bounds: () => {
      const bounds = getVisibleClickBounds(listRef.current);
      return bounds ? { ...bounds, top: bounds.top - 1, left: bounds.left - 1 } : null;
    },
    onScroll: (delta) =>
      setSelectedIndex((index) => Math.max(0, Math.min(index + delta, items.length - 1))),
  });

  // Navigation handlers
  const navigateCategory = useCallback((direction: 1 | -1) => {
    setCategoryIndex((prev) => {
      const next = prev + direction;
      if (next < 0) return CATEGORIES.length - 1;
      if (next >= CATEGORIES.length) return 0;
      return next;
    });
    setSelectedIndex(0);
    setIsEditing(false);
  }, []);

  const navigateItem = useCallback(
    (direction: 1 | -1) => {
      setSelectedIndex((prev) => {
        const next = prev + direction;
        if (next < 0) return items.length - 1;
        if (next >= items.length) return 0;
        return next;
      });
    },
    [items.length]
  );

  const startEdit = useCallback(() => {
    const item = items[selectedIndex];
    if (!item?.editable) return;

    setIsEditing(true);
    setEditValue(String(item.value));
  }, [items, selectedIndex]);

  const confirmEdit = useCallback(
    async (editValue: string) => {
      const item = items[selectedIndex];
      if (!item?.editable || !item.onChange) {
        setIsEditing(false);
        return;
      }

      let newValue: string | number | boolean = editValue;

      // Convert based on type
      switch (item.type) {
        case "boolean":
          newValue =
            editValue.toLowerCase() === "true" ||
            editValue.toLowerCase() === "on" ||
            editValue === "1";
          break;
        case "number":
          newValue = parseFloat(editValue) || 0;
          break;
        case "select":
          // Validate against options
          if (item.options && !item.options.includes(editValue)) {
            // Find closest match or keep current
            const match = item.options.find((opt) =>
              opt.toLowerCase().startsWith(editValue.toLowerCase())
            );
            newValue = match ?? item.value;
          }
          break;
      }

      await item.onChange(newValue);
      refreshSettings((revision) => revision + 1);
      setIsEditing(false);
    },
    [items, selectedIndex]
  );

  const cancelEdit = useCallback(() => {
    setIsEditing(false);
  }, []);

  const cycleValue = useCallback(
    async (index = selectedIndex) => {
      const item = items[index];
      if (!item?.editable || !item.onChange) return;

      if (item.type === "boolean") {
        await item.onChange(!item.value);
      } else if (item.type === "select" && item.options) {
        const currentIdx = item.options.indexOf(String(item.value));
        const nextIdx = (currentIdx + 1) % item.options.length;
        const nextValue = item.options[nextIdx];
        if (nextValue !== undefined) {
          await item.onChange(nextValue);
        }
      }
      refreshSettings((revision) => revision + 1);
    },
    [items, selectedIndex]
  );

  // Keyboard input
  useInput(
    useCallback(
      (input: string, key) => {
        if (!isActive) return;

        if (isEditing) {
          // Editing mode
          if (key.escape) {
            cancelEdit();
            return;
          }
          // The shared TextInput owns edits, paste and confirmation.
          return;
        }

        // Navigation mode
        if (key.escape) {
          onClose?.();
          return;
        }

        if (key.leftArrow || (key.shift && key.tab)) {
          navigateCategory(-1);
          return;
        }

        if (key.rightArrow || key.tab) {
          navigateCategory(1);
          return;
        }

        if (key.upArrow || input === "k") {
          navigateItem(-1);
          return;
        }

        if (key.downArrow || input === "j") {
          navigateItem(1);
          return;
        }

        if (key.return) {
          startEdit();
          return;
        }

        if (input === " ") {
          cycleValue();
          return;
        }
      },
      [
        isActive,
        isEditing,
        navigateCategory,
        navigateItem,
        startEdit,
        cycleValue,
        cancelEdit,
        onClose,
      ]
    )
  );

  return (
    <Box
      width="100%"
      maxWidth={80}
      flexDirection="column"
      borderStyle="round"
      borderColor={theme.semantic.border.default}
      paddingX={1}
      paddingY={0}
    >
      {/* Header */}
      <Box marginBottom={1}>
        <Text bold color={theme.colors.primary}>
          ⚙️ {t("settingsPanel.heading")}
        </Text>
        <Box flexGrow={1} />
        <Clickable
          id="settings-close"
          width="auto"
          enabled={isActive && !!onClose}
          onClick={() => onClose?.()}
        >
          <Text color={theme.colors.muted} dimColor>
            {t("settingsPanel.close")}
          </Text>
        </Clickable>
      </Box>

      <Box flexDirection="column" marginBottom={1}>
        <Text color={theme.colors.muted}>{t("settingsPanel.scope")}</Text>
        <Text color={theme.colors.muted}>{t("settingsPanel.live")}</Text>
      </Box>

      {/* Category Tabs */}
      <Box flexDirection="row" marginBottom={1} flexWrap="wrap">
        {CATEGORIES.map((cat, idx) => (
          <Clickable
            key={cat}
            id={`settings-category-${cat}`}
            width="auto"
            enabled={isActive}
            onClick={() => {
              setCategoryIndex(idx);
              setSelectedIndex(0);
              setIsEditing(false);
            }}
          >
            <CategoryTab category={cat} isSelected={idx === categoryIndex} />
          </Clickable>
        ))}
      </Box>

      {/* Settings List */}
      <Box ref={listRef} flexDirection="column" paddingLeft={1}>
        {items.map((item, idx) => (
          <Clickable
            key={item.key}
            id={`settings-item-${item.key}`}
            enabled={isActive && !isEditing}
            onClick={() => {
              setSelectedIndex(idx);
              if (!item.editable) return;
              if (item.type === "boolean" || item.type === "select") {
                cycleValue(idx);
              } else {
                setEditValue(String(item.value));
                setIsEditing(true);
              }
            }}
          >
            <SettingRow
              item={item}
              isSelected={idx === selectedIndex}
              isEditing={isEditing && idx === selectedIndex}
              editValue={isEditing && idx === selectedIndex ? editValue : undefined}
              isActive={isActive}
              onEditChange={setEditValue}
              onEditSubmit={confirmEdit}
            />
          </Clickable>
        ))}
      </Box>

      {/* Footer with hints */}
      <Box
        marginTop={1}
        borderStyle="single"
        borderTop
        borderBottom={false}
        borderLeft={false}
        borderRight={false}
        borderColor={theme.semantic.border.default}
      >
        {isEditing ? (
          <Box gap={1}>
            <Clickable
              id="settings-confirm"
              width="auto"
              enabled={isActive}
              onClick={() => confirmEdit(editValue)}
            >
              <Text color={theme.colors.muted}>{t("settingsPanel.confirm")}</Text>
            </Clickable>
            <Clickable id="settings-cancel" width="auto" enabled={isActive} onClick={cancelEdit}>
              <Text color={theme.colors.muted}>{t("settingsPanel.cancel")}</Text>
            </Clickable>
          </Box>
        ) : (
          <Box gap={1} flexWrap="wrap">
            <Text color={theme.colors.muted} dimColor>
              {t("settingsPanel.navigation")}
            </Text>
            <Clickable
              id="settings-edit"
              width="auto"
              enabled={isActive && !!items[selectedIndex]?.editable}
              onClick={startEdit}
            >
              <Text color={theme.colors.muted}>{t("settingsPanel.edit")}</Text>
            </Clickable>
            <Clickable
              id="settings-toggle"
              width="auto"
              enabled={isActive && !!items[selectedIndex]?.editable}
              onClick={() => cycleValue()}
            >
              <Text color={theme.colors.muted}>{t("settingsPanel.toggle")}</Text>
            </Clickable>
          </Box>
        )}
      </Box>
    </Box>
  );
}

export default SettingsPanel;
