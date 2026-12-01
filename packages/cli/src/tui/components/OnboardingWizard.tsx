/**
 * OnboardingWizard TUI Component (Phase 38)
 *
 * React Ink component that renders the onboarding wizard UI.
 * Provides step-by-step navigation with progress indicator.
 *
 * @module tui/components/OnboardingWizard
 */

import {
  type CredentialManager,
  createModeSelectStep,
  createProviderSelectStep,
  getRecommendedSource,
  ONBOARDING_STEP_CONFIG,
  ONBOARDING_STEPS,
  type OnboardingStep,
  PROVIDER_INFO,
  OnboardingWizard as WizardCore,
} from "@vellum/core";
import { Box, type DOMElement, Text } from "ink";
import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useMouseScroll } from "../hooks/useMouseScroll.js";
import { useInput } from "../hooks/useTerminalInput.js";
import { useTerminalDimensions } from "../hooks/useTerminalSize.js";
import { useTUITranslation } from "../i18n/index.js";
import { useTheme } from "../theme/index.js";
import { Clickable, getVisibleClickBounds } from "./common/Clickable.js";
import { TextInput } from "./Input/TextInput.js";

// =============================================================================
// Types
// =============================================================================

/** Onboarding provider type */
type OnboardingProvider = keyof typeof PROVIDER_INFO;

/**
 * Props for OnboardingWizard component
 */
export interface OnboardingWizardProps {
  maxHeight?: number;
  /** Pre-initialized wizard instance */
  wizard?: WizardCore;
  /** Initial step to show */
  initialStep?: OnboardingStep;
  /** Callback when onboarding completes */
  onComplete?: (result: { provider: string; mode: string; credentialsConfigured: boolean }) => void;
  /** Callback when user cancels */
  onCancel?: () => void;
  /** Credential manager for secure API key storage */
  credentialManager?: CredentialManager;
}

/**
 * Internal state
 */
interface WizardState {
  step: OnboardingStep;
  input: string;
  error: string | null;
  isLoading: boolean;
  selectedProvider: OnboardingProvider | null;
  selectedMode: string | null;
  credentialsConfigured: boolean;
}

// =============================================================================
// Sub-components
// =============================================================================

/**
 * Progress indicator showing current step
 */
function ProgressBar({ currentStep }: { currentStep: OnboardingStep }): React.ReactElement {
  const { theme } = useTheme();
  const { t } = useTUITranslation();
  const steps =
    currentStep === "mode-select"
      ? ONBOARDING_STEPS
      : ONBOARDING_STEPS.filter((step) => step !== "mode-select");
  const currentIndex = steps.indexOf(currentStep);
  const total = steps.length;

  return (
    <Box marginBottom={1}>
      <Text color={theme.colors.muted}>
        {t("onboarding.progress", { index: currentIndex + 1, total })}{" "}
      </Text>
      <Text bold color={theme.colors.primary}>
        {ONBOARDING_STEP_CONFIG[currentStep].icon} {t(`onboarding.steps.${currentStep}`)}
      </Text>
      <Text color={theme.colors.muted}>
        {" "}
        [{steps.map((_s: OnboardingStep, i: number) => (i <= currentIndex ? "●" : "○")).join("")}]
      </Text>
    </Box>
  );
}

/**
 * Welcome step content
 */
function WelcomeContent(): React.ReactElement {
  const { t } = useTUITranslation();
  return <Text>{t("onboarding.welcomeText")}</Text>;
}

/**
 * Provider selection content with arrow-key navigation
 */
