# Discovery Plan — workday / application
- Recipe id: `workday:application:9ea3345b`
- Step fingerprint: `9ea3345b`
- Confidence: 0.9
- Notes: Step 2 contains only a country code dropdown; Work Authorization is likely implied by this field in Workday UI. Full personal details (name, address, etc.) are auto-filled from resume or profile per URL parameters. No interaction needed beyond selecting work authorization value. Further steps (experience, education, etc.) are auto-populated by resume upload — recipe does not simulate manual filling of those to avoid overreach.
## Field intents
- United States of America (+1), press delete to clear value. → workAuthorization (Dropdown)
## Actions
1. SearchPromptAndSelect [workAuthorization] search="United States"