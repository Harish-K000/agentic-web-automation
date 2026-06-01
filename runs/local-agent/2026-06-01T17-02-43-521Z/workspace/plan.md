# Discovery Plan — workday / application
- Recipe id: `workday:application:2b621`
- Step fingerprint: `2b621`
- Confidence: 0.95
- Notes: Recipe navigates Workday application flow, assumes login modal appears after 'Apply'. All diversity fields set to 'Prefer not to answer' as per safety policy — no hardcoded EEO answers. Stops before final submit. Resume upload requires user-provided file path at runtime.
## Field intents
- Full Name → personal.name (TextInput)
- Email Address → personal.email (TextInput)
- Phone Number → personal.phone (TextInput)
- Resume → files.resume (FileUpload)
- Employer → workHistory.employer (TextInput)
- Job Title → workHistory.jobTitle (TextInput)
- Start Date → workHistory.startDate (DatePicker)
- End Date → workHistory.endDate (DatePicker)
- School Name → education.institution (TextInput)
- Degree → education.degree (TextInput)
- Field of Study → education.fieldOfStudy (TextInput)
- Graduation Date → education.graduationDate (DatePicker)
- Are you authorized to work in the United States? → authorization.workAuthorization (Dropdown)
- Are you willing to now or in the future require sponsorship for employment visa status? → authorization.sponsorship (Dropdown)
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
6. UploadFile [resume] search="Upload Resume"
7. FillField [personal.name] search="Full Name"
8. FillField [personal.phone] search="Phone Number"
9. FillField [workHistory.employer] search="Employer"
10. FillField [workHistory.jobTitle] search="Job Title"
11. FillField [workHistory.startDate] search="Start Date"
12. FillField [workHistory.endDate] search="End Date"
13. FillField [education.institution] search="School Name"
14. FillField [education.degree] search="Degree"
15. FillField [education.fieldOfStudy] search="Field of Study"
16. FillField [education.graduationDate] search="Graduation Date"
17. SelectOption [authorization.workAuthorization] search="Are you authorized to work in the United States?"
18. SelectOption [authorization.sponsorship] search="Are you willing to now or in the future require sponsorship for employment visa status?"
19. SelectOption [diversity.gender] search="Gender"
20. SelectOption [diversity.raceEthnicity] search="Race/Ethnicity"
21. SelectOption [diversity.veteranStatus] search="Veteran Status"
22. SelectOption [diversity.disabilityStatus] search="Disability Status"
23. ClickPrimaryAction search="Next"