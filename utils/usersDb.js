/**
 * 账号与多端会话数据访问（PostgreSQL Better Auth 表：user / account / session / passkey）。
 */
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const {getAuthPool, isPlaceholderEmail, makePlaceholderEmail} = require('../lib/auth');
const {ROLES, ALL_ROLES} = require('./roles');

function generateId() {
    return crypto.randomBytes(16).toString('hex');
}

function normalizeUsername(username) {
    return String(username || '').trim();
}

function normalizeEmail(email) {
    return String(email || '').trim().toLowerCase();
}

function mapUserRow(row) {
    if (!row) {
        return null;
    }
    const email = row.email || '';
    const placeholder = isPlaceholderEmail(email);
    const username = row.displayUsername || row.username || email;
    return {
        id: row.id,
        username,
        normalizedUsername: row.username || '',
        email: placeholder ? '' : email,
        rawEmail: email,
        isPlaceholderEmail: placeholder,
        displayName: row.name || username,
        role: row.role || ROLES.MEMBER,
        banned: Boolean(row.banned),
        banReason: row.banReason || '',
        created_at: row.createdAt ? new Date(row.createdAt).toISOString() : null,
        last_login: row.lastLoginAt || null,
        activeSessionsCount: Number(row.activeSessionsCount || 0),
        passkeysCount: Number(row.passkeysCount || 0)
    };
}

const USER_SELECT_SQL = `
    SELECT
        u."id",
        u."name",
        u."email",
        u."username",
        u."displayUsername",
        u."role",
        u."banned",
        u."banReason",
        u."createdAt",
        u."lastLoginAt",
        (
            SELECT COUNT(*)::int
            FROM "session" s
            WHERE s."userId" = u."id" AND s."expiresAt" > NOW()
        ) AS "activeSessionsCount",
        (
            SELECT COUNT(*)::int
            FROM "passkey" p
            WHERE p."userId" = u."id"
        ) AS "passkeysCount"
    FROM "user" u
`;

async function getUser(usernameOrId) {
    const key = normalizeUsername(usernameOrId);
    if (!key) {
        return null;
    }
    const pool = getAuthPool();
    const res = await pool.query(
        `
        ${USER_SELECT_SQL}
        WHERE LOWER(u."username") = LOWER($1)
           OR u."id" = $1
           OR LOWER(u."email") = LOWER($1)
        LIMIT 1
        `,
        [key]
    );
    return mapUserRow(res.rows[0]);
}

async function getUserById(userId) {
    const id = String(userId || '').trim();
    if (!id) {
        return null;
    }
    const pool = getAuthPool();
    const res = await pool.query(
        `${USER_SELECT_SQL} WHERE u."id" = $1 LIMIT 1`,
        [id]
    );
    return mapUserRow(res.rows[0]);
}

async function listUsers() {
    const pool = getAuthPool();
    const res = await pool.query(
        `${USER_SELECT_SQL} ORDER BY u."createdAt" ASC, u."username" ASC`
    );
    return res.rows.map(mapUserRow);
}

async function countAdmins() {
    const pool = getAuthPool();
    const res = await pool.query(
        `SELECT COUNT(*)::int AS n FROM "user" WHERE "role" = $1 AND COALESCE("banned", FALSE) = FALSE`,
        [ROLES.ADMIN]
    );
    return Number(res.rows[0]?.n || 0);
}

/** 该账号是否为库里仅剩的一个未封禁 admin。 */
async function isSoleAdmin(usernameOrId) {
    const user = await getUser(usernameOrId);
    if (!user || user.role !== ROLES.ADMIN || user.banned) {
        return false;
    }
    return (await countAdmins()) <= 1;
}

async function userExists(username) {
    const name = normalizeUsername(username);
    if (!name) {
        return false;
    }
    const pool = getAuthPool();
    const res = await pool.query(
        'SELECT 1 FROM "user" WHERE LOWER("username") = LOWER($1) LIMIT 1',
        [name]
    );
    return res.rows.length > 0;
}

async function emailExists(email, excludeUserId = null) {
    const normalized = normalizeEmail(email);
    if (!normalized) {
        return false;
    }
    const pool = getAuthPool();
    if (excludeUserId) {
        const res = await pool.query(
            'SELECT 1 FROM "user" WHERE LOWER("email") = $1 AND "id" <> $2 LIMIT 1',
            [normalized, excludeUserId]
        );
        return res.rows.length > 0;
    }
    const res = await pool.query(
        'SELECT 1 FROM "user" WHERE LOWER("email") = $1 LIMIT 1',
        [normalized]
    );
    return res.rows.length > 0;
}

