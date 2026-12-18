import "dotenv/config";
import express from "express";
import Stripe from "stripe";
import pg from "pg";
import { findDavaBridgeAccount, registerDavaBridgeAccount, authenticateDavaBridgeAccount } from "./account-store.js";
import { hashAccountPassword, verifyAccountPassword } from "./account-password.js";

const databasePool = process.env.DATABASE_URL
  ? new pg.Pool({
      connectionString: process.env.DATABASE_URL,
      max: 5,
      connectionTimeoutMillis: 5000
    })
  : null;

if (databasePool) {
  databasePool.on("error", (error) => {
    console.error("PostgreSQL idle connection error:", error.message);
  });
}
import { createServer } from "node:http";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, WebSocket } from "ws";
import { TikTokLiveConnection, WebcastEvent, SignConfig } from "tiktok-live-connector";

if (databasePool) {
  databasePool.query("SELECT 1")
    .then(() => console.log("PASSED - PostgreSQL connected"))
    .catch((error) =>
      console.error("FAILED - PostgreSQL connection:", error.message)
    );
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const app = express();

const DAVABRIDGE_SESSION_SECRET = String(
  process.env.DAVABRIDGE_SESSION_SECRET || ""
).trim();

if (
  process.env.NODE_ENV === "production" &&
  DAVABRIDGE_SESSION_SECRET.length < 32
) {
  throw new Error(
    "DAVABRIDGE_SESSION_SECRET must be at least 32 characters in production."
  );
}

const DAVABRIDGE_PASSWORD_HASH = String(
  process.env.DAVABRIDGE_PASSWORD_HASH || ""
).trim();

const DAVABRIDGE_PASSWORD_SALT = String(
  process.env.DAVABRIDGE_PASSWORD_SALT || ""
).trim();

function hashDavaBridgePassword(password, salt) {
  return crypto.scryptSync(
    String(password || ""),
    String(salt || ""),
    64
  ).toString("hex");
}

function verifyDavaBridgePassword(password) {
  if (!DAVABRIDGE_PASSWORD_HASH || !DAVABRIDGE_PASSWORD_SALT) {
    return false;
  }

  const candidateHash = hashDavaBridgePassword(
    password,
    DAVABRIDGE_PASSWORD_SALT
  );

  return safeEqualText(candidateHash, DAVABRIDGE_PASSWORD_HASH);
}

const activeUserSessions = new Map();
const DAVABRIDGE_SESSION_COOKIE = "davabridge_session";
const DAVABRIDGE_SESSION_MAX_AGE_MS =
  30 * 24 * 60 * 60 * 1000;

function parseCookies(request) {
  const result = {};
  const header = String(request.headers.cookie || "");

  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 1) continue;

    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();

    if (!name) continue;

    try {
      result[name] = decodeURIComponent(value);
    } catch {
      result[name] = value;
    }
  }

  return result;
}

function signSessionId(sessionId) {
  if (!DAVABRIDGE_SESSION_SECRET) return "";

  return crypto
    .createHmac("sha256", DAVABRIDGE_SESSION_SECRET)
    .update(sessionId)
    .digest("base64url");
}

