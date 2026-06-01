# Discovery Plan — workday / application
- Recipe id: `workday:application:2b621`
- Step fingerprint: `2b621`
- Confidence: 0.95
- Notes: Recipe assumes profile data is preloaded and matches Workday's expected field semantics. All dropdown selections use exact-match labels from standard diversity/work authorization configs. Final submit is explicitly avoided per safety policy. Cover letter uses template; resume upload relies on file path from profile.
## Field intents
- First Name → personal.firstName (TextInput)
- Last Name → personal.lastName (TextInput)
- Email → personal.email (TextInput)
- Phone → personal.phone (TextInput)
- Resume → files.resume (FileUpload)
- Cover Letter → coverLetterTemplate (TextArea)
- Current Employer → workHistory.currentEmployer (TextInput)
- Job Title → workHistory.currentTitle (TextInput)
- Education Institution → education.institution (TextInput)
- Degree → education.degree (TextInput)
- Field of Study → education.major (TextInput)
- Skills → skills (TagInput)
- Are you authorized to work in the United States? → authorization.workAuthorization (Dropdown)
- Will you now or in the future require sponsorship for employment visa status? → authorization.sponsorship (Dropdown)
- Gender → diversity.gender (RadioGroup)
- Race/Ethnicity → diversity.raceEthnicity (Dropdown)
- Veteran Status → diversity.veteran (Dropdown)
- Disability Status → diversity.disability (Dropdown)
## Actions
1. ClickPrimaryAction search="Apply"
2. FillField [personal.email]
3. FillField search="Password"
4. ClickPrimaryAction search="Sign In"
5. ClickPrimaryAction search="Apply Manually"
6. FillField [personal.firstName] search="First Name"
7. FillField [personal.lastName] search="Last Name"
8. FillField [personal.phone] search="Phone"
9. UploadFile [resume] search="Resume"
10. FillField [coverLetter] search="Cover Letter"
11. FillField [workHistory.currentEmployer] search="Current Employer"
12. FillField [workHistory.currentTitle] search="Job Title"
13. FillField [education.institution] search="Education Institution"
14. FillField [education.degree] search="Degree"
15. FillField [education.major] search="Field of Study"
16. FillField [skills] search="Skills"
17. SelectOption [authorization.workAuthorization] search="Yes"
18. SelectOption [authorization.sponsorship] search="No"
19. SelectOption [diversity.gender] search="Male"
20. SelectOption [diversity.raceEthnicity] search="Asian"
21. SelectOption [diversity.veteran] search="I am not a protected veteran"
22. SelectOption [diversity.disability] search="I do not have a disability"
23. ClickPrimaryAction search="Save and Continue"