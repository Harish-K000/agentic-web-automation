# Guardian page-2 HAR regression fixtures

Trimmed response **shapes** derived from the Guardian Workday application HAR,
used to verify that `NetworkCapture` parses each endpoint into normalized
`{ label, value }` candidates.

These are NOT raw HAR captures. They deliberately contain only the
`{ id, descriptor }` option shape with **opaque, synthetic ids**. They do not
contain cookies, auth headers, full URLs, real application/tenant IDs, resume
payloads, or any PII beyond public option labels.

| File | Endpoint shape |
|------|----------------|
| `schools-search-buffalo.json` | `GET …/schools?search=Buffalo` |
| `fields-of-study.json` | `GET …/values/educations/fieldsOfStudy` (subset) |
| `degrees.json` | `GET …/values/educations/degrees?country=…` |
| `phone-country-codes.json` | `GET …/values/phone/countryCodes` (subset, multiple +1) |
| `sources.json` | `GET …/values/sources/sources` (top level) |
| `sources-job-board.json` | `GET …/values/sources/sources/{type}/{parent}` (Job Board children) |
