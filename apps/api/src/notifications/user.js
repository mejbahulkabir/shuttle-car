const admin = require("firebase-admin");
const { Setting } = require("../models");

let initializedApp = null;

const firebaseAdmin = async () => {
  try {
    const getSetting = await Setting.findOne({}, "notifications");

    // Only initialize if settings are available
    if (
      getSetting &&
      getSetting.notifications.firebase_database_url &&
      getSetting.notifications.firebase_credential
    ) {
      const firebase_database_url =
        getSetting.notifications.firebase_database_url;
      const firebase_credential = getSetting.notifications.firebase_credential;

      // Check if Firebase is already initialized
      if (!initializedApp) {
        admin.initializeApp({
          credential: admin.credential.cert(firebase_credential),
          databaseURL: firebase_database_url,
        });
        initializedApp = admin;
      }
    } else {
      console.error("Missing Firebase credentials or database URL");
    }
  } catch (err) {
    console.error("Error initializing Firebase:", err);
  }
};

firebaseAdmin();

const UserNotification = async (title, message, data, token) => {
  try {
    let messagePayload;
    if (typeof data === "object") {
      messagePayload = {
        token: token,
        data: {
          title,
          message,
          data: JSON.stringify(data), // Ensuring data is a string or serialized
        },
      };
    } else {
      messagePayload = {
        token: token,
        data: {
          title,
          message,
        },
      };
    }

    // Make sure Firebase Admin is initialized before sending notifications
    if (initializedApp) {
      console.log("-----------Yes----------");
      const response = await initializedApp.messaging().send(messagePayload);
      return response;
    } else {
      // Push is optional: a missing Firebase setup must not fail the booking,
      // payment or refund that triggered this notification.
      console.warn("Push notification skipped: Firebase Admin is not initialized.");
      return null;
    }
  } catch (err) {
    console.error("Error sending notification:", err.message || err);
    return null;
  }
};

const MulticastNotification = async (title, message, data, tokens) => {
  try {
    if (!tokens || !Array.isArray(tokens) || tokens.length === 0) {
      return;
    }

    let messagePayload = {
      tokens: tokens, // Array of tokens
      data: {
        title: title,
        message: message,
        data:
          typeof data === "object" ? JSON.stringify(data) : String(data || ""),
      },
    };

    if (initializedApp) {
      const response = await initializedApp
        .messaging()
        .sendEachForMulticast(messagePayload);
      console.log(
        `Successfully sent ${response.successCount} multicast messages.`,
      );
      return response;
    } else {
      console.warn("Multicast notification skipped: Firebase Admin is not initialized.");
      return null;
    }
  } catch (err) {
    console.error("Error sending multicast notification:", err.message || err);
    return null;
  }
};

module.exports = {
  UserNotification,
  MulticastNotification,
};
