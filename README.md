# Agentic Browser Automation

> Applied to autonomous job applications across ATS platforms (Workday, Greenhouse, Lever).

A single LLM tool-call loop drives a real Chrome session over CDP: snapshot the page, the model picks one action, dispatch, verify, repeat. The model never sees a CSS selector, it addresses elements by the numeric ids the snapshot emits. Hard safety gates wrap sensitive data and final submission.

The project lives in [`server/`](server/README.md).

```bash
cd server
npm install
npm run build
node dist/cli.js --task "Apply to this job using my profile" --url "https://example.com/job"
```

See [server/README.md](server/README.md) for architecture, Chrome remote-debugging setup, profile configuration, and all CLI options.

> **Privacy note:** `profile/profile.json` holds real personal data and is gitignored. Use `profile/profile.example.json` as the template.
