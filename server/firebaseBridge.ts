import crypto from 'node:crypto';
import type { Request } from 'express';
import {
  getEffectivePermissions,
  hasPermission as checkPermission,
  normalizeStaffRole,
  ROLE_DEFINITIONS,
} from '../src/config/permissions.ts';
import type { PermissionAction, StaffAccountRole } from '../src/types.ts';

export const FIREBASE_PROJECT_ID =
  process.env.VITE_FIREBASE_PROJECT_ID ||
  process.env.FIREBASE_PROJECT_ID ||
  'resortdesk-mykonos';

const FIREBASE_PROJECT_NUMBER =
  (process.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '161756443258').trim();

const FIRESTORE_BASE_URL = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
  FIREBASE_PROJECT_ID
)}/databases/(default)/documents`;

const SECURE_TOKEN_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
const APP_CHECK_JWKS_URL = 'https://firebaseappcheck.googleapis.com/v1/jwks';

const BOOTSTRAPPED_ADMIN_UIDS = new Set<string>([
  'hHUxZag1vXW1NnxYwe34iHodPqf2',
]);

export class ServerHttpError extends Error {
  status: number;
  code: string;
  details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface AuthTimingMetrics {
  authTotalMs: number;
  tokenVerifyMs: number;
  staffLookupMs: number;
  staffCacheHit: boolean;
}

export interface AuthenticatedStaffContext {
  uid: string;
  email: string;
  fullName: string;
  role: StaffAccountRole;
  permissions: PermissionAction[];
  idToken: string;
  appCheckVerified: boolean;
  authMetrics?: AuthTimingMetrics;
}

interface CertCache {
  certs: Record<string, string>;
  expiresAtMs: number;
  fetchedAtMs: number;
}

let certCache: CertCache | null = null;

interface JwkEntry {
  kid: string;
  kty: string;
  n: string;
  e: string;
  alg?: string;
}

let appCheckJwksCache: { keys: JwkEntry[]; expiresAtMs: number } | null = null;

function decodeBase64UrlToBuffer(segment: string): Buffer {
  const padded = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64');
}

function decodeJwtSegment<T>(segment: string): T {
  const json = decodeBase64UrlToBuffer(segment).toString('utf8');
  return JSON.parse(json) as T;
}

function parseMaxAgeMs(cacheControlHeader: string | null): number {
  if (!cacheControlHeader) return 5 * 60 * 1000;
  const match = cacheControlHeader.match(/max-age=(\d+)/i);
  if (!match) return 5 * 60 * 1000;
  const secs = Number(match[1]);
  return Number.isFinite(secs) && secs > 0 ? secs * 1000 : 5 * 60 * 1000;
}

async function getFirebasePublicCerts(forceRefresh = false): Promise<Record<string, string>> {
  const now = Date.now();
  if (!forceRefresh && certCache && now < certCache.expiresAtMs) {
    return certCache.certs;
  }

  let res: Response;
  try {
    res = await fetch(SECURE_TOKEN_CERTS_URL);
  } catch (err) {
    throw new ServerHttpError(
      503,
      'auth_certs_unreachable',
      'Unable to reach Google authentication certificate service.',
      err instanceof Error ? err.message : undefined
    );
  }

  if (!res.ok) {
    throw new ServerHttpError(
      503,
      'auth_certs_error',
      `Authentication certificate service returned HTTP ${res.status}.`
    );
  }

  const certs = (await res.json()) as Record<string, string>;
  const ttlMs = parseMaxAgeMs(res.headers.get('cache-control'));
  certCache = {
    certs,
    fetchedAtMs: now,
    expiresAtMs: now + ttlMs,
  };
  return certs;
}

export async function verifyFirebaseIdToken(
  idToken: string
): Promise<{ uid: string; email: string; name: string }> {
  const trimmed = (idToken || '').trim();
  const parts = trimmed.split('.');
  if (parts.length !== 3) {
    throw new ServerHttpError(401, 'invalid_token', 'Invalid Firebase ID token format.');
  }

  let header: { alg?: string; kid?: string };
  let payload: Record<string, unknown>;
  try {
    header = decodeJwtSegment<{ alg?: string; kid?: string }>(parts[0]);
    payload = decodeJwtSegment<Record<string, unknown>>(parts[1]);
  } catch {
    throw new ServerHttpError(401, 'invalid_token', 'Malformed Firebase ID token.');
  }

  if (header.alg !== 'RS256' || !header.kid) {
    throw new ServerHttpError(401, 'invalid_token', 'Unsupported Firebase token algorithm.');
  }

  let certs = await getFirebasePublicCerts(false);
  let certPem = certs[header.kid];
  if (!certPem) {
    certs = await getFirebasePublicCerts(true);
    certPem = certs[header.kid];
  }
  if (!certPem) {
    throw new ServerHttpError(401, 'invalid_token', 'Firebase signing key could not be verified.');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${parts[0]}.${parts[1]}`);
  verifier.end();
  const signature = decodeBase64UrlToBuffer(parts[2]);
  if (!verifier.verify(certPem, signature)) {
    throw new ServerHttpError(401, 'invalid_token', 'Firebase ID token signature verification failed.');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const exp = Number(payload.exp);
  const iat = Number(payload.iat);
  const authTime = Number(payload.auth_time);
  const aud = String(payload.aud || '');
  const iss = String(payload.iss || '');
  const sub = String(payload.sub || '');

  if (!Number.isFinite(exp) || exp <= nowSec) {
    throw new ServerHttpError(401, 'token_expired', 'Your staff session has expired. Please sign in again.');
  }
  if (!Number.isFinite(iat) || iat > nowSec + 300) {
    throw new ServerHttpError(401, 'invalid_token', 'Firebase ID token issued-at timestamp is invalid.');
  }
  if (Number.isFinite(authTime) && authTime > nowSec + 300) {
    throw new ServerHttpError(401, 'invalid_token', 'Firebase ID token auth_time is invalid.');
  }
  if (aud !== FIREBASE_PROJECT_ID) {
    throw new ServerHttpError(401, 'invalid_audience', 'Firebase ID token audience mismatch.');
  }
  if (iss !== `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`) {
    throw new ServerHttpError(401, 'invalid_issuer', 'Firebase ID token issuer mismatch.');
  }
  if (!sub || sub.length > 128) {
    throw new ServerHttpError(401, 'invalid_subject', 'Firebase ID token subject is missing.');
  }

  return {
    uid: sub,
    email: typeof payload.email === 'string' ? payload.email : '',
    name: typeof payload.name === 'string' ? payload.name : '',
  };
}

