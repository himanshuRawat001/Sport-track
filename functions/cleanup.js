const { FieldValue } = require("firebase-admin/firestore");

// Drain a changing query in bounded pages. Each operation removes its own match.
async function drain(query, processDoc) {
  for (;;) {
    const page = await query.limit(50).get();
    if (page.empty) return;
    for (const snap of page.docs) await processDoc(snap);
  }
}

const minus = (value, delta) => Math.max(0, (value || 0) - delta);

async function removeApplication(db, ref, uid) {
  if (ref.parent.parent?.parent.id !== "posts" || ref.id !== uid)
    throw new Error("Unexpected enrollment path");
  await db.runTransaction(async tx => {
    const app = await tx.get(ref);
    if (!app.exists || app.get("uid") !== uid) return;
    const teamId = app.get("teamId");
    if (teamId) {
      const team = await tx.get(ref.parent.parent.collection("teams").doc(teamId));
      if (team.exists) tx.update(team.ref, {
        enrolledCount: minus(team.get("enrolledCount"), 1), updatedAt: FieldValue.serverTimestamp()
      });
    }
    tx.delete(ref);
  });
}

// Remove the award and its contribution together, including on function retries.
async function removeAward(db, ref, deletedUid) {
  await db.runTransaction(async tx => {
    const award = await tx.get(ref);
    if (!award.exists) return;
    const student = award.get("studentUid");
    if (student !== deletedUid) {
      const rank = await tx.get(db.collection("leaderboard").doc(student));
      const profiles = await tx.get(db.collection("students").where("ownerUid", "==", student));
      const points = award.get("totalPoints") || 0;
      if (rank.exists) {
        if (rank.get("eventsParticipated") <= 1) tx.delete(rank.ref);
        else tx.update(rank.ref, {
          totalPoints: minus(rank.get("totalPoints"), points),
          eventsParticipated: minus(rank.get("eventsParticipated"), 1),
          bonusAwards: minus(rank.get("bonusAwards"), award.get("isBonusPlayer") ? 1 : 0),
          updatedAt: FieldValue.serverTimestamp()
        });
      }
      for (const profile of profiles.docs) tx.update(profile.ref, {
        points: minus(profile.get("points"), points),
        matchesPlayed: minus(profile.get("matchesPlayed"), 1)
      });
    }
    tx.delete(ref);
  });
}

async function removeMatch(db, ref, uid) {
  await db.runTransaction(async tx => {
    const match = await tx.get(ref);
    if (!match.exists || (match.get("authorUid") && match.get("authorUid") !== uid)) return;
    if (match.get("status") === "Completed" && match.get("sportId")) {
      const sport = await tx.get(db.collection("sports").doc(match.get("sportId")));
      const home = match.get("homeScore") || 0;
      const away = match.get("awayScore") || 0;
      if (sport.exists) tx.update(sport.ref, {
        wins: minus(sport.get("wins"), home >= away ? 1 : 0),
        losses: minus(sport.get("losses"), home < away ? 1 : 0),
        pointsFor: minus(sport.get("pointsFor"), home),
        pointsAgainst: minus(sport.get("pointsAgainst"), away)
      });
    }
    tx.delete(ref);
  });
}

async function cleanAccount(db, uid) {
  if (!uid || uid.includes("/")) throw new Error("Invalid account identifier");
  const owned = (name, field = "authorUid") => db.collection(name).where(field, "==", uid);
  const remove = snap => snap.ref.delete();

  await db.collection("admins").doc(uid).delete();
  await drain(db.collectionGroup("enrollments").where("uid", "==", uid),
    snap => removeApplication(db, snap.ref, uid));
  await drain(db.collection("posts").where("bonusPlayerUids", "array-contains", uid),
    snap => snap.ref.update({bonusPlayerUids: FieldValue.arrayRemove(uid)}));
  await drain(owned("performanceHistory", "studentUid"), remove);
  await db.collection("leaderboard").doc(uid).delete();

  await drain(owned("posts"), async post => {
    await drain(db.collection("performanceHistory").where("postId", "==", post.id),
      snap => removeAward(db, snap.ref, uid));
    // Before matches had authorUid the paired application post held ownership.
    if (post.id.startsWith("mat-") && post.get("category") === "Match Alert")
      await removeMatch(db, db.collection("matches").doc(post.id), uid);
    // Keep the parent available for retry until every child has been deleted.
    for (const sub of await post.ref.listCollections())
      await db.recursiveDelete(sub);
    await post.ref.delete();
  });
  await drain(owned("matches"), snap => removeMatch(db, snap.ref, uid));

  for (const field of ["ownerUid", "authorUid"]) {
    await drain(owned("students", field), async student => {
      if (student.get("ownerUid") && student.get("ownerUid") !== uid) {
        await student.ref.update({authorUid: FieldValue.delete()});
        return;
      }
      const contact = await db.collection("studentContacts").doc(student.id).get();
      if (!contact.get("ownerUid") || contact.get("ownerUid") === uid) await contact.ref.delete();
      await student.ref.delete();
    });
  }
  await drain(owned("studentContacts", "ownerUid"), remove);

  await drain(owned("sports"), async sport => {
    const shared = await Promise.all([
      db.collection("matches").where("sportId", "==", sport.id).limit(1).get(),
      db.collection("posts").where("sportId", "==", sport.id).limit(1).get(),
      db.collection("students").where("enrolledSports", "array-contains", sport.id).limit(1).get(),
      db.collection("students").where("primarySportId", "==", sport.id).limit(1).get()
    ]);
    if (shared.some(rows => !rows.empty)) {
      await sport.ref.update({authorUid: FieldValue.delete(), coach: "College sports office"});
    } else await sport.ref.delete();
  });
  await db.recursiveDelete(db.collection("users").doc(uid));
}

module.exports = { cleanAccount };
