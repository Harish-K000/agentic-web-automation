# Discovery Plan — workday / application
- Recipe id: `workday:application:2b621`
- Step fingerprint: `2b621`
- Confidence: 0.95
- Notes: Recipe navigates through Workday application wizard step-by-step, auto-filling profile-derived data. Stops before final submit. All dropdowns use exact-configured matches only; no fuzzy or index-based selections. Safety policy fully enforced: blocking any sensitive fields or unauthorized auto-fill.
## Field intents
- First Name → personal.firstName (TextField)
- Last Name → personal.lastName (TextField)
- Email → personal.email (TextField)
- Phone Number → personal.phone (TextField)
- Resume → files.resume (FileUpload)
- Cover Letter → coverLetterTemplate (TextArea)
- Current Employer → workHistory.current.employer (TextField)
- Current Job Title → workHistory.current.title (TextField)
- Highest Education Degree → education.highest.degree (Dropdown)
- Education Institution → education.highest.institution (TextField)
- Years of Experience in Software Engineering → skills.softwareEngineering.years (TextField)
- Work Authorization → authorization.status (Dropdown)
- Are you a U.S. Veteran? → diversity.veteranStatus (Dropdown)
- Ethnicity → diversity.ethnicity (Dropdown)
- Gender → diversity.gender (Dropdown)
- Disability Status → diversity.disabilityStatus (Dropdown)
## Actions
1. FillField [personal.firstName]
2. FillField [personal.lastName]
3. FillField [personal.email]
4. FillField [personal.phone]
5. UploadFile [resume]
6. FillField [coverLetter]
7. FillField [workHistory.current.employer]
8. FillField [workHistory.current.title]
9. SelectOption [education.highest.degree]
10. FillField [education.highest.institution]
11. FillField [skills.softwareEngineering.years]
12. SelectOption [authorization.status]
13. SelectOption [diversity.veteranStatus]
14. SelectOption [diversity.ethnicity]
15. SelectOption [diversity.gender]
16. SelectOption [diversity.disabilityStatus]