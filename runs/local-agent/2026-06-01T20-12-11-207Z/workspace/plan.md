# Discovery Plan — workday / application
- Recipe id: `workday:application:2b621`
- Step fingerprint: `2b621`
- Confidence: 0.95
- Notes: Recipe stops before final submit per safety policy. Uses profile-bound values for fillable fields. All dropdowns use SearchPromptAndSelect to ensure policy-compliant matches. No auto-submit triggered.
## Field intents
- Resume → files.resume (file-upload)
- Cover Letter → coverLetterTemplate (file-upload)
- Work Authorization → authorization (dropdown)
- Are you willing to relocate? → standardAnswers (dropdown)
- Do you have experience with ServiceNow? → standardAnswers (radiobutton)
- How did you hear about this job? → standardAnswers (dropdown)
## Actions
1. UploadFile [resume]
2. UploadFile [coverLetter]
3. SearchPromptAndSelect [authorization] search="I am authorized to work in the United States without sponsorship"
4. SearchPromptAndSelect [standardAnswers] search="Yes"
5. SearchPromptAndSelect [standardAnswers] search="Yes"
6. SearchPromptAndSelect [standardAnswers] search="Company Careers Site"