# TRACK

College sports registration, team selection and results. Built with Express, EJS, TypeScript and Tailwind CSS. The optional cloud backend uses Firebase Authentication and Cloud Firestore.

## Run the local demo

Install Node.js 22.14 or newer with npm. Open a terminal in the folder containing package.json and run

~~~sh
npm install
npm start
~~~

Open [TRACK locally](http://127.0.0.1:3000). If port 3000 is busy, copy .env.example to .env and set PORT to another available port. Restart after configuration changes. Stop with Ctrl+C.

1. Choose Login / Sign In, select Admin and click **Try as admin**. Post an event or a match.
2. Open a second tab in the same browser profile at the same address. Choose Student and **Try as student**. Open College Sports Day, apply for Chess and choose a Football team.
3. Return to the organiser tab. Open Applications, select Football and check the student entry. Check My dashboard in the student tab.

The buttons use student@example.test and admin@example.test. No password entry or Firebase setup is needed. Demo accounts are fictional and intentionally open. Use a recent browser with local storage and Web Locks enabled. Data persists only in that browser profile for that address. Clear site data to reset it. Different computers do not share demo records. Never host demo mode publicly or enter real student details.

| Event registration | Filtered applications |
| --- | --- |
| ![Event choices](docs/03-event.png) | ![Sample roster](docs/06-roster.png) |

Screenshots use illustrative records. The default sample event has a different schedule.

## Optional Firebase mode

For shared data across devices, configure a **new Firebase project you control**. The included rules assume a fresh database without old administrator grants.

1. Register a web app. Enable Email/Password and optionally Google in Authentication. Authorise the hostname used for login. Create the default Firestore database.
2. Copy firebase-applet-config.example.json to firebase-applet-config.json. Fill in the four web app fields from Project settings. Keep firestoreDatabaseId set to (default). Never supply service account credentials.
3. Copy .env.example to .env. Set TRACK_MODE=firebase and set SESSION_SECRET to a private random string. Generate one locally with the command below. Keep this file out of Git.

~~~sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
~~~

4. Install the Firebase CLI if needed and sign in. Review firestore.rules and firestore.indexes.json. Deploy only to your own **new** project, replacing YOUR_PROJECT_ID before running the second command.

~~~sh
firebase login
firebase deploy --only firestore:rules,firestore:indexes --project YOUR_PROJECT_ID
~~~

5. Run npm start. Create and verify a normal account. To approve a staff member, confirm their identity in Firebase Authentication and copy their UID. In the Firestore console create a document in the admins collection with that UID as its document ID and a string field uid containing the same UID. Sign out and sign back in through Admin. A grant must be created by a trusted operator. Choosing the Admin tab cannot grant permission.
6. Test with fictional profiles first. Public listings include posts, matches and teams. Enrolments are scoped to the applicant and the posting organiser. Approved admins have broader access to student records and performance totals. Review rules, permissions, retention and usage before collecting personal data. The server listens on loopback for local use.

The functions directory contains optional account cleanup code. It needs a separate installation and deployment in the intended project. Starting the website does not deploy it. Test deletions using disposable accounts before enabling it.

## Development

- npm test checks the demo session permissions.
- npm run build compiles the browser bundle and CSS. npm start runs this automatically.
- src/client contains the interface and database operations. src/demo/local.js supplies the local adapter at build time. The demo uses the same views and registration code.
- Edit views and src instead of the generated bundle. Commit only the example configuration files. A Firebase build includes web project identifiers in its generated JavaScript.
- For sharing, use a clean Git archive. Do not upload a configured working folder, .env, dependencies, service keys or browser data.

## Rights

No open-source licence has been granted for the project code. Contact the authors for redistribution permissions. Bundled fonts retain the licence notices in public/fonts.