function safeEqualText(left, right) {
  const leftBuffer = Buffer.from(String(left || ""));
  const rightBuffer = Buffer.from(String(right || ""));

  if (leftBuffer.length !== rightBuffer.length) {
    return false;
  }

  return crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function readSignedSessionId(request) {
  if (!DAVABRIDGE_SESSION_SECRET) return "";

  const cookieValue =
    parseCookies(request)[DAVABRIDGE_SESSION_COOKIE] || "";

  const separator = cookieValue.lastIndexOf(".");
  if (separator < 1) return "";

  const sessionId = cookieValue.slice(0, separator);
  const suppliedSignature = cookieValue.slice(separator + 1);
  const expectedSignature = signSessionId(sessionId);

  if (
    !sessionId ||
    !suppliedSignature ||
    !safeEqualText(suppliedSignature, expectedSignature)
  ) {
    return "";
  }

  return sessionId;
}

function createUserSession() {
  const sessionId = crypto.randomBytes(32).toString("base64url");
  const now = Date.now();

  const session = {
    id: sessionId,
    userId: crypto.randomUUID(),
    accountId: null,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: now + DAVABRIDGE_SESSION_MAX_AGE_MS,
    authenticated: false,
    platformConnections: {
      twitch: null,
      youtube: null,
      tiktok: null,
      facebook: null,
      kick: null,
      mixcloud: null
    }
  };

  activeUserSessions.set(sessionId, session);
  return session;
}

function setSessionCookie(response, sessionId) {
  const signedValue =
    `${sessionId}.${signSessionId(sessionId)}`;

  const secure =
    process.env.NODE_ENV === "production"
      ? "; Secure"
      : "";

  response.setHeader(
    "Set-Cookie",
    `${DAVABRIDGE_SESSION_COOKIE}=${encodeURIComponent(
      signedValue
    )}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${
      Math.floor(DAVABRIDGE_SESSION_MAX_AGE_MS / 1000)
    }${secure}`
  );
}

function removeExpiredUserSessions() {
  const now = Date.now();

  for (const [sessionId, session] of activeUserSessions) {
    if (!session || session.expiresAt <= now) {
      activeUserSessions.delete(sessionId);
    }
  }
}

function createEmptyTikTokAccount() {
  return {
    authorised: false,
    username: "",
    displayName: "",
    accessToken: "",
    refreshToken: "",
    accessTokenExpiresAt: 0,
    refreshTokenExpiresAt: 0,
    openId: "",
    scopes: [],
    error: ""
  };
}

function createEmptyKickConnection() {
  return {
    connected: false,
    accessToken: "",
    refreshToken: "",
    expiresAt: 0,
    userId: "",
    userName: "",
    connectedAt: "",
    scopes: [],
    subscriptionId: "",
    error: ""
  };
}

function createEmptyMixcloudConnection() {
  return {
    connected: false,
    accessToken: "",
    userKey: "",
    userName: "",
    displayName: "",
    connectedAt: "",
    error: ""
  };
}

function createEmptyFacebookConnection() {
  return {
    connected: false,
    userAccessToken: "",
    userId: "",
    userName: "",
    pages: [],
    connectedAt: "",
    error: ""
  };
}

function ensurePlatformConnections(session) {
  if (
    !session.platformConnections ||
    typeof session.platformConnections !== "object"
  ) {
    session.platformConnections = {};
  }

  if (!session.platformConnections.tiktok) {
    session.platformConnections.tiktok =
      createEmptyTikTokAccount();
  }

  if (!session.platformConnections.facebook) {
    session.platformConnections.facebook =
      createEmptyFacebookConnection();
  }

  if (!session.platformConnections.kick) {
    session.platformConnections.kick =
      createEmptyKickConnection();
  }

  if (!session.platformConnections.mixcloud) {
    session.platformConnections.mixcloud =
      createEmptyMixcloudConnection();
  }

  if (
    !Object.prototype.hasOwnProperty.call(
      session.platformConnections,
      "twitch"
    )
  ) {
    session.platformConnections.twitch = null;
  }

  if (
    !Object.prototype.hasOwnProperty.call(
      session.platformConnections,
      "youtube"
    )
  ) {
    session.platformConnections.youtube = null;
  }

  return session.platformConnections;
}

function tiktokRuntimeForSession(session) {
  if (!session.tiktokRuntime) {
    session.tiktokRuntime = {
      connection: null,
      username: "",
      connected: false,
      roomId: "",
      connectPromise: null
    };
  }

  return session.tiktokRuntime;
}

function tiktokRuntimeFor(request) {
  if (!request.davabridgeSession) {
    throw new Error(
      "A valid DavaBridge session is required."
    );
  }

  return tiktokRuntimeForSession(
    request.davabridgeSession
  );
}
function facebookRuntimeForSession(session) {
  if (!session.facebookRuntime) {
    session.facebookRuntime = {
      seenCommentIds: new Set(),
      pollTimer: null,
      pollBusy: false,
      currentLiveId: "",
      initialCommentsLoaded: false,
      rateLimitedUntil: 0,
      lastRateLimitNoticeAt: 0
    };
  }

  return session.facebookRuntime;
}

function facebookRuntimeFor(request) {
  if (!request.davabridgeSession) {
    throw new Error(
      "A valid DavaBridge session is required."
    );
  }

  return facebookRuntimeForSession(
    request.davabridgeSession
  );
}
function platformConnectionFor(request, platform) {
  const session = request.davabridgeSession;

  if (!session) {
    throw new Error(
      "A valid DavaBridge session is required."
    );
  }

  const connections = ensurePlatformConnections(session);
  const connection = connections[platform];

  if (!connection) {
    throw new Error(
      `Unknown or unavailable platform connection: ${platform}`
    );
  }

  return connection;
}
function requireDavaBridgeSession(request, response, next) {
  removeExpiredUserSessions();

  let sessionId = readSignedSessionId(request);
  let session = sessionId
    ? activeUserSessions.get(sessionId)
    : null;

  if (!session || session.expiresAt <= Date.now()) {
    session = createUserSession();
    sessionId = session.id;
    setSessionCookie(response, sessionId);
  } else {
    session.lastSeenAt = Date.now();
    session.expiresAt =
      Date.now() + DAVABRIDGE_SESSION_MAX_AGE_MS;
  }

  ensurePlatformConnections(session);
  facebookRuntimeForSession(session);
  tiktokRuntimeForSession(session);

  request.davabridgeSession = session;
  request.davabridgeUserId = session.userId;
  next();
}
const server = createServer(app);
const PORT = Number(process.env.PORT || 3000);
const STRIPE_SECRET_KEY = String(process.env.STRIPE_SECRET_KEY || "").trim();

const stripe = STRIPE_SECRET_KEY
  ? new Stripe(STRIPE_SECRET_KEY)
  : null;
const DIST_FOLDER = path.join(__dirname, "dist");
const WEBSITE_FILE = path.join(__dirname, "public", "website.html");

const EULER_API_KEY = process.env.EULER_API_KEY || process.env.TIKTOK_SIGN_API_KEY || "";

const TIKTOK_CLIENT_KEY = String(process.env.TIKTOK_CLIENT_KEY || "").trim();
const TIKTOK_CLIENT_SECRET = String(process.env.TIKTOK_CLIENT_SECRET || "").trim();
console.log("[TikTok startup diagnostic]", { keyLoaded: Boolean(TIKTOK_CLIENT_KEY), secretLoaded: Boolean(TIKTOK_CLIENT_SECRET) });

const TIKTOK_REDIRECT_URI =
  process.env.TIKTOK_REDIRECT_URI ||
  "https://streaming-chat-app-production-dc88.up.railway.app/auth/tiktok/callback";

const tiktokLoginStates = new Map();

function removeExpiredTikTokStates() {
  const now = Date.now();

  for (const [state, login] of tiktokLoginStates.entries()) {
    if (now - login.createdAt > 10 * 60 * 1000) {
      tiktokLoginStates.delete(state);
    }
  }
}

// TikTok account state is stored per DavaBridge session.
const MIXCLOUD_CLIENT_ID = String(process.env.MIXCLOUD_CLIENT_ID || "").trim();
const MIXCLOUD_CLIENT_SECRET = String(process.env.MIXCLOUD_CLIENT_SECRET || "").trim();
const MIXCLOUD_REDIRECT_URI = process.env.MIXCLOUD_REDIRECT_URI ||
  "https://streaming-chat-app-production-dc88.up.railway.app/auth/mixcloud/callback";
const KICK_CLIENT_ID = String(process.env.KICK_CLIENT_ID || "").trim();
const KICK_CLIENT_SECRET = String(process.env.KICK_CLIENT_SECRET || "").trim();
const KICK_REDIRECT_URI = process.env.KICK_REDIRECT_URI ||
  "https://streaming-chat-app-production-dc88.up.railway.app/auth/kick/callback";
const KICK_SCOPES = ["user:read", "chat:write", "events:subscribe"];
const FACEBOOK_APP_ID = String(process.env.FACEBOOK_APP_ID || "").trim();
const FACEBOOK_APP_SECRET = String(process.env.FACEBOOK_APP_SECRET || "").trim();
const FACEBOOK_REDIRECT_URI = process.env.FACEBOOK_REDIRECT_URI ||
  "https://streaming-chat-app-production-dc88.up.railway.app/auth/facebook/callback";
const FACEBOOK_GRAPH_VERSION = process.env.FACEBOOK_GRAPH_VERSION || "v25.0";
const FACEBOOK_POLL_INTERVAL_MS = Math.max(15000, Number(process.env.FACEBOOK_POLL_INTERVAL_MS || 15000));
const FACEBOOK_RATE_LIMIT_COOLDOWN_MS = Math.max(15 * 60 * 1000, Number(process.env.FACEBOOK_RATE_LIMIT_COOLDOWN_MS || 60 * 60 * 1000));


const kickLoginStates = new Map();
// Kick state is stored per DavaBridge session.

const mixcloudLoginStates = new Map();
// Mixcloud state is stored per DavaBridge session.

const facebookLoginStates = new Map();
// Facebook connection and polling state are stored per DavaBridge session.

if (EULER_API_KEY) {
  SignConfig.apiKey = EULER_API_KEY;
  console.log("Euler Stream API key loaded.");
} else {
  console.warn("Euler Stream API key was not found. Add EULER_API_KEY to .env or Railway Variables.");
}


if (MIXCLOUD_CLIENT_ID && MIXCLOUD_CLIENT_SECRET) {
  console.log("Mixcloud Client ID and Client Secret loaded.");
} else {
  console.warn("Mixcloud credentials were not found. Add MIXCLOUD_CLIENT_ID and MIXCLOUD_CLIENT_SECRET.");
}

if (KICK_CLIENT_ID && KICK_CLIENT_SECRET) {
  console.log("Kick Client ID and Client Secret loaded.");
} else {
  console.warn("Kick credentials were not found. Add KICK_CLIENT_ID and KICK_CLIENT_SECRET.");
}

if (FACEBOOK_APP_ID && FACEBOOK_APP_SECRET) {
  console.log("Facebook App ID and App Secret loaded.");
} else {
  console.warn("Facebook credentials were not found. Add FACEBOOK_APP_ID and FACEBOOK_APP_SECRET.");
}

app.disable("x-powered-by");

// Kick requires the untouched request body for webhook signature verification.
const processedKickWebhookIds = new Map();
let cachedKickPublicKey = "";
let cachedKickPublicKeyAt = 0;

function removeExpiredKickWebhookIds() {
  const expiryTime = Date.now() - 24 * 60 * 60 * 1000;

  for (const [messageId, receivedAt] of processedKickWebhookIds.entries()) {
    if (receivedAt < expiryTime) {
      processedKickWebhookIds.delete(messageId);
    }
  }
}

async function getKickWebhookPublicKey() {
  const cacheLifetime = 60 * 60 * 1000;

  if (
    cachedKickPublicKey &&
    Date.now() - cachedKickPublicKeyAt < cacheLifetime
  ) {
    return cachedKickPublicKey;
  }

  const publicKeyResponse = await fetch(
    "https://api.kick.com/public/v1/public-key",
    {
      headers: {
        Accept: "text/plain",
      },
    }
  );

  if (!publicKeyResponse.ok) {
    throw new Error(
      `Kick public key returned HTTP ${publicKeyResponse.status}.`
    );
  }

  const publicKey = (await publicKeyResponse.text()).trim();

  if (!publicKey.includes("BEGIN PUBLIC KEY")) {
    throw new Error("Kick returned an invalid public key.");
  }

  cachedKickPublicKey = publicKey;
  cachedKickPublicKeyAt = Date.now();

  return cachedKickPublicKey;
}

app.post(
  "/api/kick/webhook",
  express.raw({ type: "application/json", limit: "100kb" }),
  async (request, response) => {
    try {
      const messageId = String(
        request.get("Kick-Event-Message-Id") || ""
      ).trim();

      const timestamp = String(
        request.get("Kick-Event-Message-Timestamp") || ""
      ).trim();

      const signature = String(
        request.get("Kick-Event-Signature") || ""
      ).trim();

      const eventType = String(
        request.get("Kick-Event-Type") || ""
      ).trim();

      const eventVersion = String(
        request.get("Kick-Event-Version") || ""
      ).trim();

      if (!messageId || !timestamp || !signature || !eventType) {
        return response.status(400).json({
          ok: false,
          error: "Required Kick webhook headers are missing.",
        });
      }

      if (!Buffer.isBuffer(request.body)) {
        return response.status(400).json({
          ok: false,
          error: "Kick webhook raw body is unavailable.",
        });
      }

      const timestampMilliseconds = Date.parse(timestamp);

      if (!Number.isFinite(timestampMilliseconds)) {
        return response.status(400).json({
          ok: false,
          error: "Kick webhook timestamp is invalid.",
        });
      }

      const maximumClockDifference = 10 * 60 * 1000;

      if (
        Math.abs(Date.now() - timestampMilliseconds) >
        maximumClockDifference
      ) {
        return response.status(401).json({
          ok: false,
          error: "Kick webhook timestamp is outside the allowed window.",
        });
      }

      removeExpiredKickWebhookIds();

      if (processedKickWebhookIds.has(messageId)) {
        return response.status(204).end();
      }

      const rawBody = request.body;
      const signedPayload = Buffer.concat([
        Buffer.from(`${messageId}.${timestamp}.`, "utf8"),
        rawBody,
      ]);

      const publicKey = await getKickWebhookPublicKey();

      let signatureBuffer;

      try {
        signatureBuffer = Buffer.from(signature, "base64");
      } catch {
        return response.status(401).json({
          ok: false,
          error: "Kick webhook signature is invalid.",
        });
      }

      const signatureIsValid = crypto.verify(
        "RSA-SHA256",
        signedPayload,
        publicKey,
        signatureBuffer
      );

      if (!signatureIsValid) {
        cachedKickPublicKey = "";
        cachedKickPublicKeyAt = 0;

        return response.status(401).json({
          ok: false,
          error: "Kick webhook signature verification failed.",
        });
      }

      let eventData;

      try {
        eventData = JSON.parse(rawBody.toString("utf8"));
      } catch {
        return response.status(400).json({
          ok: false,
          error: "Kick webhook body is not valid JSON.",
        });
      }

      processedKickWebhookIds.set(messageId, Date.now());

      console.log("Verified Kick webhook received:", {
        messageId,
        eventType,
        eventVersion,
      });

      if (eventType === "chat.message.sent") {
        const session = findSessionByKickUserId(
          eventData?.broadcaster?.user_id
        );

        if (session) {
          const text = repairMojibake(eventData?.content || "").slice(0, 500);
          const username = safeUsername(
            eventData?.sender?.username,
            "Kick viewer"
          );

          if (text) {
            sendJsonToSession(session.id, {
              type: "chat_message",
              message: {
                id: `kick-${eventData?.message_id || messageId}`,
                platform: "Kick",
                username,
                text,
              },
            });
          }
        }
      }

      return response.status(204).end();
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Kick webhook processing failed.";

      console.error("Kick webhook error:", message);

      return response.status(500).json({
        ok: false,
        error: "Kick webhook processing failed.",
      });
    }
  }
);

app.use(express.json({ limit: "100kb" }));
app.use(requireDavaBridgeSession);

app.get("/api/auth/status", (request, response) => {
  response.json({
    ok: true,
    configured: Boolean(
      DAVABRIDGE_PASSWORD_HASH &&
      DAVABRIDGE_PASSWORD_SALT
    ),
    authenticated: Boolean(
      request.davabridgeSession.authenticated
    )
  });
});

app.post("/api/auth/register", async (request, response) => {
  if (
    process.env.DAVABRIDGE_REGISTRATION_ENABLED !== "true" ||
    !databasePool
  ) {
    return response.status(503).json({
      ok: false,
      error: "Account registration is not available yet."
    });
  }

  if (!request.davabridgeSession?.authenticated) {
    return response.status(401).json({
      ok: false,
      error: "Sign in before registering an account."
    });
  }

  const session = request.davabridgeSession;
  const now = Date.now();

  if (Number(session.registrationLockedUntil || 0) > now) {
    return response.status(429).json({
      ok: false,
      error: "Please wait before trying again."
    });
  }

  session.registrationLockedUntil = now + 60000;

  const email = String(request.body?.email || "").trim().toLowerCase();
  const password = request.body?.password;

  if (
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    email.length > 254 ||
    typeof password !== "string" ||
    password.length < 12 ||
    password.length > 200
  ) {
    return response.status(400).json({
      ok: false,
      error: "Enter a valid email and password of 12 to 200 characters."
    });
  }

  try {
    const existing = await findDavaBridgeAccount(databasePool, email);

    if (existing) {
      return response.status(409).json({
        ok: false,
        error: "Account already exists."
      });
    }

    const passwordHash = await hashAccountPassword(password);
    const account = await registerDavaBridgeAccount(
      databasePool,
      email,
      passwordHash
    );

    return response.status(201).json({
      ok: true,
      userId: account.id,
      email: account.email
    });
  } catch (error) {
    if (error?.code === "23505") {
      return response.status(409).json({
        ok: false,
        error: "Account already exists."
      });
    }

    console.error("Account registration failed:", error.message);

    return response.status(500).json({
      ok: false,
      error: "Registration failed."
    });
  }
});

app.post("/api/auth/account-login", async (request, response) => {
  if (!databasePool) {
    return response.status(503).json({
      ok: false,
      error: "Account login is unavailable."
    });
  }

  const session = request.davabridgeSession;
  const now = Date.now();

  if (Number(session.loginLockedUntil || 0) > now) {
    return response.status(429).json({
      ok: false,
      error: "Too many attempts. Please wait five minutes."
    });
  }

  const email = String(request.body?.email || "").trim().toLowerCase();
  const password = request.body?.password;

  if (
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    email.length > 254 ||
    typeof password !== "string" ||
    password.length > 200
  ) {
    return response.status(400).json({
      ok: false,
      error: "Enter a valid email and password."
    });
  }

  try {
    const account = await authenticateDavaBridgeAccount(
      databasePool,
      email,
      password
    );

    if (!account) {
      session.failedLoginAttempts =
        Number(session.failedLoginAttempts || 0) + 1;

      if (session.failedLoginAttempts >= 5) {
        session.failedLoginAttempts = 0;
        session.loginLockedUntil = now + 5 * 60 * 1000;
      }

      return response.status(401).json({
        ok: false,
        error: "Invalid email or password."
      });
    }

    session.accountId = account.id;
    session.authenticated = true;
    session.failedLoginAttempts = 0;
    session.loginLockedUntil = 0;

    return response.json({
      ok: true,
      authenticated: true,
      accountId: account.id,
      email: account.email
    });
  } catch (error) {
    console.error("Account login failed:", error.message);

    return response.status(500).json({
      ok: false,
      error: "Account login failed."
    });
  }
});

app.post("/api/auth/login", (request, response) => {
  const session = request.davabridgeSession;
  const now = Date.now();

  if (!DAVABRIDGE_PASSWORD_HASH || !DAVABRIDGE_PASSWORD_SALT) {
    return response.status(503).json({
      ok: false,
      error: "DavaBridge password protection is not configured."
    });
  }

  if (Number(session.loginLockedUntil || 0) > now) {
    return response.status(429).json({
      ok: false,
      error: "Too many attempts. Please wait five minutes."
    });
  }

  const password = String(request.body?.password || "");

  if (!password || password.length > 200) {
    return response.status(400).json({
      ok: false,
      error: "Enter the DavaBridge password."
    });
  }

  if (!verifyDavaBridgePassword(password)) {
    session.failedLoginAttempts =
      Number(session.failedLoginAttempts || 0) + 1;

    if (session.failedLoginAttempts >= 5) {
      session.failedLoginAttempts = 0;
      session.loginLockedUntil = now + 5 * 60 * 1000;
    }

    return response.status(401).json({
      ok: false,
      error: "Incorrect DavaBridge password."
    });
  }

  session.authenticated = true;
  session.failedLoginAttempts = 0;
  session.loginLockedUntil = 0;

  return response.json({
    ok: true,
    authenticated: true
  });
});

app.post("/api/auth/logout", (request, response) => {
  request.davabridgeSession.authenticated = false; request.davabridgeSession.accountId = null;

  response.json({
    ok: true,
    authenticated: false
  });
});

app.get("/api/session", (request, response) => {
  response.json({
    ok: true,
    userId: request.davabridgeUserId,
    sessionCreatedAt: new Date(
      request.davabridgeSession.createdAt
    ).toISOString(),
    sessionExpiresAt: new Date(
      request.davabridgeSession.expiresAt
    ).toISOString()
  });
});

function cleanText(value) {
  return String(value ?? "")
    .normalize("NFC")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .trim();
}

function repairMojibake(value) {
  let text = cleanText(value);
  if (!text) return "";

  // Repair the common UTF-8-as-Windows-1252/Latin-1 corruption seen as Ã, Â, â or ð.
  if (/[ÃÂâð]/.test(text)) {
    try {
      const repaired = Buffer.from(text, "latin1").toString("utf8");
      if (repaired && !repaired.includes("?")) text = repaired;
    } catch {
      // Keep the original text if conversion is not safe.
    }
  }

  return cleanText(text);
}

function safeUsername(value, fallback) {
  return repairMojibake(value) || fallback;
}

function publicFacebookConnection(facebookConnection) {
  return {
    connected: facebookConnection.connected,
    userId: facebookConnection.userId,
    userName: facebookConnection.userName,
    connectedAt: facebookConnection.connectedAt,
    error: facebookConnection.error,
    pages: facebookConnection.pages.map((page) => ({
      id: page.id,
      name: page.name,
      category: page.category || "",
      tasks: Array.isArray(page.tasks) ? page.tasks : [],
    })),
  };
}

function removeExpiredFacebookStates() {
  const now = Date.now();
  for (const [state, login] of facebookLoginStates.entries()) {
    if (
      !login ||
      now - Number(login.createdAt || 0) > 10 * 60 * 1000
    ) {
      facebookLoginStates.delete(state);
    }
  }
}

class FacebookApiError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "FacebookApiError";
    this.code = Number(details.code || 0);
    this.subcode = Number(details.error_subcode || 0);
    this.httpStatus = Number(details.httpStatus || 0);
    this.isRateLimit = this.code === 4 || this.code === 17 || this.code === 32 || this.code === 613 || this.code === 80001;
  }
}

