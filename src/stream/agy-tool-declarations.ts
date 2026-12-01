/**
 * The tool declarations this provider puts on the wire, copied shape-for-shape from
 * the eighteen the official agy CLI sends (captured from agy 1.5.20, 2026-11-30; the
 * full capture is in `scripts/fixtures/agy/*.json`).
 *
 * Twelve of the eighteen survive: the other six describe capabilities Pi has no way to
 * serve, so declaring them would advertise a call that always fails. `AGY_TOOL_NAMES`
 * in `agy-tool-facade.ts` is the same twelve in the same order, and a request declares
 * only the subset whose Pi tools are present. The CLI's set is fixed — adding MCP
 * servers does not change it, and MCP traffic routes through `call_mcp_tool`. Parameter
 * names are PascalCase and the schema dialect is Gemini's own, so each declaration is
 * copied from the wire instead of derived from Pi's tool definitions.
 */
export interface AgyFunctionDeclaration {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export const AGY_TOOL_DECLARATIONS: readonly AgyFunctionDeclaration[] = [
  {
    name: "read_file",
    description:
      "Read the contents of a text, image, pdf, video, or audio file. Each read returns at most 800 lines or 46080 bytes.",
    parameters: {
      type: "OBJECT",
      properties: {
        ByteOffset: {
          type: "INTEGER",
          description:
            "Byte offset into the line range. Use to continue reading when content is truncated by the byte limit.",
        },
        EndLine: {
          type: "INTEGER",
          description:
            "End line to read (inclusive). Omit to read until the end of the file, within the per-read limits.",
        },
        Path: {
          type: "STRING",
          description: "The absolute path of the file to read.",
        },
        StartLine: {
          type: "INTEGER",
          description:
            "Start line to read (inclusive). Omit to read from the beginning of the file.",
        },
      },
      required: ["Path"],
    },
  },
  {
    name: "run_command",
    description:
      "Execute a command in the workspace. Operating System: linux. Shell: bash. Each command runs in a new session (working directory changes and environment variables do not persist across calls). Commands that do not finish within the specified wait time continue running in the background as tasks; the system will notify you when they finish, so do not poll their status or set timers to check on them. Instead, set NotificationTimeoutSeconds to be notified if a command is still running after that long.",
    parameters: {
      type: "OBJECT",
      properties: {
        CommandLine: {
          type: "STRING",
          description: "The exact command line string to execute.",
        },
        IsDaemon: {
          type: "BOOLEAN",
          description:
            "Set to true for long-running support processes that are meant to keep running in the background indefinitely and are not expected to finish on their own (e.g., dev servers, file watchers, tunnels). Leave false (the default) for normal commands that are expected to terminate.",
        },
        NotificationTimeoutSeconds: {
          type: "INTEGER",
          description:
            "Optional. If the command runs for longer than this duration (in seconds) after the wait time (WaitMsBeforeAsync), the system will notify you that it is still running. Use this instead of setting a manual timer for checking status of commands. Highly recommended if the command is expected to terminate at all. Do not set this for daemon commands, which are expected to run indefinitely.",
        },
        WaitMsBeforeAsync: {
          type: "INTEGER",
          description:
            "Milliseconds to wait for the command to finish before backgrounding it (500 to 10000). Set to a larger value (e.g. 5000-10000) for commands expected to finish synchronously; set to 500 for commands intended to run in the background.",
        },
        toolSummary: {
          type: "STRING",
          description:
            "Brief 2-5 word noun phrase describing the command task. Capitalize like a sentence. Some examples: 'Git status check', 'Unit test execution', 'Package build', 'Dev server startup'.",
        },
      },
      required: ["CommandLine", "toolSummary", "WaitMsBeforeAsync"],
    },
  },
  {
    name: "manage_task",
    description:
      "Manage the background tasks of this conversation: 'list' the running tasks, check a task's 'status' and recent log output, 'send_input' to a running task, or 'kill' one. Refer to tasks by the TaskId that 'list' reports; keep task references human-readable when talking to the user.",
    parameters: {
      type: "OBJECT",
      properties: {
        Action: {
          type: "STRING",
          description:
            "'list' reports the running tasks; the other actions operate on the task named in TaskId.",
          enum: ["list", "kill", "status", "send_input"],
        },
        Input: {
          type: "STRING",
          description: "Input to deliver to the task. Required for 'send_input'.",
        },
        TaskId: {
          type: "STRING",
          description:
            "Task to manage, as reported by 'list'. Required for 'kill', 'status' and 'send_input'.",
        },
      },
      required: ["Action"],
    },
  },
  {
    name: "update_steps",
    description:
      'Shows the user a live checklist of the steps you are carrying out.\n\nWhen to use:\n- Call it once you have committed to an ordered list of 3 to 12 distinct steps for the current request, whatever their source: an approved plan, a list the user gave you, a skill\'s procedure, or steps you worked out yourself.\n- Skip it for requests that take 1-2 steps, pure questions, and open-ended exploration where you cannot name the steps yet. Never invent steps just to fill the list.\n\nHow to use:\n- Always send the full list. Each call replaces the previous one, so to re-plan, send the new list. Keep steps in the order you do them: when you split or add a step, put it where it happens, not at the end.\n- Mark the step you are working on "in_progress"; the rest are "pending", "done", "skipped" or "failed". When you work on several steps at once (for example, parallel subagents), mark each of them "in_progress".\n- Call it in parallel with the first tool call of a step, so it adds no extra turn: once at the start (first step in_progress), then each time you move on (mark the finished step done and the next one in_progress in the same call).\n- When the last step is finished, call it once more with every step done before writing your final reply.\n- Each time you mark a step done, tell the user in one or two sentences what you did and what comes next, in your message alongside that call.\n\nTitles:\n- Short and imperative (2-6 words), in plain words the user would use, e.g. "Merge branch into main".\n- No numbers, IDs or labels from your plan ("0.1", "Step 2:", "P0"), and no code identifiers unless the user named them.\n- Aim for 3 to 8 steps; group small tasks into one step rather than listing each.',
    parameters: {
      type: "OBJECT",
      properties: {
        steps: {
          type: "ARRAY",
          description: "The full ordered list of steps (at most 12). Replaces any previous list.",
          items: {
            type: "OBJECT",
            properties: {
              status: {
                type: "STRING",
                description: "Current status of the step.",
                enum: ["pending", "in_progress", "done", "skipped", "failed"],
              },
              title: {
                type: "STRING",
                description:
                  "Short imperative title of the step (2-6 words), e.g. 'Merge branch into main'.",
              },
            },
            required: ["title", "status"],
          },
          maxItems: "12",
        },
      },
      required: ["steps"],
    },
  },
  {
    name: "send_message",
    description:
      "Send a message to another agent, such as a subagent or a peer. Not a channel to the user.",
    parameters: {
      type: "OBJECT",
      properties: {
        Message: {
          type: "STRING",
          description: "Content of the message.",
          minLength: "1",
        },
        Recipient: {
          type: "STRING",
          description: "Conversation ID of the agent to message.",
          minLength: "1",
        },
      },
      required: ["Recipient", "Message"],
    },
  },
  {
    name: "invoke_subagent",
    description:
      "Launch a subagent. It runs in the background with its own prompt and sends you a message when it completes or needs guidance; there is no need to poll.\n\nGuidelines:\n* The subagent is identified by the conversationId returned; message it with the send_message tool.\n* Multiple subagents may share a type name; each still gets a unique conversationId.\n* If a task continues an existing subagent's work, message that subagent instead of launching a new one.",
    parameters: {
      type: "OBJECT",
      properties: {
        Model: {
          type: "STRING",
          description:
            "Model for the subagent. 'inherit' (default): Uses your model. Default to 'inherit' unless the user explicitly requests a different model. 'flash_lite': The lightest, fastest model for trivial or high-volume tasks. 'flash': A lighter, faster model for simple tasks. 'pro': A larger model for complex work.",
          enum: ["inherit", "flash_lite", "flash", "pro"],
        },
        Prompt: {
          type: "STRING",
          description:
            "A clear, actionable task description for the subagent. Be specific about what the subagent should do and what information it should return.",
        },
        Role: {
          type: "STRING",
          description:
            "A 2-5 word description of the subagent's role. Should read similar to a job title, e.g. 'Codebase Researcher', 'Database Debugger', etc. Should also be detailed enough to distinguish between different subagents who might share similar purposes.",
        },
        TypeName: {
          type: "STRING",
          description: "Type name of the subagent to invoke.",
        },
        Workspace: {
          type: "STRING",
          description:
            "Workspace mode for the subagent. 'inherit' (default) uses the same workspace as the parent. 'branch' creates a new isolated workspace branched or cloned from the parent. 'share' creates a new workspace sharing the parent's underlying repository directory (similar to a git worktree or Mercurial 'hg share'), allowing independent branching without duplicating storage. If omitted, defaults to 'inherit'.",
        },
      },
      required: ["TypeName", "Role", "Prompt"],
    },
  },
  {
    name: "manage_subagents",
    description:
      "Manage the direct subagents of this conversation. 'list' reports each one's conversationId (the id used to kill or message it) and live state. Killing a subagent also kills its descendants and deletes their branched workspaces; logs and artifacts are preserved.",
    parameters: {
      type: "OBJECT",
      properties: {
        Action: {
          type: "STRING",
          description:
            "'list' lists active direct subagents; 'kill' terminates the subagents named in ConversationIds; 'kill_all' terminates all.",
          enum: ["list", "kill", "kill_all"],
        },
        ConversationIds: {
          type: "ARRAY",
          description: "Subagents to kill. Required for 'kill'.",
          items: {
            type: "STRING",
          },
        },
      },
      required: ["Action"],
    },
  },
  {
    name: "write_file",
    description:
      "Create a new file with the given contents, or append to an existing file when Append is true. Parent directories are created automatically. Fails if the file already exists unless Overwrite or Append is true. When creating an artifact, always provide ArtifactMetadata. When creating non-artifact files, do not provide it.",
    parameters: {
      type: "OBJECT",
      properties: {
        Append: {
          type: "BOOLEAN",
          description:
            "Whether to append Content to the end of the file (creating the file if it does not exist). Cannot be combined with Overwrite=true.",
        },
        ArtifactMetadata: {
          type: "OBJECT",
          description:
            "Metadata that defines artifact properties. ONLY provide when creating an artifact file in the artifact directory. Omit this field when creating non-artifact files.",
          properties: {
            RequestFeedback: {
              type: "BOOLEAN",
              description:
                "Whether to request user feedback on this artifact if its contents are executable (e.g., a plan). The user is given a 'Proceed' button to execute it.",
            },
            Summary: {
              type: "STRING",
              description: "Detailed multi-line summary of the artifact's contents and purpose.",
            },
            UserFacing: {
              type: "BOOLEAN",
              description: "Whether this artifact should be presented to the user.",
            },
          },
          required: ["Summary", "UserFacing", "RequestFeedback"],
        },
        Content: {
          type: "STRING",
          description: "The full contents to write to the file.",
        },
        Overwrite: {
          type: "BOOLEAN",
          description: "Whether to overwrite an existing file, replacing its entire contents.",
        },
        Path: {
          type: "STRING",
          description: "The absolute path of the file to create.",
          minLength: "1",
        },
      },
      required: ["Path", "Content"],
    },
  },
  {
    name: "edit_file",
    description:
      "Use this tool to edit an existing file. Follow these rules:\n1. Use this tool for a single contiguous block of edits. To edit multiple non-adjacent regions, make separate calls.\n2. Target must exactly match existing file text, including whitespace. Replacement must be a complete drop-in replacement for the Target.\n3. If Target appears multiple times in the file, every occurrence is replaced.",
    parameters: {
      type: "OBJECT",
      properties: {
        ArtifactMetadata: {
          type: "OBJECT",
          description:
            "Metadata updates if updating an artifact file in the artifact directory. Omit this field when editing non-artifact files. Should be updated if the content is changing meaningfully.",
          properties: {
            RequestFeedback: {
              type: "BOOLEAN",
              description:
                "Whether to request user feedback on this artifact if its contents are executable (e.g., a plan). The user is given a 'Proceed' button to execute it.",
            },
            Summary: {
              type: "STRING",
              description: "Detailed multi-line summary of the artifact's contents and purpose.",
            },
            UserFacing: {
              type: "BOOLEAN",
              description: "Whether this artifact should be presented to the user.",
            },
          },
          required: ["Summary", "UserFacing", "RequestFeedback"],
        },
        Path: {
          type: "STRING",
          description: "The absolute path of the file to modify.",
          minLength: "1",
        },
        Replacement: {
          type: "STRING",
          description: "The content to replace the target with. Leave empty to delete the target.",
        },
        Target: {
          type: "STRING",
          description:
            "The exact string to be replaced. This must be the exact character-sequence to be replaced, including whitespace. Be very careful to include any leading whitespace otherwise this will not work at all. If the string appears multiple times in the file, every occurrence is replaced.",
          minLength: "1",
        },
      },
      required: ["Path", "Target", "Replacement"],
    },
  },
  {
    name: "search_web",
    description:
      "Performs a web search for a given query. Returns a summary of relevant information along with URL citations.",
    parameters: {
      type: "OBJECT",
      properties: {
        domain: {
          type: "STRING",
          description: "Optional domain to recommend the search prioritize",
        },
        query: {
          type: "STRING",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "ask_question",
    description:
      "Ask the user one or more multiple-choice questions, e.g. to clarify requirements, and wait for the answers. Don't use it for trivial yes/no questions; ask those in plain text.",
    parameters: {
      type: "OBJECT",
      properties: {
        questions: {
          type: "ARRAY",
          items: {
            type: "OBJECT",
            properties: {
              is_multi_select: {
                type: "BOOLEAN",
                description: "Whether the user can select several options.",
              },
              options: {
                type: "ARRAY",
                description:
                  "Answers to choose from, unnumbered and without an 'Other' option; the UI adds both. Put a recommended answer first, prefixed with '(Recommended)'.",
                items: {
                  type: "STRING",
                },
                minItems: "2",
              },
              question: {
                type: "STRING",
                description:
                  "The question, without 'select all that apply' or similar; the UI adds that.",
                minLength: "1",
              },
            },
            required: ["question", "options"],
          },
          minItems: "1",
        },
      },
      required: ["questions"],
    },
  },
  {
    name: "call_mcp_tool",
    description:
      "Call a lazy-loaded MCP tool. Read the tool's schema file to understand the tool's arguments and usage.",
    parameters: {
      type: "OBJECT",
      properties: {
        Arguments: {
          description: "Arguments to pass to the tool.",
        },
        ServerName: {
          type: "STRING",
          description: "Name of the MCP server.",
        },
        ToolName: {
          type: "STRING",
          description: "Name of the tool to call.",
        },
      },
      required: ["ServerName", "ToolName", "Arguments"],
    },
  },
];
