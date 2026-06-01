# Discovery Plan — workday / application
- Recipe id: `workday:application:2b621`
- Step fingerprint: `2b621`
- Confidence: 0.95
- Notes: Recipe assumes profile data is available and matches standard Workday form structure. Action sequence stops at 'Save and Continue' on the first wizard page — manual review is required before final submit. Uploads require file paths from profile, but runtime handles binding.
## Field intents
- First Name → personal.firstName (TextField)
- Last Name → personal.lastName (TextField)
- Email → personal.email (TextField)
- Phone → personal.phone (TextField)
- Resume → files.resume (UploadFile)
- Cover Letter → coverLetterTemplate (UploadFile)
- Current Employer → workHistory.currentEmployer (TextField)
- Current Job Title → workHistory.currentTitle (TextField)
- Highest Education Level → education.highestLevel (Dropdown)
- University/College → education.institution (TextField)
- Degree → education.degree (TextField)
- Most Recent Job Title → workHistory.mostRecentTitle (TextField)
- Employment Authorization → authorization.status (Dropdown)
- Do you require sponsorship? → authorization.sponsorship (Dropdown)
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
13. SelectOption [education.highestLevel] search="Bachelor's Degree"
14. FillField [education.institution]
15. FillField [education.degree]
16. FillField [workHistory.mostRecentTitle]
17. SelectOption [authorization.status] search="United States Citizen"
18. SelectOption [authorization.sponsorship] search="No"
19. ClickPrimaryAction search="Save and Continue"