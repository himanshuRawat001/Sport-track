// Only runs against a loopback Firestore emulator and an isolated demo project.
const test = require("node:test");
const assert = require("node:assert/strict");
const {initializeApp, deleteApp} = require("firebase-admin/app");
const {getFirestore} = require("firebase-admin/firestore");
const {cleanAccount} = require("./cleanup");

test("delete a student, then an organiser, without removing another organiser's records", async () => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || "", /^127\.0\.0\.1:\d+$/);
  const app = initializeApp({projectId:"demo-sport-track"});
  const db = getFirestore(app);
  try {
    const data = {
      "users/player": {displayName:"A"},
      "users/player/practiceLogs/run": {uid:"player"},
      "users/organiser": {role:"admin"},
      "admins/organiser": {uid:"organiser"},
      "admins/coach": {uid:"coach"},
      "users/other": {displayName:"B"},
      "students/s": {ownerUid:"player"},
      "studentContacts/s": {ownerUid:"player"},
      "students/t": {ownerUid:"other",points:4,matchesPlayed:3},
      "posts/other": {authorUid:"coach",bonusPlayerUids:["player","other"]},
      "posts/other/teams/a": {enrolledCount:2},
      "posts/other/enrollments/player": {uid:"player",teamId:"a"},
      "posts/other/enrollments/other": {uid:"other",teamId:"a"},
      "posts/meet": {authorUid:"organiser"},
      "posts/meet/teams/red": {enrolledCount:1},
      "posts/meet/enrollments/other": {uid:"other",teamId:"red"},
      "posts/mat-link": {authorUid:"organiser",category:"Match Alert"},
      "matches/mat-link": {status:"Scheduled"},
      "matches/new": {authorUid:"organiser",sportId:"shared",status:"Completed",homeScore:3,awayScore:1},
      "matches/keep": {authorUid:"coach",sportId:"shared"},
      "sports/shared": {authorUid:"organiser",wins:2,pointsFor:8,pointsAgainst:3},
      "sports/private": {authorUid:"organiser"},
      "performanceHistory/h1": {studentUid:"player",postId:"other",totalPoints:1},
      "performanceHistory/h2": {studentUid:"other",postId:"meet",totalPoints:1.5,isBonusPlayer:true},
      "performanceHistory/h3": {studentUid:"other",postId:"other",totalPoints:1},
      "leaderboard/player": {totalPoints:1},
      "leaderboard/other": {totalPoints:2.5,eventsParticipated:2,bonusAwards:1}
    };
    const batch = db.batch();
    for (const [path, body] of Object.entries(data)) batch.set(db.doc(path),body);
    await batch.commit();
    const read = async path => (await db.doc(path).get()).data();
    for (const uid of ["player","player","organiser","organiser"]) await cleanAccount(db,uid);
    const kept = ["admins/coach","users/other","students/t","posts/other","posts/other/teams/a",
      "posts/other/enrollments/other","matches/keep","sports/shared","performanceHistory/h3","leaderboard/other"];
    for (const path of Object.keys(data)) assert.equal(Boolean(await read(path)),kept.includes(path),path);
    assert.equal((await read("posts/other/teams/a")).enrolledCount,1);
    assert.deepEqual((await read("posts/other")).bonusPlayerUids,["other"]);
    assert.equal((await read("sports/shared")).wins,1);
    assert.equal((await read("sports/shared")).authorUid,undefined);
    assert.equal((await read("students/t")).points,2.5);
    const { totalPoints, eventsParticipated, bonusAwards } = await read("leaderboard/other");
    assert.deepEqual([totalPoints, eventsParticipated, bonusAwards], [1, 1, 0]);
  } finally {
    await db.terminate();
    await deleteApp(app);
  }
});