function ProviderSelectContent({
  onSelect,
  error,
}: {
  onSelect: (provider: OnboardingProvider) => void;
  error: string | null;
}): React.ReactElement {
  const { theme } = useTheme();
  const { t } = useTUITranslation();
  const providerStep = createProviderSelectStep();
  const providers = providerStep.getProviders();
  const { height } = useTerminalDimensions();

  // Track focused index for keyboard navigation
  const [focusedIndex, setFocusedIndex] = useState(0);
  const listRef = useRef<DOMElement>(null);
  const visibleCount = Math.max(3, Math.min(8, height - (error ? 20 : 18)));
  const startIndex = Math.max(
    0,
    Math.min(focusedIndex - Math.floor(visibleCount / 2), providers.length - visibleCount)
  );
  const selectedProvider = providers[focusedIndex];
  useMouseScroll({
    scrollSpeed: 1,
    bounds: () => {
      const bounds = getVisibleClickBounds(listRef.current);
      return bounds ? { ...bounds, top: bounds.top - 1, left: bounds.left - 1 } : null;
    },
    onScroll: (delta) =>
      setFocusedIndex((index) => Math.max(0, Math.min(index + delta, providers.length - 1))),
  });

  // Handle keyboard input
  useInput(
    useCallback(
      (input: string, key) => {
        // Arrow navigation
        if (key.upArrow || input === "k") {
          setFocusedIndex((prev) => (prev > 0 ? prev - 1 : providers.length - 1));
          return;
        }

        if (key.downArrow || input === "j") {
          setFocusedIndex((prev) => (prev < providers.length - 1 ? prev + 1 : 0));
          return;
        }

        // Confirm selection with Enter
        if (key.return) {
          const selected = providers[focusedIndex];
          if (selected) {
            onSelect(selected.id);
          }
        }
      },
      [focusedIndex, providers, onSelect]
    )
  );

  return (
    <Box flexDirection="column">
      <Text bold>{t("onboarding.selectProvider")}</Text>
      <Box ref={listRef} flexDirection="column" marginTop={1}>
        {providers.slice(startIndex, startIndex + visibleCount).map((provider, offset) => {
          const index = startIndex + offset;
          const isFocused = index === focusedIndex;
          const indicator = isFocused ? ">" : " ";
          const translatedName = t(`providers.${provider.id}.name`);
          const providerName = translatedName.startsWith("providers.")
            ? provider.name
            : translatedName;
          const apiNote = provider.requiresApiKey
            ? t("onboarding.apiKeyRequired")
            : t("onboarding.noApiKeyNeeded");

          return (
            <Clickable
              key={provider.id}
              id={`onboarding-provider-${provider.id}`}
              onClick={() => onSelect(provider.id)}
            >
              <Text
                color={isFocused ? theme.colors.primary : undefined}
                bold={isFocused}
                wrap="truncate"
              >
                {indicator} {providerName} {apiNote}
              </Text>
            </Clickable>
          );
        })}
      </Box>
      <Text dimColor wrap="truncate">
        {focusedIndex + 1}/{providers.length} ·{" "}
        {selectedProvider?.requiresApiKey
          ? selectedProvider.envVar
          : t("onboarding.noApiKeyNeeded")}
      </Text>
      {error && (
        <Box marginTop={1}>
          <Text color={theme.colors.error}>! {error}</Text>
        </Box>
      )}
      <Box marginTop={1} gap={1}>
        <Text color={theme.colors.muted}>{t("onboarding.providerNav")}</Text>
        <Clickable
          id="onboarding-provider-continue"
          width="auto"
          enabled={!!selectedProvider}
          onClick={() => {
            if (selectedProvider) onSelect(selectedProvider.id);
          }}
        >
          <Text color={theme.colors.muted}>{t("onboarding.continue")}</Text>
        </Clickable>
      </Box>
    </Box>
  );
}

/**
 * Credential setup content
 */
