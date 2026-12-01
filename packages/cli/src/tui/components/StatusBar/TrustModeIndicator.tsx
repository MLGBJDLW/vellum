import type { ApprovalPolicy } from "@vellum/core";
import { Text } from "ink";
import { useTUITranslation } from "../../i18n/tui-namespace.js";
import { useTheme } from "../../theme/index.js";

export type TrustMode = ApprovalPolicy;

export interface TrustModeIndicatorProps {
  readonly mode: ApprovalPolicy;
}

const policies = {
  suggest: { icon: "◎", color: "warning" },
  "auto-edit": { icon: "◉", color: "info" },
  "on-request": { icon: "◇", color: "info" },
  "full-auto": { icon: "●", color: "success" },
} as const satisfies Record<ApprovalPolicy, { icon: string; color: string }>;

export function TrustModeIndicator({ mode }: TrustModeIndicatorProps): React.JSX.Element {
  const { theme } = useTheme();
  const { t } = useTUITranslation();
  const { icon, color } = policies[mode];
  return (
    <Text color={theme.colors[color]}>
      {icon} {t("approvalPolicy.status", { policy: mode })}
    </Text>
  );
}