function facebookCooldownRemainingMs(runtime) {
  if (!runtime) {
    throw new Error(
      "Facebook session runtime is required."
    );
  }

  return Math.max(
    0,
    Number(runtime.rateLimitedUntil || 0) - Date.now()
  );
}

function facebookCooldownMessage(runtime) {
  const minutes = Math.max(
    1,
    Math.ceil(
      facebookCooldownRemainingMs(runtime) / 60000
    )
  );

  return `Facebook has temporarily rate-limited DavaBridge. Automatic Facebook requests are paused for about ${minutes} more minute${minutes === 1 ? "" : "s"}.`;
}

function activateFacebookRateLimitCooldown(
  runtime,
  error
) {
  if (!runtime) {
    throw new Error(
      "Facebook session runtime is required."
    );
  }

  runtime.rateLimitedUntil = Math.max(
    Number(runtime.rateLimitedUntil || 0),
    Date.now() + FACEBOOK_RATE_LIMIT_COOLDOWN_MS
  );

  const now = Date.now();

  if (
    now -
      Number(runtime.lastRateLimitNoticeAt || 0) >
    60000
  ) {
    runtime.lastRateLimitNoticeAt = now;

    console.warn(
      `Facebook rate limit detected. Pausing Facebook Graph API requests until ${new Date(runtime.rateLimitedUntil).toISOString()}.`,
      error.message
    );
  }
}

async function readFacebookJson(
  url,
  options = {},
  runtime
) {
  if (!runtime) {
    throw new Error(
      "Facebook session runtime is required."
    );
  }

  if (facebookCooldownRemainingMs(runtime) > 0) {
    const cooldownError = new FacebookApiError(
      facebookCooldownMessage(runtime),
      {
        code: 4,
        httpStatus: 429
      }
    );

    cooldownError.isLocalCooldown = true;
    throw cooldownError;
  }

  const response = await fetch(url, options);
  const data = await response.json().catch(() => ({}));

  if (!response.ok || data?.error) {
    const details = data?.error || {};

    const error = new FacebookApiError(
      details.message ||
        data?.error_description ||
        `Facebook returned HTTP ${response.status}.`,
      {
        ...details,
        httpStatus: response.status
      }
    );

    if (error.isRateLimit || response.status === 429) {
      activateFacebookRateLimitCooldown(
        runtime,
        error
      );
    }

    throw error;
  }

  return data;
}
app.post("/api/stripe/create-checkout-session", async (request, response) => {
  if (!request.davabridgeSession?.authenticated) {
    return response.status(401).json({
      ok: false,
      error: "Please sign in before purchasing DavaBridge Pro."
    });
  }
  if (!stripe) {
    return response.status(503).json({
      ok: false,
      error: "Stripe is not configured on the DavaBridge server.",
    });
  }

  try {
    const origin =
      process.env.DAVABRIDGE_PUBLIC_URL ||
      `${request.protocol}://${request.get("host")}`;

    const session = await stripe.checkout.sessions.create({
      mode: "subscription",
      line_items: [
        {
          price_data: {
            currency: "gbp",
            product_data: {
              name: "DavaBridge Pro",
              description: "DavaBridge Pro monthly subscription",
            },
            recurring: {
              interval: "month",
            },
            unit_amount: 499,
          },
          quantity: 1,
        },
      ],
      success_url: `${origin}/?stripe=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}/?stripe=cancelled`,
    });

    return response.json({
      ok: true,
      url: session.url,
    });
  } catch (error) {
    console.error(
      "Stripe Checkout error:",
      error instanceof Error ? error.message : error
    );

    return response.status(500).json({
      ok: false,
      error:
        error instanceof Error
          ? error.message
          : "Could not start DavaBridge Pro checkout.",
    });
  }
});
app.get("/api/health", (request, response) => {
  response.json({
    ok: true,
    service: "DavaBridge",
    eulerApiKeyLoaded: Boolean(EULER_API_KEY),
    mixcloudCredentialsLoaded: Boolean(MIXCLOUD_CLIENT_ID && MIXCLOUD_CLIENT_SECRET),
    mixcloudConnected: platformConnectionFor(request, "mixcloud").connected,
    kickCredentialsLoaded: Boolean(KICK_CLIENT_ID && KICK_CLIENT_SECRET),
    kickConnected: platformConnectionFor(request, "kick").connected,
    facebookCredentialsLoaded: Boolean(FACEBOOK_APP_ID && FACEBOOK_APP_SECRET),
    facebookConnected: platformConnectionFor(request, "facebook").connected,
    facebookPolling: Boolean(facebookRuntimeFor(request).pollTimer),
  });
});

app.get("/auth/facebook", (request, response) => {
  if (!FACEBOOK_APP_ID || !FACEBOOK_APP_SECRET) {
    return response.status(503).json({ ok: false, error: "Facebook is not configured. Add FACEBOOK_APP_ID and FACEBOOK_APP_SECRET." });
  }

  removeExpiredFacebookStates();
  removeExpiredTikTokStates();
  const state = crypto.randomBytes(32).toString("hex");
  facebookLoginStates.set(state, {
    createdAt: Date.now(),
    sessionId: request.davabridgeSession.id
  });

  const loginUrl = new URL(`https://www.facebook.com/${FACEBOOK_GRAPH_VERSION}/dialog/oauth`);
  loginUrl.searchParams.set("client_id", FACEBOOK_APP_ID);
  loginUrl.searchParams.set("redirect_uri", FACEBOOK_REDIRECT_URI);
  loginUrl.searchParams.set("state", state);
  loginUrl.searchParams.set("response_type", "code");
  loginUrl.searchParams.set("scope", [
    "public_profile",
    "pages_show_list",
    "pages_read_engagement",
    "pages_read_user_content",
    "pages_manage_metadata",
    "pages_manage_engagement",
    "pages_manage_posts",
    "publish_video",
  ].join(","));

  return response.redirect(loginUrl.toString());
});

app.get("/auth/facebook/callback", async (request, response) => {
  const facebookConnection =
    platformConnectionFor(request, "facebook");

  const runtime =
    facebookRuntimeFor(request);

  const code = String(request.query.code || "");
  const state = String(request.query.state || "");
  const oauthError = String(request.query.error || "");
  const oauthErrorDescription = String(request.query.error_description || "");

  removeExpiredFacebookStates();

  const login = facebookLoginStates.get(state);

  if (oauthError) {
    facebookConnection.error = oauthErrorDescription || "Facebook login was cancelled.";
    return response.redirect(`/?facebook=error&message=${encodeURIComponent(facebookConnection.error)}`);
  }

  if (
    !state ||
    !login ||
    login.sessionId !== request.davabridgeSession.id
  ) {
    facebookConnection.error =
      "Facebook login could not be verified for this DavaBridge session.";

    return response.redirect(
      `/?facebook=error&message=${encodeURIComponent(
        facebookConnection.error
      )}`
    );
  }

  facebookLoginStates.delete(state);

  if (!code) {
    facebookConnection.error = "Facebook did not return an authorization code.";
    return response.redirect(`/?facebook=error&message=${encodeURIComponent(facebookConnection.error)}`);
  }

  try {
    const tokenUrl = new URL(`https://graph.facebook.com/${FACEBOOK_GRAPH_VERSION}/oauth/access_token`);
    tokenUrl.searchParams.set("client_id", FACEBOOK_APP_ID);
    tokenUrl.searchParams.set("client_secret", FACEBOOK_APP_SECRET);
    tokenUrl.searchParams.set("redirect_uri", FACEBOOK_REDIRECT_URI);
    tokenUrl.searchParams.set("code", code);
    const tokenData = await readFacebookJson(tokenUrl.toString(), {}, runtime);
    const userAccessToken = String(tokenData.access_token || "");
    if (!userAccessToken) throw new Error("Facebook did not return an access token.");

    const profileUrl = new URL(`https://graph.facebook.com/${FACEBOOK_GRAPH_VERSION}/me`);
    profileUrl.searchParams.set("fields", "id,name");
    profileUrl.searchParams.set("access_token", userAccessToken);
    const profileData = await readFacebookJson(profileUrl.toString(), {}, runtime);

    const pagesUrl = new URL(`https://graph.facebook.com/${FACEBOOK_GRAPH_VERSION}/me/accounts`);
    pagesUrl.searchParams.set("fields", "id,name,category,tasks,access_token");
    pagesUrl.searchParams.set("access_token", userAccessToken);
    const pagesData = await readFacebookJson(pagesUrl.toString(), {}, runtime);

    Object.assign(facebookConnection, {
      connected: true,
      userAccessToken,
      userId: String(profileData.id || ""),
      userName: repairMojibake(profileData.name),
      pages: Array.isArray(pagesData.data) ? pagesData.data : [],
      connectedAt: new Date().toISOString(),
      error: ""
    });

    const facebookRuntime = facebookRuntimeFor(request);
    facebookRuntime.currentLiveId = "";
    facebookRuntime.initialCommentsLoaded = false;
    facebookRuntime.seenCommentIds.clear();
    startFacebookPolling(request.davabridgeSession.id, facebookConnection, facebookRuntimeFor(request));

    console.log(`Facebook connected for ${facebookConnection.userName || "user"}.`);
    console.log(`Facebook Pages found: ${facebookConnection.pages.length}.`);
    return response.redirect("/?facebook=connected");
  } catch (error) {
    const message = error instanceof Error ? error.message : "Facebook could not be connected.";
    console.error("Facebook OAuth error:", message);
    stopFacebookPolling(facebookRuntimeFor(request));
    Object.assign(facebookConnection, createEmptyFacebookConnection(), { error: message });
    return response.redirect(`/?facebook=error&message=${encodeURIComponent(message)}`);
  }
});

