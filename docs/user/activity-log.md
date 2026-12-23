# Activity log

The activity log shows what an agent is doing during a turn—shell commands, file edits, searches, and tool calls—as expandable summaries in the conversation.

## Scan a conversation

On web and desktop, start with the headings and highlighted phrases. Blue marks the main points. When an agent uses a heading such as **Verified**, **One limitation**, **What failed**, or **Your call**, look for green, amber, red, or violet respectively. These colors follow the agent’s wording. To confirm a result, expand the relevant tool call and check its output.

While the agent works, look for teal skill names, blue running commands, and violet requests for your input. **Instructions read** means the agent opened a skill’s guide. **Running** means the provider reported a skill call in progress. A failed tool has a red failure icon, even if the agent goes on to fix the issue.

## Follow a project in Journal Lens

On web and desktop, select the book beside **Along** in the chat header. Click the roadmap title to search by feature or roadmap. Journal Lens remembers your choice for each project on this device.

The progress ring shows how many steps are done. Blocked work and requests for review come first. Expand a checkpoint or select a step to see its note, ID and last report. **Stale** means a working step has gone 15 minutes without an update or has no report time. Progress comes from saved roadmaps in the project’s linked `.journal` folder.

Choose **Open in a separate window** to keep following that project while you change chats. In the desktop app you can dock the window on either side of the current display or choose **Keep on top**. Leave Orbicient open and use **Return to chat** to bring the panel back.

## Inspect tool calls

- Expand a summary group on web and desktop to inspect commands, tool inputs, status, and exit codes.
- Expand an individual tool call to view its output. Running commands stream live, showing the most recent output for long logs.
- Select **Open diff** on a file change to review the edit.

## Hide tool calls

Configure **Settings → Chat → Tool calls in chat** (web and desktop) or **Settings → Appearance → Tool calls in chat** (mobile) to reduce noise in the conversation. This setting applies per device or browser.

| Mode                   | Behavior                                                                                                                                                  |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Show all** (default) | Shows all tool calls and summaries.                                                                                                                       |
| **Hide successful**    | Shows a call while it runs and keeps it only if it fails.                                                                                                 |
| **Hide all**           | Hides every tool call and shows **Thinking** while the agent works.                                                                                       |
| **Zen**                | Also hides intermediate agent messages, showing only your prompt and the agent's final reply once the turn ends (plus any reply finished before a steer). |

Approvals, questions, and errors are always shown. On web and desktop, opening Find temporarily reveals hidden intermediate messages.

## Screen reader announcements

On web and desktop, configure **Settings → Chat → Screen reader announcements** to hear turn progress for the open thread (per device/browser):

- **Status only**: Announces when a turn starts, needs approval or input, and finishes.
- **Status and messages**: Also reads intermediate agent messages once complete (long messages are truncated). The final reply is not read automatically so you can read it yourself after hearing **Done**.
- **Everything**: Adds the current step (such as the command running); rapid steps may be skipped for newer ones.

Agent reasoning text is never read. Announcements follow actual agent activity regardless of **Tool calls in chat**.

### Screen reader window title

Turn on **Settings → Chat → Screen reader window title** to prefix the window title with the open thread's status (**Working**, **Needs approval**, or **Needs your input**), thread title, and project name. The status prefix clears when the turn ends.

> Note: This title is visible in your taskbar, window switcher, and shared screens, and time trackers that group by window title will count each status separately.
