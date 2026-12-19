<p align="center">
  <img src="./assets/prod/black-web-icon-192x192.png" width="80" height="80" alt="Orbicient Code logo" />
</p>

<h1 align="center">Orbicient Code</h1>

<p align="center">The open-source control plane for coding agents.</p>

<p align="center">
  <a href="./docs/README.md">Docs</a>
</p>

Orbicient Code runs the coding agents on your machine and gives them one fast interface. Start a thread at your desk, then approve the next step from your phone.

It works with Claude Code, Codex, OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx, and any [ACP](./docs/user/providers-acp.md) agent. If an agent is set up on your computer, Orbicient Code can control it.

## What you get

- **Your subscriptions.** Orbicient Code does not resell tokens. It drives the agents you are already signed in to, through each agent's own CLI or SDK.
- **Private.** No telemetry, no account, nothing sent home. Orbicient Code never reads another app's saved logins.
- **Every agent in one place.** Change models in the middle of a thread. Let Claude hand a task to Codex.
- **Desktop, web, and phone.** One server, and every client shows the same threads.
- **Remote ready.** Run agents on any machine. Connect over your local network or [Tailscale](./docs/user/remote-access.md), or drive a remote host over SSH.
- **Git built in.** Each thread can work in its own worktree. Review the diff, then commit, push, and open a pull request with one button.
- **Fast.** Performance is a feature here, and a dropped frame is a bug.

## Install

There are no published builds. Build the desktop app, server and `orbicient` command from source with the [development runbook](./docs/operations/00_development.md#first-checkout), then follow [remote access](./docs/user/remote-access.md) to connect other devices.

### Sign in to an agent

Orbicient Code needs one agent that is installed and signed in. For example, install [Claude Code](https://claude.com/product/claude-code) and run `claude auth login`, or install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`.

[Provider setup](./docs/user/install.md#providers) has the steps for each agent.

## Documentation

- [Install and first run](./docs/user/install.md)
- [Remote access from a phone or another machine](./docs/user/remote-access.md)
- [Permission modes](./docs/user/permission-modes.md)
- [Source control](./docs/user/source-control.md)
- [Connect outside agents over MCP](./docs/user/outside-agents.md)
- [FAQ](./docs/user/faq.md)

[All docs](./docs/README.md) has the full list.

## License

The source code in this repository is licensed under the [MIT License](./LICENSE). Orbicient Code is built on T3 Code by T3 Tools, Inc.; it is an unofficial project, not affiliated with or endorsed by them.
