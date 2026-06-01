# Discovery Plan — workday / application
- Recipe id: `workday:application:2b621`
- Step fingerprint: `2b621`
- Confidence: 0.95
- Notes: Recipe assumes profile data is pre-configured with exact legal values for EEO and work authorization. All dropdowns use semantic search-and-select to respect policy. Final submit is intentionally excluded per safety rules.
## Field intents
- Resume → resumePath (FileUpload)
- Cover Letter → coverLetter (TextArea)
- How did you hear about this position? → howDidYouHear (Dropdown)
- Referral → referral (TextInput)
- Additional Information → additionalInfo (TextArea)
- Summary → summary (TextArea)
- Work Authorization → workAuthorization (Dropdown)
- Gender → equalOpportunity (Dropdown)
- Ethnicity → equalOpportunity (Dropdown)
- Veteran Status → equalOpportunity (Dropdown)
- Disability Status → equalOpportunity (Dropdown)
## Actions
1. UploadFile [resume]
2. FillField [coverLetter]
3. SearchPromptAndSelect [howDidYouHear] search="profile.howDidYouHear"
4. FillField [referral]
5. FillField [additionalInfo]
6. FillField [summary]
7. SearchPromptAndSelect [workAuthorization] search="profile.workAuthorization"
8. SearchPromptAndSelect [equalOpportunity] search="profile.equalOpportunity.gender"
9. SearchPromptAndSelect [equalOpportunity] search="profile.equalOpportunity.ethnicity"
10. SearchPromptAndSelect [equalOpportunity] search="profile.equalOpportunity.veteran"
11. SearchPromptAndSelect [equalOpportunity] search="profile.equalOpportunity.disability"