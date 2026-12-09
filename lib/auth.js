/**
 * 框架无关的 Better Auth + PostgreSQL 认证核心。
 *
 * - 当前通过 toNodeHandler 挂载到 Express；后期迁至 Next.js App Router 时，
 *   只需改用 toNextJsHandler(auth) 即可直接复用同一套 PostgreSQL 用户与会话表。
 * - 支持网页 Cookie、手机/电脑 Bearer Token、JWT/JWKS、电脑端设备码登录（RFC 8628）与系统 Passkey。
 * - 启动时自动执行 Better Auth 建表迁移，并一次性幂等迁移旧 SQLite data/app.db 中的 users 表账号。
 */
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const ipaddr = require('ipaddr.js');
const {Pool} = require('pg');
const {ROLES} = require('../utils/roles');

const PLACEHOLDER_EMAIL_SUFFIX = '@local.invalid';

let poolInstance = null;
let authInstance = null;
let nodeHandlerInstance = null;
let fromNodeHeadersFn = null;
let initPromise = null;

function stripTrailingSlash(url) {
    return String(url || '').trim().replace(/\/+$/, '');
}

function getDatabaseUrl() {
    const url = (process.env.AUTH_DATABASE_URL || process.env.DATABASE_URL || '').trim();
    if (!url) {
        throw new Error('缺少 PostgreSQL 连接配置：请在 .env 中设置 DATABASE_URL（可先运行 docker compose up -d）');
    }
    return url;
}

function getBaseUrl() {
    const port = process.env.PORT || 5000;
    return stripTrailingSlash(process.env.BETTER_AUTH_URL || `http://localhost:${port}`);
}

function getTrustedOrigins() {
    const port = process.env.PORT || 5000;
    const base = getBaseUrl();
    const list = [
        base,
        `http://localhost:${port}`,
        'http://localhost',
        `http://127.0.0.1:${port}`,
        'http://127.0.0.1'
    ];
    const extra = String(process.env.CORS_ORIGINS || '')
        .split(',')
        .map(stripTrailingSlash)
        .filter(Boolean);
    return Array.from(new Set([...list, ...extra].filter(Boolean)));
}

function isPrivateOrLoopbackOrigin(originUrl) {
    if (String(process.env.ALLOW_PRIVATE_LAN_ORIGINS ?? 'true').toLowerCase() === 'false') {
        return false;
    }
    if (!originUrl || typeof originUrl !== 'string') {
        return false;
    }
    try {
        const parsed = new URL(originUrl);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return false;
        }
        const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
        if (host === 'localhost') {
            return true;
        }
        if (!ipaddr.isValid(host)) {
            return false;
        }
        const addr = ipaddr.parse(host);
        const range = addr.range();
        return range === 'private' || range === 'loopback';
    } catch (_) {
        return false;
    }
}

function isSameHostOrigin(originUrl, request) {
    if (!originUrl || typeof originUrl !== 'string' || !request || !request.headers) {
        return false;
    }
    try {
        const parsed = new URL(originUrl);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return false;
        }
        const reqHost = String(request.headers.get('host') || '').trim().toLowerCase();
        if (!reqHost) {
            return false;
        }
        return parsed.host.toLowerCase() === reqHost;
    } catch (_) {
        return false;
    }
}

function getPasskeyOrigins() {
    const extra = String(process.env.PASSKEY_ORIGIN || '')
        .split(',')
        .map(stripTrailingSlash)
        .filter(Boolean);
    const origins = extra.length ? extra : getTrustedOrigins();
    // WebAuthn origin 不允许纯 IP（localhost 除外），过滤掉非 localhost 的纯 IP origin 避免校验干扰
    const filtered = origins.filter((item) => {
        try {
            const parsed = new URL(item);
            return parsed.hostname === 'localhost' || !/^\d{1,3}(\.\d{1,3}){3}$/.test(parsed.hostname);
        } catch (_) {
            return false;
        }
    });
    return filtered.length ? filtered : [getBaseUrl()];
}

