# TuTr People

HRMS pilot for TuTr Hyperloop: leave, attendance, employee records, holidays and a people directory, with three kinds of access (team member, team lead, People team).

## Run it

Needs Node 22.13 or newer. There are no packages to install.

```
npm start        # password sign-in only, for the pilot
npm run demo     # adds one-click sample accounts on the sign-in page
npm test         # 112 rule checks against a throwaway database
```

Open http://localhost:8050.

On first start the app creates 13 sample people and writes their shared temporary password to `data/initial-password.txt`. Everyone must set their own password at first sign-in. The `data/` folder holds the database and is not committed.

## What it does

- Home: clock in at the office or from home, leave left, who is away today, next holidays
- Leave: ask, approve, reject and cancel, with balances updated in the same transaction as the approval
- Attendance: monthly calendar per person, today's view for team leads and the People team
- People: searchable directory, no salaries
- Holidays: managed by the People team, not counted as leave days
- Employees: add, edit, deactivate, reactivate, reset passwords
- Audit log: every change with who and when, append-only
- Your details: each person keeps their own phone, date of birth, address, emergency contact and blood group up to date
- Birthdays and work anniversaries on the home page, day and month only, with an opt-out
- Announcements from the People team
- Access: an admin decides who is a team member, team lead or People team, and who else is an admin
- Exports: leave and attendance as CSV for payroll
- Sign in with Google, matched to the work email on the employee record

## Rules the server enforces

- You see only your own leave, attendance and salary. Team leads see leave and attendance for their own team, never salaries.
- Nobody can approve their own leave. A team lead's leave goes to the People team.
- A request is refused if it is more than the balance, ends before it starts, or overlaps another request.
- People are never deleted, only marked inactive.
- The audit log cannot be edited or deleted, even directly in the database.
- Only an admin can change what a person can do. There is always at least one admin.
- Personal details are visible to the person and the People team only.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | 8050 | Port to listen on |
| `HRMS_DB` | `data/tutr.db` | Database file |
| `HRMS_WEEKLY_OFF` | `0,6` | Weekly off days, 0 is Sunday |
| `HRMS_DEMO` | off | Set to `1` for one-click sample sign-in. Never use with real data. |
| `HRMS_GOOGLE_CLIENT_ID` | not set | Google OAuth client ID. Turns on the Sign in with Google button. |
| `HRMS_GOOGLE_DOMAIN` | not set | Optional. Only allow Google Workspace accounts from this domain, for example `tutr.tech`. |

## Sign in with Google

1. In Google Cloud Console, open APIs and Services, then Credentials, and create an OAuth client ID of type Web application.
2. Under Authorized JavaScript origins add the address people will use, for example `http://localhost:8050` or your hosted `https://` address.
3. Start the app with the client ID:

```
HRMS_GOOGLE_CLIENT_ID=your-id.apps.googleusercontent.com HRMS_GOOGLE_DOMAIN=tutr.tech npm start
```

A person can sign in with Google only if their Google email matches the work email on their employee record and they are active. The server checks Google's signature on every sign-in. No client secret is needed.

## Before a real pilot

- Replace the sample people with real staff from the Employees screen.
- Confirm the leave policy. 12 casual, 10 sick and 18 earned days are placeholders in `server.js`.
- Add festival holidays. Only fixed-date national holidays are loaded.
- Host it behind HTTPS. It listens on localhost only.
