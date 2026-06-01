# Discovery Plan — workday / application
- Recipe id: `workday:application:2b621`
- Step fingerprint: `2b621`
- Confidence: 0.95
- Notes: Recipe assumes profile data is available for all intent fields. UploadFile step requires resume file path from profile. 'Save and Continue' is clicked after each wizard page — no final Submit performed per safety policy. Work authorization and standard answers use exact configured values only.
## Field intents
- First Name → personal.firstName (TextField)
- Last Name → personal.lastName (TextField)
- Email → personal.email (TextField)
- Phone Number → personal.phone (TextField)
- Resume → files.resume (UploadFile)
- Cover Letter → coverLetterTemplate (Textarea)
- Current Employer → workHistory.currentEmployer (TextField)
- Job Title → workHistory.currentTitle (TextField)
- Education Degree → education.degree (TextField)
- Education Institution → education.institution (TextField)
- Work Authorization → authorization.workAuthorization (Dropdown)
- Are you willing to relocate? → standardAnswers.willingToRelocate (RadioGroup)
- Do you have experience with ServiceNow? → skills.serviceNow (RadioGroup)
## Actions
1. ClickPrimaryAction search="Apply"
2. FillField [personal.email]
3. FillField search="Password"
4. ClickPrimaryAction search="Sign In"
5. ClickPrimaryAction search="Apply Manually"
6. FillField [personal.firstName] search="First Name"
7. FillField [personal.lastName] search="Last Name"
8. FillField [personal.phone] search="Phone"
9. UploadFile [resume] search="Upload Resume"
10. FillField [coverLetter] search="Cover Letter"
11. FillField [workHistory.currentEmployer] search="Current Employer"
12. FillField [workHistory.currentTitle] search="Job Title"
13. FillField [education.degree] search="Degree"
14. FillField [education.institution] search="School or University"
15. SelectOption [authorization.workAuthorization] search="United States"
16. SelectOption [standardAnswers.willingToRelocate]
17. SelectOption [skills.serviceNow]
18. ClickPrimaryAction search="Save and Continue"