/**
 * 创建新用户（password 接受明文或已 bcrypt 哈希的字符串）。
 */
async function createUser(input) {
    const rawUsername = normalizeUsername(input.username);
    const normalizedUsername = rawUsername.toLowerCase();
    const role = ALL_ROLES.includes(input.role) ? input.role : ROLES.USER;
    const displayName = String(input.displayName || rawUsername).trim() || rawUsername;
    const rawEmail = normalizeEmail(input.email);
    const email = rawEmail || makePlaceholderEmail(normalizedUsername);

    const passwordHash = /^\$2[aby]\$\d{2}\$/.test(String(input.password || ''))
        ? String(input.password)
        : await bcrypt.hash(String(input.password), 10);

    const userId = generateId();
    const now = new Date();
    const pool = getAuthPool();
    const client = await pool.connect();

    try {
        await client.query('BEGIN');
        await client.query(
            `
            INSERT INTO "user" (
                "id", "name", "email", "emailVerified", "username", "displayUsername",
                "role", "banned", "createdAt", "updatedAt", "lastLoginAt"
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NULL)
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
                now,
                now
            ]
        );

        await client.query(
            `
            INSERT INTO "account" (
                "id", "accountId", "providerId", "userId", "password", "createdAt", "updatedAt"
            ) VALUES ($1, $2, 'credential', $3, $4, $5, $6)
            `,
            [generateId(), userId, userId, passwordHash, now, now]
        );

        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {
        });
        throw error;
    } finally {
        client.release();
    }

    return getUserById(userId);
}

/**
 * 更新用户资料/角色/封禁/密码。
 * 当修改密码、变更角色或封禁账号时，立即在同一事务中吊销该用户所有端会话。
 */
async function updateUser(usernameOrId, fields = {}) {
    const existing = await getUser(usernameOrId);
    if (!existing) {
        return null;
    }

    const sets = [];
    const values = [];
    let idx = 1;
    let shouldRevokeSessions = false;

    if (fields.email !== undefined) {
        const cleaned = normalizeEmail(fields.email);
        const nextEmail = cleaned || makePlaceholderEmail(existing.normalizedUsername || existing.username);
        sets.push(`"email" = $${idx++}`);
        values.push(nextEmail);
    }
    if (fields.displayName !== undefined) {
        sets.push(`"name" = $${idx++}`);
        values.push(String(fields.displayName || existing.username).trim() || existing.username);
    }
    if (fields.role !== undefined && fields.role !== existing.role) {
        sets.push(`"role" = $${idx++}`);
        values.push(fields.role);
        shouldRevokeSessions = true;
    }
    if (fields.banned !== undefined && Boolean(fields.banned) !== existing.banned) {
        sets.push(`"banned" = $${idx++}`);
        values.push(Boolean(fields.banned));
        if (fields.banReason !== undefined) {
            sets.push(`"banReason" = $${idx++}`);
            values.push(fields.banned ? String(fields.banReason || '').trim() || null : null);
        } else if (!fields.banned) {
            sets.push(`"banReason" = NULL`);
        }
        if (fields.banned) {
            shouldRevokeSessions = true;
        }
    }

    const hasPasswordChange = Boolean(fields.password);
    if (hasPasswordChange) {
        shouldRevokeSessions = true;
    }

    if (!sets.length && !hasPasswordChange) {
        return existing;
    }

    const passwordHash = hasPasswordChange
        ? (/^\$2[aby]\$\d{2}\$/.test(String(fields.password))
            ? String(fields.password)
            : await bcrypt.hash(String(fields.password), 10))
        : null;

    const now = new Date();
    const pool = getAuthPool();
    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        if (sets.length) {
            sets.push(`"updatedAt" = $${idx++}`);
            values.push(now);
            values.push(existing.id);
            await client.query(
                `UPDATE "user" SET ${sets.join(', ')} WHERE "id" = $${idx}`,
                values
            );
        }

        if (hasPasswordChange) {
            const updatedAcc = await client.query(
                `
                UPDATE "account"
                SET "password" = $1, "updatedAt" = $2
                WHERE "userId" = $3 AND "providerId" = 'credential'
                `,
                [passwordHash, now, existing.id]
            );
            if (!updatedAcc.rowCount) {
                await client.query(
                    `
                    INSERT INTO "account" (
                        "id", "accountId", "providerId", "userId", "password", "createdAt", "updatedAt"
                    ) VALUES ($1, $2, 'credential', $3, $4, $5, $6)
                    `,
                    [generateId(), existing.id, existing.id, passwordHash, now, now]
                );
            }
        }

        if (fields.revokeSessions !== false && shouldRevokeSessions) {
            if (fields.preserveSessionId) {
                await client.query(
                    'DELETE FROM "session" WHERE "userId" = $1 AND "id" <> $2',
                    [existing.id, fields.preserveSessionId]
                );
            } else {
                await client.query(
                    'DELETE FROM "session" WHERE "userId" = $1',
                    [existing.id]
                );
            }
        }

        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {
        });
        throw error;
    } finally {
        client.release();
    }

    return getUserById(existing.id);
}

async function deleteUser(usernameOrId) {
    const existing = await getUser(usernameOrId);
    if (!existing) {
        return false;
    }
    const pool = getAuthPool();
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query('DELETE FROM "session" WHERE "userId" = $1', [existing.id]);
        await client.query('DELETE FROM "passkey" WHERE "userId" = $1', [existing.id]);
        await client.query('DELETE FROM "account" WHERE "userId" = $1', [existing.id]);
        await client.query('DELETE FROM "deviceCode" WHERE "userId" = $1', [existing.id]);
        const res = await client.query('DELETE FROM "user" WHERE "id" = $1', [existing.id]);
        await client.query('COMMIT');
        return res.rowCount > 0;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {
        });
        throw error;
    } finally {
        client.release();
    }
}

async function revokeAllUserSessions(usernameOrId, exceptSessionId = null) {
    const user = await getUser(usernameOrId);
    if (!user) {
        return 0;
    }
    const pool = getAuthPool();
    if (exceptSessionId) {
        const res = await pool.query(
            'DELETE FROM "session" WHERE "userId" = $1 AND "id" <> $2',
            [user.id, exceptSessionId]
        );
        return res.rowCount || 0;
    }
    const res = await pool.query(
        'DELETE FROM "session" WHERE "userId" = $1',
        [user.id]
    );
    return res.rowCount || 0;
}

async function revokeSingleUserSession(userId, sessionId) {
    const pool = getAuthPool();
    const res = await pool.query(
        'DELETE FROM "session" WHERE "id" = $1 AND "userId" = $2',
        [String(sessionId || ''), String(userId || '')]
    );
    return res.rowCount > 0;
}

function parseClientDevice(userAgent) {
    const ua = String(userAgent || '').trim();
    if (!ua) {
        return {
            kind: 'unknown',
            platformLabel: '未知终端',
            clientLabel: '未知客户端',
            rawUserAgent: ''
        };
    }

    const lower = ua.toLowerCase();

    // 自定义多端客户端 UA 优先识别（如 DummyApp/1.2 (Android 14; Pixel 8) / DummyDesktop/1.0 (Windows 11)）
    const customMatch = ua.match(/^([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)\s*\(([^)]+)\)/);
    if (customMatch && !/^mozilla$/i.test(customMatch[1])) {
        const appName = `${customMatch[1]} ${customMatch[2]}`;
        const detail = customMatch[3];
        const detailLower = detail.toLowerCase();
        if (detailLower.includes('android') || detailLower.includes('ios') || detailLower.includes('iphone') || detailLower.includes('ipad')) {
            return {
                kind: 'mobile',
                platformLabel: detailLower.includes('android') ? 'Android 手机 App' : 'iOS 手机 App',
                clientLabel: `${appName} (${detail})`,
                rawUserAgent: ua
            };
        }
        if (detailLower.includes('windows') || detailLower.includes('mac') || detailLower.includes('darwin') || detailLower.includes('linux')) {
            const osLabel = detailLower.includes('windows')
                ? 'Windows 电脑客户端'
                : (detailLower.includes('mac') || detailLower.includes('darwin') ? 'macOS 电脑客户端' : 'Linux 电脑客户端');
            return {
                kind: 'desktop',
                platformLabel: osLabel,
                clientLabel: `${appName} (${detail})`,
                rawUserAgent: ua
            };
        }
    }

    // 常见移动原生网络库 / 桌面 Electron / Tauri 客户端
    if (lower.includes('okhttp') || lower.includes('dalvik') || (lower.includes('android') && !lower.includes('mozilla'))) {
        return {
            kind: 'mobile',
            platformLabel: 'Android 手机 App',
            clientLabel: ua.slice(0, 80),
            rawUserAgent: ua
        };
    }
    if (lower.includes('cfnetwork') || lower.includes('alamofire') || ((lower.includes('iphone') || lower.includes('ipad')) && !lower.includes('mozilla'))) {
        return {
            kind: 'mobile',
            platformLabel: 'iOS 手机 App',
            clientLabel: ua.slice(0, 80),
            rawUserAgent: ua
        };
    }
    if (lower.includes('electron') || lower.includes('tauri') || lower.includes('desktop')) {
        const osLabel = lower.includes('windows') ? 'Windows 电脑客户端'
            : (lower.includes('mac') ? 'macOS 电脑客户端' : '电脑客户端');
        return {
            kind: 'desktop',
            platformLabel: osLabel,
            clientLabel: ua.slice(0, 80),
            rawUserAgent: ua
        };
    }

    // 标准浏览器识别
    let browser = '网页浏览器';
    if (lower.includes('edg/')) browser = 'Edge';
    else if (lower.includes('chrome/') && !lower.includes('edg/')) browser = 'Chrome';
    else if (lower.includes('firefox/')) browser = 'Firefox';
    else if (lower.includes('safari/') && !lower.includes('chrome/')) browser = 'Safari';
    else if (lower.includes('curl/')) browser = 'cURL / CLI';
    else if (lower.includes('node') || lower.includes('undici')) browser = 'Node / API 客户端';

    let os = '';
    let kind = 'web';
    if (lower.includes('android')) {
        os = 'Android';
    } else if (lower.includes('iphone') || lower.includes('ipad')) {
        os = 'iOS';
    } else if (lower.includes('windows')) {
        os = 'Windows';
    } else if (lower.includes('mac os') || lower.includes('macintosh')) {
        os = 'macOS';
    } else if (lower.includes('linux')) {
        os = 'Linux';
    }

    if (browser === 'cURL / CLI' || browser === 'Node / API 客户端') {
        kind = 'desktop';
    }

    return {
        kind,
        platformLabel: os ? `网页端 (${os})` : (kind === 'desktop' ? 'CLI / 客户端' : '网页端'),
        clientLabel: os ? `${browser} · ${os}` : browser,
        rawUserAgent: ua
    };
}

async function listUserSessions(userId, currentSessionId = null) {
    const pool = getAuthPool();
    const res = await pool.query(
        `
        SELECT "id", "ipAddress", "userAgent", "createdAt", "updatedAt", "expiresAt"
        FROM "session"
        WHERE "userId" = $1 AND "expiresAt" > NOW()
        ORDER BY "updatedAt" DESC, "createdAt" DESC
        `,
        [String(userId || '')]
    );
    return res.rows.map((row) => {
        const device = parseClientDevice(row.userAgent);
        return {
            id: row.id,
            isCurrent: Boolean(currentSessionId && row.id === currentSessionId),
            ipAddress: row.ipAddress || '',
            kind: device.kind,
            platformLabel: device.platformLabel,
            clientLabel: device.clientLabel,
            userAgent: device.rawUserAgent,
            createdAt: row.createdAt ? new Date(row.createdAt).toISOString() : null,
            updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : null,
            expiresAt: row.expiresAt ? new Date(row.expiresAt).toISOString() : null
        };
    });
}

async function verifyUserPassword(userId, plainPassword) {
    if (!userId || typeof plainPassword !== 'string' || !plainPassword) {
        return false;
    }
    const pool = getAuthPool();
    const res = await pool.query(
        `
        SELECT "password"
        FROM "account"
        WHERE "userId" = $1 AND "providerId" = 'credential'
        LIMIT 1
        `,
        [String(userId)]
    );
    const hash = res.rows[0]?.password;
    if (!hash) {
        return false;
    }
    return bcrypt.compare(plainPassword, hash);
}

async function hasCredentialPassword(userId) {
    const pool = getAuthPool();
    const res = await pool.query(
        `
        SELECT 1
        FROM "account"
        WHERE "userId" = $1 AND "providerId" = 'credential' AND "password" IS NOT NULL AND "password" <> ''
        LIMIT 1
        `,
        [String(userId)]
    );
    return res.rows.length > 0;
}

async function touchLastLogin(userId) {
    if (!userId) {
        return;
    }
    const pool = getAuthPool();
    await pool.query(
        'UPDATE "user" SET "lastLoginAt" = $1 WHERE "id" = $2',
        [new Date().toISOString(), String(userId)]
    );
}

module.exports = {
    getUser,
    getUserById,
    listUsers,
    userExists,
    emailExists,
    createUser,
    updateUser,
    deleteUser,
    revokeAllUserSessions,
    revokeSingleUserSession,
    listUserSessions,
    parseClientDevice,
    verifyUserPassword,
    hasCredentialPassword,
    touchLastLogin,
    countAdmins,
    isSoleAdmin
};