async function getAppCheckJwks(forceRefresh = false): Promise<JwkEntry[]> {
  const now = Date.now();
  if (!forceRefresh && appCheckJwksCache && now < appCheckJwksCache.expiresAtMs) {
    return appCheckJwksCache.keys;
  }
  const res = await fetch(APP_CHECK_JWKS_URL);
  if (!res.ok) {
    throw new ServerHttpError(503, 'appcheck_jwks_error', 'Unable to verify Firebase App Check keys.');
  }
  const body = (await res.json()) as { keys?: JwkEntry[] };
  const keys = body.keys || [];
  appCheckJwksCache = {
    keys,
    expiresAtMs: now + parseMaxAgeMs(res.headers.get('cache-control')),
  };
  return keys;
}

async function verifyOptionalAppCheckToken(token: string | undefined): Promise<boolean> {
  const enforce = process.env.ENFORCE_APP_CHECK === 'true';
  const trimmed = (token || '').trim();
  if (!trimmed) {
    if (enforce) {
      throw new ServerHttpError(401, 'appcheck_required', 'Firebase App Check verification failed.');
    }
    return false;
  }

  const parts = trimmed.split('.');
  if (parts.length !== 3) {
    if (enforce) {
      throw new ServerHttpError(401, 'appcheck_invalid', 'Invalid Firebase App Check token.');
    }
    return false;
  }

  try {
    const header = decodeJwtSegment<{ alg?: string; kid?: string }>(parts[0]);
    const payload = decodeJwtSegment<Record<string, unknown>>(parts[1]);
    if (header.alg !== 'RS256' || !header.kid) {
      throw new Error('Bad AppCheck header');
    }
    let keys = await getAppCheckJwks(false);
    let jwk = keys.find((k) => k.kid === header.kid);
    if (!jwk) {
      keys = await getAppCheckJwks(true);
      jwk = keys.find((k) => k.kid === header.kid);
    }
    if (!jwk) throw new Error('Missing AppCheck JWK');

    const publicKey = crypto.createPublicKey({
      key: { kty: jwk.kty, n: jwk.n, e: jwk.e },
      format: 'jwk',
    });
    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${parts[0]}.${parts[1]}`);
    verifier.end();
    const ok = verifier.verify(publicKey, decodeBase64UrlToBuffer(parts[2]));
    if (!ok) throw new Error('AppCheck signature invalid');

    const nowSec = Math.floor(Date.now() / 1000);
    const exp = Number(payload.exp);
    const iss = String(payload.iss || '');
    const expectedIss = `https://firebaseappcheck.googleapis.com/${FIREBASE_PROJECT_NUMBER}`;
    if (!Number.isFinite(exp) || exp <= nowSec || iss !== expectedIss) {
      throw new Error('AppCheck claims invalid');
    }
    return true;
  } catch (err) {
    if (enforce) {
      throw new ServerHttpError(
        401,
        'appcheck_invalid',
        'Firebase App Check token verification failed.',
        err instanceof Error ? err.message : undefined
      );
    }
    return false;
  }
}

