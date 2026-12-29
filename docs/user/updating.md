# Updating Orbicient Code

Orbicient Code clients and servers can run on different machines and must share a compatible orchestration protocol. When a server or provider is behind, the sidebar update button and **Settings → Environments** handle updates.

## Update everything at once

On a machine that is always on (up about 22 hours a day for two of the last three days), the desktop app and the Orbicient Code background service download updates for their current track in advance. On other machines, such as laptops and new installs, updates download when you choose to update. Preparing an update leaves the app and server running. Choose when to install it, since restarting can interrupt work. Nightly builds can download several times a day. The desktop app also waits for you when Windows or NetworkManager marks the connection as metered.

Click the **Update** button at the bottom of the sidebar (web or desktop) to update outdated providers, behind servers, and the desktop app in one step.

- Hover to preview what will update; click while running to view per-machine progress or retry failures.
- Confirmation dialogs show which machines are skipped (offline, manual-only, or already refused by the server's own check) and how many active threads will pause/resume.
- Choose **Later** on the desktop restart countdown to restart when ready.

## Switch between Stable and Nightly

In the desktop app, change **Settings → About → Update track** to switch connected machines together.

- Moving a background service to an older Stable release requires running `orbicient update --channel stable --allow-downgrade` on that host.
- A switch is blocked if the machine's database has schema changes the target track doesn't support yet. macOS desktop apps must switch on that Mac.

## Continue threads after restarts

**Settings → Maintenance → Continue threads after restarts** is enabled by default. After an update, crash, or reboot (once Orbicient Code starts again), supported active threads automatically resume—and threads waiting on subagents or monitors are woken and notified that background work stopped.

- Threads waiting for your approval/answer/secret—or archived, snoozed, or settled—are not auto-resumed.
- After 3 consecutive crash recoveries of an unfinished turn, the thread waits for your next message.
- Updating from V1? Read [Threads from older Orbicient Code versions](./thread-migration.md).

## Update a connected server manually

| Situation                           | Action                                                                                                              |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Background service / desktop server | Click **Update server** in **Settings → Environments** (desktop hosts relaunch automatically).                      |
| Installed `orbicient` CLI           | Run `orbicient update <version>` on the host (then `orbicient service restart` if you declined the restart prompt). |
| Package manager (Nix, AUR)          | Update via your package manager.                                                                                    |

Each server checks npm/Homebrew/pnpm using its own local registry and proxy settings.

## Update providers

Open **Settings → Providers** and click **Update** on a provider or **Update all** across connected environments. Running chats keep using their current CLI until they end; new sessions and model catalogs refresh automatically. (Provider update checks in **Settings → Maintenance** must be enabled to fetch model catalog updates.)

Turn on **Automatically update provider CLIs** (**Automatic updates** on mobile) in **Settings → Providers → Advanced** to install compatible updates per environment when no agent is working or waiting for your approval. A new release is installed once it has been out for a day, and a failed update is retried once a day later (requires provider update checks).

## Mobile updates

- Update connected environments and providers from **Settings → Environments** on mobile. A provider's own page in **Settings → Providers** can also install a recommended version and copy the update command, and **Update all** at the top of **Providers** updates every provider that is behind on the environments you have selected. It leaves out environments you can only view and installations Orbicient Code can't update itself, and it is hidden while a project is selected.
- There is no published phone app in the App Store or Google Play, and over-the-air updates are off: update the mobile app by installing a newer build.

## Troubleshooting

- **Version mismatch**: Update whichever side (app or server) the connection notice names.
- **Failed update**: Retry once; confirm you updated the host machine (not just the client) and that only one server owns the Orbicient home directory.
- **Update refused: run the command from the refusal on the server machine**: A background service last started by an older version may roll an update back when its database upgrade takes long. After an earlier timeout, or with a large database, the server refuses the update from the app and keeps running. Update on the host once instead, in a terminal outside Orbicient Code, since stopping the service closes Orbicient Code's terminals. It has no time limit but makes no backup, and the server is down until the upgrade ends. On Linux:
  1. Stop the service: `systemctl --user stop orbicient`.
  2. Copy the database file that the message names, with any `-wal` and `-shm` files beside it. For the default Orbicient home: `mkdir -m 700 ~/orbicient-backup && cp ~/.orbicient/userdata/statev2.sqlite* ~/orbicient-backup/`. Versions before 0.1.0 use `state.sqlite` instead of `statev2.sqlite`.
  3. Run the command from the message (`orbicient update --yes --base-dir <Orbicient home>`). It returns right away and the service finishes the upgrade; follow "Upgrading database (N of M)" in `userdata/logs/boot-service.log` in that Orbicient home. If the upgrade is interrupted, finished steps are kept and only the interrupted one starts over. Later updates can run from the app again, however long the database upgrade takes.
- **macOS app did not reopen after an update**: Older versions renamed the app when its label or track changed. Open Orbicient Code from `/Applications` and re-pin it to the Dock.
- **Desktop won't start?** If the recovery window reports an incompatible migration history, use the build that last wrote to the database or install a compatible update. Select **Update** if available or **Copy details** for a bug report.

### Update refused: old service launcher

An app update replaces the server process, but an older background service launcher keeps running until the service restarts. Launchers from before `0.1.17-nightly.20261217.6373` (or launchers whose version cannot be verified) can damage the database if an update rolls back, so Orbicient Code refuses the remote update and leaves everything running unchanged.

#### If the error gives a `orbicient service restart` command

Your service definition already points to a safe launcher, and only the old launcher process is still running. Run the `orbicient service restart` command from the error on the server machine (keeping its `--base-dir` flag if shown), wait for the server to reconnect, and update from the app again. You do not need the manual steps below.

#### Manual update on the server

Use these steps when a restart is not enough or the running launcher could not be verified.

> **Warning:** This manual update path makes **no automatic database backup**. Do not skip the backup step below.

First, identify the Orbicient home directory (`<Orbicient home>`) and database path for the service:

- The default Orbicient home is `~/.orbicient` on Linux/macOS and `%USERPROFILE%\.orbicient` on Windows (`$HOME\.orbicient` in PowerShell).
- If the service uses a custom home, run `orbicient service status` or inspect the installed service definition:
  - **Linux**: Check `ORBICIENT_HOME` in `systemctl --user cat orbicient.service` (`~/.config/systemd/user/orbicient.service`).
  - **macOS**: Check `ORBICIENT_HOME` in `~/Library/LaunchAgents/com.orbicient.code.service.plist`.
  - **Windows**: Check the `--base-dir` argument in the `orbicient-<domain>-<user>` task's action in Task Scheduler.
- The database is `<Orbicient home>/userdata/statev2.sqlite` (versions before `0.1.0` use `state.sqlite`).

Then follow these steps in order:

1. **Disconnect all Orbicient Code SSH environments for this home** on every desktop before stopping the service. Keep them disconnected on every desktop until recovery is complete, so a desktop SSH environment does not reconnect and start another server against the same database while the service is stopped. Regular SSH terminals can stay open.
2. **Stop the running service** while keeping its service definition installed:
   - If you started `__service-launcher` in the foreground, press `Ctrl-C` in its terminal.
   - **Linux**: Run `systemctl --user stop orbicient.service`. Keep the unit installed.
   - **macOS**: Run `launchctl bootout gui/$(id -u)/com.orbicient.code.service`. Keep the plist (`~/Library/LaunchAgents/com.orbicient.code.service.plist`).
   - **Windows**: Open Task Scheduler, find the `orbicient-<domain>-<user>` task (for `%USERDOMAIN%` and `%USERNAME%`), **disable** it, and then **End** it. Keep the task.
3. **Wait for both the launcher and server processes to exit completely** before touching the database:
   - **Linux**: Confirm `systemctl --user status orbicient.service` shows the service is inactive with no running processes.
   - **macOS**: Confirm `launchctl print gui/$(id -u)/com.orbicient.code.service` reports that the service could not be found (plain `bootout` can return before shutdown finishes).
   - **Windows**: Confirm the task shows Ready/Disabled in Task Scheduler and no `orbicient.exe` process for this home is still running.
4. **Copy the database with its `-wal` and `-shm` files** (this path makes no automatic backup):
   - **Linux / macOS** (replace `~/.orbicient` with your `<Orbicient home>` and `statev2.sqlite` with `state.sqlite` if pre-0.1.0):
     ```sh
     mkdir -m 700 ~/orbicient-backup && cp ~/.orbicient/userdata/statev2.sqlite* ~/orbicient-backup/
     ```
   - **Windows (PowerShell)** (replace `$HOME\.orbicient` with your `<Orbicient home>` and `statev2.sqlite` with `state.sqlite` if pre-0.1.0):
     ```powershell
     New-Item -ItemType Directory "$HOME\orbicient-backup" -ErrorAction Stop | Out-Null
     Copy-Item "$HOME\.orbicient\userdata\statev2.sqlite*" "$HOME\orbicient-backup\" -ErrorAction Stop
     ```
   Use a new backup directory name if `orbicient-backup` already exists so you never overwrite an earlier backup or mix `-wal` files from different runs. Verify that the main database file and any `-wal` and `-shm` files beside it were copied.
5. **Run the update in a fresh terminal outside Orbicient Code** (a fresh PowerShell window on Windows):
   - **Linux / macOS**:
     ```sh
     orbicient update --yes --base-dir ~/.orbicient
     ```
   - **Windows (PowerShell)**:
     ```powershell
     orbicient update --yes --base-dir "$HOME\.orbicient"
     ```
   Replace `~/.orbicient` / `$HOME\.orbicient` with your `<Orbicient home>` so an outside shell's `ORBICIENT_HOME` cannot redirect the update. Pass `--channel nightly` if this host tracks Nightly, or pass an exact release (`orbicient update <version> --yes --base-dir <Orbicient home>`).
6. **Check and repair the service**: With the updated `orbicient` CLI and the same `--base-dir`, check `orbicient service status --base-dir <Orbicient home>`. If the service is stopped, disabled, or missing (including on Windows after disabling the Task Scheduler task), run `orbicient service install --base-dir <Orbicient home>`. Once the service is running again, you can reconnect the Orbicient Code SSH environments from step 1.
