# Discovery Plan — workday / application
- Recipe id: `workday:application:2b621`
- Step fingerprint: `2b621`
- Confidence: 0.85
- Notes: Workday multi-page application flow. Recipe handles typical Workday apply flow: resume upload with autofill parse, basic contact info, work history summary, education, authorization (critical safety field — requires exact config), compensation, source, and EEO/diversity fields. Stops before final submit per safety policy. Profile autofill from resume may populate many fields automatically. Watch for Workday-specific 'parse from resume' functionality that skips manual entry.
## Field intents
- Resume/CV → files.resume (fileUpload)
- Cover Letter → coverLetterTemplate (fileUpload|optionalTextArea)
- LinkedIn Profile → credentials.linkedinUrl (textInput)
- How did you hear about this job? (source) → standardAnswers.source (textInput|dropdown)
- First Name → personal.firstName (textInput)
- Last Name → personal.lastName (textInput)
- Email → personal.email (textInput)
- Phone Number → personal.phone (textInput|tel)
- Address (Street, City, State, ZIP, Country) → personal.address (compositeAddress)
- Are you legally authorized to work in the country? → authorization.workAuthorized (radio|dropdown)
- Will you now or in the future require sponsorship? → authorization.requiresSponsorship (radio|dropdown)
- Current/Most Recent Employer → workHistory.currentEmployerName (textInput)
- Total Years of Professional Experience → workHistory.totalYearsExperience (textInput|number)
- Highest Education Level → education.highestLevel (dropdown)
- What is your desired salary / salary expectations? → standardAnswers.desiredSalary (textInput)
- Gender → diversity.gender (dropdown|radio)
- Race/Ethnicity → diversity.raceEthnicity (dropdown|checkboxGroup)
- Veteran Status → diversity.veteranStatus (dropdown|radio)
- Disability Status → diversity.disabilityStatus (dropdown|radio)
## Actions
1. ClickPrimaryAction [applyButton] search="Apply|Apply Now|Create Account|Sign In"
2. UploadFile [files.resume] search="Resume|CV|Upload Resume"
3. SearchPromptAndSelect [dropdownKeywords.autofillWorkday] search="autofill parse from resume"
4. FillField [personal.firstName] search="First Name|Legal First Name"
5. FillField [personal.lastName] search="Last Name|Legal Last Name"
6. FillField [personal.email] search="Email|Email Address"
7. FillField [personal.phone] search="Phone|Phone Number|Mobile"
8. FillField [credentials.linkedinUrl] search="LinkedIn|LinkedIn Profile|LinkedIn URL"
9. FillField [personal.address] search="Address|Street Address|City|State|Postal Code|ZIP"
10. FillField [workHistory.currentEmployerName] search="Current Employer|Company|Most Recent Employer"
11. FillField [workHistory.totalYearsExperience] search="Years of Experience|Total Experience"
12. SearchPromptAndSelect [education.highestLevel] search="Education Level|Highest Degree"
13. SearchPromptAndSelect [authorization.workAuthorized] search="authorized to work|work authorization|legally authorized"
14. SearchPromptAndSelect [authorization.requiresSponsorship] search="sponsorship|visa sponsorship|require sponsorship"
15. FillField [standardAnswers.desiredSalary] search="Salary|Compensation|Desired Salary|Expected Salary"
16. FillField [standardAnswers.source] search="How did you hear|referral|source"
17. SearchPromptAndSelect [diversity.gender] search="Gender|Sex"
18. SearchPromptAndSelect [diversity.raceEthnicity] search="Race|Ethnicity|Race/Ethnicity"
19. SearchPromptAndSelect [diversity.veteranStatus] search="Veteran|Veteran Status"
20. SearchPromptAndSelect [diversity.disabilityStatus] search="Disability|Voluntary Self-Identification of Disability"
21. UploadFile [coverLetterTemplate] search="Cover Letter|Additional Documents"