// ------------------------------------------------------------------
// Firestore REST Value Encoding / Decoding
// ------------------------------------------------------------------
type FirestoreRestValue =
  | { nullValue: null }
  | { booleanValue: boolean }
  | { integerValue: string }
  | { doubleValue: number }
  | { timestampValue: string }
  | { stringValue: string }
  | { arrayValue: { values?: FirestoreRestValue[] } }
  | { mapValue: { fields?: Record<string, FirestoreRestValue> } };

export function toFirestoreValue(val: unknown): FirestoreRestValue {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return { integerValue: '0' };
    if (Number.isInteger(val) && Math.abs(val) <= Number.MAX_SAFE_INTEGER) {
      return { integerValue: String(val) };
    }
    return { doubleValue: val };
  }
  if (typeof val === 'string') return { stringValue: val };
  if (val instanceof Date) return { timestampValue: val.toISOString() };
  if (Array.isArray(val)) {
    return {
      arrayValue: {
        values: val.filter((item) => item !== undefined).map((item) => toFirestoreValue(item)),
      },
    };
  }
  if (typeof val === 'object') {
    const fields: Record<string, FirestoreRestValue> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v === undefined) continue;
      fields[k] = toFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

export function toFirestoreFields(obj: Record<string, unknown>): Record<string, FirestoreRestValue> {
  const fields: Record<string, FirestoreRestValue> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    fields[k] = toFirestoreValue(v);
  }
  return fields;
}

export function fromFirestoreValue(val: FirestoreRestValue | undefined): unknown {
  if (!val) return undefined;
  if ('nullValue' in val) return null;
  if ('booleanValue' in val) return val.booleanValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('timestampValue' in val) return val.timestampValue;
  if ('stringValue' in val) return val.stringValue;
  if ('arrayValue' in val) {
    return (val.arrayValue.values || []).map((v) => fromFirestoreValue(v));
  }
  if ('mapValue' in val) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val.mapValue.fields || {})) {
      out[k] = fromFirestoreValue(v);
    }
    return out;
  }
  return undefined;
}

export function fromFirestoreDocument<T extends Record<string, unknown>>(docJson: {
  name?: string;
  fields?: Record<string, FirestoreRestValue>;
  updateTime?: string;
}): { id: string; data: T; updateTime?: string } {
  const fullName = docJson.name || '';
  const id = fullName.split('/').pop() || '';
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(docJson.fields || {})) {
    out[k] = fromFirestoreValue(v);
  }
  return {
    id,
    data: { ...(out as T), id },
    updateTime: docJson.updateTime,
  };
}

export function buildFirestoreDocName(collectionName: string, docId: string): string {
  return `projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents/${collectionName}/${docId}`;
}

function validateCollectionAndId(collectionName: string, docId?: string) {
  if (!/^[a-zA-Z0-9_-]+$/.test(collectionName)) {
    throw new ServerHttpError(400, 'invalid_collection', 'Invalid Firestore collection name.');
  }
  if (docId !== undefined && !/^[a-zA-Z0-9_.-]{1,128}$/.test(docId)) {
    throw new ServerHttpError(400, 'invalid_doc_id', 'Invalid Firestore document identifier.');
  }
}

const FIRESTORE_TIMEOUT_MS = 12_000;

