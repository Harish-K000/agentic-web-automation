# Discovery Plan — workday / application
- Recipe id: `workday:application:2b621`
- Step fingerprint: `2b621`
- Confidence: 0.95
- Notes: This step assumes a valid resumePath is provided via profile. The 'Continue' button is the next logical action after resume upload. No sensitive fields are visible. No auto-submit performed — stops at Continue to comply with safety policy.
## Field intents
- Select file → resumePath (FileUpload)
## Actions
1. UploadFile [resume]
2. ClickPrimaryAction search="Continue"