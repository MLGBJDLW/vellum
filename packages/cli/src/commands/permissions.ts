import { APPROVAL_POLICIES, type ApprovalPolicy, ApprovalPolicySchema } from "@vellum/core";
import { loadSettings } from "../tui/i18n/settings-integration.js";
import { translate } from "../tui/i18n/tui-namespace.js";
import { type CommandResult, error, interactive, type SlashCommand, success } from "./types.js";

export function getSavedApprovalPolicy(): ApprovalPolicy | undefined {
  return ApprovalPolicySchema.safeParse(loadSettings().approvalPolicy).data;
}

const descriptions: Record<ApprovalPolicy, string> = {
  suggest: "sug",
  "auto-edit": "auto",
  "on-request": "request",
  "full-auto": "full",
};

export function createPermissionsCommand(
  current: () => ApprovalPolicy,
  apply: (policy: ApprovalPolicy) => string,
  revoke: () => void
): SlashCommand {
  return {
    name: "permissions",
    aliases: ["permission", "approval", "approvals"],
    description: "Choose the tool approval policy",
    kind: "builtin",
    category: "config",
    positionalArgs: [
      { name: "policy", type: "string", description: "Approval policy", required: false },
    ],
    subcommands: [
      ...APPROVAL_POLICIES.map((name) => ({
        name,
        description: translate(`approvalPolicy.${descriptions[name]}`),
      })),
      { name: "revoke", description: translate("approvalPolicy.revoke") },
    ],
    execute: async ({ parsedArgs }) => {
      const choose = (value: unknown): CommandResult => {
        const result = ApprovalPolicySchema.safeParse(value);
        return result.success
          ? success(apply(result.data))
          : error("INVALID_ARGUMENT", `Choose ${APPROVAL_POLICIES.join(", ")}.`);
      };
      const policy = parsedArgs.positional[0];
      if (policy === "revoke") {
        revoke();
        return success(translate("approvalPolicy.revoked"));
      }
      if (policy !== undefined) return choose(policy);
      const ordered = [current(), ...APPROVAL_POLICIES.filter((item) => item !== current())];
      const options = ordered.map(
        (item) => `${item} · ${translate(`approvalPolicy.${descriptions[item]}`)}`
      );
      return interactive({
        inputType: "select",
        message: translate("approvalPolicy.choose", { policy: current() }),
        options,
        compactOptions: ordered.map(
          (item) => `${item} · ${translate(`approvalPolicy.short.${descriptions[item]}`)}`
        ),
        handler: async (value) => choose(ordered[options.indexOf(value)]),
      });
    },
  };
}