async function fetchFirestoreJson(
  url: string,
  idToken: string,
  init?: RequestInit
): Promise<Response> {
  const controller = new AbortController();
  const externalSignal = init?.signal;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), FIRESTORE_TIMEOUT_MS);

  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json',
        ...(init?.headers || {}),
      },
    });
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    throw new ServerHttpError(
      503,
      isAbort ? 'firestore_timeout' : 'firestore_unreachable',
      isAbort
        ? 'Cloud Firestore request timed out. Please try again.'
        : 'Unable to connect to Cloud Firestore. Please check network connectivity and try again.',
      err instanceof Error ? err.message : undefined
    );
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
  return res;
}

export async function fsGetDoc<T extends Record<string, unknown>>(
  idToken: string,
  collectionName: string,
  docId: string
): Promise<{ exists: boolean; id: string; data?: T; updateTime?: string }> {
  validateCollectionAndId(collectionName, docId);
  const res = await fetchFirestoreJson(
    `${FIRESTORE_BASE_URL}/${encodeURIComponent(collectionName)}/${encodeURIComponent(docId)}`,
    idToken
  );

  if (res.status === 404) {
    return { exists: false, id: docId };
  }
  if (res.status === 401 || res.status === 403) {
    throw new ServerHttpError(
      403,
      'firestore_permission_denied',
      'Cloud Firestore permission denied for this staff account.'
    );
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new ServerHttpError(
      503,
      'firestore_read_failed',
      `Cloud Firestore read failed (HTTP ${res.status}).`,
      errText.slice(0, 300)
    );
  }

  const json = (await res.json()) as {
    name?: string;
    fields?: Record<string, FirestoreRestValue>;
    updateTime?: string;
  };
  const parsed = fromFirestoreDocument<T>(json);
  return {
    exists: true,
    id: parsed.id || docId,
    data: parsed.data,
    updateTime: parsed.updateTime,
  };
}

export async function fsListCollection<T extends Record<string, unknown>>(
  idToken: string,
  collectionName: string
): Promise<Array<{ id: string; data: T; updateTime?: string }>> {
  validateCollectionAndId(collectionName);
  const all: Array<{ id: string; data: T; updateTime?: string }> = [];
  let pageToken: string | undefined;

  do {
    const params = new URLSearchParams({ pageSize: '500' });
    if (pageToken) params.set('pageToken', pageToken);
    const res = await fetchFirestoreJson(
      `${FIRESTORE_BASE_URL}/${encodeURIComponent(collectionName)}?${params.toString()}`,
      idToken
    );

    if (res.status === 401 || res.status === 403) {
      throw new ServerHttpError(
        403,
        'firestore_permission_denied',
        `Your staff role does not have permission to read ${collectionName}.`
      );
    }
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new ServerHttpError(
        503,
        'firestore_list_failed',
        `Cloud Firestore failed to read ${collectionName} (HTTP ${res.status}).`,
        errText.slice(0, 300)
      );
    }

    const json = (await res.json()) as {
      documents?: Array<{
        name?: string;
        fields?: Record<string, FirestoreRestValue>;
        updateTime?: string;
      }>;
      nextPageToken?: string;
    };

    for (const d of json.documents || []) {
      all.push(fromFirestoreDocument<T>(d));
    }
    pageToken = json.nextPageToken;
  } while (pageToken);

  return all;
}