app.get("/api/facebook/status", async (request, response) => {
  const facebookConnection =
    platformConnectionFor(request, "facebook");

  const runtime =
    facebookRuntimeFor(request);
  if (!facebookConnection.connected || !facebookConnection.userAccessToken) {
    return response.json({
      ok: true,
      connected: false,
      userId: "",
      userName: "",
      connectedAt: "",
      error: "",
      pages: [],
    });
  }

  try {
    const profileUrl = new URL(`https://graph.facebook.com/${FACEBOOK_GRAPH_VERSION}/me`);
    profileUrl.searchParams.set("fields", "id,name");
    profileUrl.searchParams.set("access_token", facebookConnection.userAccessToken);
    const profileData = await readFacebookJson(profileUrl.toString(), {}, runtime);

    const pagesUrl = new URL(`https://graph.facebook.com/${FACEBOOK_GRAPH_VERSION}/me/accounts`);
    pagesUrl.searchParams.set("fields", "id,name,category,tasks,access_token");
    pagesUrl.searchParams.set("access_token", facebookConnection.userAccessToken);
    const pagesData = await readFacebookJson(pagesUrl.toString(), {}, runtime);

    const pages = Array.isArray(pagesData.data) ? pagesData.data : [];

    if (!profileData.id || pages.length === 0) {
      throw new Error("The saved Facebook connection is no longer valid.");
    }

    Object.assign(facebookConnection, {
      connected: true,
      userId: String(profileData.id),
      userName: repairMojibake(profileData.name),
      pages,
      error: ""
    });

    return response.json({
      ok: true,
      ...publicFacebookConnection(facebookConnection),
    });
  } catch (error) {
    if (error instanceof FacebookApiError && error.isRateLimit) {
      return response.status(429).json({
        ok: false,
        connected: facebookConnection.connected,
        rateLimited: true,
        error: facebookCooldownMessage(runtime),
        ...publicFacebookConnection(facebookConnection),
      });
    }

    const message = error instanceof Error
      ? error.message
      : "The saved Facebook connection could not be validated.";

    console.warn("Facebook saved connection is invalid:", message);
    stopFacebookPolling(facebookRuntimeFor(request));

    Object.assign(
      facebookConnection,
      createEmptyFacebookConnection(),
      { error: "Facebook needs reconnecting." }
    );

    return response.json({
      ok: true,
      ...publicFacebookConnection(facebookConnection),
    });
  }
});

function isActiveFacebookLiveStatus(value) {
  const status = String(value || "").trim().toUpperCase();
  return status === "LIVE" || status === "LIVE_NOW";
}

async function findActiveFacebookLive(facebookConnection, runtime = null) {
  for (const page of Array.isArray(facebookConnection.pages) ? facebookConnection.pages : []) {
    const pageId = String(page.id || "");
    const pageAccessToken = String(page.access_token || "");
    if (!pageId || !pageAccessToken) continue;

    const liveVideosUrl = new URL(`https://graph.facebook.com/${FACEBOOK_GRAPH_VERSION}/${pageId}/live_videos`);
    liveVideosUrl.searchParams.set("fields", "id,title,description,status,creation_time");
    liveVideosUrl.searchParams.set("limit", "25");
    liveVideosUrl.searchParams.set("source", "owner");
    liveVideosUrl.searchParams.set("access_token", pageAccessToken);
    const data = await readFacebookJson(liveVideosUrl.toString(), {}, runtime);
    const liveVideos = Array.isArray(data.data) ? data.data : [];

    console.log(
      `Facebook Live check for ${repairMojibake(page.name) || pageId}:`,
      liveVideos.length
        ? liveVideos.map((video) => `${String(video.id || "unknown")}:${String(video.status || "unknown")}`).join(", ")
        : "no LiveVideo objects returned"
    );

    const activeLiveVideo = liveVideos.find((video) => isActiveFacebookLiveStatus(video.status));
    if (activeLiveVideo) return { page, pageId, pageAccessToken, activeLiveVideo };
  }

  return null;
}

function broadcastJson(data) {
  const payload = JSON.stringify(data);
  for (const client of websocketServer.clients) {
    if (client.readyState === WebSocket.OPEN) client.send(payload);
  }
}

function rememberFacebookComment(runtime, commentId) {
  runtime.seenCommentIds.add(commentId);
  if (runtime.seenCommentIds.size > 2000) {
    const oldest = runtime.seenCommentIds.values().next().value;
    if (oldest) runtime.seenCommentIds.delete(oldest);
  }
}

