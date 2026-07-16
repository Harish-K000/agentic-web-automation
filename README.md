# Agentic Browser Automation

A local, AI-powered browser agent for completing online job application forms.

The project connects to a real Chrome window, reads the current page through the Chrome DevTools Protocol (CDP), asks an LLM to choose one action, performs that action, verifies the result, and repeats until the application is complete or human input is required.

It is designed for Applicant Tracking System (ATS) websites such as Workday, Greenhouse, and Lever, while keeping final submission and sensitive data behind explicit safety gates.

> [!WARNING]
> This is an experimental automation project, not a guaranteed application service. Websites change frequently, LLMs can make mistakes, and some forms require human judgment. Watch the browser while it runs and review every application before allowing final submission.

## Table of contents

- [What this project does](#what-this-project-does)
- [How it works](#how-it-works)
- [Main features](#main-features)
- [Requirements](#requirements)
- [Quick start](#quick-start)
- [Choose an LLM provider](#choose-an-llm-provider)
- [Configure your profile](#configure-your-profile)
- [Start Chrome with remote debugging](#start-chrome-with-remote-debugging)
- [Run the agent](#run-the-agent)
- [CLI options](#cli-options)
- [Safety and privacy](#safety-and-privacy)
- [Run output and cache](#run-output-and-cache)
- [Project architecture](#project-architecture)
- [Project structure](#project-structure)
- [Development and testing](#development-and-testing)
- [Known limitations](#known-limitations)
- [Troubleshooting](#troubleshooting)
- [License](#license)

## What this project does

The agent can:

- Open a job posting in a visible Chrome window.
- Read buttons, links, form fields, validation messages, and dropdown options.
- Fill personal details from a local profile file.
- Add multiple work-experience and education entries.
- Upload a resume or cover letter.
- Work with native selects, custom ARIA dropdowns, and many virtualized lists.
- Interact with elements inside open, closed, and nested shadow DOM.
- Use numbered screenshots to understand visually ambiguous controls.
- Retrieve an OTP or magic link from Gmail when optional IMAP access is configured.
- Reuse successful action sequences on familiar page layouts.
- Stop before sensitive fields, CAPTCHA challenges, or final submission.

The agent does **not** use hard-coded CSS selectors for each website. Interactive elements are discovered from Chrome's accessibility tree and addressed by numeric browser node IDs.

## How it works

```text
Your task + profile
        |
        v
Command-line runner
        |
        v
Visible Chrome session over CDP
        |
        v
Accessibility snapshot + numbered screenshot
        |
        v
LLM chooses one tool action
        |
        v
Safety checks -> browser action -> verification
        |
        +---------------- repeat ----------------+
        |
        v
Complete, blocked, cancelled, or step limit reached
```

Each loop follows the same pattern:

1. **Perceive** — collect the page URL, title, validation messages, and interactive elements.
2. **Decide** — send the current state to the configured LLM.
3. **Act** — fill, click, select, upload, scroll, navigate, or press a key.
4. **Verify** — confirm that the field value or navigation changed as expected.
5. **Protect** — stop on sensitive data, final submission, repeated failures, or missing information.

## Main features

### Modern page understanding

- Uses Chrome's accessibility tree instead of website-specific selectors.
- Reads open, closed, and nested shadow roots.
- Reads same-process iframe content.
- Surfaces page-level alerts and validation messages.
- Marks new, changed, invalid, disabled, and occluded controls.
- Compresses very large forms while preserving important controls.

### Vision-assisted actions

Before an LLM decision, the agent can create a viewport screenshot with numbered boxes around interactive elements. Each number is the same node ID used by the action tools.

This is useful for:

- Icon-only buttons.
- Duplicate labels such as several `Add` buttons.
- Controls whose visual location provides important context.
- Confirming which button belongs to which form section.

### Reliable browser actions

The action layer supports:

- Text entry with React-compatible input and change events.
- Blur-triggered validation.
- Pointer-based clicking with a JavaScript fallback.
- Native and ARIA dropdowns.
- Virtualized dropdown lists.
- File uploads through CDP.
- Keyboard actions: `Enter`, `Tab`, `Escape`, `ArrowDown`, and `ArrowUp`.
- Self-healing when a page re-renders and replaces an element ID.

### Safety controls

The runner blocks:

- Social Security or national identification numbers.
- Payment and bank information.
- Passport, driver's license, and other government ID fields.
- Date of birth fields.
- CAPTCHA and human-verification challenges.
- Final application submission unless `--allow-final-submit` is provided.
- Repeated failing actions that could otherwise create an infinite loop.

## Requirements

You need:

- macOS, Linux, or Windows.
- Git.
- Google Chrome or another Chromium-based browser with remote debugging.
- Node.js **20.19+** or **22.12+**. Node.js 22 is a good default.
- npm.
- One supported LLM provider:
  - AWS Bedrock
  - Ollama
  - NVIDIA API

Optional:

- A Gmail account with an App Password for email verification.

Check your installed versions:

```bash
node --version
npm --version
git --version
```

## Quick start

Run these commands from the repository root.

### 1. Install dependencies

```bash
npm install --prefix server
```

### 2. Build the TypeScript project

```bash
npm run build --prefix server
```

### 3. Create your local configuration files

macOS or Linux:

```bash
cp profile/profile.example.json profile/profile.json
cp models.properties.example models.properties
```

Windows PowerShell:

```powershell
Copy-Item profile/profile.example.json profile/profile.json
Copy-Item models.properties.example models.properties
```

Both generated files are ignored by Git.

### 4. Edit your profile and model configuration

Open:

- `profile/profile.json`
- `models.properties`

Replace the example profile values and select one LLM provider. Provider setup is explained in [Choose an LLM provider](#choose-an-llm-provider).

### 5. Start Chrome with remote debugging

Use the command for your operating system from [Start Chrome with remote debugging](#start-chrome-with-remote-debugging).

### 6. Run a safe first attempt

```bash
node server/dist/cli.js \
  --task "Fill this job application using my profile and stop before final submission" \
  --url "https://example.com/job" \
  --verbose
```

Replace the example URL with a real job posting.

The runner stops before the final submit button unless you explicitly add `--allow-final-submit`.

## Choose an LLM provider

The active provider is selected in the root-level `models.properties` file:

```properties
provider=ollama
```

Supported values are `bedrock`, `ollama`, and `nvidia`.

| Provider | Runs where | Required secret | Good for |
|---|---|---|---|
| AWS Bedrock | AWS | Bedrock API key or AWS credentials | Hosted Claude models and native vision |
| Ollama | Your computer or private server | None for a normal local install | Local development and data control |
| NVIDIA | NVIDIA hosted API | `NVIDIA_API_KEY` | Hosted OpenAI-compatible models |

Secrets must be stored in environment variables, not in `models.properties`.

### Option A: Ollama

Set:

```properties
provider=ollama
ollama.baseUrl=http://localhost:11434/v1
ollama.model=qwen3.5:9b
```

Install Ollama separately, then pull and start the model named in your configuration:

```bash
ollama pull qwen3.5:9b
ollama serve
```

A normal local Ollama installation does not require an API key. For a protected remote Ollama server, set `OLLAMA_API_KEY`.

### Option B: AWS Bedrock

Set:

```properties
provider=bedrock
bedrock.model=us.anthropic.claude-sonnet-4-6-v1:0
bedrock.region=us-east-1
```

The model ID must be available in the configured AWS region.

Use either a Bedrock API key:

macOS or Linux:

```bash
export AWS_BEARER_TOKEN_BEDROCK="your-bedrock-api-key"
export AWS_REGION="us-east-1"
```

Windows PowerShell:

```powershell
$env:AWS_BEARER_TOKEN_BEDROCK = "your-bedrock-api-key"
$env:AWS_REGION = "us-east-1"
```

Or use AWS IAM credentials:

```bash
export AWS_ACCESS_KEY_ID="..."
export AWS_SECRET_ACCESS_KEY="..."
export AWS_SESSION_TOKEN="..." # only for temporary credentials
```

### Option C: NVIDIA

Set:

```properties
provider=nvidia
nvidia.baseUrl=https://integrate.api.nvidia.com/v1
nvidia.model=qwen/qwen3.5-122b-a10b
```

Then configure the API key:

macOS or Linux:

```bash
export NVIDIA_API_KEY="nvapi-..."
```

Windows PowerShell:

```powershell
$env:NVIDIA_API_KEY = "nvapi-..."
```

### Environment-variable overrides

Environment variables take priority over `models.properties`.

| Variable | Purpose |
|---|---|
| `MODELS_CONFIG` | Use a different properties file |
| `LLM_PROVIDER` | Override the active provider |
| `BEDROCK_MODEL` | Override the Bedrock model |
| `AWS_REGION` | Override the Bedrock region |
| `OLLAMA_BASE_URL` | Override the Ollama endpoint |
| `OLLAMA_MODEL` | Override the Ollama model |
| `OLLAMA_API_KEY` | Optional token for a protected Ollama server |
| `NVIDIA_BASE_URL` | Override the NVIDIA-compatible endpoint |
| `NVIDIA_MODEL` | Override the NVIDIA model |
| `NVIDIA_API_KEY` | Authenticate with NVIDIA |
| `LLM_MAX_TOKENS` | Override the configured token limit where supported |

## Configure your profile

Copy `profile/profile.example.json` to `profile/profile.json`, then replace every example value.

The profile is grouped into beginner-friendly sections:

| Section | Contains |
|---|---|
| `personal` | Name, email, phone, address, LinkedIn, GitHub, website |
| `credentials` | ATS sign-in or sign-up email and password |
| `files` | Resume and cover-letter file paths |
| `skills` | Languages, frameworks, databases, cloud tools, practices |
| `workHistory` | One or more jobs, dates, locations, stack, and bullet points |
| `education` | One or more schools, degrees, fields, aliases, and dates |
| `projects` | Project names, descriptions, dates, and technology |
| `authorization` | Work authorization, sponsorship, and visa information |
| `standardAnswers` | Relocation, salary, start date, experience, and job source |
| `diversity` | Optional self-identification answers |
| `dropdownKeywords` | Short search terms for difficult dropdowns |
| `coverLetterTemplate` | Reusable cover-letter text |

Example:

```json
{
  "personal": {
    "firstName": "Jane",
    "lastName": "Doe",
    "email": "jane.doe@example.com"
  },
  "files": {
    "resume": "profile/resume.pdf",
    "coverLetter": "profile/cover.pdf"
  }
}
```

Important profile rules:

- Keep `profile/profile.json` private. It can contain personally identifiable information and a plaintext ATS password.
- Store resume and cover-letter files under `profile/` when possible.
- Paths are resolved from the directory where you run the command. The documented commands run from the repository root.
- Put the most recent work and education entries first.
- Add school aliases when websites use different names for the same institution.
- Use honest values. The agent should fill your information, not invent it.

## Start Chrome with remote debugging

The project attaches to a browser that you start. It does not launch or hide Chrome automatically.

Always use a separate user-data directory. This keeps the automation session separate from your normal browser profile and allows Chrome to expose the debugging port.

### macOS

```bash
open -na "Google Chrome" --args \
  --remote-debugging-port=9222 \
  --user-data-dir=/tmp/agentic-browser-profile
```

### Linux

```bash
google-chrome \
  --remote-debugging-port=9222 \
  --user-data-dir=/tmp/agentic-browser-profile
```

If your executable is named differently, try `google-chrome-stable`, `chromium`, or `chromium-browser`.

### Windows PowerShell

```powershell
& "$env:ProgramFiles\Google\Chrome\Application\chrome.exe" `
  --remote-debugging-port=9222 `
  --user-data-dir="$env:TEMP\agentic-browser-profile"
```

If Chrome is installed under `Program Files (x86)`, update the executable path.

### Confirm that Chrome is reachable

Open this URL in another browser tab:

```text
http://127.0.0.1:9222/json/list
```

You should see JSON describing the available browser tabs.

## Run the agent

Run commands from the repository root so the default profile, model configuration, cache, and log paths all point to the expected locations.

### Fill and stop before submission

```bash
node server/dist/cli.js \
  --task "Apply for this role using my profile and stop before final submission" \
  --url "https://example.com/job"
```

### Show each step in the terminal

```bash
node server/dist/cli.js \
  --task "Fill this application and stop before submitting" \
  --url "https://example.com/job" \
  --verbose
```

### Allow final submission

```bash
node server/dist/cli.js \
  --task "Complete and submit this job application using my profile" \
  --url "https://example.com/job" \
  --allow-final-submit \
  --verbose
```

Only use `--allow-final-submit` after checking your profile and watching a safe dry run.

### Attach to an already-open tab

If Chrome already has the correct page open, omit `--url`:

```bash
node server/dist/cli.js \
  --task "Complete the job application in the current tab and stop before submission"
```

The runner attaches to the first debuggable page tab it finds.

## CLI options

| Flag | Default | Description |
|---|---|---|
| `--task` | Required | Natural-language instruction for the agent |
| `--url` | Current Chrome tab | Starting page URL |
| `--profile` | `./profile/profile.json` | Path to the applicant profile |
| `--model` | Provider configuration | Override the selected model ID |
| `--max-steps` | `60` | Maximum agent-loop steps |
| `--debug-port` | `9222` | Chrome remote-debugging port |
| `--allow-final-submit` | Off | Permit clicking a recognized final-submit button |
| `--no-cache` | Off | Disable reading and writing the action cache |
| `--log-dir` | `./run-logs` | Directory for run logs and screenshots |
| `--verbose`, `-v` | Off | Print step-by-step events |

Example with custom paths:

```bash
node server/dist/cli.js \
  --task "Fill the current application and stop before submission" \
  --profile "./profile/profile.json" \
  --max-steps 100 \
  --debug-port 9333 \
  --log-dir "./my-run-logs" \
  --no-cache \
  --verbose
```

## Optional Gmail verification

Some ATS websites send an OTP code or magic link during account creation.

The agent can read recent matching messages through Gmail IMAP when these variables are set:

macOS or Linux:

```bash
export GMAIL_IMAP_USER="you@gmail.com"
export GMAIL_IMAP_APP_PASSWORD="your-16-character-app-password"
```

Windows PowerShell:

```powershell
$env:GMAIL_IMAP_USER = "you@gmail.com"
$env:GMAIL_IMAP_APP_PASSWORD = "your-16-character-app-password"
```

Use a Gmail **App Password**, not your normal Google password.

The verifier:

- Searches only recent messages from the current run.
- Ranks messages using company, sender, subject, job title, and application URL.
- Extracts an OTP or verification link.
- Does not delete or archive messages.
- Does not mark messages as read by default.
- Stops instead of guessing when several messages look equally likely.

If Gmail is not configured, the rest of the agent still works. It stops only when an email-verification step is actually required.

## Safety and privacy

### Final submission

Final submission is disabled by default. The runner classifies explicit labels such as `Submit Application`, `Finish and Submit`, and `Complete Application` as final actions.

Buttons such as `Next`, `Continue`, `Save and Continue`, `Sign In`, and a bare `Apply` are treated as navigation or opening actions.

### Sensitive fields

Sensitive fields are blocked before the browser action is dispatched. The agent returns a structured blocker instead of filling the field.

### Local files that may contain private data

Never commit:

- `profile/profile.json`
- Resume and cover-letter files
- `models.properties`
- `.env` files
- `run-logs/`
- `.cache/act-cache.json`

These paths are already covered by `.gitignore`, but you should still review `git status` before every commit.

### Logs can contain private information

Run logs may contain:

- Profile values returned to the LLM.
- Form field values.
- Page URLs and application details.
- OTP codes or magic links.
- Screenshots of the visible browser.
- Model requests and responses.

Treat `run-logs/` and `.cache/` as sensitive local data. Delete them when they are no longer needed:

macOS or Linux:

```bash
rm -rf run-logs .cache
```

Windows PowerShell:

```powershell
Remove-Item run-logs, .cache -Recurse -Force
```

## Run output and cache

Each run creates:

```text
run-logs/
├── run-YYYY-MM-DDTHH-MM-SS.jsonl
├── tools-YYYY-MM-DDTHH-MM-SS.log
└── screens-YYYY-MM-DDTHH-MM-SS/
    ├── step-001.png
    ├── step-002.png
    └── ...
```

| Output | Purpose |
|---|---|
| `run-*.jsonl` | Full structured record of LLM requests, responses, and step events |
| `tools-*.log` | Human-readable list of tool calls and their exact results |
| `screens-*` | Numbered screenshots sent to a vision-capable model |
| `.cache/act-cache.json` | Successful actions saved by page layout fingerprint |

The cache can reduce LLM calls when a later run encounters a familiar page structure. Use `--no-cache` while debugging or when cached behavior is no longer appropriate.

The CLI exits with code `0` only when the run status is `complete`. Expected safety stops such as final-submit confirmation return a non-zero exit code.

## Project architecture

```text
server/src/
├── cli.ts
│   Command-line parsing, Chrome attachment, logging, and final output
│
├── agent/
│   Main LLM loop, prompts, tool definitions, verification, cache, and loop guard
│
├── perception/
│   Accessibility snapshots, page screenshots, and numbered Set-of-Marks overlays
│
├── action/
│   Fill, click, select, scroll, key press, upload, fuzzy matching, and virtual lists
│
├── browser/
│   Raw CDP WebSocket connection, tab discovery, navigation, and DOM-settle helpers
│
├── domain/
│   Profile value resolution, safety policy, and Gmail verification
│
└── llm/
    Provider-independent message types plus Bedrock, Ollama, and NVIDIA adapters
```

### Agent tools

The LLM can request these tools:

| Tool | Purpose |
|---|---|
| `read_state` | Refresh the current page snapshot |
| `fill` | Enter text in a field |
| `click` | Click a button, link, checkbox, or radio |
| `select_option` | Choose a native or custom dropdown option |
| `navigate` | Open an absolute URL |
| `scroll` | Scroll the page or an element |
| `press_key` | Send a supported keyboard key |
| `upload_file` | Upload the configured resume or cover letter |
| `resolve_profile_value` | Read a value from the local profile without guessing |
| `verify_email` | Read a matching OTP or magic link from Gmail |
| `done` | End a successfully completed run |
| `stop` | End with a structured blocker |

### Why numeric element IDs?

The snapshot assigns each interactive control its Chrome `backendNodeId`. Actions use that number rather than a CSS selector.

This approach:

- Survives many React re-renders.
- Works across shadow DOM boundaries.
- Keeps selector-generation logic out of the LLM.
- Connects the text snapshot and numbered screenshot to the same browser element.

## Project structure

```text
.
├── README.md
├── LICENSE
├── models.properties.example
├── profile/
│   └── profile.example.json
├── docs/
│   └── superpowers/
│       ├── plans/
│       └── specs/
└── server/
    ├── package.json
    ├── package-lock.json
    ├── tsconfig.json
    ├── vitest.config.ts
    └── src/
        ├── action/
        ├── agent/
        ├── browser/
        ├── domain/
        ├── llm/
        └── perception/
```

## Development and testing

### Build once

```bash
npm run build --prefix server
```

### Watch TypeScript files

```bash
npm run dev --prefix server
```

### Run the test suite

```bash
npm test --prefix server
```

The repository contains both unit tests and browser integration tests.

`playwright-core` does not bundle a browser. If browser tests report that no Chromium executable exists, install the test browser:

```bash
cd server
npx playwright-core install chromium
cd ..
```

Then run:

```bash
npm test --prefix server
```

The tests cover:

- Shadow DOM and iframe perception.
- Screenshot and Set-of-Marks generation.
- Occlusion and validation-message handling.
- React-compatible fill behavior.
- Dropdowns and virtualized lists.
- File uploads and keyboard actions.
- Profile value resolution.
- Safety policies and final-submit blocking.
- LLM provider selection and message conversion.
- Agent-loop completion, blocking, verification, and cache replay.

## Known limitations

- Out-of-process iframes are not currently attached through separate CDP sessions.
- The accessibility tree can miss controls with poor or incorrect accessibility metadata.
- CAPTCHA and human-verification challenges require manual completion.
- Some websites detect or restrict remote-debugging automation.
- Custom widgets can change and may require action-layer updates.
- A cached action sequence can become outdated after a website redesign.
- Gmail verification currently supports Gmail IMAP only.
- The agent cannot decide subjective application answers on your behalf safely.
- The quality of decisions depends heavily on the selected model's tool-use and vision capabilities.
- The project is focused on job applications; using it for unrelated high-risk workflows is not recommended.

## Troubleshooting

### `Chrome is not running with --remote-debugging-port=9222`

Make sure:

1. Chrome was started with `--remote-debugging-port=9222`.
2. A separate `--user-data-dir` was supplied.
3. `http://127.0.0.1:9222/json/list` opens successfully.
4. The CLI's `--debug-port` matches Chrome's port.

### `No debuggable Chrome tab found`

Open at least one normal page tab in the remote-debugging Chrome window, then retry.

### `Profile not found`

Run from the repository root and confirm this file exists:

```text
profile/profile.json
```

Or pass an explicit path:

```bash
node server/dist/cli.js \
  --task "Fill the current application" \
  --profile "/absolute/path/to/profile.json"
```

### `Failed to parse profile`

Your JSON contains a syntax error. Common causes are:

- A missing comma.
- An extra trailing comma.
- Unescaped quotation marks.
- Comments inside JSON.

Use a JSON validator or your editor's formatter to locate the error.

### Bedrock authentication fails

Check that:

- `AWS_BEARER_TOKEN_BEDROCK` is still valid, or IAM credentials are present.
- The configured region matches the API key's region.
- The selected model is enabled and available in that region.

### Ollama connection fails

Check:

```bash
ollama list
curl http://localhost:11434/v1/models
```

Make sure the configured model has been pulled and `ollama.baseUrl` matches your server.

### NVIDIA reports `NVIDIA_API_KEY is not set`

Set the environment variable in the same terminal session used to start the CLI.

### The run stops at `FINAL_SUBMIT_CONFIRMATION_REQUIRED`

This is expected safety behavior. Review the application, then rerun with:

```text
--allow-final-submit
```

### The agent keeps using an old action sequence

Disable cache for the next run:

```text
--no-cache
```

Or delete:

```text
.cache/act-cache.json
```

### The run reaches the step limit

Retry with a larger budget:

```text
--max-steps 100
```

Also inspect the tool trace and screenshots to find the repeated or unresolved field.

### Browser tests cannot find Chromium

Install the Playwright test browser:

```bash
cd server
npx playwright-core install chromium
cd ..
```

## License

This project is licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE).

Personal study, research, experimentation, and other noncommercial uses are permitted under the license terms. Review the full license before distributing, modifying, or using the project in an organization or commercial setting.
