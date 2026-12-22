const functions = require("firebase-functions/v1");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { getAuth } = require("firebase-admin/auth");
const { databaseId } = require("./database.json");
const { cleanAccount } = require("./cleanup");

const app = initializeApp();
exports.cleanDeletedAccount = functions.runWith({
  failurePolicy: true, timeoutSeconds: 540, memory: "512MB"
}).auth.user().onDelete(async user => {
  // Never apply a delayed deletion to a newly created account with a reused UID.
  try {
    await getAuth(app).getUser(user.uid);
    return;
  } catch (error) {
    if (error.code !== "auth/user-not-found") throw error;
  }
  await cleanAccount(getFirestore(app, databaseId), user.uid);
});
