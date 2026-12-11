# Prompt links

A prompt link opens Orbicient Code with a prefilled draft—useful for sharing prompts or adding one-click fixes in pull request comments.

Links **never** auto-send or change your permission mode, branch, or worktree. They only open a draft for you to review and send.

## Write a link

Build the link by hand (URL-encode the prompt, e.g. with `encodeURIComponent`):

```text
orbicient://new?prompt=Rate%20my%20swearing
orbicient://new?prompt=Fix%20the%20build&repo=owner/name&provider=codex&model=gpt-5.5
orbicient://new?pr=owner/name/123&prompt=Fix%20the%20failing%20check
```

`orbicient://` links open the desktop and mobile apps. In a browser, put the same query on your server's own address, such as `https://<your-server>/new?prompt=…`.

| Parameter  | Description                                                       |
| ---------- | ----------------------------------------------------------------- |
| `prompt`   | Draft text (up to 8,000 characters). Required unless `pr` is set. |
| `repo`     | GitHub repository (`owner/name` or URL).                          |
| `provider` | Provider ID (e.g. `codex`, `claude`).                             |
| `model`    | Model ID or name for that provider.                               |
| `pr`       | GitHub pull request (`owner/name/123` or URL).                    |

## How links open

- **No `repo`**: Opens a no-project draft on your last-used machine.
- **`repo`**: Opens in your most recent project for that repo (or offers **Clone** / **Use without project**).
- **`provider` / `model`**: Applied if configured; otherwise falls back to your default with a notice.
- **`pr`**: Opens the thread linked to that PR, or prepares a new worktree draft on the PR branch after you confirm checkout.
- **Thread prompt link** (`orbicient://threads/<environment>/<thread>?prompt=…`): Prefills that thread's composer (asks before overwriting an existing draft).

Orbicient Code strips invisible characters (such as zero-width and hidden tag characters) and warns you if a prompt contained them.

## Share a thread

**Copy thread** copies a Markdown link to the thread. Paste it into any composer to add the thread as a chip. Only someone connected to the machine running that thread can view it.
