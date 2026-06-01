# Discovery Plan — workday / application
- Recipe id: `workday:application:2b621`
- Step fingerprint: `2b621`
- Confidence: 0.95
- Notes: Recipe assumes Workday UI flow with multi-page wizard. Stops before final Submit per safety policy. Uses profile-bound values for every field. Login and Apply Manually are required steps before wizard navigation. All dropdowns are matched by configured exact values only.
## Field intents
- Email → loginEmail (TextInput)
- Password → loginPassword (TextInput)
- Apply manually → applyManually (Button)
- First Name → firstName (TextInput)
- Last Name → lastName (TextInput)
- Phone → phone (TextInput)
- Resume → resume (UploadFile)
- Cover Letter → coverLetter (Textarea)
- Current Company → currentEmployer (TextInput)
- Job Title → currentTitle (TextInput)
- Education Institution → educationInstitution (TextInput)
- Degree → educationDegree (TextInput)
- Skills → skills (TextInput)
- Work Authorization → workAuthorization (Dropdown)
- Veteran Status → veteranStatus (Dropdown)
- Disability Status → disabilityStatus (Dropdown)
- Gender → gender (Dropdown)
- Ethnicity → ethnicity (Dropdown)
## Actions
1. ClickPrimaryAction [applyManually] search="Apply"
2. FillField [loginEmail]
3. FillField [loginPassword]
4. ClickPrimaryAction [applyManually] search="Sign In"
5. ClickPrimaryAction [applyManually] search="Apply Manually"
6. FillField [firstName]
7. FillField [lastName]
8. FillField [phone]
9. UploadFile [resume]
10. FillField [coverLetter]
11. FillField [currentEmployer]
12. FillField [currentTitle]
13. FillField [educationInstitution]
14. FillField [educationDegree]
15. FillField [skills]
16. SelectOption [workAuthorization]
17. SelectOption [veteranStatus]
18. SelectOption [disabilityStatus]
19. SelectOption [gender]
20. SelectOption [ethnicity]
21. ClickPrimaryAction [applyManually] search="Save and Continue"