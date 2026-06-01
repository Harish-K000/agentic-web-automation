# Discovery Plan — workday / application
- Recipe id: `workday:application:2b621`
- Step fingerprint: `2b621`
- Confidence: 0.95
- Notes: Workday application detected; only file upload and continue button are visible and actionable. Resume upload is the primary required action. No sensitive fields are presented, so no blocking conditions triggered. Safety policy respected — no auto-filling of EEO, authorization, or personal identification data.
## Field intents
- Select file → resumeUpload (fileUpload)
## Actions
1. UploadFile [resume]
2. ClickPrimaryAction [continue]