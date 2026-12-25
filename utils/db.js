/**
 * PostgreSQL 业务库底座。
 *
 * 复用 lib/auth.js 的连接池，不单独建池。启动时幂等创建业务表，
 * 并在首次发现遗留 SQLite / appVersions.json 时把业务数据迁入。
 * 不修改 Better Auth 的认证表。
 */
const {getAuthPool} = require('../lib/auth');
const {migrateLegacySqliteBusinessData} = require('./legacySqlite');

const BUSINESS_SCHEMA_STATEMENTS = [
    `CREATE TABLE IF NOT EXISTS apps
    (
        app_id
        TEXT
        PRIMARY
        KEY,
        app_name
        TEXT,
        logo
        TEXT
        NOT
        NULL
        DEFAULT
        '',
        banner
        TEXT
        NOT
        NULL
        DEFAULT
        '',
        created_at
        TIMESTAMPTZ
        NOT
        NULL
        DEFAULT
        NOW
     (
     )
        )`,
    `CREATE TABLE IF NOT EXISTS app_versions
    (
        app_id
        TEXT
        NOT
        NULL,
        version_code
        INTEGER
        NOT
        NULL,
        version_name
        TEXT
        NOT
        NULL,
        update_description
        TEXT
        NOT
        NULL
        DEFAULT
        '',
        download_url
        TEXT
        NOT
        NULL
        DEFAULT
        '',
        force_update
        BOOLEAN
        NOT
        NULL
        DEFAULT
        FALSE,
        file_size
        BIGINT,
        md5
        TEXT,
        upload_date
        TEXT,
        created_at
        TIMESTAMPTZ
        NOT
        NULL
        DEFAULT
        NOW
     (
     ),
        PRIMARY KEY
     (
         app_id,
         version_code
     )
        )`,
    `CREATE TABLE IF NOT EXISTS products
    (
        app_id
        TEXT
        PRIMARY
        KEY,
        app_name
        TEXT,
        created_at
        TIMESTAMPTZ
        NOT
        NULL
        DEFAULT
        NOW
     (
     )
        )`,
    `CREATE TABLE IF NOT EXISTS devices
    (
        app_id
        TEXT
        NOT
        NULL,
        device_id
        TEXT
        NOT
        NULL,
        platform
        TEXT
        NOT
        NULL,
        account
        TEXT,
        version_name
        TEXT,
        version_code
        INTEGER,
        os_version
        TEXT,
        device_model
        TEXT,
        arch
        TEXT,
        locale
        TEXT,
        channel
        TEXT,
        ip
        TEXT,
        first_seen
        TIMESTAMPTZ
        NOT
        NULL,
        last_seen
        TIMESTAMPTZ
        NOT
        NULL,
        report_count
        INTEGER
        NOT
        NULL
        DEFAULT
        1,
        counted_date
        TEXT,
        PRIMARY
        KEY
     (
        app_id,
        device_id
     )
        )`,
    `CREATE INDEX IF NOT EXISTS idx_devices_seen ON devices (app_id, last_seen)`,
    `CREATE INDEX IF NOT EXISTS idx_devices_account ON devices (app_id, account)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_devices_account_unique
        ON devices (app_id, BTRIM(account))
        WHERE account IS NOT NULL AND BTRIM(account) <> ''`,
    `CREATE TABLE IF NOT EXISTS daily_stats
    (
        app_id
        TEXT
        NOT
        NULL,
        date
        TEXT
        NOT
        NULL,
        platform
        TEXT
        NOT
        NULL,
        version_name
        TEXT
        NOT
        NULL,
        active_devices
        INTEGER
        NOT
        NULL,
        launches
        INTEGER
        NOT
        NULL
        DEFAULT
        0,
        PRIMARY
        KEY
     (
        app_id,
        date,
        platform,
        version_name
     )
        )`,
    `CREATE TABLE IF NOT EXISTS device_daily
    (
        app_id
        TEXT
        NOT
        NULL,
        device_id
        TEXT
        NOT
        NULL,
        date
        TEXT
        NOT
        NULL,
        launches
        INTEGER
        NOT
        NULL
        DEFAULT
        0,
        PRIMARY
        KEY
     (
        app_id,
        device_id,
        date
     )
        )`,
    `CREATE INDEX IF NOT EXISTS idx_device_daily_date ON device_daily (app_id, date)`,
    `CREATE TABLE IF NOT EXISTS stats_exclusions
    (
        app_id
        TEXT
        NOT
        NULL,
        kind
        TEXT
        NOT
        NULL,
        value
        TEXT
        NOT
        NULL,
        created_at
        TIMESTAMPTZ
        NOT
        NULL
        DEFAULT
        NOW
     (
     ),
        PRIMARY KEY
     (
         app_id,
         kind,
         value
     )
        )`,
    `CREATE TABLE IF NOT EXISTS md_files
    (
        filename
        TEXT
        PRIMARY
        KEY,
        original_name
        TEXT
        NOT
        NULL
        DEFAULT
        '',
        title
        TEXT
        NOT
        NULL
        DEFAULT
        '',
        size
        BIGINT
        NOT
        NULL
        DEFAULT
        0,
        uploaded_at
        TIMESTAMPTZ
        NOT
        NULL
        DEFAULT
        NOW
     (
     )
        )`,
    `CREATE TABLE IF NOT EXISTS courseware
    (
        id
        UUID
        PRIMARY
        KEY
        DEFAULT
        gen_random_uuid
     (
     ),
        title TEXT NOT NULL,
        original_name TEXT NOT NULL,
        html TEXT NOT NULL,
        uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW
     (
     )
        )`,
    `CREATE TABLE IF NOT EXISTS courses
    (
        id
        UUID
        PRIMARY
        KEY
        DEFAULT
        gen_random_uuid
     (
     ),
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        published BOOLEAN NOT NULL DEFAULT FALSE,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW
     (
     )
        )`,
    `CREATE TABLE IF NOT EXISTS course_lessons
    (
        course_id
        UUID
        NOT
        NULL
        REFERENCES
        courses
     (
        id
     ) ON DELETE CASCADE,
        courseware_id UUID NOT NULL REFERENCES courseware
     (
         id
     ) ON DELETE RESTRICT,
        position INTEGER NOT NULL CHECK
     (
         position >
         0
     ),
        PRIMARY KEY
     (
         course_id,
         position
     ),
        UNIQUE
     (
         course_id,
         courseware_id
     )
        )`,
    `CREATE INDEX IF NOT EXISTS idx_course_lessons_courseware ON course_lessons (courseware_id)`,
    `ALTER TABLE courseware
        ADD COLUMN IF NOT EXISTS code TEXT`,
    `ALTER TABLE courses
        ADD COLUMN IF NOT EXISTS code TEXT`,
    `ALTER TABLE courses ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}'`,
    `ALTER TABLE courseware ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}',
         ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 1`,
    `CREATE UNIQUE INDEX IF NOT EXISTS courseware_code_key ON courseware (code)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS courses_code_key ON courses (code)`,
    `CREATE TABLE IF NOT EXISTS meta
     (
         key
         TEXT
         PRIMARY
         KEY,
         value
         TEXT
     )`
];

