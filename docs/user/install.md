# Install Orbicient Code

Orbicient Code runs coding agents on your computer (or server) and lets you control them from the desktop app, web app, or mobile app. Install Orbicient Code on the machine where your agents will run first.

## Requirements

You need at least one installed, authenticated coding agent (provider) before starting a thread. You can launch Orbicient Code first and set up providers from the [Welcome page](./welcome-page.md) or **Settings → Providers**.

## Run from source

There are no published builds yet, so Orbicient Code runs from a checkout of this repository. Follow [First checkout](../operations/00_development.md#first-checkout) to install the toolchain, then start the server and web app with `vp run dev`, or the desktop app with `vp run dev:desktop`.

- **Background service, SSH hosts and WSL**: these install Orbicient Code from release archives, so they need a [release source](./updating.md#release-source).
- **Open a folder in the running desktop app**: Run `orbicient app` (or `orbicient app ../my-project`) from a terminal, or drag folders from your file manager onto the desktop sidebar.

## Providers

Open **Settings → Providers** (web or desktop), select the environment, and enable the providers you use. Installation and sign-in always happen on the **environment's machine**.

| Provider         | Install and authenticate                                                                                                 | Guide                                     |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------- |
| **Codex**        | Connect with ChatGPT in Settings, or install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`. | [Codex](./providers-codex.md)             |
| **Claude**       | Install [Claude Code](https://claude.com/product/claude-code) and run `claude auth login`.                               | [Claude](./providers-claude.md)           |
| **Grok Build**   | Enable Grok Build and sign in in Settings, or set `CURSOR_API_KEY`.                                                      | [Grok Build](./providers-grok.md)         |
| **Antigravity**  | Install managed runtime and sign in with Google in Settings.                                                             | [Antigravity](./providers-antigravity.md) |
| **OpenCode**     | Install [OpenCode](https://opencode.ai) and run `opencode auth login`.                                                   | [OpenCode](./providers-opencode.md)       |
| **Kiro**         | Install [Kiro CLI](https://kiro.dev/docs/cli/) and run `kiro-cli login`.                                                 | [Kiro](./providers-kiro.md)               |
| **Pi**           | Install [Pi](./providers-pi.md) (Node.js 22.19+) and run `pi` → `/login`.                                                | [Pi](./providers-pi.md)                   |
| **Muse Code**    | Install [Muse Code](https://dev.meta.ai/docs/muse-code) and run `muse login`.                                            | [Muse Code](./providers-muse.md)          |
| **fx**           | Install [fx](https://fx.sh) and run `fx login`.                                                                          | [fx](./providers-fx.md)                   |
| **ACP Registry** | Add GitHub Copilot and other agents in **Settings → Providers → Add provider → Show more**.                              | [ACP](./providers-acp.md)                 |

- **Binary path**: If a CLI isn't on the server's `PATH` (common with version managers), set **Binary path** in the provider's settings.
- **Updates**: Click **Update now** on outdated provider cards (supports Homebrew, mise `latest`, npm/pnpm/Yarn/Bun/Volta/Vite+, or the CLI's own updater; update Nix, Chocolatey, or pinned mise installs manually).
- **Multiple instances**: Add extra provider instances for separate accounts, API keys, or custom endpoints (mark secret env vars as sensitive).

### Provider check timeouts

If a working CLI times out during Orbicient Code's readiness check, increase its probe deadline (in milliseconds) in the server's environment (or systemd override / `service.env`) and restart:

```bash
ORBICIENT_CODEX_PROBE_TIMEOUT_MS=60000 ORBICIENT_CLAUDE_PROBE_TIMEOUT_MS=60000 orbicient serve
```

| Provider     | Environment variable                      |
| ------------ | ----------------------------------------- |
| Codex        | `ORBICIENT_CODEX_PROBE_TIMEOUT_MS`        |
| Claude       | `ORBICIENT_CLAUDE_PROBE_TIMEOUT_MS`       |
| Grok Build   | `ORBICIENT_CURSOR_PROBE_TIMEOUT_MS`       |
| Antigravity  | `ORBICIENT_ANTIGRAVITY_PROBE_TIMEOUT_MS`  |
| Kiro         | `ORBICIENT_KIRO_PROBE_TIMEOUT_MS`         |
| fx           | `ORBICIENT_FX_PROBE_TIMEOUT_MS`           |
| Pi           | `ORBICIENT_PI_PROBE_TIMEOUT_MS`           |
| Muse Code    | `ORBICIENT_MUSE_PROBE_TIMEOUT_MS`         |
| OpenCode     | `ORBICIENT_OPENCODE_PROBE_TIMEOUT_MS`     |
| ACP Registry | `ORBICIENT_ACP_REGISTRY_PROBE_TIMEOUT_MS` |

## Next steps

- [User guide index](./README.md): overview of how Orbicient Code works.
- [Working with threads](./thread-sidebar.md): start tasks and organize parallel work.
- [Permission modes](./permission-modes.md): control when agents ask before acting.
- [Remote access](./remote-access.md): connect from another device.
- [Updating Orbicient Code](./updating.md): keep apps, servers, and providers up to date.
