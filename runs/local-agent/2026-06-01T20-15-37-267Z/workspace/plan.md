# Discovery Plan — workday / application
- Recipe id: `workday:application:2b621`
- Step fingerprint: `2b621`
- Confidence: 0.95
- Notes: Initial step: use resume autofill to populate profile data per user's profile. Stops before final submit. Manual apply and reuse options are present but not triggered unless explicitly configured. Safety policy enforced — no sensitive fields auto-filled. Verification ensures autofill completed without errors.
## Field intents
- Autofill with Resume → profile:files:resume (button)
- Apply Manually → profile:action:manualApply (button)
- Use My Last Application → profile:action:reuseLastApplication (button)
## Actions
1. ClickPrimaryAction [resume] search="Autofill with Resume"