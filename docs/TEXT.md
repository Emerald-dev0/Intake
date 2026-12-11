# Landing page words

Every word on the landing page, section by section. Change the words here first, then in the code. Keep each line short: if a line needs a second sentence, the section is saying too much.

## Header

- Links: How it works · Pricing · FAQ
- Log in
- Button: Start free

## Hero

- Badge: 20 free credits a day · no card
- Headline: Describe the form. Intake builds it.
- Line: Check every question, then it lands in Google Forms or Typeform.
- Buttons: Start free · See how it works
- Tiles around the Intake mark: Google Forms, Typeform, Sheets sync, Insights, Your library, Edit in place

## Problem and solution (after the hero)

- Pill: Problem and solution
- Headline: Simple answers for [Intake mark] form busywork
- Problem card, Daniel's own words from his waitlist letter (`src/modules/email/waitlist-welcome.ts`), verbatim:
  "The idea is simple: you should be able to focus on what you need to get done, not spend so much time figuring out the tools you use to do it."
  Daniel, Founder, Intake. No photo yet; an initial stands in until the user sends one.
- Solution 1 (# Speed): Describe it once and Intake writes the questions, answer types and required fields for you.
- Solution 2 (# Control): Every form lands in your own account, and nothing is created until you confirm.

## How it works

- Label: How it works
- Title: Three steps to a real form.

1. Describe it. Write one sentence about what you need.
2. Check every question. Change anything before it's made.
3. It lands in your account. A real Google Form, ready to share.

Screens inside the tiles (example content, not claims):
- Phone: "What do you need?", the request "RSVP for my birthday on 14 March. Name, how many are coming, and any food allergies.", target Google Forms, button "Write the questions".
- Draft window: "Birthday RSVP", 4 questions, button "Create in Google Forms", "2 credits".
- Google Forms window, with the toast "Form created" and "2 credits used".

## Features

- Label: Features
- Title: Everything after the first draft.
- Line: Make it, change it, read the answers.

1. Edit forms in place. Ask for a change. Intake updates the same Google Form.
2. Branching. Send people to the right section based on their answers.
3. Response summaries (Pro). See what people chose and what they keep saying.
4. Answers in Google Sheets (Pro). New responses land in your sheet within a minute or two.
5. One library. Every form you made or imported, Google Forms and Typeform.
6. Intake MCP (Pro, coming soon). Ask your coding agent for a form. It's made in your account.
7. Only the access it needs. One permission per tool, asked for when you connect it.

## Pricing

- Label: Pricing
- Title: Start free. Pay only if you need more.
- Note: Pro and credit packs open after launch. Free stays free.
- Prices and credit amounts come from `src/shared/plans.ts`, never typed here.

Free (pill: Available now), $0 / forever. Line: Everything you need to make forms.
- 20 credits every day
- Google Forms and Typeform
- Edit the Google Forms you own
- No card needed
Button: Start free

Pro (pill: Coming soon), $7.99 / month. Line: For busy months. Or $69 a year.
- Everything in Free
- 1,000 extra credits a month
- Response summaries and CSV export
- Responses copied into a Google Sheet
- Access to Intake MCP
Button: See full pricing

Credit packs (pill: Coming soon), from $1.99. Line: Top up once, no plan.
- 100, 500 or 1,500 credits
- Never expire
- Used after your daily credits
Button: See full pricing

## FAQ

- Label: FAQ
- Title: Questions, answered.
- Line: Something else? Write to us (links to support@intake.calder.click)

1. What is Intake?
   You describe the form you need. Intake writes the questions, you check them, and it creates the form in your Google Forms or Typeform account.
2. Which tools does it work with?
   Google Forms and Typeform. You can create forms in both and edit the Google Forms you already own. SurveyMonkey, Google Sheets, Jira and n8n are planned, not live yet.
3. Can I change the questions first?
   Yes. Nothing is created until you confirm, so rewrite, add, drop or reorder questions as often as you like.
4. Can I edit a form I already have?
   Yes, for Google Forms. Intake reads the form, suggests your change and updates that same form when you confirm. Editing a Typeform isn't ready yet.
5. What can Intake see in my accounts?
   Signing in only uses your name and email. Creating forms needs one permission per tool, asked for when you connect it, and Intake never asks for Gmail, Calendar or Contacts.
6. Where do the responses go?
   Into your own form, the same as always. Intake only reads them when you ask, and keeps no copy of the answers.
7. What does it cost?
   It's free while we launch: 20 credits a day, no card. A standard form costs 2 credits and a simple edit costs 1.

## Call to action (top flap of the footer)

- Small label: Free while we launch
- Headline: Your next form is one sentence away.
- Line: 20 credits a day. No card.
- Buttons: Start free · See pricing

## Footer (body)

- Line under the logo: Describe it. Check it. It lands in your account.
- Product: How it works · Pricing · Changelog · Developers
- Help: Trust and permissions · Contact · GitHub
- Legal: Privacy · Terms
- Bottom: © 2026 Intake · Back to top

## Auth pages (Lumo layout)

- Log in: "Log in to Intake", "Pick up right where you left off." Forgot password? Log in. "or" Continue with Google. New to Intake? Create an account
- Sign up: "Create your account", "20 free credits a day. No card needed." Password hint: At least 8 characters. Button: Create account. By continuing you agree to our Terms and Privacy Policy. Already have an account? Log in
- Reset: "Reset your password", "Enter your account email and we will send you a link." Send reset link. Remembered it? Back to log in. Then "Check your email", "Choose a new password", "Password updated"
- Verify: "Check your inbox", "We sent a six-digit code to [email]. It expires in 10 minutes." Hint: Five tries, then ask for a new code. Confirm email. Didn't get it? Send a new code. Wrong address? Use a different email

## Still to write

- How it works, Features, Pricing, FAQ: next round.