async function pollFacebookComments(sessionId, facebookConnection, runtime) {
  if (runtime.pollBusy || !facebookConnection.connected || !facebookConnection.pages.length) return;
  if (facebookCooldownRemainingMs(runtime) > 0) return;
  runtime.pollBusy = true;

  try {
    const found = await findActiveFacebookLive(facebookConnection, runtime);
    if (!found) {
      sendJsonToSession(sessionId, {
        type: "facebook_viewers",
        viewers: 0,
      });

      if (runtime.currentLiveId) {
        sendJsonToSession(sessionId, { type: "facebook_status", connected: true, live: false, status: "Facebook is connected, but no active Facebook Live video was found." });
      }

      runtime.currentLiveId = "";
      runtime.initialCommentsLoaded = false;
      runtime.seenCommentIds.clear();
      return;
    }

    const liveVideoId = String(found.activeLiveVideo.id || "");

    let facebookViewers = 0;

    try {
      const viewersUrl = new URL(
        `https://graph.facebook.com/${FACEBOOK_GRAPH_VERSION}/${encodeURIComponent(liveVideoId)}`
      );

      viewersUrl.searchParams.set("fields", "live_views");
      viewersUrl.searchParams.set("access_token", found.pageAccessToken);

      const viewersData = await readFacebookJson(viewersUrl.toString(), {}, runtime);

      facebookViewers = Number(viewersData.live_views || 0);

      if (!Number.isFinite(facebookViewers) || facebookViewers < 0) {
        facebookViewers = 0;
      }
    } catch (viewerError) {
      console.warn(
        "Facebook viewer count unavailable:",
        viewerError instanceof Error ? viewerError.message : viewerError
      );

      facebookViewers = 0;
    }

    sendJsonToSession(sessionId, {
      type: "facebook_viewers",
      viewers: facebookViewers,
    });

    if (liveVideoId !== runtime.currentLiveId) {
      runtime.currentLiveId = liveVideoId;
      runtime.initialCommentsLoaded = false;
      runtime.seenCommentIds.clear();
      sendJsonToSession(sessionId, {
        type: "facebook_status",
        connected: true,
        live: true,
        status: `Listening to ${repairMojibake(found.page.name) || "Facebook Page"} Live comments`,
        liveVideoId,
      });
    }

    const commentsUrl = new URL(`https://graph.facebook.com/${FACEBOOK_GRAPH_VERSION}/${encodeURIComponent(liveVideoId)}/comments`);
    commentsUrl.searchParams.set("fields", "id,from{name,id},message,created_time");
    commentsUrl.searchParams.set("filter", "stream");
    commentsUrl.searchParams.set("order", "chronological");
    commentsUrl.searchParams.set("limit", "100");
    commentsUrl.searchParams.set("access_token", found.pageAccessToken);
    const commentsData = await readFacebookJson(commentsUrl.toString(), {}, runtime);
    const comments = Array.isArray(commentsData.data) ? commentsData.data : [];

    if (!runtime.initialCommentsLoaded) {
      runtime.initialCommentsLoaded = true;
      console.log(`Facebook initial comment fetch returned ${comments.length} comment(s).`);
    }

    for (const comment of comments) {
      const id = String(comment?.id || "");
      const text = repairMojibake(comment?.message);
      if (!id || !text || runtime.seenCommentIds.has(id)) continue;
      rememberFacebookComment(runtime, id);
      sendJsonToSession(sessionId, {
        type: "chat_message",
        message: {
          id: `facebook-${id}`,
          platform: "Facebook",
          username: safeUsername(comment?.from?.name, "Facebook viewer"),
          text,
          createdTime: String(comment?.created_time || ""),
        },
      });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not receive Facebook Live comments.";
    if (!(error instanceof FacebookApiError && error.isLocalCooldown)) {
      console.error("Facebook comment polling error:", message);
    }
    sendJsonToSession(sessionId, {
      type: "facebook_status",
      connected: true,
      live: Boolean(facebookRuntime.currentLiveId),
      rateLimited: error instanceof FacebookApiError ? error.isRateLimit : false,
      retryAfter: runtime.rateLimitedUntil
        ? new Date(runtime.rateLimitedUntil).toISOString()
        : "",
      status:
        error instanceof FacebookApiError && error.isRateLimit
          ? facebookCooldownMessage(runtime)
          : `Facebook comment error: ${message}`,
    });
  } finally {
    runtime.pollBusy = false;
  }
}

function startFacebookPolling(sessionId, facebookConnection, runtime) {
  if (runtime.pollTimer) return;
  runtime.pollTimer = setInterval(() => pollFacebookComments(sessionId, facebookConnection, runtime).catch((error) => console.error("Facebook poll error:", error)), FACEBOOK_POLL_INTERVAL_MS);
  pollFacebookComments(sessionId, facebookConnection, runtime).catch((error) => console.error("Facebook initial poll error:", error));
}

function stopFacebookPolling(runtime) {
  if (runtime.pollTimer) clearInterval(runtime.pollTimer);
  runtime.pollTimer = null;
  runtime.pollBusy = false;
  runtime.currentLiveId = "";
  runtime.initialCommentsLoaded = false;
  runtime.seenCommentIds.clear();
}

app.get("/api/facebook/live-status", async (request, response) => {
  const facebookConnection =
    platformConnectionFor(request, "facebook");

  const runtime =
    facebookRuntimeFor(request);
  if (!facebookConnection.connected) {
    return response.status(401).json({ ok: false, connected: false, live: false, error: "Facebook is not connected." });
  }
  if (!facebookConnection.pages.length) {
    return response.status(404).json({ ok: false, connected: true, live: false, error: "No Facebook Pages were found." });
  }
  if (facebookCooldownRemainingMs(runtime) > 0) {
    return response.status(429).json({
      ok: false,
      connected: true,
      live: Boolean(facebookRuntime.currentLiveId),
      rateLimited: true,
      retryAfter: new Date(runtime.rateLimitedUntil).toISOString(),
      error: facebookCooldownMessage(runtime),
    });
  }

  try {
    const found = await findActiveFacebookLive(facebookConnection, runtime);
    if (!found) return response.json({ ok: true, connected: true, live: false, status: "Facebook is connected, but no active Facebook Live video was found." });

    return response.json({
      ok: true,
      connected: true,
      live: true,
      page: { id: found.pageId, name: repairMojibake(found.page.name) || "Facebook Page" },
      liveVideo: {
        id: String(found.activeLiveVideo.id || ""),
        title: repairMojibake(found.activeLiveVideo.title || found.activeLiveVideo.description) || "Facebook Live",
        status: String(found.activeLiveVideo.status || "LIVE_NOW"),
        creationTime: String(found.activeLiveVideo.creation_time || ""),
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not check Facebook Live status.";
    console.error("Facebook Live detection error:", message);
    return response.status(500).json({ ok: false, connected: true, live: false, error: message });
  }
});

app.get("/api/facebook/debug-live", async (request, response) => {
  const facebookConnection =
    platformConnectionFor(request, "facebook");

  const runtime =
    facebookRuntimeFor(request);
  if (!facebookConnection.connected) {
    return response.status(401).json({
      ok: false,
      connected: false,
      error: "Facebook is not connected.",
    });
  }

  if (!facebookConnection.pages.length) {
    return response.status(404).json({
      ok: false,
      connected: true,
      error: "No Facebook Pages were found.",
    });
  }

  if (facebookCooldownRemainingMs(runtime) > 0) {
    return response.status(429).json({
      ok: false,
      connected: true,
      rateLimited: true,
      retryAfter: new Date(runtime.rateLimitedUntil).toISOString(),
      error: facebookCooldownMessage(runtime),
    });
  }

  try {
    const found = await findActiveFacebookLive(facebookConnection, runtime);

    if (!found) {
      return response.json({
        ok: true,
        connected: true,
        live: false,
        status: "No active Facebook Live video was found.",
      });
    }

    const liveVideoId = String(found.activeLiveVideo.id || "");

    const debugUrl = new URL(
      `https://graph.facebook.com/${FACEBOOK_GRAPH_VERSION}/${encodeURIComponent(liveVideoId)}`
    );

    debugUrl.searchParams.set(
      "fields",
      "id,title,description,status,creation_time"
    );

    debugUrl.searchParams.set(
      "access_token",
      found.pageAccessToken
    );

    const liveVideoData = await readFacebookJson(debugUrl.toString(), {}, runtime);

    return response.json({
      ok: true,
      connected: true,
      live: true,
      page: {
        id: found.pageId,
        name: repairMojibake(found.page.name) || "Facebook Page",
      },
      liveVideo: liveVideoData,
      returnedFields: Object.keys(liveVideoData || {}),
    });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Could not inspect Facebook Live fields.";

    console.error("Facebook Live debug error:", message);

    return response.status(500).json({
      ok: false,
      connected: true,
      error: message,
    });
  }
});

app.post("/api/facebook/disconnect", (request, response) => {
  const facebookConnection =
    platformConnectionFor(request, "facebook");

  const facebookRuntime =
    facebookRuntimeFor(request);

  stopFacebookPolling(facebookRuntime);

  Object.assign(
    facebookConnection,
    createEmptyFacebookConnection()
  );
  response.json({ ok: true, connected: false, status: "Facebook disconnected from DavaBridge." });
});

app.post("/api/facebook/send-message", async (request, response) => {
  const facebookConnection =
    platformConnectionFor(request, "facebook");

  const runtime =
    facebookRuntimeFor(request);
  const message = repairMojibake(request.body?.message).slice(0, 500);
  if (!message) return response.status(400).json({ ok: false, sent: false, error: "Enter a Facebook message first." });
  if (!facebookConnection.connected) return response.status(401).json({ ok: false, sent: false, error: "Facebook is not connected." });
  if (!facebookConnection.pages.length) return response.status(404).json({ ok: false, sent: false, error: "No Facebook Pages were found." });
  if (facebookCooldownRemainingMs(runtime) > 0) {
    return response.status(429).json({
      ok: false,
      sent: false,
      rateLimited: true,
      retryAfter: new Date(runtime.rateLimitedUntil).toISOString(),
      error: facebookCooldownMessage(runtime),
    });
  }

  try {
    const found = await findActiveFacebookLive(facebookConnection, runtime);
    if (!found) return response.status(404).json({ ok: false, sent: false, error: "Facebook is connected, but no active Facebook Live video was found." });

    const commentsUrl = `https://graph.facebook.com/${FACEBOOK_GRAPH_VERSION}/${encodeURIComponent(String(found.activeLiveVideo.id))}/comments`;
    const commentBody = new URLSearchParams({ message, access_token: found.pageAccessToken });
    const commentData = await readFacebookJson(
      commentsUrl,
      {
        method: "POST",
        headers: {
          "Content-Type":
            "application/x-www-form-urlencoded;charset=UTF-8"
        },
        body: commentBody.toString()
      },
      runtime
    );

    return response.json({
      ok: true,
      sent: true,
      status: `Message sent to ${repairMojibake(found.page.name) || "Facebook Page"}.`,
      page: { id: found.pageId, name: repairMojibake(found.page.name) || "Facebook Page" },
      liveVideoId: String(found.activeLiveVideo.id),
      commentId: String(commentData.id || ""),
    });
  } catch (error) {
    const messageText = error instanceof Error ? error.message : "The Facebook message could not be sent.";
    console.error("Facebook Live send error:", messageText);
    return response.status(500).json({ ok: false, sent: false, error: messageText });
  }
});


function publicMixcloudConnection(mixcloudConnection) {
  return {
    connected: mixcloudConnection.connected,
    userKey: mixcloudConnection.userKey,
    userName: mixcloudConnection.userName,
    displayName: mixcloudConnection.displayName,
    connectedAt: mixcloudConnection.connectedAt,
    error: mixcloudConnection.error,
  };
}

function removeExpiredMixcloudStates() {
  const now = Date.now();
  for (const [state, login] of mixcloudLoginStates.entries()) {
    if (now - login.createdAt > 10 * 60 * 1000) mixcloudLoginStates.delete(state);
  }
}

function base64UrlSha256(value) {
  return crypto.createHash("sha256").update(value).digest("base64url");
}

async function readMixcloudJson(url, options = {}) {
  const apiResponse = await fetch(url, options);
  const data = await apiResponse.json().catch(() => ({}));
  if (!apiResponse.ok || data?.error) {
    const message = data?.error_description || data?.error?.message || data?.error || `Mixcloud returned HTTP ${apiResponse.status}.`;
    throw new Error(String(message));
  }
  return data;
}

app.get("/auth/mixcloud", (request, response) => {
  if (!MIXCLOUD_CLIENT_ID || !MIXCLOUD_CLIENT_SECRET) {
    return response.status(503).json({ ok: false, error: "Mixcloud is not configured. Add MIXCLOUD_CLIENT_ID and MIXCLOUD_CLIENT_SECRET." });
  }

  removeExpiredMixcloudStates();
  const state = crypto.randomBytes(32).toString("base64url");
  const codeVerifier = crypto.randomBytes(64).toString("base64url");
  mixcloudLoginStates.set(state, {
    createdAt: Date.now(),
    codeVerifier,
    sessionId: request.davabridgeSession.id
  });

  const loginUrl = new URL("https://www.mixcloud.com/oauth/authorize/");
  loginUrl.searchParams.set("response_type", "code");
  loginUrl.searchParams.set("client_id", MIXCLOUD_CLIENT_ID);
  loginUrl.searchParams.set("redirect_uri", MIXCLOUD_REDIRECT_URI);
  loginUrl.searchParams.set("state", state);
  loginUrl.searchParams.set("code_challenge", base64UrlSha256(codeVerifier));
  loginUrl.searchParams.set("code_challenge_method", "S256");
  return response.redirect(loginUrl.toString());
});

app.get("/auth/mixcloud/callback", async (request, response) => {
  const mixcloudConnection =
    platformConnectionFor(request, "mixcloud");
  const code = String(request.query.code || "");
  const state = String(request.query.state || "");
  const oauthError = String(request.query.error || "");
  const oauthErrorDescription = String(request.query.error_description || "");

  removeExpiredMixcloudStates();
  const login = mixcloudLoginStates.get(state);

  if (oauthError) {
    mixcloudConnection.error = oauthErrorDescription || "Mixcloud login was cancelled.";
    return response.redirect(`/?mixcloud=error&message=${encodeURIComponent(mixcloudConnection.error)}`);
  }
  if (
    !state ||
    !login ||
    login.sessionId !== request.davabridgeSession.id
  ) {
    mixcloudConnection.error =
      "Mixcloud login could not be verified for this DavaBridge session.";

    return response.redirect(
      `/?mixcloud=error&message=${encodeURIComponent(
        mixcloudConnection.error
      )}`
    );
  }

  mixcloudLoginStates.delete(state);
  if (!code) {
    mixcloudConnection.error = "Mixcloud did not return an authorization code.";
    return response.redirect(`/?mixcloud=error&message=${encodeURIComponent(mixcloudConnection.error)}`);
  }

  try {
    const basicCredentials = Buffer.from(`${MIXCLOUD_CLIENT_ID}:${MIXCLOUD_CLIENT_SECRET}`).toString("base64");
    const tokenBody = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: MIXCLOUD_REDIRECT_URI,
      code_verifier: login.codeVerifier,
    });
    const tokenData = await readMixcloudJson("https://www.mixcloud.com/oauth/access_token/", {
      method: "POST",
      headers: {
        Authorization: `Basic ${basicCredentials}`,
        "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
      },
      body: tokenBody.toString(),
    });
    const accessToken = String(tokenData.access_token || "");
    if (!accessToken) throw new Error("Mixcloud did not return an access token.");

    const profileData = await readMixcloudJson("https://api.mixcloud.com/me/", {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    Object.assign(mixcloudConnection, {
      connected: true,
      accessToken,
      userKey: String(profileData.key || ""),
      userName: repairMojibake(profileData.username || ""),
      displayName: repairMojibake(
        profileData.name ||
        profileData.username ||
        "Mixcloud user"
      ),
      connectedAt: new Date().toISOString(),
      error: ""
    });
    console.log(`Mixcloud connected for ${mixcloudConnection.displayName || mixcloudConnection.userName || "user"}.`);
    return response.redirect("/?mixcloud=connected");
  } catch (error) {
    const message = error instanceof Error ? error.message : "Mixcloud could not be connected.";
    console.error("Mixcloud OAuth error:", message);
    Object.assign(mixcloudConnection, createEmptyMixcloudConnection(), { error: message });
    return response.redirect(`/?mixcloud=error&message=${encodeURIComponent(message)}`);
  }
});

app.get("/api/mixcloud/status", async (request, response) => {
  let mixcloudConnection =
    platformConnectionFor(request, "mixcloud");
  if (!mixcloudConnection.connected || !mixcloudConnection.accessToken) {
    return response.json({ ok: true, ...publicMixcloudConnection(mixcloudConnection) });
  }
  try {
    const profileData = await readMixcloudJson("https://api.mixcloud.com/me/", {
      headers: { Authorization: `Bearer ${mixcloudConnection.accessToken}` },
    });
    mixcloudConnection = {
      ...mixcloudConnection,
      connected: true,
      userKey: String(profileData.key || mixcloudConnection.userKey),
      userName: repairMojibake(profileData.username || mixcloudConnection.userName),
      displayName: repairMojibake(profileData.name || profileData.username || mixcloudConnection.displayName),
      error: "",
    };
    return response.json({ ok: true, ...publicMixcloudConnection(mixcloudConnection) });
  } catch (error) {
    const message = error instanceof Error ? error.message : "The saved Mixcloud connection could not be validated.";
    Object.assign(mixcloudConnection, createEmptyMixcloudConnection(), { error: "Mixcloud needs reconnecting." });
    return response.status(401).json({ ok: false, ...publicMixcloudConnection(mixcloudConnection), details: message });
  }
});

app.post("/api/mixcloud/disconnect", async (request, response) => {
  const mixcloudConnection =
    platformConnectionFor(request, "mixcloud");
  const token = mixcloudConnection.accessToken;
  if (token && MIXCLOUD_CLIENT_ID && MIXCLOUD_CLIENT_SECRET) {
    try {
      const basicCredentials = Buffer.from(`${MIXCLOUD_CLIENT_ID}:${MIXCLOUD_CLIENT_SECRET}`).toString("base64");
      await fetch("https://www.mixcloud.com/oauth/revoke/", {
        method: "POST",
        headers: {
          Authorization: `Basic ${basicCredentials}`,
          "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
        },
        body: new URLSearchParams({ token, token_type_hint: "access_token" }).toString(),
      });
    } catch (error) {
      console.warn("Mixcloud token revocation warning:", error instanceof Error ? error.message : error);
    }
  }
  Object.assign(mixcloudConnection, createEmptyMixcloudConnection());
  response.json({ ok: true, connected: false, status: "Mixcloud disconnected from DavaBridge." });
});


function publicKickConnection(kickConnection) {
  return {
    connected: kickConnection.connected,
    userId: kickConnection.userId,
    userName: kickConnection.userName,
    connectedAt: kickConnection.connectedAt,
    scopes: kickConnection.scopes,
    chatSubscribed: Boolean(kickConnection.subscriptionId),
    error: kickConnection.error,
  };
}

function removeExpiredKickStates() {
  const now = Date.now();
  for (const [state, login] of kickLoginStates.entries()) {
    if (now - login.createdAt > 10 * 60 * 1000) kickLoginStates.delete(state);
  }
}

async function unsubscribeKickChat(accessToken, subscriptionId) {
  if (!accessToken || !subscriptionId) return;

  const url = new URL("https://api.kick.com/public/v1/events/subscriptions");
  url.searchParams.append("id", subscriptionId);

  await readKickJson(url.toString(), {
    method: "DELETE",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json"
    }
  });
}

async function subscribeKickChat(accessToken) {
  return readKickJson("https://api.kick.com/public/v1/events/subscriptions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      events: [
        {
          name: "chat.message.sent",
          version: 1
        }
      ],
      method: "webhook"
    }),
  });
}

