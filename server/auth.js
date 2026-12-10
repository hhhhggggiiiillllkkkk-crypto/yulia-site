import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { HttpError, createMutex, writeFileAtomic } from "./utils.js";

const COOKIE_NAME = "yulia_admin_session";
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 };
const SCRYPT_KEY_LEN = 64;
const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_RATE_WINDOW_MS = 5 * 60 * 1000;
const DEFAULT_RATE_MAX = 10;
const MAX_TRACKED_IPS = 10_000;
const MAX_REVOKED_JTIS = 50_000;

export const LOGIN_MIN_LEN = 3;
export const LOGIN_MAX_LEN = 64;
export const PASSWORD_MIN_LEN = 8;
export const PASSWORD_MAX_LEN = 128;

/**
 * Computes an async scrypt key derivation with N=16384, r=8, p=1.
 * @param {string} secret
 * @param {string} salt
 * @param {number} [keyLen]
 * @returns {Promise<Buffer>}
 */
export function scryptAsync(secret, salt, keyLen = SCRYPT_KEY_LEN) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(secret, salt, keyLen, SCRYPT_PARAMS, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

/**
 * Validates and normalizes an administrator login.
 * @param {unknown} rawLogin
 * @returns {string}
 */
export function validateLoginFormat(rawLogin) {
  if (typeof rawLogin !== "string") {
    throw new HttpError(400, `Логин должен содержать от ${LOGIN_MIN_LEN} до ${LOGIN_MAX_LEN} символов`);
  }
  const trimmed = rawLogin.trim();
  if (trimmed.length < LOGIN_MIN_LEN || trimmed.length > LOGIN_MAX_LEN) {
    throw new HttpError(400, `Логин должен содержать от ${LOGIN_MIN_LEN} до ${LOGIN_MAX_LEN} символов`);
  }
  if (/[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new HttpError(400, "Логин содержит недопустимые управляющие символы");
  }
  return trimmed;
}

/**
 * Validates an administrator password.
 * @param {unknown} rawPassword
 * @returns {string}
 */
export function validatePasswordFormat(rawPassword) {
  if (typeof rawPassword !== "string") {
    throw new HttpError(400, `Пароль должен содержать от ${PASSWORD_MIN_LEN} до ${PASSWORD_MAX_LEN} символов`);
  }
  if (rawPassword.length < PASSWORD_MIN_LEN || rawPassword.length > PASSWORD_MAX_LEN) {
    throw new HttpError(400, `Пароль должен содержать от ${PASSWORD_MIN_LEN} до ${PASSWORD_MAX_LEN} символов`);
  }
  if (rawPassword.includes("\0")) {
    throw new HttpError(400, "Пароль содержит недопустимые символы");
  }
  return rawPassword;
}

/**
 * Hashes and saves credentials into admin-auth.json with strict permissions (0o700 dir / 0o600 file).
 * Always rotates sessionSecret to invalidate prior sessions.
 * @param {object} params
 * @param {string} params.authFilePath
 * @param {string} params.login
 * @param {string} params.password
 * @param {"env" | "bootstrap" | "admin" | "cli"} [params.source]
 */
export async function writeAuthCredentials({ authFilePath, login, password, source = "cli" }) {
  const validLogin = validateLoginFormat(login);
  const validPassword = validatePasswordFormat(password);
  const dataDir = path.dirname(authFilePath);

  await fsp.mkdir(dataDir, { recursive: true, mode: 0o700 });
  await fsp.chmod(dataDir, 0o700).catch(() => {});

  const loginSalt = crypto.randomBytes(16).toString("hex");
  const passwordSalt = crypto.randomBytes(16).toString("hex");
  const [loginHashBuf, passwordHashBuf] = await Promise.all([
    scryptAsync(validLogin, loginSalt),
    scryptAsync(validPassword, passwordSalt),
  ]);

  const record = {
    version: 2,
    loginSalt,
    loginHash: loginHashBuf.toString("hex"),
    passwordSalt,
    passwordHash: passwordHashBuf.toString("hex"),
    sessionSecret: crypto.randomBytes(32).toString("hex"),
    source,
    updatedAt: new Date().toISOString(),
  };

  await writeFileAtomic(authFilePath, JSON.stringify(record, null, 2) + "\n", { mode: 0o600 });
  return record;
}

/**
 * Normalizes IPv4, IPv4-mapped IPv6 (::ffff:), and IPv6 addresses to a /64 prefix.
 * @param {string | undefined} rawIp
 * @returns {string}
 */
export function normalizeIp(rawIp) {
  let ip = String(rawIp || "").trim().split("%")[0].toLowerCase();
  if (!ip) return "unknown";

  if (net.isIPv4(ip)) {
    return ip;
  }

  if (ip.startsWith("::ffff:")) {
    const mapped = ip.slice(7);
    if (net.isIPv4(mapped)) {
      return mapped;
    }
  }

  if (!net.isIPv6(ip)) {
    return ip;
  }

  const expandParts = (list) => {
    const out = [];
    for (const part of list) {
      if (!part) continue;
      if (part.includes(".")) {
        const octets = part.split(".").map((n) => Number(n));
        if (octets.length === 4 && octets.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
          out.push(((octets[0] << 8) | octets[1]).toString(16).padStart(4, "0"));
          out.push(((octets[2] << 8) | octets[3]).toString(16).padStart(4, "0"));
          continue;
        }
      }
      out.push(part.padStart(4, "0"));
    }
    return out;
  };

  let hextets;
  if (ip.includes("::")) {
    const [leftRaw, rightRaw] = ip.split("::");
    const left = expandParts(leftRaw ? leftRaw.split(":") : []);
    const right = expandParts(rightRaw ? rightRaw.split(":") : []);
    const missing = Math.max(0, 8 - left.length - right.length);
    hextets = [...left, ...new Array(missing).fill("0000"), ...right];
  } else {
    hextets = expandParts(ip.split(":"));
  }

  if (hextets.length < 4) {
    return ip;
  }
  return `${hextets[0]}:${hextets[1]}:${hextets[2]}:${hextets[3]}::/64`;
}

function isValidAuthRecord(parsed) {
  return Boolean(
    parsed &&
      typeof parsed === "object" &&
      typeof parsed.loginHash === "string" &&
      parsed.loginHash.length >= 32 &&
      typeof parsed.loginSalt === "string" &&
      parsed.loginSalt.length >= 16 &&
      typeof parsed.passwordHash === "string" &&
      parsed.passwordHash.length >= 32 &&
      typeof parsed.passwordSalt === "string" &&
      parsed.passwordSalt.length >= 16 &&
      typeof parsed.sessionSecret === "string" &&
      parsed.sessionSecret.length >= 32
  );
}

/**
 * Creates the authentication, CSRF, rate-limit, and session manager backed by admin-auth.json.
 * @param {object} options
 * @param {string} options.authFilePath
 * @param {string} [options.adminLogin]
 * @param {string} [options.adminPassword]
 * @param {boolean} [options.trustProxy]
 * @param {number} [options.sessionTtlMs]
 * @param {number} [options.rateLimitWindowMs]
 * @param {number} [options.rateLimitMax]
 * @param {number} [options.globalRateLimitMax]
 */
export function createAuthManager(options) {
  const {
    authFilePath,
    adminLogin,
    adminPassword,
    trustProxy = process.env.TRUST_PROXY === "1",
    sessionTtlMs = DEFAULT_SESSION_TTL_MS,
    rateLimitWindowMs = DEFAULT_RATE_WINDOW_MS,
    rateLimitMax = DEFAULT_RATE_MAX,
    globalRateLimitMax = Math.max(rateLimitMax * 5, 50),
  } = options;

  const withLock = createMutex();
  const failedAttempts = new Map();
  let globalFailures = [];
  const revokedJtis = new Map();
  let authState = null;

  const initPromise = loadOrInitAuth();

  async function loadOrInitAuth() {
    const dataDir = path.dirname(authFilePath);
    await fsp.mkdir(dataDir, { recursive: true, mode: 0o700 });
    await fsp.chmod(dataDir, 0o700).catch(() => {});

    const rawEnvLogin = adminLogin !== undefined ? adminLogin : process.env.ADMIN_LOGIN;
    const rawEnvPass = adminPassword !== undefined ? adminPassword : process.env.ADMIN_PASSWORD;
    const hasEnvLogin = typeof rawEnvLogin === "string" && rawEnvLogin.trim().length > 0;
    const hasEnvPass = typeof rawEnvPass === "string" && rawEnvPass.length > 0;

    if (hasEnvLogin !== hasEnvPass) {
      throw new Error(
        "Необходимо указать одновременно оба параметра ADMIN_LOGIN и ADMIN_PASSWORD (либо не задавать их оба для одноразовой инициализации)."
      );
    }

    let existing = null;
    if (fs.existsSync(authFilePath)) {
      try {
        const raw = await fsp.readFile(authFilePath, "utf8");
        const parsed = JSON.parse(raw);
        if (isValidAuthRecord(parsed)) {
          existing = parsed;
        }
      } catch {
        existing = null;
      }
    }

    if (existing) {
      await fsp.chmod(authFilePath, 0o600).catch(() => {});
      if (existing.source === "bootstrap" && hasEnvLogin && hasEnvPass) {
        authState = await writeAuthCredentials({
          authFilePath,
          login: rawEnvLogin,
          password: rawEnvPass,
          source: "env",
        });
        return authState;
      }
      authState = existing;
      return authState;
    }

    if (hasEnvLogin && hasEnvPass) {
      authState = await writeAuthCredentials({
        authFilePath,
        login: rawEnvLogin,
        password: rawEnvPass,
        source: "env",
      });
      return authState;
    }

    const bootstrapLogin = `admin-${crypto.randomBytes(3).toString("hex")}`;
    const bootstrapPassword = crypto.randomBytes(12).toString("base64url");
    authState = await writeAuthCredentials({
      authFilePath,
      login: bootstrapLogin,
      password: bootstrapPassword,
      source: "bootstrap",
    });

    console.log("[studio-yulia] Сгенерированы одноразовые стартовые данные администратора (показываются один раз):");
    console.log(`[studio-yulia]   Логин:  ${bootstrapLogin}`);
    console.log(`[studio-yulia]   Пароль: ${bootstrapPassword}`);
    console.log("[studio-yulia] Смените их в настройках кабинета или командой: npm run set-credentials");

    return authState;
  }

  async function ready() {
    await initPromise;
  }

  async function verifyCredentials(login, password, state = authState) {
    const candidateLogin = typeof login === "string" ? login.trim() : "";
    const candidatePass = typeof password === "string" ? password : "";

    const expectedLogin = Buffer.from(state.loginHash, "hex");
    const expectedPass = Buffer.from(state.passwordHash, "hex");

    // Always run scrypt on both login and password to avoid leaking login existence via timing.
    const [actualLogin, actualPass] = await Promise.all([
      scryptAsync(candidateLogin, state.loginSalt, expectedLogin.length),
      scryptAsync(candidatePass, state.passwordSalt, expectedPass.length),
    ]);

    const loginOk =
      candidateLogin.length > 0 &&
      actualLogin.length === expectedLogin.length &&
      crypto.timingSafeEqual(actualLogin, expectedLogin);
    const passOk =
      candidatePass.length > 0 &&
      actualPass.length === expectedPass.length &&
      crypto.timingSafeEqual(actualPass, expectedPass);

    return loginOk && passOk;
  }

  async function verifyPasswordOnly(password, state = authState) {
    const candidatePass = typeof password === "string" ? password : "";
    const expectedPass = Buffer.from(state.passwordHash, "hex");
    // Run dummy scrypt alongside password scrypt for consistent work factor.
    const [, actualPass] = await Promise.all([
      scryptAsync("dummy-timing-check", state.loginSalt, SCRYPT_KEY_LEN),
      scryptAsync(candidatePass, state.passwordSalt, expectedPass.length),
    ]);
    return (
      candidatePass.length > 0 &&
      actualPass.length === expectedPass.length &&
      crypto.timingSafeEqual(actualPass, expectedPass)
    );
  }

  function pruneRevokedJtis(now = Date.now()) {
    for (const [jti, exp] of revokedJtis.entries()) {
      if (exp <= now) {
        revokedJtis.delete(jti);
      }
    }
    while (revokedJtis.size > MAX_REVOKED_JTIS) {
      const oldestKey = revokedJtis.keys().next().value;
      if (!oldestKey) break;
      revokedJtis.delete(oldestKey);
    }
  }

  function signToken(iat = Date.now()) {
    const payload = {
      iat,
      exp: iat + sessionTtlMs,
      jti: crypto.randomBytes(16).toString("hex"),
      csrf: crypto.randomBytes(16).toString("hex"),
    };
    const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    const sig = crypto
      .createHmac("sha256", authState.sessionSecret)
      .update(payloadB64)
      .digest("base64url");
    return { token: `${payloadB64}.${sig}`, payload };
  }

  function verifyToken(token) {
    if (!authState || typeof token !== "string" || !token.includes(".")) return null;
    const parts = token.split(".");
    if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
    const [payloadB64, sigB64] = parts;

    const expectedSig = crypto
      .createHmac("sha256", authState.sessionSecret)
      .update(payloadB64)
      .digest();
    let actualSig;
    try {
      actualSig = Buffer.from(sigB64, "base64url");
    } catch {
      return null;
    }

    if (actualSig.length !== expectedSig.length) return null;
    if (!crypto.timingSafeEqual(actualSig, expectedSig)) return null;

    try {
      const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
      const now = Date.now();
      if (
        !payload ||
        typeof payload.exp !== "number" ||
        payload.exp <= now ||
        typeof payload.jti !== "string" ||
        payload.jti.length === 0 ||
        typeof payload.csrf !== "string" ||
        payload.csrf.length === 0
      ) {
        return null;
      }
      pruneRevokedJtis(now);
      if (revokedJtis.has(payload.jti)) {
        return null;
      }
      return payload;
    } catch {
      return null;
    }
  }

  function parseCookies(req) {
    const raw = req.headers.cookie;
    if (!raw || typeof raw !== "string") return {};
    const out = {};
    for (const part of raw.split(";")) {
      const eqIdx = part.indexOf("=");
      if (eqIdx <= 0) continue;
      const key = part.slice(0, eqIdx).trim();
      const val = part.slice(eqIdx + 1).trim();
      if (key) {
        try {
          out[key] = decodeURIComponent(val);
        } catch {
          out[key] = val;
        }
      }
    }
    return out;
  }

  function getSession(req) {
    const cookies = parseCookies(req);
    return verifyToken(cookies[COOKIE_NAME]);
  }

  function isAuthenticated(req) {
    return Boolean(getSession(req));
  }

  function isSecureRequest(req) {
    if (req.socket?.encrypted) return true;
    if (!trustProxy) return false;
    const forwardedProto = String(req.headers["x-forwarded-proto"] || "")
      .split(",")[0]
      .trim()
      .toLowerCase();
    return forwardedProto === "https";
  }

  function buildSessionCookie(req, token, maxAgeSec) {
    const parts = [
      `${COOKIE_NAME}=${encodeURIComponent(token)}`,
      "HttpOnly",
      "SameSite=Strict",
      "Path=/",
      `Max-Age=${maxAgeSec}`,
    ];
    if (maxAgeSec === 0) {
      parts.push("Expires=Thu, 01 Jan 1970 00:00:00 GMT");
    }
    if (isSecureRequest(req)) {
      parts.push("Secure");
    }
    return parts.join("; ");
  }

  function getClientIp(req) {
    if (trustProxy) {
      const xff = req.headers["x-forwarded-for"];
      if (typeof xff === "string" && xff.trim().length > 0) {
        const first = xff.split(",")[0].trim();
        if (first) return normalizeIp(first);
      }
    }
    return normalizeIp(req.socket?.remoteAddress || "unknown");
  }

  function pruneWindow(timestamps, now) {
    const cutoff = now - rateLimitWindowMs;
    let firstValid = 0;
    while (firstValid < timestamps.length && timestamps[firstValid] <= cutoff) {
      firstValid++;
    }
    return firstValid > 0 ? timestamps.slice(firstValid) : timestamps;
  }

  function checkRateLimit(ip) {
    const now = Date.now();

    globalFailures = pruneWindow(globalFailures, now);
    if (globalFailures.length >= globalRateLimitMax) {
      const retryAfterMs = Math.max(1000, globalFailures[0] + rateLimitWindowMs - now);
      throw new HttpError(429, "Слишком много попыток входа. Попробуйте позже.", {
        retryAfterSec: Math.ceil(retryAfterMs / 1000),
      });
    }

    const list = pruneWindow(failedAttempts.get(ip) || [], now);
    if (list.length === 0) {
      failedAttempts.delete(ip);
      return;
    }
    failedAttempts.set(ip, list);
    if (list.length >= rateLimitMax) {
      const retryAfterMs = Math.max(1000, list[0] + rateLimitWindowMs - now);
      throw new HttpError(429, "Слишком много попыток входа. Попробуйте позже.", {
        retryAfterSec: Math.ceil(retryAfterMs / 1000),
      });
    }
  }

  function recordFailure(ip) {
    const now = Date.now();
    globalFailures = pruneWindow(globalFailures, now);
    globalFailures.push(now);

    const list = pruneWindow(failedAttempts.get(ip) || [], now);
    list.push(now);
    failedAttempts.set(ip, list);

    if (failedAttempts.size >= MAX_TRACKED_IPS) {
      for (const [key, times] of failedAttempts.entries()) {
        const cleaned = pruneWindow(times, now);
        if (cleaned.length === 0) failedAttempts.delete(key);
        else failedAttempts.set(key, cleaned);
      }
      while (failedAttempts.size > MAX_TRACKED_IPS) {
        const oldestKey = failedAttempts.keys().next().value;
        if (oldestKey === undefined) break;
        failedAttempts.delete(oldestKey);
      }
    }
  }

  function clearFailures(ip) {
    failedAttempts.delete(ip);
  }

  function assertSameOrigin(req) {
    const hostHeader = String(req.headers.host || "").trim().toLowerCase();
    const originHeader = req.headers.origin;
    const refererHeader = req.headers.referer;

    if (originHeader !== undefined) {
      if (!hostHeader || originHeader === "null") {
        throw new HttpError(403, "Недопустимый заголовок Origin");
      }
      let parsed;
      try {
        parsed = new URL(String(originHeader));
      } catch {
        throw new HttpError(403, "Недопустимый заголовок Origin");
      }
      if (parsed.host.toLowerCase() !== hostHeader) {
        throw new HttpError(403, "Запрос с чужого Origin запрещён");
      }
      return;
    }

    if (refererHeader !== undefined) {
      if (!hostHeader) {
        throw new HttpError(403, "Недопустимый заголовок Referer");
      }
      let parsed;
      try {
        parsed = new URL(String(refererHeader));
      } catch {
        throw new HttpError(403, "Недопустимый заголовок Referer");
      }
      if (parsed.host.toLowerCase() !== hostHeader) {
        throw new HttpError(403, "Запрос с чужого Referer запрещён");
      }
    }
  }

  function verifyCsrfHeader(req, session) {
    const headerVal = req.headers["x-csrf-token"];
    if (typeof headerVal !== "string" || headerVal.length === 0) {
      throw new HttpError(403, "Отсутствует заголовок X-CSRF-Token");
    }
    const actual = Buffer.from(headerVal, "utf8");
    const expected = Buffer.from(session.csrf, "utf8");
    if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
      throw new HttpError(403, "Недействительный X-CSRF-Token");
    }
  }

  async function getStatus(req) {
    await ready();
    const session = getSession(req);
    if (!session) {
      return { authenticated: false };
    }
    return {
      authenticated: true,
      csrfToken: session.csrf,
    };
  }

  async function login(req, loginInput, passwordInput) {
    await ready();
    const ip = getClientIp(req);
    checkRateLimit(ip);

    const trimmedLogin = typeof loginInput === "string" ? loginInput.trim() : "";
    const rawPass = typeof passwordInput === "string" ? passwordInput : "";
    if (!trimmedLogin || !rawPass) {
      throw new HttpError(400, "Введите логин и пароль");
    }
    if (trimmedLogin.length > 256 || rawPass.length > 512) {
      throw new HttpError(400, "Превышена допустимая длина логина или пароля");
    }

    const ok = await verifyCredentials(trimmedLogin, rawPass);
    if (!ok) {
      recordFailure(ip);
      throw new HttpError(401, "Неверный логин или пароль");
    }

    clearFailures(ip);
    const { token, payload } = signToken();
    const cookie = buildSessionCookie(req, token, Math.floor(sessionTtlMs / 1000));
    return {
      cookie,
      body: {
        ok: true,
        authenticated: true,
        csrfToken: payload.csrf,
      },
    };
  }

  async function logout(req) {
    await ready();
    const session = requireAuth(req, { requireCsrf: true });
    pruneRevokedJtis();
    revokedJtis.set(session.jti, session.exp);
    return {
      cookie: buildSessionCookie(req, "", 0),
      body: { ok: true },
    };
  }

  async function changeCredentials(req, payload) {
    await ready();
    const ip = getClientIp(req);
    checkRateLimit(ip);

    const {
      currentLogin,
      currentPassword,
      newLogin,
      newPassword,
      requireCurrentLogin = true,
    } = payload || {};

    if (typeof currentPassword !== "string" || currentPassword.length === 0) {
      throw new HttpError(400, "Укажите текущий пароль");
    }

    const hasCurrentLogin = typeof currentLogin === "string" && currentLogin.trim().length > 0;
    if (requireCurrentLogin && !hasCurrentLogin) {
      throw new HttpError(400, "Укажите текущий логин");
    }

    const hasNewLogin = typeof newLogin === "string" && newLogin.trim().length > 0;
    const hasNewPass = typeof newPassword === "string" && newPassword.length > 0;
    if (!hasNewLogin && !hasNewPass) {
      throw new HttpError(400, "Укажите новый логин и/или новый пароль");
    }

    const validatedNewLogin = hasNewLogin ? validateLoginFormat(newLogin) : null;
    const validatedNewPassword = hasNewPass ? validatePasswordFormat(newPassword) : null;

    return withLock(async () => {
      const currentValid = hasCurrentLogin
        ? await verifyCredentials(currentLogin, currentPassword)
        : await verifyPasswordOnly(currentPassword);

      if (!currentValid) {
        recordFailure(ip);
        throw new HttpError(
          400,
          hasCurrentLogin ? "Текущий логин или пароль указаны неверно" : "Текущий пароль указан неверно"
        );
      }

      clearFailures(ip);

      let loginSalt = authState.loginSalt;
      let loginHash = authState.loginHash;
      if (validatedNewLogin !== null) {
        loginSalt = crypto.randomBytes(16).toString("hex");
        loginHash = (await scryptAsync(validatedNewLogin, loginSalt)).toString("hex");
      }

      let passwordSalt = authState.passwordSalt;
      let passwordHash = authState.passwordHash;
      if (validatedNewPassword !== null) {
        passwordSalt = crypto.randomBytes(16).toString("hex");
        passwordHash = (await scryptAsync(validatedNewPassword, passwordSalt)).toString("hex");
      }

      const nextState = {
        version: 2,
        loginSalt,
        loginHash,
        passwordSalt,
        passwordHash,
        sessionSecret: crypto.randomBytes(32).toString("hex"),
        source: "admin",
        updatedAt: new Date().toISOString(),
      };

      await writeFileAtomic(authFilePath, JSON.stringify(nextState, null, 2) + "\n", { mode: 0o600 });
      authState = nextState;

      const { token, payload: tokenPayload } = signToken();
      const cookie = buildSessionCookie(req, token, Math.floor(sessionTtlMs / 1000));
      return {
        cookie,
        body: {
          ok: true,
          csrfToken: tokenPayload.csrf,
        },
      };
    });
  }

  function requireAuth(req, { requireCsrf = false } = {}) {
    const session = getSession(req);
    if (!session) {
      throw new HttpError(401, "Требуется авторизация");
    }
    if (requireCsrf) {
      verifyCsrfHeader(req, session);
    }
    return session;
  }

  return {
    ready,
    getStatus,
    login,
    logout,
    changeCredentials,
    isAuthenticated,
    requireAuth,
    assertSameOrigin,
  };
}
