# Discovery Plan — workday / application
- Recipe id: `workday:application:2b621`
- Step fingerprint: `2b621`
- Confidence: 0.95
- Notes: This recipe automates the initial application step for Guardian Life's Workday portal by uploading the resume and continuing. The platform is confirmed as Workday based on URL structure. No form fields beyond resume upload are visible; subsequent steps (e.g., work history, education) will be handled in downstream recipes after page navigation. Safety policy is respected — no sensitive fields are targeted, and continues are non-final (no submit button clicked).
## Field intents
- Select file → resumePath (UploadFile)
- Continue → continueApplication (ClickPrimaryAction)
## Actions
1. UploadFile [resume] search="Select file"
2. ClickPrimaryAction [continueApplication] search="Continue"