async function readKickJson(url, options = {}) {
  const apiResponse = await fetch(url, options);
  const data = await apiResponse.json().catch(() => ({}));
  if (!apiResponse.ok || data?.error) {
    const message = data?.message || data?.error_description || data?.error || `Kick returned HTTP ${apiResponse.status}.`;
    throw new Error(String(message));
  }
  return data;
}

async function getKickProfile(accessToken) {
  const profileData = await readKickJson("https://api.kick.com/public/v1/users", {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
    },
  });
  const users = Array.isArray(profileData?.data) ? profileData.data : [];
  const user = users[0] || profileData?.data || {};
  return {
    id: String(user?.user_id || user?.id || ""),
    name: repairMojibake(user?.name || user?.username || user?.slug || "Kick user"),
  };
}

app.get("/auth/kick", (request, response) => {
  if (!KICK_CLIENT_ID || !KICK_CLIENT_SECRET) {
    return response.status(503).json({ ok: false, error: "Kick is not configured. Add KICK_CLIENT_ID and KICK_CLIENT_SECRET." });
  }

  removeExpiredKickStates();
  const state = crypto.randomBytes(32).toString("base64url");
  const codeVerifier = crypto.randomBytes(64).toString("base64url");
  kickLoginStates.set(state, {
    createdAt: Date.now(),
    codeVerifier,
    sessionId: request.davabridgeSession.id
  });

  const loginUrl = new URL("https://id.kick.com/oauth/authorize");
  loginUrl.searchParams.set("response_type", "code");
  loginUrl.searchParams.set("client_id", KICK_CLIENT_ID);
  loginUrl.searchParams.set("redirect_uri", KICK_REDIRECT_URI);
  loginUrl.searchParams.set("scope", KICK_SCOPES.join(" "));
  loginUrl.searchParams.set("state", state);
  loginUrl.searchParams.set("code_challenge", base64UrlSha256(codeVerifier));
  loginUrl.searchParams.set("code_challenge_method", "S256");
  return response.redirect(loginUrl.toString());
});

app.get("/auth/kick/callback", async (request, response) => {
  const kickConnection =
    platformConnectionFor(request, "kick");
  const code = String(request.query.code || "");
  const state = String(request.query.state || "");
  const oauthError = String(request.query.error || "");
  const oauthErrorDescription = String(request.query.error_description || "");

  removeExpiredKickStates();
  const login = kickLoginStates.get(state);

  if (oauthError) {
    kickConnection.error = oauthErrorDescription || "Kick login was cancelled.";
    return response.redirect(`/?kick=error&message=${encodeURIComponent(kickConnection.error)}`);
  }
  if (
    !state ||
    !login ||
    login.sessionId !== request.davabridgeSession.id
  ) {
    kickConnection.error =
      "Kick login could not be verified for this DavaBridge session.";

    return response.redirect(
      `/?kick=error&message=${encodeURIComponent(kickConnection.error)}`
    );
  }

  kickLoginStates.delete(state);
  if (!code) {
    kickConnection.error = "Kick did not return an authorization code.";
    return response.redirect(`/?kick=error&message=${encodeURIComponent(kickConnection.error)}`);
  }

  try {
    const tokenBody = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: KICK_CLIENT_ID,
      client_secret: KICK_CLIENT_SECRET,
      code,
      redirect_uri: KICK_REDIRECT_URI,
      code_verifier: login.codeVerifier,
    });
    const tokenData = await readKickJson("https://id.kick.com/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
      body: tokenBody.toString(),
    });
    const accessToken = String(tokenData.access_token || "");
    if (!accessToken) throw new Error("Kick did not return an access token.");

    const profile = await getKickProfile(accessToken);
    Object.assign(kickConnection, {
      connected: true,
      accessToken,
      refreshToken: String(tokenData.refresh_token || ""),
      expiresAt: Date.now() + Math.max(0, Number(tokenData.expires_in || 0)) * 1000,
      userId: profile.id,
      userName: profile.name,
      connectedAt: new Date().toISOString(),
      scopes: String(tokenData.scope || KICK_SCOPES.join(" ")).split(/\s+/).filter(Boolean),
      error: "",
    });
    if (kickConnection.subscriptionId) {
      try {
        await unsubscribeKickChat(accessToken, kickConnection.subscriptionId);
      } catch (error) {
        console.warn("Old Kick subscription cleanup warning:", error instanceof Error ? error.message : error);
      }
      kickConnection.subscriptionId = "";
    }

    const kickSubscription = await subscribeKickChat(accessToken);
    kickConnection.subscriptionId = String(kickSubscription?.data?.[0]?.subscription_id || "");

    if (!kickConnection.subscriptionId) {
      throw new Error("Kick connected, but the chat event subscription was not created.");
    }
    console.log(`Kick chat events subscribed for ${kickConnection.userName || "user"}.`);
    console.log(`Kick connected for ${kickConnection.userName || "user"}.`);
    return response.redirect("/?kick=connected");
  } catch (error) {
    const message = error instanceof Error ? error.message : "Kick could not be connected.";
    console.error("Kick OAuth error:", message);
    Object.assign(kickConnection, createEmptyKickConnection(), { error: message });
    return response.redirect(`/?kick=error&message=${encodeURIComponent(message)}`);
  }
});

app.get("/api/kick/status", async (request, response) => {
  const kickConnection =
    platformConnectionFor(request, "kick");

  if (!kickConnection.connected || !kickConnection.accessToken) {
    return response.json({ ok: true, ...publicKickConnection(kickConnection) });
  }
  try {
    const profile = await getKickProfile(kickConnection.accessToken);
    Object.assign(kickConnection, {
      connected: true,
      userId: profile.id,
      userName: profile.name,
      error: ""
    });

    if (!kickConnection.subscriptionId) {
      const subscription =
        await subscribeKickChat(kickConnection.accessToken);

      kickConnection.subscriptionId = String(
        subscription?.data?.[0]?.subscription_id || ""
      );

      if (!kickConnection.subscriptionId) {
        throw new Error("Kick chat subscription could not be restored.");
      }
    }

    let viewers = 0;

    try {
      if (profile.id) {
        const livestreamUrl = new URL(
          "https://api.kick.com/public/v1/livestreams"
        );

        livestreamUrl.searchParams.append(
          "broadcaster_user_id",
          String(profile.id)
        );

        const livestreamData = await readKickJson(
          livestreamUrl.toString(),
          {
            headers: {
              Authorization: `Bearer ${kickConnection.accessToken}`,
              Accept: "application/json",
            },
          }
        );

        const livestreams = Array.isArray(livestreamData?.data)
          ? livestreamData.data
          : [];

        const livestream = livestreams.find(
          (item) =>
            String(item?.broadcaster_user_id || "") ===
            String(profile.id)
        ) || livestreams[0];

        viewers = Number(livestream?.viewer_count || 0);

        if (!Number.isFinite(viewers) || viewers < 0) {
          viewers = 0;
        }
      }
    } catch (viewerError) {
      console.warn(
        "Kick viewer count unavailable:",
        viewerError instanceof Error
          ? viewerError.message
          : viewerError
      );

      viewers = 0;
    }

    return response.json({
      ok: true,
      ...publicKickConnection(kickConnection),
      viewers,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "The saved Kick connection could not be validated.";
    Object.assign(kickConnection, createEmptyKickConnection(), { error: "Kick needs reconnecting." });
    return response.status(401).json({ ok: false, ...publicKickConnection(kickConnection), details: message });
  }
});

app.post("/api/kick/disconnect", async (request, response) => {
  const kickConnection =
    platformConnectionFor(request, "kick");

  const token = kickConnection.accessToken;

  if (token && kickConnection.subscriptionId) {
    try {
      await unsubscribeKickChat(token, kickConnection.subscriptionId);
    } catch (error) {
      console.warn("Kick subscription cleanup warning:", error instanceof Error ? error.message : error);
    }
  }

  if (token) {
    try {
      await fetch("https://id.kick.com/oauth/revoke", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
        body: new URLSearchParams({ token, token_type_hint: "access_token" }).toString(),
      });
    } catch (error) {
      console.warn("Kick token revocation warning:", error instanceof Error ? error.message : error);
    }
  }
  Object.assign(kickConnection, createEmptyKickConnection());
  response.json({ ok: true, connected: false, status: "Kick disconnected from DavaBridge." });
});

app.post("/api/kick/send-message", async (request, response) => {
  const kickConnection =
    platformConnectionFor(request, "kick");

  const message =
    repairMojibake(request.body?.message).slice(0, 500);
  if (!message) return response.status(400).json({ ok: false, sent: false, error: "Enter a Kick message first." });
  if (!kickConnection.connected || !kickConnection.accessToken) {
    return response.status(401).json({ ok: false, sent: false, error: "Kick is not connected." });
  }
  if (!kickConnection.scopes.includes("chat:write")) {
    return response.status(403).json({ ok: false, sent: false, error: "Kick connected without the chat:write permission. Reconnect Kick and approve Write to Chat feed." });
  }

  try {
    const result = await readKickJson("https://api.kick.com/public/v1/chat", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${kickConnection.accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ content: message, type: "user" }),
    });
    return response.json({ ok: true, sent: true, status: "Message sent to Kick.", data: result?.data || null });
  } catch (error) {
    const messageText = error instanceof Error ? error.message : "The Kick message could not be sent.";
    console.error("Kick send error:", messageText);
    return response.status(500).json({ ok: false, sent: false, error: messageText });
  }
});

