# Discovery Plan — workday / application
- Recipe id: `workday:application:2b621`
- Step fingerprint: `2b621`
- Confidence: 0.95
- Notes: Recipe assumes Workday authentication flow and wizard navigation. Actions stop at 'Save and Continue' on each page, respecting safety policy. All data is retrieved from profile via intent mappings; no hardcoded values. Final Submit is intentionally omitted per policy.
## Field intents
- First Name → personal.firstName (TextInput)
- Last Name → personal.lastName (TextInput)
- Email Address → personal.email (TextInput)
- Phone Number → personal.phone (TextInput)
- Resume → files.resume (FileUpload)
- Current Employer → workHistory.employment[0].company (TextInput)
- Job Title → workHistory.employment[0].title (TextInput)
- Employment Start Date → workHistory.employment[0].startDate (DateInput)
- Employment End Date → workHistory.employment[0].endDate (DateInput)
- University Name → education.degrees[0].institution (TextInput)
- Degree → education.degrees[0].degree (TextInput)
- Field of Study → education.degrees[0].major (TextInput)
- Graduation Date → education.degrees[0].graduationDate (DateInput)
- Technical Skills → skills.technical (TextInput)
- Work Authorization Status → authorization.status (Dropdown)
- Are you a U.S. Veteran? → diversity.veteranStatus (Dropdown)
- Race/Ethnicity → diversity.raceEthnicity (Dropdown)
- Gender → diversity.gender (Dropdown)
- Disability Status → diversity.disabilityStatus (Dropdown)
## Actions
1. ClickPrimaryAction [applyNowButton] search="Apply|Apply Now"
2. FillField [personal.email]
3. FillField [credentials.password]
4. ClickPrimaryAction [signInButton] search="Sign In|Login"
5. ClickPrimaryAction [applyManuallyOption] search="Apply Manually"
6. FillField [personal.firstName]
7. FillField [personal.lastName]
8. FillField [personal.email]
9. FillField [personal.phone]
10. UploadFile [resume]
11. FillField [workHistory.employment[0].company]
12. FillField [workHistory.employment[0].title]
13. FillField [workHistory.employment[0].startDate]
14. FillField [workHistory.employment[0].endDate]
15. FillField [education.degrees[0].institution]
16. FillField [education.degrees[0].degree]
17. FillField [education.degrees[0].major]
18. FillField [education.degrees[0].graduationDate]
19. FillField [skills.technical]
20. SelectOption [authorization.status]
21. SelectOption [diversity.veteranStatus]
22. SelectOption [diversity.raceEthnicity]
23. SelectOption [diversity.gender]
24. SelectOption [diversity.disabilityStatus]
25. ClickPrimaryAction [saveAndContinue] search="Save and Continue|Next"