function CredentialSetupContent({
  provider,
  onInputChange,
  inputValue,
  error,
  onSubmit,
  disabled,
}: {
  provider: OnboardingProvider;
  onInputChange: (value: string) => void;
  inputValue: string;
  error: string | null;
  onSubmit: (value: string) => void;
  disabled: boolean;
}): React.ReactElement {
  const { theme } = useTheme();
  const { t } = useTUITranslation();
  return (
    <Box flexDirection="column">
      <Text>{t("onboarding.keyFor", { provider: PROVIDER_INFO[provider].name })}</Text>
      <Box marginTop={1}>
        <Text color={theme.colors.info}>API Key: </Text>
        <TextInput
          value={inputValue}
          onChange={onInputChange}
          onSubmit={onSubmit}
          disabled={disabled}
          mask="*"
        />
      </Box>
      {error && (
        <Box marginTop={1}>
          <Text color={theme.colors.error}>! {error}</Text>
        </Box>
      )}
      <Box marginTop={1}>
        <Text color={theme.colors.muted}>{t("onboarding.keyHint")}</Text>
      </Box>
    </Box>
  );
}

/**
 * Mode selection content with arrow-key navigation
 */
function ModeSelectContent({
  onSelect,
  error,
}: {
  onSelect: (mode: string) => void;
  error: string | null;
}): React.ReactElement {
  const { theme } = useTheme();
  const { t } = useTUITranslation();
  const modeStep = createModeSelectStep();
  const modes = modeStep.getModes();

  // Track focused index for keyboard navigation
  const [focusedIndex, setFocusedIndex] = useState(0);
  const listRef = useRef<DOMElement>(null);
  useMouseScroll({
    scrollSpeed: 1,
    bounds: () => {
      const bounds = getVisibleClickBounds(listRef.current);
      return bounds ? { ...bounds, top: bounds.top - 1, left: bounds.left - 1 } : null;
    },
    onScroll: (delta) =>
      setFocusedIndex((index) => Math.max(0, Math.min(index + delta, modes.length - 1))),
  });

  // Handle keyboard input
  useInput(
    useCallback(
      (input: string, key) => {
        // Arrow navigation
        if (key.upArrow || input === "k") {
          setFocusedIndex((prev) => (prev > 0 ? prev - 1 : modes.length - 1));
          return;
        }

        if (key.downArrow || input === "j") {
          setFocusedIndex((prev) => (prev < modes.length - 1 ? prev + 1 : 0));
          return;
        }

        // Confirm selection with Enter
        if (key.return) {
          const selected = modes[focusedIndex];
          if (selected) {
            onSelect(selected.id);
          }
        }
      },
      [focusedIndex, modes, onSelect]
    )
  );

  return (
    <Box flexDirection="column">
      <Text bold>{t("onboarding.selectMode")}</Text>
      <Box ref={listRef} flexDirection="column" marginTop={1}>
        {modes.map((mode, index) => {
          const isFocused = index === focusedIndex;
          const indicator = isFocused ? ">" : " ";

          return (
            <Clickable
              key={mode.id}
              id={`onboarding-mode-${mode.id}`}
              onClick={() => onSelect(mode.id)}
            >
              <Box flexDirection="column">
                <Text color={isFocused ? theme.colors.primary : undefined} bold={isFocused}>
                  {indicator} {mode.icon} {mode.name}
                </Text>
                <Text
                  color={isFocused ? theme.colors.primary : theme.colors.muted}
                  dimColor={!isFocused}
                >
                  {"   "}
                  {mode.description}
                </Text>
                <Text
                  color={isFocused ? theme.colors.primary : theme.colors.muted}
                  dimColor={!isFocused}
                >
                  {"   "}Best for: {mode.useCase}
                </Text>
              </Box>
            </Clickable>
          );
        })}
      </Box>
      {error && (
        <Box marginTop={1}>
          <Text color={theme.colors.error}>! {error}</Text>
        </Box>
      )}
      <Box marginTop={1} gap={1}>
        <Text color={theme.colors.muted}>{t("onboarding.modeNav")}</Text>
        <Clickable
          id="onboarding-mode-continue"
          width="auto"
          enabled={!!modes[focusedIndex]}
          onClick={() => {
            const mode = modes[focusedIndex];
            if (mode) onSelect(mode.id);
          }}
        >
          <Text color={theme.colors.muted}>{t("onboarding.continue")}</Text>
        </Clickable>
      </Box>
      <Box>
        <Text color={theme.colors.info}>{t("onboarding.modeSwitchHint")}</Text>
      </Box>
    </Box>
  );
}

