export async function findDavaBridgeAccount(databasePool, email) {
  if (!databasePool) {
    throw new Error("PostgreSQL is required for permanent accounts.");
  }

  const normalizedEmail = String(email || "").trim().toLowerCase();

  if (!normalizedEmail || normalizedEmail.length > 254) {
    throw new Error("A valid account email is required.");
  }

  const result = await databasePool.query(
    "SELECT id, email, password_hash, created_at FROM davabridge_users WHERE LOWER(email) = $1 LIMIT 1",
    [normalizedEmail]
  );

  return result.rows[0] || null;
}

export async function registerDavaBridgeAccount(databasePool, email, passwordHash) {
  if (!databasePool) throw new Error("PostgreSQL is required.");

  const normalizedEmail = String(email || "").trim().toLowerCase();

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail) || normalizedEmail.length > 254) {
    throw new Error("Enter a valid email address.");
  }

  if (typeof passwordHash !== "string" || !/^scrypt:[a-f0-9]{64}:[a-f0-9]{128}$/.test(passwordHash)) {
    throw new Error("A secure password hash is required.");
  }

  const crypto = await import("node:crypto");
  const result = await databasePool.query(
    "INSERT INTO davabridge_users (id, email, password_hash) VALUES ($1, $2, $3) RETURNING id, email, created_at",
    [crypto.randomUUID(), normalizedEmail, passwordHash]
  );

  return result.rows[0];
}
export async function authenticateDavaBridgeAccount(pool, email, password) {
  if (typeof password !== "string" || password.length > 200) {
    return null;
  }

  const { verifyAccountPassword } = await import("./account-password.js");

  const account = await findDavaBridgeAccount(pool, email);

  if (!account?.password_hash) return null;

  const valid = await verifyAccountPassword(
    password,
    account.password_hash
  );

  if (!valid) return null;

  return {
    id: account.id,
    email: account.email
  };
}