# Discovery Plan — workday / application
- Recipe id: `workday:application:18132a3d`
- Step fingerprint: `18132a3d`
- Confidence: 0.95
- Notes: The dropdown is mislabeled 'Select One' in the UI but is semantically linked to 'howDidYouHear' from the profile. LinkedIn is a standard, non-sensitive source option. No final submit button is clicked per safety policy — advancement to next step is achieved via normal UI navigation.
## Field intents
- Select One → howDidYouHear (dropdown)
## Actions
1. SearchPromptAndSelect [howDidYouHear] search="LinkedIn"