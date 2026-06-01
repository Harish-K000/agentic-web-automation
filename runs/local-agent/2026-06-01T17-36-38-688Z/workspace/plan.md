# Discovery Plan — workday / application
- Recipe id: `workday:application:2b621`
- Step fingerprint: `2b621`
- Confidence: 0.95
- Notes: Recipe assumes profile data is populated and matches Workday field labels. Actions stop before final Submit per safety policy. Dropdowns for diversity and authorization use exact configured answers — if not found, recipe blocks. Uploads rely on profile files being accessible. All 'Save and Continue' clicks are automated without final submission.
## Field intents
- First Name → personal.firstName (TextField)
- Last Name → personal.lastName (TextField)
- Email Address → personal.email (TextField)
- Phone Number → personal.phone (TextField)
- Resume → files.resume (UploadFile)
- Cover Letter → coverLetterTemplate (UploadFile)
- Current Employer → workHistory.currentEmployer (TextField)
- Job Title → workHistory.currentTitle (TextField)
- Degree → education.degree (TextField)
- School → education.institution (TextField)
- Skills → skills (TextField)
- Are you legally authorized to work in the United States? → authorization.workAuthorization (Dropdown)
- Will you now or in the future require sponsorship for employment visa status? → authorization.sponsorship (Dropdown)
- Gender → diversity.gender (Dropdown)
- Race/Ethnicity → diversity.raceEthnicity (Dropdown)
- Veteran Status → diversity.veteranStatus (Dropdown)
- Disability Status → diversity.disabilityStatus (Dropdown)
## Actions
1. ClickPrimaryAction search="Apply"
2. FillField [personal.email]
3. FillField search="Password"
4. ClickPrimaryAction search="Sign In"
5. ClickPrimaryAction search="Apply Manually"
6. FillField [personal.firstName] search="First Name"
7. FillField [personal.lastName] search="Last Name"
8. FillField [personal.phone] search="Phone Number"
9. UploadFile [resume] search="Resume"
10. UploadFile [coverLetter] search="Cover Letter"
11. FillField [workHistory.currentEmployer] search="Current Employer"
12. FillField [workHistory.currentTitle] search="Job Title"
13. FillField [education.degree] search="Degree"
14. FillField [education.institution] search="School"
15. FillField [skills] search="Skills"
16. SelectOption [authorization.workAuthorization] search="Yes"
17. SelectOption [authorization.sponsorship] search="No"
18. SelectOption [diversity.gender]
19. SelectOption [diversity.raceEthnicity]
20. SelectOption [diversity.veteranStatus]
21. SelectOption [diversity.disabilityStatus]
22. ClickPrimaryAction search="Save and Continue"