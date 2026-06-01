# Discovery Plan — workday / application
- Recipe id: `workday:application:9ea3345b`
- Step fingerprint: `9ea3345b`
- Confidence: 0.95
- Notes: Recipe assumes configured values for work authorization and how-you-heard fields. Upload resumes via {{resumePath}} placeholder. Workday auto-advances pages after field completion; no manual 'Next' clicks required. Safety policy blocks final submission per policy.
## Field intents
- United States of America (+1), press delete to clear value. → workAuthorization (Dropdown)
- How did you hear about this position? → howDidYouHear (Dropdown)
- Resume → resumePath (FileUpload)
## Actions
1. UploadFile [resume]
2. SearchPromptAndSelect [workAuthorization] search="United States of America"
3. SearchPromptAndSelect [howDidYouHear] search="Job Board"