export async function fsBeginTransaction(idToken: string): Promise<string> {
  const res = await fetchFirestoreJson(`${FIRESTORE_BASE_URL}:beginTransaction`, idToken, {
    method: 'POST',
    body: JSON.stringify({ options: { readWrite: {} } }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new ServerHttpError(
      res.status === 403 ? 403 : 503,
      'firestore_tx_begin_failed',
      `Failed to begin Firestore transaction (HTTP ${res.status}).`,
      errText.slice(0, 300)
    );
  }
  const json = (await res.json()) as { transaction?: string };
  if (!json.transaction) {
    throw new ServerHttpError(503, 'firestore_tx_missing', 'Firestore did not issue a transaction token.');
  }
  return json.transaction;
}

export async function fsRollback(idToken: string, transaction: string): Promise<void> {
  try {
    await fetchFirestoreJson(`${FIRESTORE_BASE_URL}:rollback`, idToken, {
      method: 'POST',
      body: JSON.stringify({ transaction }),
    });
  } catch {
    // Best-effort cleanup
  }
}

export interface FirestoreRestWrite {
  update: {
    name: string;
    fields: Record<string, FirestoreRestValue>;
  };
  updateMask?: { fieldPaths: string[] };
  currentDocument?: { exists?: boolean; updateTime?: string };
}

export async function fsCommitTransaction(
  idToken: string,
  transaction: string,
  writes: FirestoreRestWrite[]
): Promise<void> {
  const res = await fetchFirestoreJson(`${FIRESTORE_BASE_URL}:commit`, idToken, {
    method: 'POST',
    body: JSON.stringify({ transaction, writes }),
  });

  if (res.status === 409 || res.status === 412 || res.status === 400) {
    const errText = await res.text().catch(() => '');
    if (errText.includes('FAILED_PRECONDITION') || errText.includes('ABORTED') || res.status === 409) {
      throw new ServerHttpError(
        409,
        'concurrent_modification',
        'A room or booking record changed concurrently while confirming. Please re-check availability and try again.',
        errText.slice(0, 300)
      );
    }
    throw new ServerHttpError(
      400,
      'firestore_commit_rejected',
      `Firestore rejected the booking update: ${errText.slice(0, 200)}`,
      errText.slice(0, 300)
    );
  }
  if (res.status === 401 || res.status === 403) {
    throw new ServerHttpError(
      403,
      'firestore_permission_denied',
      'Your staff account does not have Cloud Firestore write permission for this reservation action.'
    );
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new ServerHttpError(
      503,
      'firestore_commit_failed',
      `Cloud Firestore transaction failed (HTTP ${res.status}).`,
      errText.slice(0, 300)
    );
  }
}

const STAFF_CACHE_TTL_MS = 20_000;
const STAFF_CACHE_MAX_ENTRIES = 500;
interface CachedStaffRecord {
  email: string;
  fullName: string;
  role: StaffAccountRole;
  permissions: PermissionAction[];
  expiresAtMs: number;
}
const staffProfileCache = new Map<string, CachedStaffRecord>();

export function invalidateStaffCache(uid?: string) {
  if (uid) staffProfileCache.delete(uid);
  else staffProfileCache.clear();
}

function writeStaffProfileCache(
  uid: string,
  record: Omit<CachedStaffRecord, 'expiresAtMs'>
) {
  if (staffProfileCache.size >= STAFF_CACHE_MAX_ENTRIES) {
    const firstKey = staffProfileCache.keys().next().value;
    if (firstKey) staffProfileCache.delete(firstKey);
  }
  staffProfileCache.set(uid, {
    ...record,
    expiresAtMs: Date.now() + STAFF_CACHE_TTL_MS,
  });
}

async function resolveStaffRecordUncached(
  idToken: string,
  uid: string,
  email: string,
  name: string
): Promise<Omit<CachedStaffRecord, 'expiresAtMs'>> {
  // 1. Canonical staff/{uid}
  try {
    const staffSnap = await fsGetDoc<Record<string, unknown>>(idToken, 'staff', uid);
    if (staffSnap.exists && staffSnap.data) {
      const data = staffSnap.data;
      if (data.isActive === false || data.disabled === true) {
        staffProfileCache.delete(uid);
        throw new ServerHttpError(
          403,
          'staff_disabled',
          'Your staff account is currently deactivated. Contact an Administrator.'
        );
      }
      const role = normalizeStaffRole(data.role);
      if (!role) {
        throw new ServerHttpError(
          403,
          'invalid_staff_role',
          'Your staff account does not have an authorized Mykonos Cottage role assigned.'
        );
      }
      const permissions = getEffectivePermissions(
        role,
        Array.isArray(data.permissions) ? data.permissions.map(String) : undefined
      );
      return {
        email: String(data.email || email),
        fullName: String(data.fullName || name || email.split('@')[0] || 'Staff Member'),
        role,
        permissions,
      };
    }
  } catch (err) {
    if (err instanceof ServerHttpError && err.status === 403 && err.code !== 'firestore_permission_denied') {
      throw err;
    }
    if (err instanceof ServerHttpError && err.status === 503) {
      throw err;
    }
  }

  // 2. Legacy admins/{uid}
  try {
    const adminSnap = await fsGetDoc<Record<string, unknown>>(idToken, 'admins', uid);
    if (adminSnap.exists && adminSnap.data) {
      return {
        email: String(adminSnap.data.email || email),
        fullName: String(
          adminSnap.data.fullName || adminSnap.data.displayName || name || 'Resort Administrator'
        ),
        role: 'Administrator',
        permissions: getEffectivePermissions('Administrator'),
      };
    }
  } catch (err) {
    if (err instanceof ServerHttpError && err.status === 503) throw err;
  }

  // 3. Legacy staffProfiles/{uid}
  try {
    const profileSnap = await fsGetDoc<Record<string, unknown>>(idToken, 'staffProfiles', uid);
    if (profileSnap.exists && profileSnap.data) {
      const data = profileSnap.data;
      if (data.isActive === false || data.disabled === true) {
        staffProfileCache.delete(uid);
        throw new ServerHttpError(403, 'staff_disabled', 'Your staff account has been disabled.');
      }
      const role = normalizeStaffRole(data.role);
      if (role) {
        const permissions = getEffectivePermissions(
          role,
          Array.isArray(data.permissions) ? data.permissions.map(String) : undefined
        );
        return {
          email: String(data.email || email),
          fullName: String(data.displayName || data.fullName || name || ROLE_DEFINITIONS[role].shortLabel),
          role,
          permissions,
        };
      }
    }
  } catch (err) {
    if (err instanceof ServerHttpError && (err.status === 403 || err.status === 503)) {
      if (err.code !== 'firestore_permission_denied') throw err;
    }
  }

  // 4. Bootstrapped initial admin UID fallback
  if (BOOTSTRAPPED_ADMIN_UIDS.has(uid)) {
    return {
      email,
      fullName: name || email.split('@')[0] || 'Resort Administrator',
      role: 'Administrator',
      permissions: getEffectivePermissions('Administrator'),
    };
  }

  throw new ServerHttpError(
    403,
    'staff_unauthorized',
    'Authenticated account is not registered as active Mykonos Cottage staff.'
  );
}

// ------------------------------------------------------------------
// Express Request Staff Authentication & RBAC Resolution
// ------------------------------------------------------------------
export async function authenticateStaffRequest(req: Request): Promise<AuthenticatedStaffContext> {
  const authStartMs = performance.now();
  const authHeader = req.headers.authorization || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match || !match[1]) {
    throw new ServerHttpError(
      401,
      'unauthenticated',
      'Staff sign-in is required to use the ResortDesk AI Booking Assistant.'
    );
  }

  const idToken = match[1].trim();
  const appCheckHeader = req.headers['x-firebase-appcheck'];
  const appCheckToken = Array.isArray(appCheckHeader) ? appCheckHeader[0] : appCheckHeader;

  const verifyStartMs = performance.now();
  const [verifiedToken, appCheckVerified] = await Promise.all([
    verifyFirebaseIdToken(idToken),
    verifyOptionalAppCheckToken(appCheckToken),
  ]);
  const tokenVerifyMs = Math.round(performance.now() - verifyStartMs);

  const { uid, email, name } = verifiedToken;
  const now = Date.now();
  const cached = staffProfileCache.get(uid);
  if (cached && now < cached.expiresAtMs) {
    const authTotalMs = Math.round(performance.now() - authStartMs);
    return {
      uid,
      email: cached.email,
      fullName: cached.fullName,
      role: cached.role,
      permissions: cached.permissions,
      idToken,
      appCheckVerified,
      authMetrics: {
        authTotalMs,
        tokenVerifyMs,
        staffLookupMs: 0,
        staffCacheHit: true,
      },
    };
  }

  const lookupStartMs = performance.now();
  const resolved = await resolveStaffRecordUncached(idToken, uid, email, name);
  const staffLookupMs = Math.round(performance.now() - lookupStartMs);
  writeStaffProfileCache(uid, resolved);

  return {
    uid,
    email: resolved.email,
    fullName: resolved.fullName,
    role: resolved.role,
    permissions: resolved.permissions,
    idToken,
    appCheckVerified,
    authMetrics: {
      authTotalMs: Math.round(performance.now() - authStartMs),
      tokenVerifyMs,
      staffLookupMs,
      staffCacheHit: false,
    },
  };
}

export function staffHasPermission(
  staff: AuthenticatedStaffContext,
  required: PermissionAction | PermissionAction[]
): boolean {
  return checkPermission(staff.permissions, required);
}

export function assertStaffPermission(
  staff: AuthenticatedStaffContext,
  required: PermissionAction | PermissionAction[],
  errorMessage?: string
): void {
  if (!staffHasPermission(staff, required)) {
    throw new ServerHttpError(
      403,
      'forbidden',
      errorMessage || 'Your staff role does not have permission for this booking operation.'
    );
  }
}
