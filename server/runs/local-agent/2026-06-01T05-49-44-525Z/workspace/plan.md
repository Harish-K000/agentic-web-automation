# Discovery Plan — workday / application
- Recipe id: `workday:application:272f681f`
- Step fingerprint: `272f681f`
- Confidence: 0.95
- Notes: This recipe handles Step 3 (My Experience) of the Workday application, including Work History, Education, Projects, and Resume upload. Subsequent steps (4–7) are assumed to be auto-advanceable non-interactive screens per Workday flow, and no final submit is triggered per safety policy. Resume path assumes the filename is pre-validated and available in the runtime context. Dropdowns will resolve via semantic match, not index or label hardcoding.
## Field intents
- jobTitle → workHistory.jobTitle (textbox)
- companyName → workHistory.companyName (textbox)
- location → workHistory.location (textbox)
- currentlyWorkHere → workHistory.isCurrent (checkbox)
- Month → workHistory.startDate.month (spinbutton)
- Year → workHistory.startDate.year (spinbutton)
- Month → workHistory.endDate.month (spinbutton)
- Year → workHistory.endDate.year (spinbutton)
- Search → education.institution (textbox)
- Degree Select One Required → education.degree (dropdown)
- Month → education.graduationDate.month (spinbutton)
- Year → education.graduationDate.year (spinbutton)
- url → projects.projectUrl (textbox)
- Select files → resumePath (upload)
## Actions
1. FillField [workHistory.jobTitle]
2. FillField [workHistory.companyName]
3. FillField [workHistory.location]
4. FillField [workHistory.isCurrent]
5. FillField [workHistory.startDate.year]
6. FillField [workHistory.endDate.year]
7. SearchPromptAndSelect [education.institution] search="University at Buffalo"
8. SelectOption [education.degree]
9. FillField [education.graduationDate.year]
10. FillField [projects.projectUrl]
11. UploadFile [resume]