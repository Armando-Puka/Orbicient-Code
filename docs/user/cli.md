# CLI reference (`orbicient`)

The `orbicient` command runs and manages Orbicient Code servers, background services, remote access, threads, workflows, and diagnostics. Run `orbicient --help` or `orbicient <command> --help` for full flags.

See [Install Orbicient Code](./install.md#command-line) for installation.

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

| Command                      | Description                                                                                                                                         |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `orbicient service`          | Manage the background service (`install`, `status`, `restart`, `uninstall`, `protect [--undo]`). See [Background service](./background-service.md). |
| `orbicient update [version]` | Update `orbicient` and the service (`--channel nightly`, `--allow-downgrade`, `--yes`).                                                             |
| `orbicient install`          | Install this version as the `orbicient` command. To install the background service, run `orbicient service install`.                                |
| `orbicient uninstall`        | Remove the launcher, background service, and downloaded versions (keeps `~/.orbicient/userdata` and `service.env`).                                 |

## Threads, projects, and workflows

| Command              | Description                                                                                                                                                                                                                                                        |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `orbicient thread`   | Script threads on the host (`start`, `send`, `show`, `configure`, `settle`, `unsettle`, `list`; supports `--wait`, `--json`, `--worktree`, `--local`, `--provider`, `--model`, `--option`). See [Host scripts](./outside-agents.md#host-scripts-orbicient-thread). |
| `orbicient project`  | Manage projects on the host (e.g. `orbicient project add <path> --track <folder>`).                                                                                                                                                                                |
| `orbicient workflow` | Start and steer durable workflows (`start`, `list`, `show`, `resume`, `cancel`, `questions`, `signal`, `withdraw`, `hooks`, `store`). See [Workflows](./workflows.md).                                                                                             |

## Environments, auth, themes, and policy

| Command                 | Description                                                                                                                                                                                  |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `orbicient environment` | Name this environment on every device (`orbicient environment name "Big Box"`, `--reset`), or link peer environments (`link <addr> --pairing-code <code> --access <mode>`, `--from <file>`). |
| `orbicient auth`        | Manage pairing codes and sessions (`pairing create`, `session list/revoke/issue`).                                                                                                           |
| `orbicient theme`       | Manage server-published themes (`set <id>`, `clear`, `show`). See [Appearance](./appearance.md#environment-themes).                                                                          |
| `orbicient policy`      | Validate, inspect, sign, and generate MDM/GPO templates for [managed policies](./managed-policy.md) (`check`, `show`, `settings`, `templates`, `sign`).                                      |

## Diagnostics and maintenance

| Command                   | Description                                                                                                |
| ------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `orbicient doctor`        | Inspect database size and reclaim disk space (`--dry-run`, `--fix`); names a settings file it cannot read. |
| `orbicient browser setup` | One-time Linux host setup (AppArmor sandbox profile, libraries, fonts) for the headless preview browser.   |
| `orbicient browser open`  | Open a URL in the thread's built-in browser or the default browser; Linux terminals use it as `BROWSER`.   |
| `orbicient trace summary` | Summarize local server trace latency and errors (`--since 30m`, `--limit 50`).                             |
| `orbicient feedback`      | Send or inspect agent feedback reports (`list [--json]`, `--kind`, `--subject`, `--expected`, `--actual`). |