let initPromise = null;

function nowIso() {
    return new Date().toISOString();
}

function todayDate() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function toIsoString(value) {
    if (value instanceof Date) {
        return value.toISOString();
    }
    return value;
}

function getPool() {
    return getAuthPool();
}

function query(text, params = []) {
    return getPool().query(text, params);
}

async function withTransaction(fn) {
    const client = await getPool().connect();
    try {
        await client.query('BEGIN');
        const result = await fn(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {
        });
        throw error;
    } finally {
        client.release();
    }
}

async function ensureBusinessSchema(pool = getPool()) {
    for (const statement of BUSINESS_SCHEMA_STATEMENTS) {
        await pool.query(statement);
    }
}

async function initBusinessDb() {
    if (initPromise) {
        return initPromise;
    }
    initPromise = (async () => {
        const pool = getPool();
        await ensureBusinessSchema(pool);
        return migrateLegacySqliteBusinessData(pool);
    })();
    try {
        return await initPromise;
    } catch (error) {
        initPromise = null;
        throw error;
    }
}

function resetBusinessDbForTests() {
    initPromise = null;
}

module.exports = {
    getPool,
    query,
    withTransaction,
    ensureBusinessSchema,
    initBusinessDb,
    resetBusinessDbForTests,
    nowIso,
    todayDate,
    toIsoString
};
