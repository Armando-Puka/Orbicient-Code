# CLI reference (`orbicient`)

The `orbicient` command runs and manages Orbicient Code servers, background services, remote access, threads, workflows, and diagnostics. Run `orbicient --help` or `orbicient <command> --help` for full flags.

See [Install Orbicient Code](./install.md#run-from-source) for running it from source.

## Running and connecting

| Command                                | Description                                                                                                  |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `orbicient [path]` / `orbicient start` | Start a foreground server and open the web app (optionally in a project directory).                          |
| `orbicient serve`                      | Start the server without opening a browser (`--lan`, `--tailscale-serve`, `--host`, `--port`, `--base-dir`). |
| `orbicient app [path]`                 | Open a directory as a project/thread in the running desktop app.                                             |
| `orbicient up`                         | Interactive setup for LAN remote access plus background service (`--lan`, `--no-lan`, `--yes`).              |
| `orbicient status`                     | Show how other devices can reach this host (`--json`).                                                       |
| `orbicient pair`                       | Generate a one-time pairing URL / QR code (`--tailscale`, `--scope <scope>`).                                |

## Background service and updates

| Command                                     | Description                                                                                                                                         |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `orbicient service`                         | Manage the background service (`install`, `status`, `restart`, `uninstall`, `protect [--undo]`). See [Background service](./background-service.md). |
| `orbicient update [version]`                | Update `orbicient` and the service from your [release source](./updating.md#release-source) (`--channel nightly`, `--allow-downgrade`, `--yes`).    |
| `orbicient install` / `orbicient uninstall` | Install or remove the `orbicient` launcher and background service (keeps `~/.orbicient/userdata`).                                                  |

## Threads, projects, and workflows

| Command              | Description                                                                                                                                                                                                          |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `orbicient thread`   | Script threads on the host (`start`, `send`, `show`, `list`; supports `--wait`, `--json`, `--worktree`, `--provider`, `--model`, `--option`). See [Host scripts](./outside-agents.md#host-scripts-orbicient-thread). |
| `orbicient project`  | Manage projects on the host (e.g. `orbicient project add <path> --track <folder>`).                                                                                                                                  |
| `orbicient workflow` | Start and steer durable workflows (`start`, `list`, `show`, `resume`, `cancel`, `questions`, `signal`, `withdraw`, `hooks`, `store`). See [Workflows](./workflows.md).                                               |

## Environments, auth, themes, and policy

| Command                 | Description                                                                                                                               |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `orbicient environment` | Link or manage peer environments (`orbicient environment link <addr> --pairing-code <code> --access <mode>`, `--from <file>`).            |
| `orbicient auth`        | Manage pairing codes and sessions (`pairing create`, `session list/revoke/issue`).                                                        |
| `orbicient theme`       | Manage server-published themes (`set <id>`, `clear`, `show`). See [Appearance](./appearance.md#environment-themes).                       |
| `orbicient policy`      | Validate, inspect, and generate MDM/GPO templates for [managed policies](./managed-policy.md) (`check`, `show`, `settings`, `templates`). |

## Diagnostics and maintenance

| Command                   | Description                                                                                              |
| ------------------------- | -------------------------------------------------------------------------------------------------------- |
| `orbicient doctor`        | Inspect database size and reclaim disk space (`--dry-run`, `--fix`).                                     |
| `orbicient browser setup` | One-time Linux host setup (AppArmor sandbox profile, libraries, fonts) for the headless preview browser. |
| `orbicient trace summary` | Summarize local server trace latency and errors (`--since 30m`, `--limit 50`).                           |
