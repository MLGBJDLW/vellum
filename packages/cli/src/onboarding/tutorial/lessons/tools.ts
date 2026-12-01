/**
 * Tools Tutorial Lesson
 *
 * Lesson covering tool usage and capabilities.
 *
 * @module cli/onboarding/tutorial/lessons/help tools
 */

import type { Lesson } from "../types.js";

/**
 * Tools lesson - learn about available tools
 */
export const toolsLesson: Lesson = {
  id: "tools",
  title: "Working with Tools",
  description: "Learn how to use and manage Vellum's powerful tools",
  category: "tools",
  difficulty: "beginner",
  prerequisites: ["basics"],
  estimatedMinutes: 7,
  icon: "🔧",
  tags: ["tools", "commands", "capabilities"],
  steps: [
    {
      id: "tools-intro",
      title: "Introduction to Tools",
      content:
        "Tools let the assistant read documents, search files, edit content, and run commands. Requests name the tool and the resource it will use.",
      action: "read",
      estimatedDuration: 30,
    },
    {
      id: "tools-list",
      title: "Listing Available Tools",
      content: `
**Tool-related commands**

To explore commands for working with tools:

Try typing: /help tools

The help page lists commands in the tools category and explains what each one does.
      `.trim(),
      action: "command",
      command: "/help tools",
      expectedOutcome: "A list of tool-related commands with descriptions",
      hint: "Type /help tools and press Enter",
      estimatedDuration: 30,
    },
    {
      id: "tools-categories",
      title: "Tool Categories",
      content: `
**Tool Categories**

Tools are organized into categories:

📁 **Filesystem** - read, write, list files
🔍 **Search** - grep, semantic search
💻 **Shell** - run terminal commands
🌐 **Web** - fetch URLs, API calls
🔒 **Security** - permission management

Each category serves different needs.
      `.trim(),
      action: "read",
      hint: "Tools automatically activate based on your request",
      estimatedDuration: 45,
    },
    {
      id: "tools-permissions",
      title: "Tool Permissions",
      content:
        "Use /permissions to inspect or change approvals. Check the operation and the target in the approval dialog, then allow it once, remember it for this session, or reject it. Use /permissions revoke to forget session grants.",
      action: "read",
      hint: "You can always deny a tool action",
      estimatedDuration: 45,
    },
    {
      id: "tools-natural",
      title: "Natural Language Usage",
      content:
        "For example, ask the assistant to read the meeting notes in the workspace and save agreed actions to meeting-summary.md.",
      action: "read",
      hint: "Be specific about what you want to achieve",
      estimatedDuration: 30,
    },
    {
      id: "tools-practice",
      title: "Practice: List Files",
      content:
        "Ask the assistant to list the documents in the workspace and group them by file type. Check the result against the files you expected.",
      action: "interact",
      expectedOutcome: "Vellum should use the file listing tool",
      hint: "Just type a natural language request",
      estimatedDuration: 60,
    },
    {
      id: "tools-complete",
      title: "Tools Complete!",
      content:
        "You can inspect tool-related commands, review requests, and manage remembered approvals. Run /tutorial next to continue.",
      action: "complete",
      estimatedDuration: 15,
    },
  ],
};

/**
 * Get the tools lesson
 */
export function getToolsLesson(): Lesson {
  return toolsLesson;
}
