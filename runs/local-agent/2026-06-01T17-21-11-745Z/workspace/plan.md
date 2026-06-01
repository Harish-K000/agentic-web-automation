# Discovery Plan — workday / application
- Recipe id: `workday:application:2b621`
- Step fingerprint: `2b621`
- Confidence: 0.95
- Notes: Recipe assumes profile data is pre-loaded for personal, education, work, and files. All dropdowns use exact match policies (e.g., 'Yes', 'No', 'Prefer not to answer'). Final submit is intentionally not triggered per safety policy. Apply Manually step is critical in Workday flows and included.
## Field intents
- First Name → personal.firstName (TextField)
- Last Name → personal.lastName (TextField)
- Email → personal.email (TextField)
- Phone → personal.phone (TextField)
- Resume → files.resume (FileUpload)
- Cover Letter → coverLetterTemplate (FileUpload)
- Current Employer → workHistory.currentEmployer (TextField)
- Job Title → workHistory.currentTitle (TextField)
- Most Recent Degree → education.highestDegree (TextField)
- School → education.school (TextField)
- Skills → skills.list (TagInput)
- Are you authorized to work in the United States? → authorization.workAuthorization (Dropdown)
- Will you now or in the future require sponsorship for employment visa status? → authorization visaSponsorship (Dropdown)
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
6. FillField [personal.firstName]
7. FillField [personal.lastName]
8. FillField [personal.phone]
9. UploadFile [resume]
10. UploadFile [coverLetter]
11. FillField [workHistory.currentEmployer]
12. FillField [workHistory.currentTitle]
13. FillField [education.highestDegree]
14. FillField [education.school]
15. FillField [skills.list]
16. SelectOption [authorization.workAuthorization] search="Yes"
17. SelectOption [authorization visaSponsorship] search="No"
18. SelectOption [diversity.gender] search="Prefer not to answer"
19. SelectOption [diversity.raceEthnicity] search="Prefer not to answer"
20. SelectOption [diversity.veteranStatus] search="Prefer not to answer"
21. SelectOption [diversity.disabilityStatus] search="Prefer not to answer"
22. ClickPrimaryAction search="Save and Continue"