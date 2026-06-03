# Job Auto Apply Local Runner

Local browser automation for job application flows. The runner attaches to an existing Chrome session through the Chrome DevTools Protocol and drives ATS pages with deterministic recipes, Playwright/CDP tools, and optional LLM discovery/repair.

## Setup

```bash
npm install
npm run build
```

Start Chrome with remote debugging enabled:

```powershell
chrome.exe --remote-debugging-port=9222 --user-data-dir="D:\Code\Git\job_apply\chrome-local-agent"
```

Put applicant data in `profile/profile.json`. Resume and cover-letter paths should also be under `profile/`.

## Run

```bash
npm run local -- --task "Apply to this job using my profile" --url "https://example.com/job"
```

Useful options:

- `--mode auto|discover|recipe|repair|explore|orchestrator|autopilot`
- `--engine cdp|playwright`
- `--profile ./profile/profile.json`
- `--recipes ./.local-agent/recipes`
- `--runs-dir ./runs/local-agent`
- `--debug-port 9222`
- `--max-steps 80`

## Test

```bash
npm test
```

Some browser-gated tests skip automatically when no launchable local browser is available.

## Kept Architecture

- `src/local-runner` - CLI, mode router, recipe execution, Playwright/CDP browser adapters, workspace logging.
- `src/browser-agent` - deterministic form orchestrator, Workday/generic adapters, active-page perception, recipe store.
- `src/llm` - LLM provider clients used by discovery, repair, and optional legacy mode.
- `src/agent` - legacy LLM loop used only by `--legacy-llm-runner`.

All extension, MCP relay, managed API, dashboard, SDK, and marketing/demo files were intentionally removed from this cleanup scope.
