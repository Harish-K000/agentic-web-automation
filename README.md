# Job Auto Apply

An agentic job-application runner: a single LLM tool-call loop drives a real Chrome session over CDP to fill out ATS applications (Workday, Greenhouse, Lever, …) from a local profile, with hard safety gates around sensitive data and final submission.

The project lives in [`server/`](server/README.md).

```bash
cd server
npm install
npm run build
node dist/cli.js --task "Apply to this job using my profile" --url "https://example.com/job"
```

See [server/README.md](server/README.md) for architecture, Chrome remote-debugging setup, profile configuration, and all CLI options.

> **Privacy note:** `profile/profile.json` holds real personal data and is gitignored. Use `profile/profile.example.json` as the template.
