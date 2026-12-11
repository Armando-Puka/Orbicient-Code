# Telemetry and diagnostics

Orbicient Code sends no telemetry. No usage events, install or device IDs, crash reports, connection traces, or agent feedback leave your machine, and there is no exporter to configure.

## What stays on your machine

The server, desktop app, and web client write logs and trace files locally for debugging. See [Diagnostics](./diagnostics.md) for where they live and how to read them in **Settings → Maintenance → Diagnostics**. The mobile app keeps a list of startup crashes on the device that you can copy by hand.

`DO_NOT_TRACK=1` set in your shell profile is passed to the agent CLIs the server starts, so tools that honor it see it.
