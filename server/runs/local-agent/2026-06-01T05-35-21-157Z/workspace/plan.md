# Discovery Plan — workday / application
- Recipe id: `workday:application:2b621`
- Step fingerprint: `2b621`
- Confidence: 0.95
- Notes: This recipe assumes resumePath is provided externally and is a valid file path. The 'Continue' button advances the form without submitting the final application. No EEO, work authorization, or personal identifier fields are visible — safety policy is respected. No auto-fill beyond resume upload is performed.
## Field intents
- Select file → resumePath (fileUpload)
- Continue → proceedToNextStage (button)
## Actions
1. UploadFile [resume]
2. ClickPrimaryAction [proceedToNextStage] search="Continue"