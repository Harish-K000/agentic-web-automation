# Job Auto Apply

This repository has been cleaned down to the local job-application runner.

The active project is in `server/`.

```bash
cd server
npm install
npm run build
npm run local -- --task "Apply to this job using my profile" --url "https://example.com/job"
```

See `server/README.md` for runner options, Chrome remote-debugging setup, and test commands.
