# Discovery Plan — workday / application
- Recipe id: `workday:application:2b621`
- Step fingerprint: `2b621`
- Confidence: 0.95
- Notes: Recipe assumes profile data is pre-configured with exact expected values for compliance fields. Workday form fields are dynamically labeled; all matches use semantic intent resolution rather than hardcoded text. No final submission is triggered per safety policy.
## Field intents
- Resume → resumePath (FileUpload)
- Cover Letter → coverLetter (TextArea)
- How did you hear about this position? → howDidYouHear (Dropdown)
- Are you authorized to work in the United States? → workAuthorization (Dropdown)
- Do you require sponsorship now or in the future? → workAuthorization (Dropdown)
- Self-Identify as a Veteran → equalOpportunity (Dropdown)
- Self-Identify as a Person with a Disability → equalOpportunity (Dropdown)
- Gender → equalOpportunity (Dropdown)
- Race/Ethnicity → equalOpportunity (Dropdown)
- Referral (Name) → referral (TextInput)
- Current Employer → workHistory (TextInput)
- Job Title → workHistory (TextInput)
- Employment Dates → workHistory (DateRange)
- Degree → education (TextInput)
- Field of Study → education (TextInput)
- School Name → education (TextInput)
- Graduation Date → education (Date)
- Technical Skills → skills (TextInput)
- Project Description → projects (TextArea)
- Additional Information → additionalInfo (TextArea)
- Summary → summary (TextArea)
## Actions
1. UploadFile [resume]
2. FillField [coverLetter]
3. SearchPromptAndSelect [howDidYouHear] search="profile.howDidYouHear"
4. SearchPromptAndSelect [workAuthorization] search="profile.workAuthorization"
5. SearchPromptAndSelect [workAuthorization] search="profile.workAuthorization"
6. SearchPromptAndSelect [equalOpportunity] search="profile.equalOpportunity"
7. SearchPromptAndSelect [equalOpportunity] search="profile.equalOpportunity"
8. SearchPromptAndSelect [equalOpportunity] search="profile.equalOpportunity"
9. SearchPromptAndSelect [equalOpportunity] search="profile.equalOpportunity"
10. FillField [referral]
11. FillField [workHistory]
12. FillField [workHistory]
13. FillField [workHistory]
14. FillField [education]
15. FillField [education]
16. FillField [education]
17. FillField [education]
18. FillField [skills]
19. FillField [projects]
20. FillField [additionalInfo]
21. FillField [summary]