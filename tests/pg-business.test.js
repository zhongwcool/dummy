const {describe, test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {Pool} = require('pg');

require('dotenv').config({path: path.join(__dirname, '..', '.env')});

const BASE_DB_URL = process.env.DATABASE_URL;
assert.ok(BASE_DB_URL, '运行测试前请在 .env 配置 DATABASE_URL 并启动 PostgreSQL (docker compose up -d)');

const TEST_SCHEMA = `test_biz_${Date.now()}_${Math.floor(Math.random() * 10000)}`;

function seedLegacySqliteDb(dataDir) {
    const dbPath = path.join(dataDir, 'app.db');
    const sqlite = new DatabaseSync(dbPath);
    try {
        sqlite.exec(`
            CREATE TABLE apps (
                app_id TEXT PRIMARY KEY,
                app_name TEXT,
                logo TEXT NOT NULL DEFAULT '',
                banner TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );
            CREATE TABLE products (
                app_id TEXT PRIMARY KEY,
                app_name TEXT,
                created_at TEXT NOT NULL
            );
            CREATE TABLE app_versions (
                app_id TEXT NOT NULL,
                version_code INTEGER NOT NULL,
                version_name TEXT NOT NULL,
                update_description TEXT NOT NULL DEFAULT '',
                download_url TEXT NOT NULL DEFAULT '',
                force_update INTEGER NOT NULL DEFAULT 0,
                file_size INTEGER,
                md5 TEXT,
                upload_date TEXT,
                created_at TEXT NOT NULL,
                PRIMARY KEY (app_id, version_code)
            );
            CREATE TABLE devices (
                app_id TEXT NOT NULL,
                device_id TEXT NOT NULL,
                platform TEXT NOT NULL,
                account TEXT,
                version_name TEXT,
                version_code INTEGER,
                os_version TEXT,
                device_model TEXT,
                arch TEXT,
                locale TEXT,
                channel TEXT,
                ip TEXT,
                first_seen TEXT NOT NULL,
                last_seen TEXT NOT NULL,
                report_count INTEGER DEFAULT 1,
                counted_date TEXT,
                PRIMARY KEY (app_id, device_id)
            );
            CREATE TABLE daily_stats (
                app_id TEXT NOT NULL,
                date TEXT NOT NULL,
                platform TEXT NOT NULL,
                version_name TEXT NOT NULL,
                active_devices INTEGER NOT NULL,
                launches INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (app_id, date, platform, version_name)
            );
            CREATE TABLE device_daily (
                app_id TEXT NOT NULL,
                device_id TEXT NOT NULL,
                date TEXT NOT NULL,
                launches INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (app_id, device_id, date)
            );
            CREATE TABLE stats_exclusions (
                app_id TEXT NOT NULL,
                kind TEXT NOT NULL,
                value TEXT NOT NULL,
                created_at TEXT NOT NULL,
                PRIMARY KEY (app_id, kind, value)
            );
            CREATE TABLE md_files (
                filename TEXT PRIMARY KEY,
                original_name TEXT NOT NULL DEFAULT '',
                title TEXT NOT NULL DEFAULT '',
                size INTEGER NOT NULL DEFAULT 0,
                uploaded_at TEXT NOT NULL
            );
            CREATE TABLE meta (
                key TEXT PRIMARY KEY,
                value TEXT
            );
        `);

        const insertApp = sqlite.prepare(`
            INSERT INTO apps (app_id, app_name, logo, banner, created_at)
            VALUES (?, ?, ?, ?, ?)
        `);
        insertApp.run('com.shop.app', 'Shop', '/app-assets/logo.png', '/app-assets/banner.png', '2026-01-01T00:00:00.000Z');
        insertApp.run('com.stats.only', 'StatsOnly', '', '', '2026-01-02T00:00:00.000Z');
        insertApp.run('com.both', 'Both', '', '', '2026-01-03T00:00:00.000Z');
        insertApp.run('com.orphan.empty', 'Orphan', '', '', '2026-01-04T00:00:00.000Z');

        sqlite.prepare(`
            INSERT INTO products (app_id, app_name, created_at) VALUES (?, ?, ?)
        `).run('com.preset.product', 'Preset', '2026-01-01T00:00:00.000Z');

        const insertVersion = sqlite.prepare(`
            INSERT INTO app_versions (
                app_id, version_code, version_name, update_description, download_url,
                force_update, file_size, md5, upload_date, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        insertVersion.run('com.shop.app', 2, '1.2.0', 'new', 'https://example.com/shop.apk', 1, 123456789, 'ABC', '2026-01-05', '2026-01-05T00:00:00.000Z');
        insertVersion.run('com.shop.app', 1, '1.0.0', 'old', 'https://example.com/old.apk', 0, null, null, '2026-01-01', '2026-01-01T00:00:00.000Z');
        insertVersion.run('com.both', 5, '5.0.0', 'both', 'https://example.com/both.apk', 0, 10, null, '2026-01-06', '2026-01-06T00:00:00.000Z');

        const insertDevice = sqlite.prepare(`
            INSERT INTO devices (
                app_id, device_id, platform, account, version_name, version_code, ip,
                first_seen, last_seen, report_count, counted_date
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        insertDevice.run(
            'com.both', 'dev-keep-001', 'android', 'alice', '1.0.0', 1, '::ffff:1.2.3.4',
            '2026-01-02T00:00:00.000Z', '2026-01-03T00:00:00.000Z', 2, '2026-01-03'
        );
        insertDevice.run(
            'com.both', 'dev-drop-002', 'android', ' alice ', '1.0.0', 1, '5.6.7.8',
            '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z', 3, '2026-01-02'
        );
        insertDevice.run(
            'com.stats.only', 'dev-solo-003', 'ios', null, '2.0.0', 2, '::ffff:9.9.9.9',
            '2026-01-01T00:00:00.000Z', '2026-01-01T08:00:00.000Z', 4, '2026-01-01'
        );

        const insertDaily = sqlite.prepare(`
            INSERT INTO daily_stats (app_id, date, platform, version_name, active_devices, launches)
            VALUES (?, ?, ?, ?, ?, ?)
        `);
        insertDaily.run('com.both', '2026-01-01', 'android', '1.0.0', 3, 4);
        insertDaily.run('com.stats.only', '2026-01-01', 'ios', '2.0.0', 1, 8);

        const insertDeviceDaily = sqlite.prepare(`
            INSERT INTO device_daily (app_id, device_id, date, launches) VALUES (?, ?, ?, ?)
        `);
        insertDeviceDaily.run('com.both', 'dev-keep-001', '2026-01-01', 1);
        insertDeviceDaily.run('com.both', 'dev-drop-002', '2026-01-01', 4);
        insertDeviceDaily.run('com.both', 'dev-drop-002', '2026-01-02', 2);
        insertDeviceDaily.run('com.stats.only', 'dev-solo-003', '2026-01-01', 7);

        const insertExclusion = sqlite.prepare(`
            INSERT INTO stats_exclusions (app_id, kind, value, created_at) VALUES (?, ?, ?, ?)
        `);
        insertExclusion.run('com.both', 'ip', '1.2.3.4', '2026-01-01T00:00:00.000Z');
        insertExclusion.run('com.both', 'account', 'alice', '2026-01-02T00:00:00.000Z');

        sqlite.prepare(`
            INSERT INTO md_files (filename, original_name, title, size, uploaded_at)
            VALUES (?, ?, ?, ?, ?)
        `).run('hello.md', 'Hello.md', 'Hello Title', 42, '2026-03-01T00:00:00.000Z');

        sqlite.prepare(`INSERT INTO meta (key, value) VALUES (?, ?)`).run('last_rollup_date', '2026-01-04');
    } finally {
        sqlite.close();
    }
}

function countSqliteApps(dataDir) {
    const conn = new DatabaseSync(path.join(dataDir, 'app.db'));
    try {
        return Number(conn.prepare('SELECT COUNT(*) AS n FROM apps').get().n);
    } finally {
        conn.close();
    }
}

describe('PostgreSQL 业务库', {concurrency: 1}, () => {
    let tempDir;
    let adminPgPool;
    let authLib;
    let db;
    let legacy;
    let appsDb;
    let statsDb;
    let mdDb;
    let migration;

    before(async () => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dummy-pg-biz-'));
        seedLegacySqliteDb(tempDir);
        adminPgPool = new Pool({connectionString: BASE_DB_URL});
        await adminPgPool.query(`CREATE SCHEMA "${TEST_SCHEMA}"`);

        const sep = BASE_DB_URL.includes('?') ? '&' : '?';
        process.env.DATA_DIR = tempDir;
        process.env.PG_POOL_MAX = '30';
        process.env.AUTH_DATABASE_URL = `${BASE_DB_URL}${sep}options=-c%20search_path%3D${TEST_SCHEMA}`;
        process.env.AUTH_ALLOW_SIGNUP = 'true';
        process.env.PASSKEY_RP_ID = 'localhost';

        authLib = require('../lib/auth');
        db = require('../utils/db');
        legacy = require('../utils/legacySqlite');
        appsDb = require('../utils/appsDb');
        statsDb = require('../utils/statsDb');
        mdDb = require('../utils/mdDb');

        await authLib.initAuth();
        migration = await db.initBusinessDb();
    }, {timeout: 120000});

    after(async () => {
        if (authLib) {
            await authLib.closeAuthPool();
        }
        if (adminPgPool) {
            await adminPgPool.query(`DROP SCHEMA IF EXISTS "${TEST_SCHEMA}" CASCADE`);
            await adminPgPool.end();
        }
        if (tempDir) {
            fs.rmSync(tempDir, {recursive: true, force: true});
        }
    });

    test('旧 app.db 自动迁入 PostgreSQL，二次启动跳过且不重复累计', async () => {
        assert.equal(migration.skipped, false);
        assert.equal(migration.ipFixCount, 2);
        assert.equal(migration.split.moved, 2);
        assert.equal(migration.split.removedOrphans, 2);
        assert.equal(migration.accountMerges.length, 1);
        assert.equal(migration.accountMerges[0].keepDeviceId, 'dev-keep-001');
        assert.deepEqual(migration.accountMerges[0].dropDeviceIds, ['dev-drop-002']);
        assert.equal(migration.aggregates.report_count, 9);
        assert.equal(migration.aggregates.active_devices, 4);
        assert.equal(migration.aggregates.daily_launches, 12);
        assert.equal(migration.aggregates.device_daily_launches, 14);

        const counts = await db.query(`
            SELECT
                (SELECT COUNT(*)::int FROM apps) AS apps,
                (SELECT COUNT(*)::int FROM app_versions) AS versions,
                (SELECT COUNT(*)::int FROM products) AS products,
                (SELECT COUNT(*)::int FROM devices) AS devices,
                (SELECT COALESCE(SUM(report_count), 0)::bigint FROM devices) AS reports,
                (SELECT COALESCE(SUM(launches), 0)::bigint FROM device_daily) AS device_launches
        `);
        assert.equal(counts.rows[0].apps, 2);
        assert.equal(counts.rows[0].versions, 3);
        assert.equal(counts.rows[0].products, 3);
        assert.equal(counts.rows[0].devices, 2);
        assert.equal(Number(counts.rows[0].reports), 9);
        assert.equal(Number(counts.rows[0].device_launches), 14);

        const kept = await db.query(`
            SELECT account, ip, report_count, first_seen
            FROM devices WHERE device_id = 'dev-keep-001'
        `);
        assert.equal(kept.rows[0].account, 'alice');
        assert.equal(kept.rows[0].ip, '1.2.3.4');
        assert.equal(Number(kept.rows[0].report_count), 5);
        assert.equal(kept.rows[0].first_seen.toISOString(), '2026-01-01T00:00:00.000Z');

        const solo = await db.query(`SELECT ip, report_count FROM devices WHERE device_id = 'dev-solo-003'`);
        assert.equal(solo.rows[0].ip, '9.9.9.9');
        assert.equal(Number(solo.rows[0].report_count), 4);

        const shop = await appsDb.getApp('com.shop.app');
        assert.equal(shop.latest.versionCode, 2);
        assert.equal(shop.latest.forceUpdate, true);
        assert.equal(shop.latest.fileSize, 123456789);
        assert.equal(typeof shop.latest.fileSize, 'number');
        assert.equal(shop.latest.md5, 'ABC');
        assert.equal(shop.history[0].releaseDate, '2026-01-01');
        assert.equal(shop.assets.logo, '/app-assets/logo.png');
        assert.equal(await appsDb.getApp('com.stats.only'), null);
        assert.equal(await appsDb.getApp('com.orphan.empty'), null);
        assert.ok(await statsDb.getProduct('com.stats.only'));
        assert.equal(await statsDb.getProduct('com.shop.app'), null);

        const summary = await statsDb.getSummary('com.both');
        assert.equal(summary.totalDevices, 1);
        assert.equal(summary.uniqueAccounts, 0);
        assert.equal(typeof summary.active1d, 'number');
        assert.equal(typeof summary.launches1d, 'number');
        assert.equal(typeof summary.avgLaunches7d, 'number');
        assert.equal(typeof summary.byPlatform[0].count, 'number');
        assert.equal(typeof summary.byVersion[0].count, 'number');
        assert.equal(typeof summary.byVersion[0].versionName, 'string');
        assert.equal(summary.exclusions.length, 2);
        assert.equal(typeof summary.exclusions[0].createdAt, 'string');

        const devices = await statsDb.listDevices({appId: 'com.both'});
        assert.equal(devices.total, 1);
        assert.equal(devices.excludedCount, 1);
        assert.equal(typeof devices.total, 'number');
        assert.equal(devices.devices[0].deviceId, 'dev-keep-001');
        assert.equal(devices.devices[0].deviceid, undefined);
        assert.equal(devices.devices[0].ip, '1.2.3.4');
        assert.equal(devices.devices[0].reportCount, 5);
        assert.equal(typeof devices.devices[0].reportCount, 'number');
        assert.equal(typeof devices.devices[0].firstSeen, 'string');
        assert.equal(devices.devices[0].excludedByIp, true);
        assert.equal(devices.devices[0].excludedByAccount, true);
        assert.equal(devices.devices[0].excluded, true);

        const dailyRows = await db.query(`
            SELECT date, launches
            FROM device_daily
            WHERE app_id = 'com.both' AND device_id = 'dev-keep-001'
            ORDER BY date ASC
        `);
        assert.deepEqual(dailyRows.rows.map((row) => ({date: row.date, launches: Number(row.launches)})), [
            {date: '2026-01-01', launches: 5},
            {date: '2026-01-02', launches: 2}
        ]);

        const products = await statsDb.listProducts();
        const preset = products.find((item) => item.appId === 'com.preset.product');
        assert.ok(preset);
        assert.equal(preset.deviceCount, 0);
        assert.equal(preset.active1d, 0);
        assert.equal(preset.launches1d, 0);
        assert.deepEqual(preset.platforms, []);
        assert.equal(typeof preset.createdAt, 'string');
        assert.equal(preset.deviceid, undefined);

        const trend = await statsDb.getTrend('com.both', 365);
        const january = trend.breakdown.find((row) => row.date === '2026-01-01');
        assert.ok(january);
        assert.equal(january.activeDevices, 3);
        assert.equal(january.launches, 4);
        assert.equal(typeof january.versionName, 'string');
        assert.ok(trend.series.every((point) => typeof point.activeDevices === 'number' && typeof point.launches === 'number'));

        const hello = await mdDb.getFile('hello.md');
        assert.equal(hello.title, 'Hello Title');
        assert.equal(hello.size, 42);
        assert.equal(typeof hello.size, 'number');
        assert.equal(hello.uploadedAt, '2026-03-01T00:00:00.000Z');

        assert.equal(fs.existsSync(path.join(tempDir, 'app.db')), true);
        assert.equal(fs.existsSync(path.join(tempDir, 'app.db.migrated')), false);
        assert.equal(countSqliteApps(tempDir), 4);

        const marker = await db.query(`SELECT value FROM meta WHERE key = 'sqlite_business_migrated'`);
        const loads = legacy.getSqliteLoadCount();
        db.resetBusinessDbForTests();
        const second = await db.initBusinessDb();
        assert.equal(second.skipped, true);
        assert.equal(second.marker, marker.rows[0].value);
        assert.equal(legacy.getSqliteLoadCount(), loads);

        const verified = await legacy.verifyLegacySqliteBusinessData(db.getPool());
        assert.equal(verified.ok, true);

        await db.query(`INSERT INTO apps (app_id, app_name) VALUES ('com.drift.app', 'Drift')`);
        try {
            const drifted = await legacy.verifyLegacySqliteBusinessData(db.getPool());
            assert.equal(drifted.ok, false);
        } finally {
            await db.query(`DELETE FROM apps WHERE app_id = 'com.drift.app'`);
        }
        assert.equal((await legacy.verifyLegacySqliteBusinessData(db.getPool())).ok, true);

        const forced = await legacy.migrateLegacySqliteBusinessData(db.getPool(), {force: true});
        assert.equal(forced.skipped, false);
        const reports = await db.query(`SELECT COALESCE(SUM(report_count), 0)::bigint AS n FROM devices`);
        const launches = await db.query(`SELECT COALESCE(SUM(launches), 0)::bigint AS n FROM device_daily`);
        assert.equal(Number(reports.rows[0].n), 9);
        assert.equal(Number(launches.rows[0].n), 14);
        assert.equal(countSqliteApps(tempDir), 4);
    });

    test('appVersions.json 与 stats.db、users.json 只读解析且不改名', () => {
        const jsonDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dummy-json-apps-'));
        const statsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dummy-stats-db-'));
        const usersDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dummy-users-json-'));
        try {
            fs.writeFileSync(path.join(jsonDir, 'appVersions.json'), JSON.stringify({
                apps: {
                    'com.json.app': {
                        packageName: 'com.json.app',
                        appName: 'JsonApp',
                        assets: {logo: '/logo.png', banner: ''},
                        latest: {
                            versionCode: 3,
                            versionName: '3.0.0',
                            forceUpdate: true,
                            fileSize: 8
                        },
                        history: [
                            {versionCode: 3, versionName: 'dup'},
                            {versionCode: 2, versionName: '2.0.0'}
                        ]
                    }
                }
            }));
            const jsonReport = legacy.inspectLegacyBusinessData(jsonDir);
            assert.equal(jsonReport.source.kind, 'appVersions.json');
            assert.equal(jsonReport.snapshot.apps.length, 1);
            assert.equal(jsonReport.snapshot.appVersions.length, 2);
            const version3 = jsonReport.snapshot.appVersions.find((row) => row.version_code === 3);
            assert.equal(version3.version_name, '3.0.0');
            assert.equal(version3.force_update, true);
            assert.equal(fs.existsSync(path.join(jsonDir, 'appVersions.json')), true);

            const sqlite = new DatabaseSync(path.join(statsDir, 'stats.db'));
            sqlite.exec(`
                CREATE TABLE products (
                    app_id TEXT PRIMARY KEY,
                    app_name TEXT,
                    created_at TEXT NOT NULL
                );
                CREATE TABLE devices (
                    app_id TEXT NOT NULL,
                    device_id TEXT NOT NULL,
                    platform TEXT NOT NULL,
                    account TEXT,
                    ip TEXT,
                    first_seen TEXT NOT NULL,
                    last_seen TEXT NOT NULL,
                    report_count INTEGER,
                    PRIMARY KEY (app_id, device_id)
                );
            `);
            sqlite.prepare(`INSERT INTO products (app_id, app_name, created_at) VALUES (?, ?, ?)`).run(
                'com.legacy.stats', 'Legacy', '2026-01-01T00:00:00.000Z'
            );
            sqlite.prepare(`
                INSERT INTO devices (app_id, device_id, platform, ip, first_seen, last_seen, report_count)
                VALUES (?, ?, ?, ?, ?, ?, ?)
            `).run(
                'com.legacy.stats', 'legacy-device-1', 'android', '::ffff:8.8.8.8',
                '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z', 1
            );
            sqlite.close();
            const statsReport = legacy.inspectLegacyBusinessData(statsDir);
            assert.equal(statsReport.source.kind, 'stats.db');
            assert.equal(statsReport.ipFixCount, 1);
            assert.equal(statsReport.snapshot.devices[0].ip, '8.8.8.8');
            assert.equal(fs.existsSync(path.join(statsDir, 'stats.db')), true);
            assert.equal(fs.existsSync(path.join(statsDir, 'app.db')), false);

            fs.writeFileSync(path.join(usersDir, 'users.json'), JSON.stringify({
                dave: {
                    password: 'hash',
                    email: 'dave@example.com',
                    displayName: 'Dave',
                    role: 'user',
                    created_at: '2026-01-01T00:00:00.000Z'
                }
            }));
            const users = legacy.readLegacySqliteUsers(usersDir);
            assert.equal(users.length, 1);
            assert.equal(users[0].username, 'dave');
            assert.equal(users[0].display_name, 'Dave');
            assert.equal(users[0].email, 'dave@example.com');
            assert.equal(fs.existsSync(path.join(usersDir, 'users.json')), true);
        } finally {
            fs.rmSync(jsonDir, {recursive: true, force: true});
            fs.rmSync(statsDir, {recursive: true, force: true});
            fs.rmSync(usersDir, {recursive: true, force: true});
        }
    });

    test('应用版本增删改保持原 JSON 结构', async () => {
        await assert.rejects(() => appsDb.upsertVersion({packageName: '', version: {versionCode: 1}}));
        await assert.rejects(() => appsDb.upsertVersion({packageName: 'com.crud.app', version: {versionCode: 'nope'}}));

        const created = await appsDb.upsertVersion({
            packageName: 'com.crud.app',
            appName: 'Crud',
            version: {
                versionName: '1.0.0',
                versionCode: 1,
                updateDescription: 'init',
                downloadUrl: 'https://example.com/a.apk',
                forceUpdate: true,
                fileSize: 99,
                md5: 'MD5'
            }
        });
        assert.equal(created.replaced, null);
        assert.equal(created.version.forceUpdate, true);
        assert.equal(created.version.fileSize, 99);
        assert.equal(typeof created.version.fileSize, 'number');

        const replaced = await appsDb.upsertVersion({
            packageName: 'com.crud.app',
            version: {
                versionName: '1.0.1',
                versionCode: 1,
                updateDescription: 'replace',
                downloadUrl: 'https://example.com/b.apk',
                forceUpdate: false
            }
        });
        assert.equal(replaced.replaced.versionName, '1.0.0');
        assert.equal(replaced.version.versionName, '1.0.1');
        assert.equal(replaced.version.forceUpdate, false);

        await appsDb.upsertVersion({
            packageName: 'com.crud.app',
            version: {
                versionName: '2.0.0',
                versionCode: 2,
                updateDescription: 'next',
                downloadUrl: 'https://example.com/c.apk'
            }
        });
        const app = await appsDb.getApp('com.crud.app');
        assert.equal(app.latest.versionCode, 2);
        assert.equal(app.history.length, 1);
        assert.equal(app.history[0].versionCode, 1);
        assert.ok(app.history[0].releaseDate);

        const assets = await appsDb.setAsset('com.crud.app', 'logo', '/app-assets/x.png');
        assert.equal(assets.logo, '/app-assets/x.png');
        assert.equal(await appsDb.setAsset('missing.app', 'logo', '/x'), null);
        await assert.rejects(() => appsDb.setAsset('com.crud.app', 'icon', '/x'));

        const removed = await appsDb.deleteVersion('com.crud.app', 1);
        assert.equal(removed.appRemoved, false);
        assert.equal(removed.removedAssets, null);
        const removedLast = await appsDb.deleteVersion('com.crud.app', 2);
        assert.equal(removedLast.appRemoved, true);
        assert.equal(removedLast.removedAssets.logo, '/app-assets/x.png');
        assert.equal(await appsDb.getApp('com.crud.app'), null);
        assert.equal(await appsDb.deleteVersion('com.shop.app', 999), null);

        const latests = await appsDb.listLatestVersions();
        const shop = latests.find((item) => item.packageName === 'com.shop.app');
        assert.equal(shop.versionCode, 2);
        assert.equal(shop.forceUpdate, true);
        const listed = await appsDb.listApps();
        assert.equal(listed.some((item) => item.packageName === 'com.shop.app'), true);
        assert.equal(listed.some((item) => item.packageName === 'com.stats.only'), false);
    });

    test('统计上报、并发锁、排除名单与数值类型', async () => {
        await statsDb.upsertReport({
            appId: 'com.stats.beat',
            deviceId: 'heartbeat-device-1',
            platform: 'ios',
            event: 'launch',
            versionName: '1.0',
            versionCode: 1,
            ip: '10.0.0.8'
        });
        await statsDb.upsertReport({
            appId: 'com.stats.beat',
            deviceId: 'heartbeat-device-1',
            platform: 'ios',
            event: 'heartbeat',
            versionName: '1.1',
            versionCode: 2,
            ip: '::ffff:10.0.0.9'
        });
        const beatDevices = await statsDb.listDevices({appId: 'com.stats.beat'});
        assert.equal(beatDevices.devices[0].reportCount, 1);
        assert.equal(beatDevices.devices[0].versionName, '1.1');
        assert.equal(beatDevices.devices[0].versionCode, 2);
        assert.equal(beatDevices.devices[0].ip, '10.0.0.9');
        const beatSummary = await statsDb.getSummary('com.stats.beat');
        assert.equal(beatSummary.totalDevices, 1);
        assert.equal(beatSummary.launches1d, 1);
        assert.equal(typeof beatSummary.active1d, 'number');

        const accountApp = 'com.stats.account';
        await statsDb.upsertReport({
            appId: accountApp,
            deviceId: 'account-device-a',
            platform: 'android',
            account: 'carol',
            event: 'launch',
            versionName: '1',
            ip: '10.8.0.1'
        });
        await statsDb.upsertReport({
            appId: accountApp,
            deviceId: 'account-device-b',
            platform: 'android',
            account: 'carol',
            event: 'launch',
            versionName: '1',
            ip: '10.8.0.2'
        });
        const accountDevices = await statsDb.listDevices({appId: accountApp});
        assert.equal(accountDevices.total, 1);
        assert.equal(accountDevices.devices[0].deviceId, 'account-device-b');
        assert.equal(accountDevices.devices[0].reportCount, 2);
        const accountDaily = await statsDb.getDeviceDaily(accountApp, 'account-device-b', 7);
        assert.equal(accountDaily.series.reduce((sum, point) => sum + point.launches, 0), 2);
        assert.equal(await statsDb.getDeviceDaily(accountApp, 'account-device-a', 7), null);

        await Promise.all(Array.from({length: 20}, () => statsDb.upsertReport({
            appId: 'com.stats.concurrent',
            deviceId: 'concurrent-device-01',
            platform: 'windows',
            event: 'launch',
            versionName: '9.0',
            ip: '10.1.0.1'
        })));
        const concurrent = await statsDb.getSummary('com.stats.concurrent');
        assert.equal(concurrent.totalDevices, 1);
        assert.equal(concurrent.launches1d, 20);
        const concurrentDevices = await statsDb.listDevices({appId: 'com.stats.concurrent'});
        assert.equal(concurrentDevices.devices[0].reportCount, 20);
        assert.equal(typeof concurrentDevices.devices[0].firstSeen, 'string');
        assert.equal(concurrentDevices.devices[0].excludedByIp, false);

        await Promise.all(Array.from({length: 20}, (_, index) => statsDb.upsertReport({
            appId: 'com.stats.mixed',
            deviceId: `mixed-device-${String(index).padStart(2, '0')}`,
            platform: 'android',
            account: index < 10 ? 'same-account' : `user-${index}`,
            event: 'launch',
            versionName: '1.0',
            ip: `10.2.0.${index + 1}`
        })));
        const mixed = await statsDb.getSummary('com.stats.mixed');
        assert.equal(mixed.totalDevices, 11);
        assert.equal(mixed.launches1d, 20);
        assert.equal(typeof mixed.uniqueAccounts, 'number');

        await Promise.all([0, 1, 2, 3].map((index) => statsDb.upsertReport({
            appId: `com.parallel.app${index}`,
            deviceId: 'parallel-device-01',
            platform: 'linux',
            event: 'launch',
            ip: '10.9.0.1'
        })));

        const added = await statsDb.addExclusion(accountApp, 'ip', '10.8.0.2');
        assert.equal(added.exclusions.some((item) => item.kind === 'ip' && item.value === '10.8.0.2'), true);
        assert.equal(typeof added.exclusions[0].createdAt, 'string');
        const excludedSummary = await statsDb.getSummary(accountApp);
        assert.equal(excludedSummary.launches1d, 0);
        assert.equal(excludedSummary.totalDevices, 1);
        const excludedDevices = await statsDb.listDevices({appId: accountApp});
        assert.equal(excludedDevices.devices[0].excludedByIp, true);
        assert.equal(excludedDevices.excludedCount, 1);
        await statsDb.removeExclusion(accountApp, 'ip', '10.8.0.2');
        assert.equal((await statsDb.getSummary(accountApp)).launches1d, 2);

        const trend = await statsDb.getTrend(accountApp, 14);
        assert.ok(trend.series.length >= 1);
        assert.ok(trend.series.every((point) =>
            typeof point.activeDevices === 'number'
            && typeof point.launches === 'number'
            && typeof point.avgLaunches === 'number'
        ));
        assert.ok(trend.series.some((point) => point.launches > 0));
        assert.ok(trend.breakdown.every((row) =>
            typeof row.activeDevices === 'number' && typeof row.versionName === 'string'
        ));

        const productRow = (await statsDb.listProducts()).find((item) => item.appId === accountApp);
        assert.equal(typeof productRow.deviceCount, 'number');
        assert.equal(typeof productRow.active1d, 'number');
        assert.equal(typeof productRow.launches1d, 'number');
        assert.equal(typeof productRow.createdAt, 'string');
        assert.ok(Array.isArray(productRow.platforms));

        assert.equal(await statsDb.getSummary('missing-app'), null);
        assert.equal(await statsDb.renameProduct(accountApp, '账号产品'), true);
        assert.equal((await statsDb.getProduct(accountApp)).app_name, '账号产品');
        assert.equal(await statsDb.renameProduct('missing-app', 'x'), false);
        assert.equal(await statsDb.deleteProduct(accountApp), true);
        assert.equal(await statsDb.getProduct(accountApp), null);
        assert.equal(await statsDb.deleteProduct(accountApp), false);
    });

    test('Markdown 元信息读写', async () => {
        const saved = await mdDb.upsertFile({
            filename: 'note-a.md',
            originalName: '笔记.md',
            title: '标题',
            size: 3000000000,
            uploadedAt: '2026-06-01T08:09:10.000Z'
        });
        assert.equal(saved.size, 3000000000);
        assert.equal(typeof saved.size, 'number');
        assert.equal(saved.uploadedAt, '2026-06-01T08:09:10.000Z');
        assert.equal(saved.originalName, '笔记.md');

        const replaced = await mdDb.upsertFile({
            filename: 'note-a.md',
            originalName: '笔记.md',
            title: '新标题',
            size: 12,
            uploadedAt: '2026-06-02T00:00:00.000Z'
        });
        assert.equal(replaced.title, '新标题');
        assert.equal(replaced.size, 12);

        await mdDb.upsertFile({
            filename: 'note-b.md',
            originalName: 'b.md',
            title: 'B',
            size: 1,
            uploadedAt: '2026-07-01T00:00:00.000Z'
        });
        const all = await mdDb.getAllFiles();
        const indexB = all.findIndex((file) => file.filename === 'note-b.md');
        const indexA = all.findIndex((file) => file.filename === 'note-a.md');
        assert.ok(indexB >= 0 && indexA >= 0 && indexB < indexA);

        await mdDb.deleteFile('note-a.md');
        assert.equal(await mdDb.getFile('note-a.md'), null);
        assert.ok(await mdDb.getFile('hello.md'));
    });

    test('统计维护任务可重复执行', async () => {
        const first = await statsDb.runMaintenance();
        assert.equal(typeof first.rolledUp, 'boolean');
        if (first.rolledUp) {
            assert.equal(typeof first.date, 'string');
            assert.equal(typeof first.purged.devices, 'number');
            assert.equal(typeof first.purged.daily, 'number');
            assert.equal(typeof first.purged.deviceDaily, 'number');
        }
        const second = await statsDb.runMaintenance();
        assert.equal(second.rolledUp, false);
        assert.equal(typeof second.date, 'string');
    });
});