async function refreshTikTokAccessToken(tiktokAccount) {
  if (
    !tiktokAccount ||
    !tiktokAccount.authorised ||
    !tiktokAccount.refreshToken
  ) {
    return false;
  }

  const now = Date.now();
  const refreshEarlyMs = 5 * 60 * 1000;

  if (
    tiktokAccount.accessToken &&
    tiktokAccount.accessTokenExpiresAt > now + refreshEarlyMs
  ) {
    return true;
  }

  if (
    tiktokAccount.refreshTokenExpiresAt &&
    tiktokAccount.refreshTokenExpiresAt <= now
  ) {
    tiktokAccount.authorised = false;
    tiktokAccount.accessToken = "";
    tiktokAccount.refreshToken = "";
    tiktokAccount.error =
      "TikTok authorisation has expired. Please reconnect TikTok.";
    return false;
  }

  try {
    const tokenResponse = await fetch(
      "https://open.tiktokapis.com/v2/oauth/token/",
      {
        method: "POST",
        headers: {
          "Content-Type":
            "application/x-www-form-urlencoded;charset=UTF-8"
        },
        body: new URLSearchParams({
          client_key: TIKTOK_CLIENT_KEY,
          client_secret: TIKTOK_CLIENT_SECRET,
          grant_type: "refresh_token",
          refresh_token: tiktokAccount.refreshToken
        }).toString()
      }
    );

    const tokenData = await tokenResponse.json();

    if (!tokenResponse.ok || !tokenData.access_token) {
      throw new Error(
        tokenData.error_description ||
        "TikTok access token could not be refreshed."
      );
    }

    const refreshedAt = Date.now();

    tiktokAccount.accessToken =
      String(tokenData.access_token || "");

    tiktokAccount.refreshToken =
      String(
        tokenData.refresh_token ||
        tiktokAccount.refreshToken
      );

    tiktokAccount.accessTokenExpiresAt =
      refreshedAt +
      Math.max(0, Number(tokenData.expires_in || 0)) * 1000;

    tiktokAccount.refreshTokenExpiresAt =
      refreshedAt +
      Math.max(
        0,
        Number(tokenData.refresh_expires_in || 0)
      ) * 1000;

    tiktokAccount.openId =
      String(tokenData.open_id || tiktokAccount.openId || "");

    tiktokAccount.scopes =
      String(tokenData.scope || "")
        .split(",")
        .map((scope) => scope.trim())
        .filter(Boolean);

    tiktokAccount.error = "";

    return true;
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "TikTok access token could not be refreshed.";

    console.error("TikTok token refresh error:", message);
    tiktokAccount.error = message;

    return false;
  }
}

app.get("/auth/tiktok", (request, response) => {
  if (!TIKTOK_CLIENT_KEY || !TIKTOK_CLIENT_SECRET) {
    return response.status(503).json({
      ok: false,
      error: "TikTok Login Kit is not configured on DavaBridge."
    });
  }

  removeExpiredTikTokStates();
  const state = crypto.randomBytes(32).toString("hex");
  tiktokLoginStates.set(state, {
    createdAt: Date.now(),
    sessionId: request.davabridgeSession.id
  });

  const loginUrl = new URL("https://www.tiktok.com/v2/auth/authorize/");

  loginUrl.searchParams.set("client_key", TIKTOK_CLIENT_KEY);
  loginUrl.searchParams.set("response_type", "code");
  loginUrl.searchParams.set(
    "scope",
    "user.info.basic,user.info.profile"
  );
  loginUrl.searchParams.set("redirect_uri", TIKTOK_REDIRECT_URI);
  loginUrl.searchParams.set("state", state);

  return response.redirect(loginUrl.toString());
});

app.get("/auth/tiktok/callback", async (request, response) => {
  const tiktokAccount =
    platformConnectionFor(request, "tiktok");

  const runtime =
    tiktokRuntimeFor(request);

  const code = String(request.query.code || "");
  const state = String(request.query.state || "");

  removeExpiredTikTokStates();
  const login = tiktokLoginStates.get(state);

  if (
    !code ||
    !state ||
    !login ||
    login.sessionId !== request.davabridgeSession.id
  ) {
    return response.redirect(
      "/?tiktok=error&message=" +
      encodeURIComponent(
        "TikTok login could not be verified for this DavaBridge session."
      )
    );
  }

  console.log("[TikTok callback diagnostic]", {
    codePresent: Boolean(code),
    codeLength: code.length,
    codeHasWhitespace: /\s/.test(code),
    redirectMatchesExpected:
      TIKTOK_REDIRECT_URI ===
      "https://streaming-chat-app-production-a77177aa.up.railway.app/auth/tiktok/callback"
  });
  tiktokLoginStates.delete(state);

  try {
    const tokenResponse = await fetch(
      "https://open.tiktokapis.com/v2/oauth/token/",
      {
        method: "POST",
        headers: {
          "Content-Type":
            "application/x-www-form-urlencoded;charset=UTF-8"
        },
        body: new URLSearchParams({
          client_key: TIKTOK_CLIENT_KEY,
          client_secret: TIKTOK_CLIENT_SECRET,
          code,
          grant_type: "authorization_code",
          redirect_uri: TIKTOK_REDIRECT_URI
        }).toString()
      }
    );

    console.log("[TikTok safe OAuth diagnostic]", {

      clientKeyPresent: Boolean(TIKTOK_CLIENT_KEY),

      clientSecretPresent: Boolean(TIKTOK_CLIENT_SECRET),

      codePresent: Boolean(code),

      codeLength: code.length,

      codeHasWhitespace: /\s/.test(code),

      redirectUriConfigured: Boolean(TIKTOK_REDIRECT_URI),

      redirectUriHasWhitespace: /\s/.test(TIKTOK_REDIRECT_URI),

      tokenHttpStatus: tokenResponse.status

    });

    const tokenData = await tokenResponse.json();

    if (!tokenResponse.ok || !tokenData.access_token) {
      console.error("[TikTok token diagnostic]", {
        httpStatus: tokenResponse.status,
        error: String(tokenData.error || "unknown"),
        errorDescription: String(tokenData.error_description || ""),
        logId: String(tokenData.log_id || "")
      });
      throw new Error(
        tokenData.error_description ||
        "TikTok did not return an access token."
      );
    }

    const profileResponse = await fetch(
      "https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,username",
      {
        headers: {
          Authorization: `Bearer ${tokenData.access_token}`
        }
      }
    );

    const profileData = await profileResponse.json();

    if (!profileResponse.ok) {
      throw new Error("TikTok account details could not be loaded.");
    }

    const user = profileData?.data?.user || {};
    const username = cleanTikTokUsername(user.username);

    if (!username) {
      throw new Error(
        "TikTok did not return the account username."
      );
    }

    Object.assign(tiktokAccount, {
      authorised: true,
      username,
      displayName: repairMojibake(
        user.display_name || username
      ),
      accessToken: String(tokenData.access_token || ""),
      refreshToken: String(tokenData.refresh_token || ""),
      accessTokenExpiresAt:
        Date.now() +
        Math.max(0, Number(tokenData.expires_in || 0)) * 1000,
      refreshTokenExpiresAt:
        Date.now() +
        Math.max(
          0,
          Number(tokenData.refresh_expires_in || 0)
        ) * 1000,
      openId: String(tokenData.open_id || user.open_id || ""),
      scopes: String(tokenData.scope || "")
        .split(",")
        .map((scope) => scope.trim())
        .filter(Boolean),
      error: ""
    });

    await connectTikTok(
      request.davabridgeSession.id,
      null,
      username,
      runtime
    );

    return response.redirect("/?tiktok=connected");

  } catch (error) {

    const message =
      error instanceof Error
        ? error.message
        : "TikTok could not be connected.";

    console.error("TikTok OAuth error:", message);

    tiktokAccount.error = message;

    return response.redirect(
      "/?tiktok=error&message=" +
      encodeURIComponent(message)
    );
  }
});

app.get("/api/tiktok/status", async (request, response) => {
  const tiktokAccount =
    platformConnectionFor(request, "tiktok");

  const runtime =
    tiktokRuntimeFor(request);

  if (tiktokAccount.authorised) {
    await refreshTikTokAccessToken(tiktokAccount);
  }

  response.json({
    ok: true,
    authorised: tiktokAccount.authorised,
    connected: runtime.connected,
    username: runtime.username || tiktokAccount.username,
    displayName: tiktokAccount.displayName,
    status: runtime.connected
      ? `Listening to @${tiktokAccount.username}'s TikTok LIVE`
      : tiktokAccount.authorised
        ? `TikTok connected as @${tiktokAccount.username}`
        : tiktokAccount.error || "Not connected"
  });
});

app.get(["/website", "/website.html"], (request, response, next) => {
  response.sendFile(WEBSITE_FILE, (error) => { if (error) next(error); });
});

app.post("/api/tiktok/disconnect", async (request, response) => {
  const tiktokAccount =
    platformConnectionFor(request, "tiktok");

  const runtime =
    tiktokRuntimeFor(request);

  const token = tiktokAccount.accessToken;

  // Stop this DavaBridge session's TikTok LIVE connection.
  await disconnectTikTok(runtime);

  // Revoke TikTok OAuth access when the user disconnects the account.
  if (token && TIKTOK_CLIENT_KEY && TIKTOK_CLIENT_SECRET) {
    try {
      const revokeResponse = await fetch(
        "https://open.tiktokapis.com/v2/oauth/revoke/",
        {
          method: "POST",
          headers: {
            "Content-Type":
              "application/x-www-form-urlencoded;charset=UTF-8"
          },
          body: new URLSearchParams({
            client_key: TIKTOK_CLIENT_KEY,
            client_secret: TIKTOK_CLIENT_SECRET,
            token
          }).toString()
        }
      );

      if (!revokeResponse.ok) {
        console.warn(
          "TikTok token revocation returned status:",
          revokeResponse.status
        );
      }
    } catch (error) {
      console.warn(
        "TikTok token revocation warning:",
        error instanceof Error ? error.message : error
      );
    }
  }

  // Clear only this DavaBridge session's TikTok account data.
  Object.assign(
    tiktokAccount,
    createEmptyTikTokAccount()
  );

  response.json({
    ok: true,
    authorised: false,
    connected: false,
    status: "TikTok disconnected from DavaBridge."
  });
});

app.get("/tiktokYWbbbcfbUKIVV9cfXgy3jIfYcYiO790t.txt", (request, response) => { response.type("text/plain").send("tiktok-developers-site-verification=YWbbbcfbUKIVV9cfXgy3jIfYcYiO790t"); });
app.use(express.static(DIST_FOLDER));

const websocketServer = new WebSocketServer({
  server,
  path: "/ws"
});

function sessionForWebSocketRequest(request) {
  removeExpiredUserSessions();

  const sessionId = readSignedSessionId(request);

  if (!sessionId) return null;

  const session = activeUserSessions.get(sessionId);

  if (!session || !session.authenticated || session.expiresAt <= Date.now()) {
    return null;
  }

  session.lastSeenAt = Date.now();

  return session;
}

function findSessionByKickUserId(kickUserId) {
  const wantedUserId = String(kickUserId || "");

  if (!wantedUserId) return null;

  for (const session of activeUserSessions.values()) {
    const kickConnection =
      session.platformConnections?.kick;

    if (
      kickConnection?.connected &&
      String(kickConnection.userId || "") === wantedUserId
    ) {
      return session;
    }
  }

  return null;
}

function sendJsonToSession(sessionId, data) {
  const payload = JSON.stringify(data);

  for (const client of websocketServer.clients) {
    if (
      client.readyState === WebSocket.OPEN &&
      client.davabridgeSessionId === sessionId
    ) {
      client.send(payload);
    }
  }
}

function sendJson(socket, data) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(data));
}