/**
 * Complete step content
 */
function CompleteContent({
  provider,
  mode,
  credentialsConfigured,
  onContinue,
}: {
  provider: OnboardingProvider;
  mode: string;
  credentialsConfigured: boolean;
  onContinue: () => void;
}): React.ReactElement {
  const { theme } = useTheme();
  const { t } = useTUITranslation();
  const credential = !PROVIDER_INFO[provider].requiresApiKey
    ? t("onboarding.noApiKeyNeeded")
    : t(credentialsConfigured ? "onboarding.configured" : "onboarding.deferred");
  return (
    <Box flexDirection="column">
      <Text bold>{t("onboarding.completeTitle")}</Text>
      <Text>
        {t("onboarding.summary", { provider: PROVIDER_INFO[provider].name, mode, credential })}
      </Text>
      <Text>{t("onboarding.nextStep")}</Text>
      <Box marginTop={1}>
        <Clickable id="onboarding-complete" width="auto" onClick={onContinue}>
          <Text color={theme.colors.success}>{t("onboarding.start")}</Text>
        </Clickable>
      </Box>
    </Box>
  );
}

// =============================================================================
// Main Component
// =============================================================================

/**
 * OnboardingWizard - Interactive setup wizard component
 */
export function OnboardingWizard({
  maxHeight,
  wizard: providedWizard,
  initialStep = "welcome",
  onComplete,
  onCancel,
  credentialManager,
}: OnboardingWizardProps): React.ReactElement {
  const { theme } = useTheme();
  const spacing = maxHeight !== undefined && maxHeight < 22 ? 0 : 1;

  const { t } = useTUITranslation();
  // Initialize wizard
  const [wizard] = useState(() => providedWizard || new WizardCore());

  // Connect credential manager to wizard when provided
  useEffect(() => {
    if (credentialManager) {
      wizard.setCredentialManager(credentialManager);
    }
  }, [wizard, credentialManager]);

  // Component state
  const [state, setState] = useState<WizardState>({
    step: initialStep,
    input: "",
    error: null,
    isLoading: false,
    selectedProvider: null,
    selectedMode: null,
    credentialsConfigured: false,
  });

  // Load wizard state on mount
  useEffect(() => {
    wizard.loadState().then(() => {
      const wizardState = wizard.getState();
      setState((s) => ({
        ...s,
        step: wizardState.currentStep,
        selectedProvider: wizardState.selectedProvider as OnboardingProvider | null,
        selectedMode: wizardState.selectedMode || null,
      }));
    });
  }, [wizard]);

  // Handle input change
  const handleInputChange = useCallback((value: string) => {
    setState((s) => ({ ...s, input: value, error: null }));
  }, []);

  // Handle provider selection (from arrow-key selector)
  const handleProviderSelect = useCallback(
    async (provider: OnboardingProvider) => {
      setState((s) => ({ ...s, isLoading: true, error: null }));

      try {
        const result = await wizard.executeProviderSelect(provider);
        if (result.success && result.next) {
          setState((s) => ({
            ...s,
            step: PROVIDER_INFO[provider].requiresApiKey ? "credential-setup" : "complete",
            input: "",
            isLoading: false,
            selectedProvider: (result.data?.provider as OnboardingProvider) || provider,
          }));
        } else if (result.error) {
          setState((s) => ({ ...s, error: result.error || null, isLoading: false }));
        }
      } catch (err) {
        setState((s) => ({
          ...s,
          error: err instanceof Error ? err.message : "An error occurred",
          isLoading: false,
        }));
      }
    },
    [wizard]
  );

  // Handle mode selection (from arrow-key selector)
  const handleModeSelect = useCallback(
    async (mode: string) => {
      setState((s) => ({ ...s, isLoading: true, error: null }));

      try {
        const result = await wizard.executeModeSelect(mode);
        if (result.success && result.next) {
          setState((s) => ({
            ...s,
            step: "complete",
            input: "",
            isLoading: false,
            selectedMode: (result.data?.mode as string) || mode,
          }));
        } else if (result.back) {
          setState((s) => ({ ...s, step: "credential-setup", input: "", isLoading: false }));
        } else if (result.error) {
          setState((s) => ({ ...s, error: result.error || null, isLoading: false }));
        }
      } catch (err) {
        setState((s) => ({
          ...s,
          error: err instanceof Error ? err.message : "An error occurred",
          isLoading: false,
        }));
      }
    },
    [wizard]
  );

  // Handle step submission
  const handleSubmit = useCallback(
    async (submittedInput = state.input) => {
      setState((s) => ({ ...s, isLoading: true, error: null }));

      try {
        switch (state.step) {
          case "welcome": {
            const result = await wizard.executeWelcome();
            if (result.next) {
              setState((s) => ({ ...s, step: "provider-select", input: "", isLoading: false }));
            }
            break;
          }

          case "provider-select": {
            // Provider selection is now handled by handleProviderSelect
            // This case handles Enter when no selection made (use default)
            const result = await wizard.executeProviderSelect("anthropic");
            if (result.success && result.next) {
              setState((s) => ({
                ...s,
                step: "credential-setup",
                input: "",
                isLoading: false,
                selectedProvider: (result.data?.provider as OnboardingProvider) || "anthropic",
              }));
            } else if (result.error) {
              setState((s) => ({ ...s, error: result.error || null, isLoading: false }));
            }
            break;
          }

          case "credential-setup": {
            const source = getRecommendedSource();
            const result = await wizard.executeCredentialSetup(submittedInput, source);
            if (result.success && result.next) {
              setState((s) => ({
                ...s,
                step: "complete",
                selectedMode: "orch",
                input: "",
                isLoading: false,
                credentialsConfigured: (result.data?.saved as boolean) ?? false,
              }));
            } else if (result.back) {
              setState((s) => ({ ...s, step: "provider-select", input: "", isLoading: false }));
            } else if (result.error) {
              setState((s) => ({ ...s, error: result.error || null, isLoading: false }));
            }
            break;
          }

          case "mode-select": {
            const result = await wizard.executeModeSelect(state.input || "1");
            if (result.success && result.next) {
              setState((s) => ({
                ...s,
                step: "complete",
                input: "",
                isLoading: false,
                selectedMode: (result.data?.mode as string) || "orch",
              }));
            } else if (result.back) {
              setState((s) => ({ ...s, step: "credential-setup", input: "", isLoading: false }));
            } else if (result.error) {
              setState((s) => ({ ...s, error: result.error || null, isLoading: false }));
            }
            break;
          }

          case "complete": {
            await wizard.executeComplete();
            await wizard.saveConfig();

            // Fire completion callback - parent component handles transition
            onComplete?.({
              provider: state.selectedProvider || "anthropic",
              mode: state.selectedMode || "orch",
              credentialsConfigured: state.credentialsConfigured,
            });
            break;
          }
        }
      } catch (err) {
        setState((s) => ({
          ...s,
          error: err instanceof Error ? err.message : "An error occurred",
          isLoading: false,
        }));
      }
    },
    [state, wizard, onComplete]
  );

  const handleBack = useCallback(() => {
    if (state.isLoading || state.input !== "" || state.step === "welcome") return;
    const steps = ONBOARDING_STEPS.filter(
      (step) =>
        step !== "mode-select" &&
        (step !== "credential-setup" ||
          !state.selectedProvider ||
          PROVIDER_INFO[state.selectedProvider].requiresApiKey)
    );
    const previousStep = steps[steps.findIndex((step) => step === state.step) - 1];
    if (previousStep) setState((s) => ({ ...s, step: previousStep, error: null }));
  }, [state.isLoading, state.input, state.step, state.selectedProvider]);

  // Handle keyboard input
  useInput(
    useCallback(
      (_input: string, key) => {
        // Escape to cancel onboarding (don't exit app - use Ctrl+C or /exit)
        if (key.escape) {
          onCancel?.();
          // Don't exit app - just cancel onboarding, user returns to main app
          return;
        }

        if (state.isLoading) return;

        // Enter to submit
        if (key.return) {
          // Selectors own Enter. Handling it twice overwrites the chosen provider
          // with the default and races the wizard's persisted state.
          if (
            state.step === "provider-select" ||
            state.step === "mode-select" ||
            state.step === "credential-setup"
          )
            return;
          handleSubmit();
          return;
        }

        // Backspace on empty input = back
        if (key.backspace && state.input === "" && state.step !== "welcome") {
          handleBack();
        }
      },
      [state, handleSubmit, handleBack, onCancel]
    )
  );

  // Render step content
  const renderStepContent = () => {
    switch (state.step) {
      case "welcome":
        return <WelcomeContent />;

      case "provider-select":
        return <ProviderSelectContent onSelect={handleProviderSelect} error={state.error} />;

      case "credential-setup":
        return (
          <CredentialSetupContent
            provider={state.selectedProvider || "anthropic"}
            onInputChange={handleInputChange}
            inputValue={state.input}
            error={state.error}
            onSubmit={handleSubmit}
            disabled={state.isLoading}
          />
        );

      case "mode-select":
        return <ModeSelectContent onSelect={handleModeSelect} error={state.error} />;

      case "complete":
        return (
          <CompleteContent
            provider={state.selectedProvider || "anthropic"}
            mode={state.selectedMode || "orch"}
            credentialsConfigured={state.credentialsConfigured}
            onContinue={() => handleSubmit()}
          />
        );
    }
  };

  return (
    <Box flexDirection="column" maxHeight={maxHeight} paddingX={1} paddingY={spacing}>
      {/* Header */}
      <Box borderStyle="round" borderColor="#DAA520" paddingX={2} marginBottom={spacing}>
        <Text bold color="#DAA520">
          ✦ Vellum Setup Wizard
        </Text>
      </Box>

      {/* Progress */}
      <ProgressBar currentStep={state.step} />

      {/* Content */}
      <Box flexDirection="column" marginBottom={spacing}>
        {state.isLoading ? (
          <Text color={theme.colors.info}>{t("common.processing")}</Text>
        ) : (
          renderStepContent()
        )}
      </Box>

      {/* Footer */}
      <Box
        marginTop={spacing}
        borderStyle="single"
        borderColor={theme.colors.muted}
        paddingX={1}
        gap={1}
      >
        <Clickable
          id="onboarding-cancel"
          width="auto"
          enabled={!!onCancel}
          onClick={() => onCancel?.()}
        >
          <Text color={theme.colors.muted}>{t("onboarding.cancel")}</Text>
        </Clickable>
        {state.step !== "provider-select" && state.step !== "mode-select" && (
          <Clickable
            id="onboarding-continue"
            width="auto"
            enabled={!state.isLoading}
            onClick={() => handleSubmit()}
          >
            <Text color={theme.colors.muted}>{t("onboarding.continue")}</Text>
          </Clickable>
        )}
        <Clickable
          id="onboarding-back"
          width="auto"
          enabled={!state.isLoading && state.input === "" && state.step !== "welcome"}
          onClick={handleBack}
        >
          <Text color={theme.colors.muted}>{t("onboarding.back")}</Text>
        </Clickable>
      </Box>
    </Box>
  );
}

export default OnboardingWizard;
