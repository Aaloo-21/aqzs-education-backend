import jwt from 'jsonwebtoken';

async function db() {
  const m = await import('../db.mjs');
  return m.prisma;
}

const ADMIN_ROLES = new Set([
  'SUPPORT_VIEWER',
  'ANNOUNCEMENT_MANAGER',
  'QUESTION_EDITOR',
  'TEST_MANAGER',
  'PUBLISHER_MANAGER',
  'SUPER_ADMIN',
]);

export const ROLE_PERMISSIONS = Object.freeze({
  SUPER_ADMIN: new Set(['*']),
  PUBLISHER_MANAGER: new Set([
    'catalogue:read', 'catalogue:write',
    'question:read', 'question:write', 'question:publish', 'question:export',
    'test:read', 'test:write', 'test:publish',
    'announcement:read', 'announcement:write', 'announcement:push',
    'plan:read', 'reports:read', 'audit:read',
  ]),
  TEST_MANAGER: new Set([
    'catalogue:read', 'question:read',
    'test:read', 'test:write', 'test:publish',
    'announcement:read', 'reports:read',
  ]),
  QUESTION_EDITOR: new Set([
    'catalogue:read', 'question:read', 'question:write',
  ]),
  ANNOUNCEMENT_MANAGER: new Set([
    'catalogue:read', 'test:read',
    'announcement:read', 'announcement:write', 'announcement:push',
  ]),
  SUPPORT_VIEWER: new Set([
    'catalogue:read', 'question:read', 'test:read', 'announcement:read',
    'plan:read', 'reports:read', 'audit:read',
  ]),
});

export function getJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error('JWT_SECRET environment variable must be configured (min 32 chars).');
  }
  return secret;
}

export function signAccessToken(user) {
  return jwt.sign(
    { sub: user.id, role: user.role, email: user.email },
    getJwtSecret(),
    { expiresIn: process.env.JWT_EXPIRES_IN || '7d', issuer: 'aqzs-education' }
  );
}

export function verifyAccessToken(token) {
  return jwt.verify(token, getJwtSecret(), { issuer: 'aqzs-education' });
}

export function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : null;
  if (!token) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  try {
    req.auth = verifyAccessToken(token);
    return next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

export function optionalAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : null;
  if (!token) return next();
  try {
    req.auth = verifyAccessToken(token);
  } catch {
    // Ignore invalid optional token; treated as unauthenticated
  }
  return next();
}

export function requirePermission(permission) {
  return (req, res, next) => {
    if (!req.auth) return res.status(401).json({ error: 'Authentication required' });
    const role = req.auth.role;
    if (!ADMIN_ROLES.has(role)) {
      return res.status(403).json({ error: 'Publisher/Admin role required' });
    }
    const perms = ROLE_PERMISSIONS[role];
    if (!perms || (!perms.has('*') && !perms.has(permission))) {
      return res.status(403).json({ error: `Insufficient permission: ${permission}` });
    }
    return next();
  };
}

export async function recordAdminAudit(req, { action, resourceType, resourceId, summary, diffJson = null }) {
  if (!req.auth?.sub) return;
  const prisma = await db();
  await prisma.adminAuditLog.create({
    data: {
      actorUserId: req.auth.sub,
      actorRole: req.auth.role,
      action,
      resourceType,
      resourceId: String(resourceId),
      summary,
      diffJson,
      ipAddress: req.ip || req.headers['x-forwarded-for']?.toString().split(',')[0] || null,
    },
  });
}
