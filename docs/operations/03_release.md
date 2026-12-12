# Release Runbook

There is no release pipeline yet. The repository has no GitHub workflows and GitHub Actions is off, so nothing builds, signs or publishes automatically; release artifacts are built locally with the scripts in `scripts/` until a pipeline of our own exists. Servers, SSH hosts and the background service download releases only from a [release source](../user/updating.md#release-source).

## Build invariants

- **Standalone CLI archives & Node pin:** `engines.node` in root `package.json` must stay exact (Node SEA builds reject mismatches). There is no macOS x64 CLI archive (SEA is unsupported there; x64 desktop uses Electron).
- **Smoke fixture:** `scripts/fixtures/desktop-launch` is intentionally an old SQLite snapshot to verify forward migrations on packaged builds—never regenerate it on schema changes.

## Windows payload topology and update validation

Windows packages the bundled server and its unpacked native modules in `resources/server.asar` (+ `server.asar.unpacked`) and embeds the matching-architecture Linux CLI archive as `resources/wsl-runtime.tar.gz` + SHA-256 sidecar (passed via `--wsl-runtime`). Avoid whole-package smart unpacking (keeps unpacked file counts and NSIS differential blockmaps bounded). `scripts/build-desktop-artifact.ts` enforces all structural, native-load, and WSL archive checks at build time.

## Signing

### Apple signing and notarization (macOS)

- **Turning signing on:** set `ORBICIENT_DESKTOP_SIGNED=true`. Unsigned is the default, and an unsigned build drops the signing variables below.
- **Secrets (packager environment):** `CSC_LINK` (base64 `.p12`), `CSC_KEY_PASSWORD`, `APPLE_API_KEY` (raw `.p8`), `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`.
- **Entitlements (environment or the repo's `.env`):** `ORBICIENT_APPLE_TEAM_ID` (10-character team ID) and `ORBICIENT_MACOS_PROVISIONING_PROFILE` (path to the provisioning profile for `com.orbicient.code`). A signed macOS build fails without them.
- The packager only enables the in-app browser's passkey entitlements (`keychain-access-groups`, `com.apple.developer.web-browser.public-key-credential`) present in the provisioning profile; regenerate the profile after Apple approves managed capabilities.

### Azure Trusted Signing (Windows)

Set `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_TRUSTED_SIGNING_ENDPOINT`, `AZURE_TRUSTED_SIGNING_ACCOUNT_NAME`, `AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME`, and `AZURE_TRUSTED_SIGNING_PUBLISHER_NAME` with an Entra service principal granted Trusted Signing permissions.
