# Agentic Browser Automation — Local Runner

Agentic browser automation for job applications. The runner attaches to a real Chrome session over the Chrome DevTools Protocol (CDP) and runs a single LLM tool-call loop: snapshot the page → the model picks one action → dispatch → verify → repeat. The LLM never sees a CSS selector; it addresses elements by the numeric ids the snapshot emits.

## Architecture

```
src/
  cli.ts          # single entry point + JSONL/tool-trace/screenshot run logging
  agent/          # the ONE agentic loop: prompts, tool schemas, loop-guard,
                  # fill/navigation verification, per-page action cache
  perception/     # CDP snapshot (indexed element list) + set-of-marks screenshots
  action/         # fill / click / select / scroll / press_key / upload via CDP
  browser/        # CDP attach + readiness/settle helpers
  domain/         # deterministic, no-LLM logic: profile value resolver,
                  # safety policy (sensitive fields, final-submit gate),
                  # Gmail IMAP verification (OTP / magic links)
  llm/            # provider clients (Bedrock, Ollama, NVIDIA) behind one callLLM
```

Safety gates run **before** dispatch: sensitive fields (SSN, payment, DOB, CAPTCHA) and final-submit buttons are blocked unless explicitly permitted. A loop-guard stops repeated failing actions; a per-page-fingerprint cache replays known pages without LLM calls.

## Setup

```bash
npm install
npm run build
```

Start Chrome with remote debugging:

```powershell
chrome.exe --remote-debugging-port=9222 --user-data-dir="<some-empty-dir>"
```

Copy `../profile/profile.example.json` to `../profile/profile.json` and fill in real applicant data (it is gitignored — never commit it). Resume / cover-letter paths in the profile should also live under `profile/`.

Configure the LLM provider by copying `../models.properties.example` to `models.properties`.

Optional — email verification (OTP codes / magic links) during sign-up flows:

```
GMAIL_IMAP_USER=you@gmail.com
GMAIL_IMAP_APP_PASSWORD=<gmail app password>
```

## Run

```bash
node dist/cli.js --task "Apply to this job using my profile" --url "https://example.com/job"
```

Options:

| Flag | Default | Meaning |
|---|---|---|
| `--task` | (required) | Natural-language task for the agent |
| `--url` | — | Starting URL |
| `--profile` | `./profile/profile.json` | Applicant profile JSON |
| `--model` | from `models.properties` | Override the model id |
| `--max-steps` | `60` | Step budget |
| `--debug-port` | `9222` | Chrome remote-debugging port |
| `--allow-final-submit` | off | Permit clicking the final Submit button |
| `--no-cache` | off | Disable per-page action cache (read + write) |
| `--log-dir` | `./run-logs` | Where JSONL logs / tool traces / screenshots go |
| `--verbose` | off | Print step events to stdout |

Every run writes three artifacts to the log dir: a JSONL of all LLM requests/responses, a human-readable tool trace (exactly what each tool did and what the model saw next), and per-step set-of-marks screenshots.

## Test

```bash
npm test
```

Browser-gated tests skip automatically when no launchable local browser is available.