function makePlaceholderEmail(username) {
    const safe = String(username || 'user')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9._-]/g, '_') || 'user';
    return `${safe}${PLACEHOLDER_EMAIL_SUFFIX}`;
}

function isPlaceholderEmail(email) {
    return typeof email === 'string' && email.toLowerCase().endsWith(PLACEHOLDER_EMAIL_SUFFIX);
}

function getAuthPool() {
    if (!poolInstance) {
        poolInstance = new Pool({
            connectionString: getDatabaseUrl(),
            max: 15,
            idleTimeoutMillis: 30000,
            connectionTimeoutMillis: 10000
        });
    }
    return poolInstance;
}

function generateId() {
    return crypto.randomBytes(16).toString('hex');
}

function parseDateOrNow(value) {
    if (!value) {
        return new Date();
    }
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

async function ensureMetaTable(pool) {
    await pool.query(`
        CREATE TABLE IF NOT EXISTS "auth_app_meta" (
            "key" TEXT PRIMARY KEY,
            "value" TEXT NOT NULL
        )
    `);
}

function readLegacySqliteUsers() {
    try {
        const sqliteDb = require('../utils/db').getDb();
        const table = sqliteDb.prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users'"
        ).get();
        if (!table) {
            return [];
        }
        return sqliteDb.prepare(`
            SELECT username, password, email, display_name, role, created_at, last_login
            FROM users
            ORDER BY created_at ASC, username ASC
        `).all();
    } catch (error) {
        console.warn('[auth] 读取旧 SQLite users 表失败，跳过存量账号迁移:', error.message);
        return [];
    }
}

async function insertSeedUser(client, row, usedEmails) {
    const rawUsername = String(row.username || '').trim();
    if (!rawUsername || !row.password) {
        return false;
    }
    const normalizedUsername = rawUsername.toLowerCase();

    const existing = await client.query(
        'SELECT "id" FROM "user" WHERE LOWER("username") = $1 LIMIT 1',
        [normalizedUsername]
    );
    if (existing.rows.length > 0) {
        return false;
    }

    let email = String(row.email || '').trim().toLowerCase();
    const validEmail = email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
    if (!validEmail || usedEmails.has(email)) {
        email = makePlaceholderEmail(normalizedUsername);
        let suffix = 1;
        while (usedEmails.has(email)) {
            email = makePlaceholderEmail(`${normalizedUsername}_${suffix++}`);
        }
    }
    usedEmails.add(email);

    const userId = generateId();
    const createdAt = parseDateOrNow(row.created_at);
    const displayName = String(row.display_name || rawUsername).trim() || rawUsername;
    const role = [ROLES.ADMIN, ROLES.USER, ROLES.GUEST, ROLES.MEMBER].includes(row.role)
        ? row.role
        : ROLES.USER;
    const lastLoginAt = row.last_login ? String(row.last_login) : null;

    await client.query(
        `
        INSERT INTO "user" (
            "id", "name", "email", "emailVerified", "username", "displayUsername",
            "role", "banned", "createdAt", "updatedAt", "lastLoginAt"
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        ON CONFLICT ("email") DO NOTHING
        `,
        [
            userId,
            displayName,
            email,
            false,
            normalizedUsername,
            rawUsername,
            role,
            false,
            createdAt,
            createdAt,
            lastLoginAt
        ]
    );

    const insertedUser = await client.query(
        'SELECT "id" FROM "user" WHERE LOWER("username") = $1 LIMIT 1',
        [normalizedUsername]
    );
    if (!insertedUser.rows.length) {
        return false;
    }

    const actualUserId = insertedUser.rows[0].id;
    await client.query(
        `
        INSERT INTO "account" (
            "id", "accountId", "providerId", "userId", "password", "createdAt", "updatedAt"
        ) VALUES ($1, $2, 'credential', $3, $4, $5, $6)
        ON CONFLICT DO NOTHING
        `,
        [generateId(), actualUserId, actualUserId, row.password, createdAt, createdAt]
    );
    return true;
}

