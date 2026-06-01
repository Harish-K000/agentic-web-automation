# Discovery Plan — workday / application
- Recipe id: `workday:application:272f681f`
- Step fingerprint: `272f681f`
- Confidence: 0.95
- Notes: Workday auto-fill was successful; fields are pre-populated from resume. User is on step 3 (My Experience), and the task is to advance through steps 3–7. No manual data entry is required. Recipe performs semantic clicks on all interactive widgets in sequence to trigger Workday’s internal form validation and navigation. Final 'Submit Application' is deliberately not clicked per safety policy — user must manually confirm final submission.
## Field intents
- jobTitle → workHistory.jobTitle (textbox)
- companyName → workHistory.companyName (textbox)
- location → workHistory.location (textbox)
- Month → workHistory.startDate.month (spinbutton)
- Year → workHistory.startDate.year (spinbutton)
- Month → workHistory.endDate.month (spinbutton)
- Year → workHistory.endDate.year (spinbutton)
- currentlyWorkHere → workHistory.isCurrent (checkbox)
- Search → education.institutionSearch (textbox)
- Degree Select One Required → education.degree (dropdown)
- url → projects.projectUrl (textbox)
- Search → skills.skillSearch (textbox)
## Actions
1. ClickPrimaryAction [workHistory.jobTitle]
2. ClickPrimaryAction [workHistory.companyName]
3. ClickPrimaryAction [workHistory.location]
4. ClickPrimaryAction [workHistory.startDate.month]
5. ClickPrimaryAction [workHistory.startDate.year]
6. ClickPrimaryAction [workHistory.endDate.month]
7. ClickPrimaryAction [workHistory.endDate.year]
8. ClickPrimaryAction [workHistory.isCurrent]
9. ClickPrimaryAction [education.institutionSearch]
10. ClickPrimaryAction [education.degree]
11. ClickPrimaryAction [projects.projectUrl]
12. ClickPrimaryAction [skills.skillSearch]