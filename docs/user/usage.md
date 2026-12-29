# Usage and limits

Track token usage, cache hit rates, estimated API-equivalent costs, and pooled subscription quotas across all connected environments.

- **Open Usage**: Click **Usage** in the sidebar, press `mod+u` (web/desktop outside terminals), or pick **Usage** on mobile.
- **Quick shortcuts** (web/desktop on Usage): `C` (Cost), `T` (Tokens), `L` (Limits), `mod+Shift+1/2/3/4` (24h / 7d / 30d / 90d), `Esc` (back).

## Understand your usage

Usage aggregates history across Codex, Claude Code, Grok Build, OpenCode, Antigravity, Pi, and Muse Code from your selected environments. Estimates reflect API-equivalent rates (not your subscription bill); **Premium** shows Fast/Ultrafast surcharge, and **Other** shows unsplit provider-reported costs.

- **Cache savings** compare the price of cached input with the full input price. A provider can report the total charge even when those rates are missing. Usage then shows **Unavailable** for savings. A partial amount covers only the cached input with known rates.
- **Model prices** come from the rates you set under **Usage → Model prices**. Models without rates appear as unpriced. Orbicient Code downloads no price table.
- **Show in Usage**: Orbicient Code reads an agent's local history only for agents you have turned on and allowed. The first time you open Usage, it asks which agents to include; change your answer per agent with **Show in Usage** in **Settings → Providers**. Grok Build, OpenCode Go, and Antigravity limits, Claude reset credits, and matching Claude limits to your account read the agent's sign-in, so they also wait for this permission.
- **Retention**: Servers keep scanned usage history for **92 days** by default (preserving Claude history after Claude's 30-day cleanup). Change `usageHistoryRetentionDays` in `<orbicient-home>/userdata/settings.json` (e.g. `365` or `"unlimited"`; views show up to 90 days).
- **Legacy Grok Build ACP**: Usage history stays visible for instances previously granted usage access.
- **Custom data directories**: Honors `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, `GROK_HOME`, `PI_CODING_AGENT_DIR` / `PI_CODING_AGENT_SESSION_DIR`, `OPENCODE_DATA_DIR`, `ANTIGRAVITY_DATA_DIR`, and `XDG_DATA_HOME` (Muse). Use absolute or `~/` paths. Set `T3CODE_HOST_ID` to pin a container's host identity.
- **Exclusions**: Codex and Claude Code 2.0.63+ text-generation runs (titles, commits, PR text, review guides) are not included.

## See your year in Wrapped

**Orbicient Code Wrapped 2026** is a short story about your year: your models, your hours, and what your agents did across all your computers. It ends with a card you can share.

- **Open it**: Click the gift in the sidebar, run **Open Wrapped 2026** from the command palette, or type `/wrapped` in the composer. On mobile, it is at the top of **Usage**.
- **All your computers**: Every connected environment counts. One that is offline still counts if this device read it before. An environment on an older Orbicient Code is read from its threads, so some numbers are missing.
- **Other tools**: Wrapped can compare Orbicient Code with what your agents cost everywhere. That uses the same permission as Usage, so it asks first. Changing it later in **Settings → Providers** changes both.
- **Prices** are API-equivalent estimates, not what you paid, and start when Orbicient Code began storing token counts.
- **Privacy**: Rankings are looked up on your device, so Wrapped itself sends no numbers anywhere. The card has no project names, computer names, or prices.

## Choose reasoning effort in chat

Shadow Mode and Auto reasoning start enabled on web and desktop. Existing choices are preserved. Open the gauge in the chat toolbar to change them. Auto evaluates new prompts in both new and existing chats in this project on this device. A simple question can start on Low. Ask for implementation in the same chat and Auto can raise effort to High or Extra high, depending on the task, your original setting and the levels the model supports. It also watches for retries, short approvals like “go ahead” and follow-ups with attachments.

Auto changes effort only when a new run starts. A message steering a running task shares that run’s settings and report. Queue a harder task separately if you want Auto to evaluate it for a new run. Other connected devices see the same chat setting.

With **Balanced** Auto, a direct question like “What is a cache hit?” can use Low and an explanation can use Medium. The local rules evaluate what you ask for throughout the prompt, regardless of its length. If the chat is already at High or Extra high, a question can use less effort for just one answer. The next implementation request keeps the higher setting. This also works for queued prompts, including one that waits while Orbicient compacts the chat on your return, and after a turn you stopped. Auto skips temporary reductions for prompts with attachments. When the request is unclear, Auto aims for High where the model and cache protections allow it. It checks the next prompt again.

Leave **Current model** selected to change only reasoning effort. Balanced works on supported Codex setups including **GPT-6.3 Astra** and with **Claude Opus 5.5 and 5.6** on first-party Claude Code 2.1.354 or later. Orbicient checks whether the provider supports changing effort while preserving earlier input. A cache can still expire, and changing models may require rebuilding it.

For other current models with a compatible reasoning control, Auto chooses a starting level and can raise it as the task gets harder. It skips temporary reductions and Quick model switches because changing effort may rebuild the cache. Models without compatible levels, custom models and legacy models get suggestions only.

To try a **Quick model** for simple opening questions, select a compatible model on the same provider account. When the work gets harder, Auto tries to return to your original model. If it’s unavailable, Auto tries to raise effort on the current model.

While drafting, the model button previews Auto’s planned effort for your next message. **Auto · Medium** means Auto plans to request Medium for this prompt. **Chat** keeps the chat setting. Open the model picker or the toolbar gauge to see Shadow’s local suggestion. It can differ from the effort requested when cache protections, supported levels or on-device review affect the decision.

With Auto on, choose a level in the picker for the **Next prompt**. You can change it or select **Use Auto** before sending. A successful send or queue uses the choice once. Turn on **Keep for this chat** to pin it for later prompts on this device and model. Turn that switch off to use it once more, or select **Use Auto** to release it immediately. Shadow keeps suggesting levels while you choose manually.

Commands and opening prompts with attachments skip automatic selection. Turning off Auto leaves the chat setting in place and restores the regular model picker.

Select the gauge below a prompt to inspect the run. **Auto** marks an automatic choice, **Manual** a manual opening or override and **Chat** a prompt using the existing setting. **Suggestion** shows what Shadow recommended. **Auto request** shows what Orbicient requested from the provider. A temporary reduction also shows the level the chat kept. **Default** means no explicit effort was requested.

When the provider supplies token counts, **Cached** shows input read from cache. **Uncached** is the remaining input, including any **Cache writes**. Reasoning tokens are part of output. A dash means the count is unavailable. These totals cover the main agent’s entire run. They cannot confirm the effort level or explain why a cache miss occurred.

**First request** shows how much input came from cache before any later tool calls could hide a miss. When comparable counts are available, Orbicient checks the first request after an effort change against the last request before the change. It skips comparisons across models, long gaps, small inputs and shortened conversations. Raw counts alone mean the result is inconclusive.

Two low readings without a clear hit in between pause automatic reductions for that provider and model in this project on this device. Auto can still raise effort for harder work. Select **Resume automatic reductions** in Shadow Mode to try again. A low reading alone doesn’t tell you what caused it.

In project history, **Estimated output change** compares a completed Auto opening with the median output of at least three similar manual openings in local history. They must have the same provider account, model, original effort and task type, with input counts within a factor of two. Quick model switches, follow-ups and incomplete counts are excluded. This estimate covers output tokens only. Actual costs can rise when more input must be processed or cached. Orbicient never sends an extra prompt to measure savings.

Rate a suggestion **Too high**, **Just right** or **Too low**. For quick questions, explanations and implementation work, up to five recent ratings for similar prompts on the same model guide future suggestions. Select a rating again to remove it. A design preference alone doesn’t raise effort, and ratings don’t lower the recommendation for a high-risk task.

The rules look for English phrases in the current request and use a few signals from the previous turn. Routing uses no extra subscription tokens.

On a Mac with Apple Intelligence available and macOS 26.4 or later, turn on **On-device review** under **Auto reasoning** to try a second opinion. When the rules are unsure, the Mac can classify just the current text (up to 600 characters and 192 model tokens). It sees no chat history, attachments or prior recommendation. The answer is limited to 16 tokens. The local model can suggest up to High. The rules can still select Extra High for risks such as concurrent writes. In an existing chat, if the local model calls an instruction a question, Auto uses the rules instead. If the local model is unavailable or takes more than 1.6 seconds, Auto uses the rules. The gauge below a prompt shows when the Mac supplied a classification or Auto fell back. Turn off **On-device review** to use only rules again.

Shadow Mode keeps the last 500 observed turns per project on this device, lists the latest 50 and shows excerpts from the open chat without saving a second copy of the prompt. Use **Export JSON** in Project history for the full rolling window. It includes model, effort, timing when available, cache, usage and feedback, with numbered chats instead of thread IDs. New tokens are uncached input plus output for completed turns with known cache counts. The number in parentheses counts those turns. Retry signals reflect follow-up language, not confirmed failures. These observations do not establish how much a different effort would have cost. Turning Shadow Mode off also disables Auto and clears local observations and ratings.

## Read usage from the CLI

Run these commands on the machine hosting your Orbicient Code server. Each prints one JSON object for the running local environment. Use `--base-dir /path/to/orbicient-home` or `ORBICIENT_HOME` to select another local server.

```sh
orbicient usage limits
orbicient usage tokens
orbicient usage cost --since 2026-09-01 --until 2026-09-26
```

`limits` reads cached quotas, counts duplicate accounts once, and reports remaining percentages, reset times, and when each account was checked. HTTP quotas appear under `quotaSources`. Check `notices` for failed readings. The command never refreshes providers or spends reset credits.

`tokens` and `cost` report daily totals by model. Each date defaults to today in UTC. Both dates are inclusive. Token totals count reasoning tokens once. Costs estimate what the same usage would cost at API rates. In `cost`, check `cacheSavingsStatus` before using `cacheSavingsUsd`. Check `unpricedRecords` for records with no known price and `accessRequests` for providers awaiting usage access in the app.

## Custom model prices and filtering

- **Custom prices & model mapping**: Open the environment dropdown on **Usage → Model prices** (or click **Set price** on an unpriced model) to set USD per million input/output/cache tokens, or set **Map to** to merge a preview/alias model ID into a target model's totals.
- **Filter models**: Add `usageModelFilter` to `<orbicient-home>/userdata/settings.json` (applied before **Map to**):

```json
{
  "usageModelFilter": {
    "include": [{ "provider": "claude", "model": "orbit-1" }, { "model": "orbit-2" }],
    "exclude": [{ "model": "drift-9" }]
  }
}
```

## Subscription limits

**Usage → Limits** pools subscription quotas per provider across connected environments and quota sources (deduplicating the same account signed in on multiple machines).

- **In chat**: Run `/usage-limits` in the composer to view the current model's snapshot without running the agent, or enable **Settings → Appearance → Thread details → Usage limits** (web/desktop). Drag the grip at an item's left edge to move it on the thread details card.
- **Reset credits**: Click an account segment/row to inspect plan details and redeem banked Codex/Claude reset credits via **Use reset** (Claude resets unavailable on macOS Keychain logins).
- **Provider notes**:
  - **OpenCode**: OpenCode 2 servers with usage reporting show Go allowances and Console budgets for the connected workspace. Local servers can also report Go usage from a Go API key (`OPENCODE_API_KEY`).
  - **Grok Build**: Reports monthly Auto + API quotas via `CURSOR_AUTH_TOKEN` or default-endpoint sign-in/`CURSOR_API_KEY`.
  - **Antigravity**: Google sign-ins report the Gemini and Claude/GPT 5-hour and weekly limits through `agy usage`, which needs Antigravity 1.5.22 or newer. The same Google account is not matched across environments, so it can appear once per environment. Managed accounts for which Google returns no quota numbers show a single note with a link instead.
  - **Muse Code**: Reports session/weekly limits after running in a thread (not persisted across restarts).
  - Pure API-key accounts generally do not report subscription limits.
- **Mobile widget**: Add the **Subscription usage** widget on iOS or Android to monitor Codex and Claude quotas from your home screen.

## Connect an HTTP quota source

Open **Settings → Providers → Usage sources → Add source → HTTP quota source** (**Add usage source** on mobile) with a GET endpoint (and optional bearer token) returning:

```json
{
  "version": 1,
  "accounts": [
    {
      "id": "primary",
      "label": "My coding plan",
      "providerInstanceId": "work-codex",
      "windows": [
        {
          "id": "monthly",
          "kind": "monthly",
          "label": "Monthly budget",
          "usedPercent": 35,
          "resetsAt": "2026-12-01T00:00:00Z"
        }
      ]
    }
  ]
}
```

`kind` is `session`, `weekly`, `monthly`, or `other`. Setting `providerInstanceId` binds the quota windows to that instance's thread details card.