async function migrateLegacySqliteUsers(pool) {
    await ensureMetaTable(pool);

    const migrated = await pool.query(
        'SELECT "value" FROM "auth_app_meta" WHERE "key" = $1',
        ['sqlite_users_migrated']
    );

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        if (!migrated.rows.length) {
            const existingEmailsRes = await client.query('SELECT LOWER("email") AS email FROM "user"');
            const usedEmails = new Set(existingEmailsRes.rows.map((r) => r.email));
            const legacyUsers = readLegacySqliteUsers();
            let importedCount = 0;

            for (const row of legacyUsers) {
                const ok = await insertSeedUser(client, row, usedEmails);
                if (ok) {
                    importedCount++;
                }
            }

            await client.query(
                `INSERT INTO "auth_app_meta" ("key", "value") VALUES ($1, $2) ON CONFLICT ("key") DO NOTHING`,
                ['sqlite_users_migrated', new Date().toISOString()]
            );

            if (importedCount > 0) {
                console.log(`[auth] 已从 SQLite users 表无感迁移 ${importedCount} 个账号到 PostgreSQL`);
            }
        }

        const countRes = await client.query('SELECT COUNT(*)::int AS n FROM "user"');
        if (countRes.rows[0].n === 0) {
            const usedEmails = new Set();
            await insertSeedUser(client, {
                username: 'admin',
                password: bcrypt.hashSync('admin', 10),
                email: '',
                display_name: 'admin',
                role: ROLES.ADMIN,
                created_at: new Date().toISOString(),
                last_login: null
            }, usedEmails);
            console.log('[auth] PostgreSQL 用户表为空，已创建默认管理员 admin / admin，请尽快修改密码');
        }

        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {
        });
        throw error;
    } finally {
        client.release();
    }
}

