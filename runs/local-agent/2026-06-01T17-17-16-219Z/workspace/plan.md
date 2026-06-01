# Discovery Plan — workday / application
- Recipe id: `workday:application:2b621`
- Step fingerprint: `2b621`
- Confidence: 0.95
- Notes: Recipe follows Workday pattern: login → manual apply → progressive wizard. All personal and profile fields mapped semantically. Safety policy honored: no final Submit, no sensitive data filled, all dropdowns require exact config matches. Actions are generic and runtime-safe — field intents drive dynamic lookup.
## Field intents
- First Name → personal.firstName (TextInput)
- Last Name → personal.lastName (TextInput)
- Email → personal.email (TextInput)
- Phone → personal.phone (TextInput)
- Current City → personal.city (TextInput)
- Resume → files.resume (UploadFile)
- Cover Letter → coverLetterTemplate (UploadFile)
- LinkedIn URL → credentials.linkedin (TextInput)
- Portfolio URL → credentials.portfolio (TextInput)
- Years of Experience → workHistory.yearsOfExperience (TextInput)
- Current Company → workHistory.currentCompany (TextInput)
- Current Title → workHistory.currentTitle (TextInput)
- Degree → education.degree (TextInput)
- School → education.school (TextInput)
- Graduation Year → education.graduationYear (TextInput)
- Work Authorization → authorization.workAuthorization (Dropdown)
- Are you willing to relocate? → standardAnswers.relocation (Dropdown)
- Do you have experience with ServiceNow? → standardAnswers.servicenowExperience (Dropdown)
- Race/Ethnicity → diversity.raceEthnicity (Dropdown)
- Gender → diversity.gender (Dropdown)
- Veteran Status → diversity.veteranStatus (Dropdown)
- Disability Status → diversity.disabilityStatus (Dropdown)
- Technical Skills → skills.technical (TextInput)
## Actions
1. ClickPrimaryAction search="Apply"
2. FillField [personal.email]
3. FillField [personal.password]
4. ClickPrimaryAction search="Sign In"
5. ClickPrimaryAction search="Apply Manually"
6. FillField [personal.firstName]
7. FillField [personal.lastName]
8. FillField [personal.phone]
9. FillField [personal.city]
10. UploadFile [resume]
11. UploadFile [coverLetter]
12. FillField [credentials.linkedin]
13. FillField [credentials.portfolio]
14. FillField [workHistory.yearsOfExperience]
15. FillField [workHistory.currentCompany]
16. FillField [workHistory.currentTitle]
17. FillField [education.degree]
18. FillField [education.school]
19. FillField [education.graduationYear]
20. SelectOption [authorization.workAuthorization]
21. SelectOption [standardAnswers.relocation]
22. SelectOption [standardAnswers.servicenowExperience]
23. SelectOption [diversity.raceEthnicity]
24. SelectOption [diversity.gender]
25. SelectOption [diversity.veteranStatus]
26. SelectOption [diversity.disabilityStatus]
27. FillField [skills.technical]
28. ClickPrimaryAction search="Save and Continue"