function cleanTikTokUsername(value) {
  return cleanText(value)
    .replace(/^https?:\/\/(?:www\.)?tiktok\.com\/@/i, "")
    .replace(/\/live\/?$/i, "")
    .replace(/^@/, "")
    .split(/[/?#]/)[0]
    .trim();
}

// TikTok LIVE runtime is stored per DavaBridge session.

async function disconnectTikTok(runtime) {
  const connection = runtime.connection;
  runtime.connection = null;
  runtime.username = "";
  runtime.connected = false;
  runtime.roomId = "";
  runtime.connectPromise = null;
  if (!connection) return;
  try {
    await connection.disconnect();
  } catch (error) {
    console.warn("TikTok disconnect warning:", error instanceof Error ? error.message : error);
  }
}

async function connectTikTok(sessionId, socket, usernameValue, runtime) {
  if (!runtime) {
    throw new Error(
      "TikTok session runtime is required."
    );
  }

  const emitTikTok = (data) => {
    if (socket && socket.readyState === WebSocket.OPEN) {
      sendJson(socket, data);
      return;
    }

    sendJsonToSession(sessionId, data);
  };

  const username = cleanTikTokUsername(usernameValue);
  if (!username) {
    return emitTikTok({ type: "tiktok_status", connected: false, status: "Enter a TikTok username first." });
  }
  if (!EULER_API_KEY) {
    return emitTikTok({ type: "tiktok_status", connected: false, status: "Euler Stream API key is not configured on the server." });
  }

  if (runtime.connection && runtime.username === username) {
    if (runtime.connectPromise) {
      emitTikTok({ type: "tiktok_status", connected: false, status: `Connecting to @${username}'s TikTok LIVE...` });
      await runtime.connectPromise.catch(() => {});
    }

    if (runtime.connected && runtime.connection) {
      return emitTikTok({
        type: "tiktok_status",
        connected: true,
        username: runtime.username,
        roomId: runtime.roomId,
        status: `Listening to @${runtime.username}'s TikTok LIVE`,
      });
    }
  }

  if (runtime.connection) await disconnectTikTok(runtime);

  emitTikTok({ type: "tiktok_status", connected: false, status: `Connecting to @${username}'s TikTok LIVE...` });

  const connection = new TikTokLiveConnection(username, {
    processInitialData: false,
    enableExtendedGiftInfo: true,
  });

  runtime.connection = connection;
  runtime.username = username;
  runtime.connected = false;
  runtime.roomId = "";

  connection.on(WebcastEvent.CHAT, (data) => {
    if (runtime.connection !== connection) return;
    const text = repairMojibake(data?.content || data?.comment);
    if (!text) return;
    const chatUsername = safeUsername(
      data?.user?.displayId || data?.user?.uniqueId || data?.user?.nickname || data?.user?.userId,
      "TikTok viewer"
    );
    sendJsonToSession(sessionId, {
      type: "chat_message",
      message: {
        id: `tiktok-${data?.msgId || Date.now()}-${Math.random().toString(36).slice(2)}`,
        platform: "TikTok",
        username: chatUsername,
        text,
      },
    });
  });

  connection.on(WebcastEvent.MEMBER, (data) => {
    if (runtime.connection !== connection) return;
    sendJsonToSession(sessionId, {
      type: "tiktok_join",
      username: safeUsername(data?.user?.displayId || data?.user?.uniqueId || data?.user?.nickname || data?.user?.userId, "TikTok viewer"),
    });
  });

  connection.on(WebcastEvent.LIKE, (data) => {
    if (runtime.connection !== connection) return;
    sendJsonToSession(sessionId, {
      type: "tiktok_like",
      username: safeUsername(data?.user?.displayId || data?.user?.uniqueId || data?.user?.nickname || data?.user?.userId, "TikTok viewer"),
      count: Number(data?.count ?? 0),
      total: Number(data?.total ?? 0),
    });
  });
  connection.on(WebcastEvent.FOLLOW, (data) => {
    if (runtime.connection !== connection) return;
    sendJsonToSession(sessionId, {
      type: "tiktok_follow",
      username: safeUsername(
        data?.user?.displayId ||
        data?.user?.uniqueId ||
        data?.user?.nickname ||
        data?.user?.userId,
        "TikTok viewer"
      ),
    });
  });


  connection.on(WebcastEvent.ROOM_USER, (data) => {
    if (runtime.connection !== connection) return;
    sendJsonToSession(sessionId, { type: "tiktok_viewers", viewers: Number(data?.total ?? 0) });
  });

  connection.on(WebcastEvent.GIFT, (data) => {
    if (runtime.connection !== connection) return;

    const isStreakGift = Number(data?.gift?.type ?? data?.giftDetails?.type ?? 0) === 1;
    const repeatEnded = Number(data?.repeatEnd ?? 0) === 1;
    if (isStreakGift && !repeatEnded) return;

    const giftName = repairMojibake(
      data?.gift?.name ||
      data?.giftDetails?.giftName ||
      data?.extendedGiftInfo?.name ||
      data?.giftName
    ) || "TikTok gift";

    if (process.env.NODE_ENV !== "production") {
      console.log("DavaBridge TikTok gift received:", {
        giftId: data?.giftId,
        giftName,
        count: Math.max(1, Number(data?.repeatCount ?? 1))
      });
    }

    sendJsonToSession(sessionId, {
      type: "tiktok_gift",
      username: safeUsername(
        data?.user?.displayId ||
        data?.user?.uniqueId ||
        data?.user?.nickname ||
        data?.user?.userId,
        "TikTok viewer"
      ),
      giftName,
      count: Math.max(1, Number(data?.repeatCount ?? 1)),
    });
  });

  connection.on(WebcastEvent.DISCONNECTED, () => {
    if (runtime.connection !== connection) return;
    runtime.connected = false;
    runtime.roomId = "";
    sendJsonToSession(sessionId, { type: "tiktok_status", connected: false, status: `Disconnected from @${username}'s TikTok LIVE.` });
  });

  connection.on(WebcastEvent.STREAM_END, () => {
    if (runtime.connection !== connection) return;
    runtime.connected = false;
    runtime.roomId = "";
    sendJsonToSession(sessionId, { type: "tiktok_status", connected: false, status: `@${username}'s TikTok LIVE has ended.` });
  });

  connection.on(WebcastEvent.ERROR, (error) => {
    if (runtime.connection !== connection) return;
    sendJsonToSession(sessionId, {
      type: "tiktok_status",
      connected: false,
      status: error instanceof Error ? `TikTok error: ${repairMojibake(error.message)}` : "TikTok connection error.",
    });
  });

  runtime.connectPromise = connection.connect();

  try {
    const state = await runtime.connectPromise;
    if (runtime.connection !== connection) {
      await connection.disconnect().catch(() => {});
      return;
    }

    runtime.connected = true;
    runtime.roomId = String(state?.roomId || connection.roomId || "");
    sendJsonToSession(sessionId, {
      type: "tiktok_status",
      connected: true,
      username,
      roomId: runtime.roomId,
      status: `Listening to @${username}'s TikTok LIVE`,
    });
  } catch (error) {
    if (runtime.connection === connection) {
      runtime.connection = null;
      runtime.username = "";
      runtime.connected = false;
      runtime.roomId = "";
    }
    const details = error instanceof Error ? repairMojibake(error.message) : "Could not connect to TikTok.";
    console.error(`TikTok connection failed for @${username}:`, details);
    emitTikTok({
      type: "tiktok_status",
      connected: false,
      status: `Could not connect to @${username}. Make sure the account is currently LIVE.`,
      details,
    });
    try {
      await connection.disconnect();
    } catch {}
  } finally {
    if (runtime.connectPromise) runtime.connectPromise = null;
  }
}

websocketServer.on("connection", (socket, request) => {
  const session = sessionForWebSocketRequest(request);

  if (!session) {
    sendJson(socket, {
      type: "server_error",
      message: "A valid DavaBridge session is required."
    });
    socket.close(1008, "DavaBridge session required");
    return;
  }

  socket.davabridgeSessionId = session.id;
  socket.davabridgeUserId = session.userId;

  const facebookConnection =
    ensurePlatformConnections(session).facebook;

  const facebookRuntime =
    facebookRuntimeForSession(session);

  const tiktokRuntime =
    tiktokRuntimeForSession(session);

  sendJson(socket, { type: "server_status", connected: true, status: "Connected to the DavaBridge server." });

  if (tiktokRuntime.connection && tiktokRuntime.connected) {
    sendJson(socket, {
      type: "tiktok_status",
      connected: true,
      username: tiktokRuntime.username,
      roomId: tiktokRuntime.roomId,
      status: `Listening to @${tiktokRuntime.username}'s TikTok LIVE`,
    });
  }

  if (facebookConnection.connected) {
    sendJson(socket, {
      type: "facebook_status",
      connected: true,
      live: Boolean(facebookRuntime.currentLiveId),
      status: facebookRuntime.currentLiveId ? "Listening for Facebook Live comments" : `Facebook connected as ${facebookConnection.userName || "Facebook user"}.`,
    });
    startFacebookPolling(request.davabridgeSession.id, facebookConnection, facebookRuntimeFor(request));
  }

  socket.on("message", async (rawMessage) => {
    if (
      !session.authenticated ||
      session.expiresAt <= Date.now() ||
      activeUserSessions.get(session.id) !== session
    ) {
      socket.close(1008, "Session expired or unauthorised");
      return;
    }
    try {
      const command = JSON.parse(rawMessage.toString());
      if (command.type === "connect_tiktok") return await connectTikTok(session.id, socket, command.username, tiktokRuntime);
      if (command.type === "disconnect_tiktok") {
        await disconnectTikTok(tiktokRuntime);
        sendJsonToSession(session.id, { type: "tiktok_status", connected: false, status: "TikTok disconnected." });
        return;
      }
      if (command.type === "send_tiktok_message") {
        return sendJson(socket, {
          type: "tiktok_send_status",
          sent: false,
          status: "Incoming TikTok chat is working. Sending replies requires Premium.",
        });
      }
      if (command.type === "refresh_facebook") {
        await pollFacebookComments(session.id, facebookConnection, facebookRuntime);
        return sendJson(socket, { type: "facebook_status", connected: facebookConnection.connected, live: Boolean(facebookRuntime.currentLiveId), status: facebookRuntime.currentLiveId ? "Listening for Facebook Live comments" : "Facebook Live check completed." });
      }
      if (command.type === "ping") return sendJson(socket, { type: "pong", timestamp: Date.now() });
      sendJson(socket, { type: "server_error", message: "Unknown DavaBridge command." });
    } catch (error) {
      console.error("WebSocket message error:", error);
      sendJson(socket, { type: "server_error", message: "The DavaBridge server could not read that command." });
    }
  });

  socket.on("close", () => {
    console.log("DavaBridge browser disconnected; keeping the TikTok LIVE connection running.");
  });
  socket.on("error", (error) => console.error("DavaBridge WebSocket error:", error));
});

app.get("/terms.html", (request, response, next) => {
  response.sendFile(path.join(DIST_FOLDER, "terms.html"), (error) => { if (error) next(error); });
});

app.use((request, response, next) => {
  if (request.path.startsWith("/api/") || request.path.startsWith("/auth/")) return next();
  response.sendFile(path.join(DIST_FOLDER, "index.html"), (error) => { if (error) next(error); });
});

app.use((request, response) => response.status(404).json({ ok: false, error: "DavaBridge route not found." }));

app.use((error, request, response, next) => {
  console.error("DavaBridge server error:", error);
  if (response.headersSent) return next(error);
  response.status(500).json({ ok: false, error: "DavaBridge server error." });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`DavaBridge server is running on port ${PORT}`);
  // Facebook polling starts per authenticated DavaBridge session.
});














































