async function initAuth() {
    if (authInstance) {
        return authInstance;
    }
    if (initPromise) {
        return initPromise;
    }

    initPromise = (async () => {
        const secret = (process.env.BETTER_AUTH_SECRET || process.env.JWT_SECRET || '').trim();
        if (!secret || secret.length < 16) {
            throw new Error('请配置至少 32 位的 BETTER_AUTH_SECRET（或 JWT_SECRET）');
        }

        const [
            {betterAuth},
            {toNodeHandler, fromNodeHeaders},
            {username, admin, bearer, jwt, deviceAuthorization},
            {passkey},
            {getMigrations}
        ] = await Promise.all([
            import('better-auth'),
            import('better-auth/node'),
            import('better-auth/plugins'),
            import('@better-auth/passkey'),
            import('better-auth/db/migration')
        ]);

        const pool = getAuthPool();
        // 验证数据库连接可用
        await pool.query('SELECT 1');

        const baseURL = getBaseUrl();
        const trustedOrigins = getTrustedOrigins();
        const allowSignUp = String(process.env.AUTH_ALLOW_SIGNUP ?? 'true').toLowerCase() !== 'false';
        const rpID = (process.env.PASSKEY_RP_ID || 'localhost').trim();
        const rpName = (process.env.PASSKEY_RP_NAME || 'Dummy Account Center').trim();
        const rateLimitMax = Number(process.env.AUTH_RATE_LIMIT_MAX || 120);
        const signInLimitMax = Number(process.env.AUTH_SIGNIN_RATE_LIMIT_MAX || 15);
        const signUpLimitMax = Number(process.env.AUTH_SIGNUP_RATE_LIMIT_MAX || 15);

        const auth = betterAuth({
            database: pool,
            secret,
            baseURL,
            trustedOrigins: (request) => {
                const list = [...trustedOrigins];
                const rawOrigin = request && request.headers
                    ? (request.headers.get('origin') || request.headers.get('referer') || '')
                    : '';
                if (rawOrigin) {
                    try {
                        const normalizedOrigin = new URL(rawOrigin).origin;
                        if (isPrivateOrLoopbackOrigin(normalizedOrigin) || isSameHostOrigin(normalizedOrigin, request)) {
                            list.push(normalizedOrigin);
                        }
                    } catch (_) {
                        // ignore malformed origin/referer
                    }
                }
                return Array.from(new Set(list));
            },
            emailAndPassword: {
                enabled: true,
                disableSignUp: !allowSignUp,
                minPasswordLength: 6,
                password: {
                    hash: async (password) => bcrypt.hash(password, 10),
                    verify: async ({hash, password}) => bcrypt.compare(password, hash)
                }
            },
            user: {
                additionalFields: {
                    lastLoginAt: {
                        type: 'string',
                        required: false,
                        input: false
                    }
                }
            },
            session: {
                expiresIn: 60 * 60 * 24 * 30,
                updateAge: 60 * 60 * 24
            },
            advanced: {
                ipAddress: {
                    ipAddressHeaders: ['x-forwarded-for', 'x-real-ip']
                }
            },
            rateLimit: {
                enabled: process.env.AUTH_RATE_LIMIT_ENABLED !== 'false',
                window: 60,
                max: rateLimitMax,
                customRules: {
                    '/sign-in/*': {window: 60, max: signInLimitMax},
                    '/sign-up/*': {window: 60, max: signUpLimitMax}
                }
            },
            plugins: [
                username({
                    minUsernameLength: 2,
                    maxUsernameLength: 32
                }),
                admin({
                    defaultRole: ROLES.MEMBER,
                    adminRoles: [ROLES.ADMIN]
                }),
                bearer(),
                jwt(),
                deviceAuthorization({
                    verificationUri: '/device'
                }),
                passkey({
                    rpID,
                    rpName,
                    origin: getPasskeyOrigins()
                })
            ]
        });

        const {toBeCreated, toBeAdded, runMigrations} = await getMigrations(auth.options);
        if (toBeCreated.length > 0 || toBeAdded.length > 0) {
            await runMigrations();
            console.log(
                `[auth] PostgreSQL 认证表结构同步完成 (新建表: ${toBeCreated.length}, 新增列: ${toBeAdded.length})`
            );
        }

        await migrateLegacySqliteUsers(pool);

        authInstance = auth;
        nodeHandlerInstance = toNodeHandler(auth);
        fromNodeHeadersFn = fromNodeHeaders;
        return authInstance;
    })();

    try {
        return await initPromise;
    } catch (error) {
        initPromise = null;
        throw error;
    }
}

function getAuth() {
    if (!authInstance) {
        throw new Error('Auth 尚未初始化，请先调用 initAuth()');
    }
    return authInstance;
}

function getAuthNodeHandler() {
    if (!nodeHandlerInstance) {
        throw new Error('Auth handler 尚未初始化，请先调用 initAuth()');
    }
    return nodeHandlerInstance;
}

async function getSessionFromReq(req) {
    if (!authInstance || !fromNodeHeadersFn) {
        await initAuth();
    }
    return authInstance.api.getSession({
        headers: fromNodeHeadersFn(req.headers)
    });
}

async function closeAuthPool() {
    if (poolInstance) {
        const pool = poolInstance;
        poolInstance = null;
        await pool.end();
    }
    authInstance = null;
    nodeHandlerInstance = null;
    fromNodeHeadersFn = null;
    initPromise = null;
}

async function resetAuthForTests() {
    await closeAuthPool();
}

module.exports = {
    PLACEHOLDER_EMAIL_SUFFIX,
    initAuth,
    getAuth,
    getAuthNodeHandler,
    getSessionFromReq,
    getAuthPool,
    closeAuthPool,
    resetAuthForTests,
    getTrustedOrigins,
    isPrivateOrLoopbackOrigin,
    isSameHostOrigin,
    getBaseUrl,
    isPlaceholderEmail,
    makePlaceholderEmail
};
