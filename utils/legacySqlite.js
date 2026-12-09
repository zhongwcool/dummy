/**
 * 旧版 SQLite / JSON 的只读提取。
 *
 * 仅当 DATA_DIR 里确实有 app.db、stats.db 或 appVersions.json 时才加载 node:sqlite。
 * 不改名、不删除这些文件。业务写入由调用方在 PostgreSQL 事务中完成。
 */
const fs = require('fs');
const path = require('path');

const MIGRATED_META_KEY = 'sqlite_business_migrated';
const BUSINESS_TABLES = [
    'apps',
    'app_versions',
    'products',
    'devices',
    'daily_stats',
    'device_daily',
    'stats_exclusions',
    'md_files',
    'meta'
];

let sqliteLoadCount = 0;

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

function getDataDir() {
    if (process.env.DATA_DIR && String(process.env.DATA_DIR).trim()) {
        return path.resolve(process.env.DATA_DIR);
    }
    return path.join(__dirname, '..', 'data');
}

function getSqliteLoadCount() {
    return sqliteLoadCount;
}

function loadDatabaseSync() {
    sqliteLoadCount += 1;
    try {
        return require('node:sqlite').DatabaseSync;
    } catch (error) {
        throw new Error(`需要 Node.js 22.13+ 的内置 sqlite，当前版本是 ${process.version}`);
    }
}

function emptySnapshot() {
    return {
        apps: [],
        appVersions: [],
        products: [],
        devices: [],
        dailyStats: [],
        deviceDaily: [],
        exclusions: [],
        mdFiles: [],
        meta: []
    };
}

function locateLegacySource(dataDir) {
    const appDb = path.join(dataDir, 'app.db');
    const statsDb = path.join(dataDir, 'stats.db');
    const jsonPath = path.join(dataDir, 'appVersions.json');
    if (fs.existsSync(appDb)) {
        return {kind: 'app.db', dbPath: appDb, jsonPath};
    }
    if (fs.existsSync(statsDb)) {
        return {kind: 'stats.db', dbPath: statsDb, jsonPath};
    }
    if (fs.existsSync(jsonPath)) {
        return {kind: 'appVersions.json', dbPath: null, jsonPath};
    }
    return null;
}

function checkpointWal(filePath) {
    const walPath = `${filePath}-wal`;
    if (!fs.existsSync(walPath)) {
        return;
    }
    const DatabaseSync = loadDatabaseSync();
    const conn = new DatabaseSync(filePath, {timeout: 5000});
    try {
        conn.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch (error) {
        console.warn(`[db] SQLite checkpoint 失败，继续读取已提交数据: ${error.message}`);
    } finally {
        conn.close();
    }
}

function openSqliteRead(filePath) {
    checkpointWal(filePath);
    const DatabaseSync = loadDatabaseSync();
    try {
        return new DatabaseSync(filePath, {readOnly: true, timeout: 5000});
    } catch (error) {
        console.warn(`[db] 只读打开 SQLite 失败，改为普通打开: ${error.message}`);
        return new DatabaseSync(filePath, {timeout: 5000});
    }
}

function tableExists(conn, table) {
    const row = conn.prepare(
        "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?"
    ).get(table);
    return Boolean(row);
}

function columnNames(conn, table) {
    return conn.prepare(`PRAGMA table_info(${table})`).all().map((col) => col.name);
}

function countTable(conn, table) {
    if (!tableExists(conn, table)) {
        return 0;
    }
    return Number(conn.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n) || 0;
}

function readTable(conn, table) {
    if (!tableExists(conn, table)) {
        return [];
    }
    if (table === 'stats_exclusions' && !columnNames(conn, table).includes('app_id')) {
        return [];
    }
    return conn.prepare(`SELECT * FROM ${table}`).all();
}

function text(value, fallback = null) {
    if (value == null) {
        return fallback;
    }
    return String(value);
}

function integer(value, fallback = null) {
    if (value == null || value === '') {
        return fallback;
    }
    const n = Number(value);
    return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function flag(value) {
    return value === true || value === 1 || value === '1' || value === 't' || value === 'true';
}

function dedupeBy(rows, keyFn) {
    const map = new Map();
    for (const row of rows) {
        map.set(keyFn(row), row);
    }
    return Array.from(map.values());
}

function snapshotFromSqlite(conn) {
    const snapshot = emptySnapshot();
    const rawCounts = {};
    for (const table of BUSINESS_TABLES) {
        rawCounts[table] = countTable(conn, table);
    }

    snapshot.apps = readTable(conn, 'apps').map((row) => ({
        app_id: text(row.app_id, ''),
        app_name: row.app_name == null ? null : String(row.app_name),
        logo: row.logo == null ? '' : String(row.logo),
        banner: row.banner == null ? '' : String(row.banner),
        created_at: text(row.created_at, nowIso())
    })).filter((row) => row.app_id);

    snapshot.appVersions = readTable(conn, 'app_versions').map((row) => ({
        app_id: text(row.app_id, ''),
        version_code: integer(row.version_code),
        version_name: text(row.version_name, ''),
        update_description: text(row.update_description, ''),
        download_url: text(row.download_url, ''),
        force_update: flag(row.force_update),
        file_size: row.file_size == null ? null : integer(row.file_size),
        md5: row.md5 == null || row.md5 === '' ? null : String(row.md5),
        upload_date: row.upload_date == null ? null : String(row.upload_date),
        created_at: text(row.created_at, nowIso())
    })).filter((row) => row.app_id && row.version_code != null);

    snapshot.products = readTable(conn, 'products').map((row) => ({
        app_id: text(row.app_id, ''),
        app_name: row.app_name == null ? null : String(row.app_name),
        created_at: text(row.created_at, nowIso())
    })).filter((row) => row.app_id);

    snapshot.devices = readTable(conn, 'devices').map((row) => ({
        app_id: text(row.app_id, ''),
        device_id: text(row.device_id, ''),
        platform: text(row.platform, ''),
        account: row.account == null ? null : String(row.account),
        version_name: row.version_name == null ? null : String(row.version_name),
        version_code: row.version_code == null ? null : integer(row.version_code),
        os_version: row.os_version == null ? null : String(row.os_version),
        device_model: row.device_model == null ? null : String(row.device_model),
        arch: row.arch == null ? null : String(row.arch),
        locale: row.locale == null ? null : String(row.locale),
        channel: row.channel == null ? null : String(row.channel),
        ip: row.ip == null ? null : String(row.ip),
        first_seen: text(row.first_seen, nowIso()),
        last_seen: text(row.last_seen, nowIso()),
        report_count: integer(row.report_count, 0),
        counted_date: row.counted_date == null ? null : String(row.counted_date)
    })).filter((row) => row.app_id && row.device_id);

    snapshot.dailyStats = readTable(conn, 'daily_stats').map((row) => ({
        app_id: text(row.app_id, ''),
        date: text(row.date, ''),
        platform: text(row.platform, ''),
        version_name: text(row.version_name, ''),
        active_devices: integer(row.active_devices, 0),
        launches: integer(row.launches, 0)
    })).filter((row) => row.app_id && row.date);

    snapshot.deviceDaily = readTable(conn, 'device_daily').map((row) => ({
        app_id: text(row.app_id, ''),
        device_id: text(row.device_id, ''),
        date: text(row.date, ''),
        launches: integer(row.launches, 0)
    })).filter((row) => row.app_id && row.device_id && row.date);

    snapshot.exclusions = readTable(conn, 'stats_exclusions').map((row) => ({
        app_id: text(row.app_id, ''),
        kind: text(row.kind, ''),
        value: text(row.value, ''),
        created_at: text(row.created_at, nowIso())
    })).filter((row) => row.app_id && row.kind && row.value);

    snapshot.mdFiles = readTable(conn, 'md_files').map((row) => ({
        filename: text(row.filename, ''),
        original_name: text(row.original_name, ''),
        title: text(row.title, ''),
        size: integer(row.size, 0),
        uploaded_at: text(row.uploaded_at, nowIso())
    })).filter((row) => row.filename);

    const metaMap = new Map();
    for (const row of readTable(conn, 'meta')) {
        if (row.key == null || String(row.key) === MIGRATED_META_KEY) {
            continue;
        }
        metaMap.set(String(row.key), {
            key: String(row.key),
            value: row.value == null ? null : String(row.value)
        });
    }
    snapshot.meta = Array.from(metaMap.values());

    snapshot.apps = dedupeBy(snapshot.apps, (row) => row.app_id);
    snapshot.appVersions = dedupeBy(snapshot.appVersions, (row) => `${row.app_id}\0${row.version_code}`);
    snapshot.products = dedupeBy(snapshot.products, (row) => row.app_id);
    snapshot.devices = dedupeBy(snapshot.devices, (row) => `${row.app_id}\0${row.device_id}`);
    snapshot.dailyStats = dedupeBy(
        snapshot.dailyStats,
        (row) => `${row.app_id}\0${row.date}\0${row.platform}\0${row.version_name}`
    );
    snapshot.deviceDaily = dedupeBy(
        snapshot.deviceDaily,
        (row) => `${row.app_id}\0${row.device_id}\0${row.date}`
    );
    snapshot.exclusions = dedupeBy(snapshot.exclusions, (row) => `${row.app_id}\0${row.kind}\0${row.value}`);
    snapshot.mdFiles = dedupeBy(snapshot.mdFiles, (row) => row.filename);

    return {snapshot, rawCounts};
}

function readJson(filePath) {
    try {
        return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (error) {
        console.error(`[db] 读取 ${path.basename(filePath)} 失败，跳过导入:`, error.message);
        return null;
    }
}

function normalizeLegacyAppStore(raw) {
    if (raw && raw.apps && typeof raw.apps === 'object' && !Array.isArray(raw.apps)) {
        return raw.apps;
    }
    if (raw && raw.android && raw.android.latest && raw.android.latest.packageName) {
        const packageName = raw.android.latest.packageName;
        return {
            [packageName]: {
                packageName,
                latest: raw.android.latest,
                history: raw.android.history || []
            }
        };
    }
    return {};
}

function hasVersion(version) {
    return Boolean(version && typeof version === 'object' && version.versionCode != null);
}

function importAppVersionsJson(snapshot, jsonPath) {
    if (!jsonPath || !fs.existsSync(jsonPath) || snapshot.appVersions.length > 0) {
        return null;
    }
    const raw = readJson(jsonPath);
    if (!raw) {
        return null;
    }
    const apps = normalizeLegacyAppStore(raw);
    const now = nowIso();
    const today = todayDate();
    const seen = new Set(snapshot.appVersions.map((row) => `${row.app_id}\0${row.version_code}`));
    let appCount = 0;
    let versionCount = 0;

    for (const [key, app] of Object.entries(apps)) {
        if (!app || typeof app !== 'object') {
            continue;
        }
        const packageName = String(app.packageName || key || '').trim();
        if (!packageName) {
            continue;
        }
        const assets = app.assets && typeof app.assets === 'object' ? app.assets : {};
        const appName = app.appName || packageName.split('.').pop() || packageName;
        const logo = typeof assets.logo === 'string' ? assets.logo : '';
        const banner = typeof assets.banner === 'string' ? assets.banner : '';
        let appRow = snapshot.apps.find((row) => row.app_id === packageName);
        if (!appRow) {
            appRow = {
                app_id: packageName,
                app_name: appName,
                logo,
                banner,
                created_at: now
            };
            snapshot.apps.push(appRow);
        } else {
            if (appName) {
                appRow.app_name = appName;
            }
            appRow.logo = logo;
            appRow.banner = banner;
        }
        appCount += 1;

        const versions = [];
        if (hasVersion(app.latest)) {
            versions.push(app.latest);
        }
        for (const item of app.history || []) {
            if (hasVersion(item)) {
                versions.push(item);
            }
        }
        for (const version of versions) {
            const versionCode = parseInt(version.versionCode, 10);
            if (!Number.isFinite(versionCode)) {
                continue;
            }
            const id = `${packageName}\0${versionCode}`;
            if (seen.has(id)) {
                continue;
            }
            seen.add(id);
            snapshot.appVersions.push({
                app_id: packageName,
                version_code: versionCode,
                version_name: String(version.versionName || ''),
                update_description: String(version.updateDescription || ''),
                download_url: String(version.downloadUrl || ''),
                force_update: version.forceUpdate === true || version.forceUpdate === 'true',
                file_size: version.fileSize != null ? integer(version.fileSize) : null,
                md5: version.md5 || null,
                upload_date: version.uploadDate || version.releaseDate || today,
                created_at: now
            });
            versionCount += 1;
        }
    }

    return {apps: appCount, versions: versionCount};
}

function normalizeMappedIp(ip) {
    if (ip == null) {
        return ip;
    }
    const textValue = String(ip);
    if (!/::ffff:/i.test(textValue)) {
        return ip;
    }
    return textValue.replace(/^.*::ffff:/i, '');
}

function splitProducts(snapshot) {
    const done = snapshot.meta.some((row) => row.key === 'stats_products_split');
    if (done) {
        return {applied: false, moved: 0, removedOrphans: 0};
    }
    const versionApps = new Set(snapshot.appVersions.map((row) => row.app_id));
    const statApps = new Set();
    for (const row of snapshot.devices) {
        statApps.add(row.app_id);
    }
    for (const row of snapshot.dailyStats) {
        statApps.add(row.app_id);
    }
    for (const row of snapshot.deviceDaily) {
        statApps.add(row.app_id);
    }
    const productIds = new Set(snapshot.products.map((row) => row.app_id));
    let moved = 0;
    for (const app of snapshot.apps) {
        if (!statApps.has(app.app_id) || productIds.has(app.app_id)) {
            continue;
        }
        snapshot.products.push({
            app_id: app.app_id,
            app_name: app.app_name,
            created_at: app.created_at || nowIso()
        });
        productIds.add(app.app_id);
        moved += 1;
    }
    const before = snapshot.apps.length;
    snapshot.apps = snapshot.apps.filter((app) => versionApps.has(app.app_id));
    snapshot.meta.push({key: 'stats_products_split', value: nowIso()});
    return {applied: true, moved, removedOrphans: before - snapshot.apps.length};
}

function fixMappedIps(snapshot) {
    let ipFixCount = 0;
    for (const row of snapshot.devices) {
        const next = normalizeMappedIp(row.ip);
        if (next !== row.ip) {
            row.ip = next;
            ipFixCount += 1;
        }
    }
    return ipFixCount;
}

function sqlTrim(value) {
    return String(value == null ? '' : value).replace(/^ +| +$/g, '');
}

function compareDeviceDesc(a, b) {
    const seenA = String(a.last_seen || '');
    const seenB = String(b.last_seen || '');
    if (seenA !== seenB) {
        return seenA < seenB ? 1 : -1;
    }
    const idA = String(a.device_id || '');
    const idB = String(b.device_id || '');
    if (idA !== idB) {
        return idA < idB ? 1 : -1;
    }
    return 0;
}

function mergeDailyRows(rows, appId, fromId, toId) {
    if (!fromId || !toId || fromId === toId) {
        return rows;
    }
    const next = [];
    const index = new Map();
    for (const row of rows) {
        if (row.app_id === appId && row.device_id === fromId) {
            continue;
        }
        next.push(row);
        if (row.app_id === appId && row.device_id === toId) {
            index.set(row.date, row);
        }
    }
    for (const row of rows) {
        if (row.app_id !== appId || row.device_id !== fromId) {
            continue;
        }
        const existing = index.get(row.date);
        const launches = Number(row.launches) || 0;
        if (existing) {
            existing.launches = (Number(existing.launches) || 0) + launches;
        } else {
            const copied = {...row, device_id: toId, launches};
            next.push(copied);
            index.set(row.date, copied);
        }
    }
    return next;
}

function dedupeAccounts(snapshot) {
    const groups = new Map();
    for (const row of snapshot.devices) {
        const account = sqlTrim(row.account);
        if (!account) {
            continue;
        }
        const mapKey = `${row.app_id}\0${account}`;
        let group = groups.get(mapKey);
        if (!group) {
            group = {appId: row.app_id, account, rows: []};
            groups.set(mapKey, group);
        }
        group.rows.push(row);
    }

    const merges = [];
    const dropIds = new Set();
    for (const group of groups.values()) {
        if (group.rows.length < 2) {
            continue;
        }
        group.rows.sort(compareDeviceDesc);
        const keep = group.rows[0];
        let firstSeen = keep.first_seen;
        let reports = 0;
        for (const row of group.rows) {
            reports += Number(row.report_count) || 0;
            if (row.first_seen && (!firstSeen || row.first_seen < firstSeen)) {
                firstSeen = row.first_seen;
            }
        }
        const dropped = [];
        for (let i = 1; i < group.rows.length; i++) {
            const row = group.rows[i];
            snapshot.deviceDaily = mergeDailyRows(snapshot.deviceDaily, row.app_id, row.device_id, keep.device_id);
            dropIds.add(`${row.app_id}\0${row.device_id}`);
            dropped.push(row.device_id);
        }
        keep.first_seen = firstSeen;
        keep.report_count = reports;
        merges.push({
            appId: group.appId,
            account: group.account,
            keepDeviceId: keep.device_id,
            dropDeviceIds: dropped,
            reportCount: reports
        });
    }
    if (dropIds.size) {
        snapshot.devices = snapshot.devices.filter((row) => !dropIds.has(`${row.app_id}\0${row.device_id}`));
    }
    return merges;
}

function cleanSnapshot(snapshot) {
    const split = splitProducts(snapshot);
    const ipFixCount = fixMappedIps(snapshot);
    const accountMerges = dedupeAccounts(snapshot);
    return {split, ipFixCount, accountMerges};
}

function sumField(rows, field) {
    return rows.reduce((total, row) => total + (Number(row[field]) || 0), 0);
}

function cleanedCounts(snapshot) {
    return {
        apps: snapshot.apps.length,
        app_versions: snapshot.appVersions.length,
        products: snapshot.products.length,
        devices: snapshot.devices.length,
        daily_stats: snapshot.dailyStats.length,
        device_daily: snapshot.deviceDaily.length,
        stats_exclusions: snapshot.exclusions.length,
        md_files: snapshot.mdFiles.length,
        meta: snapshot.meta.length
    };
}

function snapshotAggregates(snapshot) {
    return {
        report_count: sumField(snapshot.devices, 'report_count'),
        active_devices: sumField(snapshot.dailyStats, 'active_devices'),
        daily_launches: sumField(snapshot.dailyStats, 'launches'),
        device_daily_launches: sumField(snapshot.deviceDaily, 'launches')
    };
}

function zeroCounts() {
    const counts = {};
    for (const table of BUSINESS_TABLES) {
        counts[table] = 0;
    }
    return counts;
}

function inspectLegacyBusinessData(dataDir = getDataDir()) {
    const source = locateLegacySource(dataDir);
    if (!source) {
        return {
            source: null,
            rawCounts: zeroCounts(),
            jsonImported: null,
            split: {applied: false, moved: 0, removedOrphans: 0},
            ipFixCount: 0,
            accountMerges: [],
            snapshot: emptySnapshot(),
            cleanedCounts: zeroCounts(),
            aggregates: snapshotAggregates(emptySnapshot())
        };
    }

    let snapshot = emptySnapshot();
    let rawCounts = zeroCounts();
    if (source.dbPath) {
        const conn = openSqliteRead(source.dbPath);
        try {
            const loaded = snapshotFromSqlite(conn);
            snapshot = loaded.snapshot;
            rawCounts = loaded.rawCounts;
        } finally {
            conn.close();
        }
    }

    const jsonImported = importAppVersionsJson(snapshot, source.jsonPath);
    const cleaned = cleanSnapshot(snapshot);
    return {
        source,
        rawCounts,
        jsonImported,
        split: cleaned.split,
        ipFixCount: cleaned.ipFixCount,
        accountMerges: cleaned.accountMerges,
        snapshot,
        cleanedCounts: cleanedCounts(snapshot),
        aggregates: snapshotAggregates(snapshot)
    };
}

function readUsersFromSqlite(filePath) {
    const conn = openSqliteRead(filePath);
    try {
        if (!tableExists(conn, 'users')) {
            return [];
        }
        return conn.prepare(`
            SELECT username, password, email, display_name, role, created_at, last_login
            FROM users
            ORDER BY created_at ASC, username ASC
        `).all();
    } finally {
        conn.close();
    }
}

function readUsersFromJson(filePath) {
    if (!fs.existsSync(filePath)) {
        return [];
    }
    const raw = readJson(filePath);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return [];
    }
    const rows = [];
    for (const [username, user] of Object.entries(raw)) {
        if (!user || typeof user !== 'object' || !user.password) {
            continue;
        }
        rows.push({
            username: String(username).trim(),
            password: user.password,
            email: user.email || '',
            display_name: user.displayName || username,
            role: user.role || 'user',
            created_at: user.created_at || nowIso(),
            last_login: user.last_login || null
        });
    }
    return rows;
}

function readLegacySqliteUsers(dataDir = getDataDir()) {
    const appDb = path.join(dataDir, 'app.db');
    if (fs.existsSync(appDb)) {
        const rows = readUsersFromSqlite(appDb);
        if (rows.length) {
            return rows;
        }
    } else {
        const statsDb = path.join(dataDir, 'stats.db');
        if (fs.existsSync(statsDb)) {
            const rows = readUsersFromSqlite(statsDb);
            if (rows.length) {
                return rows;
            }
        }
    }
    return readUsersFromJson(path.join(dataDir, 'users.json'));
}

const INSERT_PLAN = [
    {
        table: 'apps',
        rows: (snapshot) => snapshot.apps,
        columns: ['app_id', 'app_name', 'logo', 'banner', 'created_at'],
        conflict: `
            ON CONFLICT (app_id) DO UPDATE SET
                app_name = EXCLUDED.app_name,
                logo = EXCLUDED.logo,
                banner = EXCLUDED.banner,
                created_at = EXCLUDED.created_at`
    },
    {
        table: 'app_versions',
        rows: (snapshot) => snapshot.appVersions,
        columns: [
            'app_id', 'version_code', 'version_name', 'update_description', 'download_url',
            'force_update', 'file_size', 'md5', 'upload_date', 'created_at'
        ],
        conflict: `
            ON CONFLICT (app_id, version_code) DO UPDATE SET
                version_name = EXCLUDED.version_name,
                update_description = EXCLUDED.update_description,
                download_url = EXCLUDED.download_url,
                force_update = EXCLUDED.force_update,
                file_size = EXCLUDED.file_size,
                md5 = EXCLUDED.md5,
                upload_date = EXCLUDED.upload_date,
                created_at = EXCLUDED.created_at`
    },
    {
        table: 'products',
        rows: (snapshot) => snapshot.products,
        columns: ['app_id', 'app_name', 'created_at'],
        conflict: `
            ON CONFLICT (app_id) DO UPDATE SET
                app_name = EXCLUDED.app_name,
                created_at = EXCLUDED.created_at`
    },
    {
        table: 'devices',
        rows: (snapshot) => snapshot.devices,
        columns: [
            'app_id', 'device_id', 'platform', 'account', 'version_name', 'version_code',
            'os_version', 'device_model', 'arch', 'locale', 'channel', 'ip',
            'first_seen', 'last_seen', 'report_count', 'counted_date'
        ],
        conflict: `
            ON CONFLICT (app_id, device_id) DO UPDATE SET
                platform = EXCLUDED.platform,
                account = EXCLUDED.account,
                version_name = EXCLUDED.version_name,
                version_code = EXCLUDED.version_code,
                os_version = EXCLUDED.os_version,
                device_model = EXCLUDED.device_model,
                arch = EXCLUDED.arch,
                locale = EXCLUDED.locale,
                channel = EXCLUDED.channel,
                ip = EXCLUDED.ip,
                first_seen = EXCLUDED.first_seen,
                last_seen = EXCLUDED.last_seen,
                report_count = EXCLUDED.report_count,
                counted_date = EXCLUDED.counted_date`
    },
    {
        table: 'daily_stats',
        rows: (snapshot) => snapshot.dailyStats,
        columns: ['app_id', 'date', 'platform', 'version_name', 'active_devices', 'launches'],
        conflict: `
            ON CONFLICT (app_id, date, platform, version_name) DO UPDATE SET
                active_devices = EXCLUDED.active_devices,
                launches = EXCLUDED.launches`
    },
    {
        table: 'device_daily',
        rows: (snapshot) => snapshot.deviceDaily,
        columns: ['app_id', 'device_id', 'date', 'launches'],
        conflict: `
            ON CONFLICT (app_id, device_id, date) DO UPDATE SET
                launches = EXCLUDED.launches`
    },
    {
        table: 'stats_exclusions',
        rows: (snapshot) => snapshot.exclusions,
        columns: ['app_id', 'kind', 'value', 'created_at'],
        conflict: 'ON CONFLICT (app_id, kind, value) DO NOTHING'
    },
    {
        table: 'md_files',
        rows: (snapshot) => snapshot.mdFiles,
        columns: ['filename', 'original_name', 'title', 'size', 'uploaded_at'],
        conflict: `
            ON CONFLICT (filename) DO UPDATE SET
                original_name = EXCLUDED.original_name,
                title = EXCLUDED.title,
                size = EXCLUDED.size,
                uploaded_at = EXCLUDED.uploaded_at`
    },
    {
        table: 'meta',
        rows: (snapshot) => snapshot.meta.filter((row) => row.key !== MIGRATED_META_KEY),
        columns: ['key', 'value'],
        conflict: 'ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value'
    }
];

async function insertRows(client, table, columns, rows, conflict) {
    const batchSize = 500;
    for (let offset = 0; offset < rows.length; offset += batchSize) {
        const chunk = rows.slice(offset, offset + batchSize);
        const params = [];
        const tuples = chunk.map((row) => {
            const placeholders = columns.map((column) => {
                const value = row[column];
                params.push(value === undefined ? null : value);
                return `$${params.length}`;
            });
            return `(${placeholders.join(', ')})`;
        });
        await client.query(
            `INSERT INTO ${table} (${columns.join(', ')}) VALUES ${tuples.join(', ')} ${conflict}`,
            params
        );
    }
}

async function compareSnapshot(queryable, snapshot) {
    const counts = cleanedCounts(snapshot);
    const aggregates = snapshotAggregates(snapshot);
    const checks = [
        ['apps', counts.apps, 'SELECT COUNT(*)::int AS n FROM apps'],
        ['app_versions', counts.app_versions, 'SELECT COUNT(*)::int AS n FROM app_versions'],
        ['products', counts.products, 'SELECT COUNT(*)::int AS n FROM products'],
        ['devices', counts.devices, 'SELECT COUNT(*)::int AS n FROM devices'],
        ['daily_stats', counts.daily_stats, 'SELECT COUNT(*)::int AS n FROM daily_stats'],
        ['device_daily', counts.device_daily, 'SELECT COUNT(*)::int AS n FROM device_daily'],
        ['stats_exclusions', counts.stats_exclusions, 'SELECT COUNT(*)::int AS n FROM stats_exclusions'],
        ['md_files', counts.md_files, 'SELECT COUNT(*)::int AS n FROM md_files'],
        ['meta', counts.meta, `SELECT COUNT(*)::int AS n FROM meta WHERE key <> '${MIGRATED_META_KEY}'`],
        ['SUM devices.report_count', aggregates.report_count, 'SELECT COALESCE(SUM(report_count), 0)::bigint AS n FROM devices'],
        ['SUM daily_stats.active_devices', aggregates.active_devices, 'SELECT COALESCE(SUM(active_devices), 0)::bigint AS n FROM daily_stats'],
        ['SUM daily_stats.launches', aggregates.daily_launches, 'SELECT COALESCE(SUM(launches), 0)::bigint AS n FROM daily_stats'],
        ['SUM device_daily.launches', aggregates.device_daily_launches, 'SELECT COALESCE(SUM(launches), 0)::bigint AS n FROM device_daily']
    ];

    const lines = [];
    for (const [name, source, sql] of checks) {
        const result = await queryable.query(sql);
        const target = Number(result.rows[0].n);
        lines.push({
            name,
            source,
            target,
            ok: target === source
        });
    }
    return lines;
}

function businessRowCount(snapshot) {
    return snapshot.apps.length
        + snapshot.appVersions.length
        + snapshot.products.length
        + snapshot.devices.length
        + snapshot.dailyStats.length
        + snapshot.deviceDaily.length
        + snapshot.exclusions.length
        + snapshot.mdFiles.length;
}

function logMigration(report, marker) {
    const snapshot = report.snapshot;
    const label = report.source.dbPath
        ? path.basename(report.source.dbPath)
        : path.basename(report.source.jsonPath);
    if (businessRowCount(snapshot) === 0) {
        console.log(`[db] ${label} 中没有业务数据，已标记迁移完成`);
        return;
    }
    const counts = report.cleanedCounts;
    console.log(
        `[db] 已从 ${label} 迁入 PostgreSQL：` +
        `apps=${counts.apps}，版本=${counts.app_versions}，产品=${counts.products}，` +
        `设备=${counts.devices}，日统计=${counts.daily_stats}，设备日打开=${counts.device_daily}，` +
        `排除=${counts.stats_exclusions}，文档=${counts.md_files}；` +
        `合并重复账号 ${report.accountMerges.length} 组，规范化 IP ${report.ipFixCount} 条。` +
        `标记 ${marker}。原文件已保留，确认稳定后可自行归档。`
    );
}

async function migrateLegacySqliteBusinessData(pool, options = {}) {
    const force = options.force === true;
    if (!force) {
        const existing = await pool.query(
            'SELECT value FROM meta WHERE key = $1',
            [MIGRATED_META_KEY]
        );
        if (existing.rows.length) {
            return {skipped: true, fresh: false, marker: existing.rows[0].value};
        }
    }

    const report = inspectLegacyBusinessData(options.dataDir || getDataDir());
    if (!report.source) {
        if (force) {
            console.log('[db] 未发现遗留业务数据，--force 未修改 PostgreSQL');
            return {skipped: true, fresh: true, forced: true, marker: null};
        }
        const marker = `fresh:${nowIso()}`;
        await pool.query(
            `INSERT INTO meta (key, value) VALUES ($1, $2)
             ON CONFLICT (key) DO NOTHING`,
            [MIGRATED_META_KEY, marker]
        );
        const stored = await pool.query(
            'SELECT value FROM meta WHERE key = $1',
            [MIGRATED_META_KEY]
        );
        console.log('[db] 未发现遗留业务数据，已标记 sqlite_business_migrated');
        return {
            skipped: false,
            fresh: true,
            marker: stored.rows[0] ? stored.rows[0].value : marker
        };
    }

    const client = await pool.connect();
    let marker = nowIso();
    try {
        await client.query('BEGIN');
        for (const plan of INSERT_PLAN) {
            await insertRows(client, plan.table, plan.columns, plan.rows(report.snapshot), plan.conflict);
        }
        const lines = await compareSnapshot(client, report.snapshot);
        const failed = lines.filter((line) => !line.ok);
        if (failed.length) {
            throw new Error(
                `迁移对账失败: ${failed.map((line) => `${line.name} 源=${line.source} 目标=${line.target}`).join('; ')}`
            );
        }
        await client.query(
            `INSERT INTO meta (key, value) VALUES ($1, $2)
             ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
            [MIGRATED_META_KEY, marker]
        );
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {
        });
        throw error;
    } finally {
        client.release();
    }

    logMigration(report, marker);
    return {
        skipped: false,
        fresh: false,
        forced: force,
        marker,
        cleanedCounts: report.cleanedCounts,
        aggregates: report.aggregates,
        ipFixCount: report.ipFixCount,
        accountMerges: report.accountMerges,
        split: report.split
    };
}

async function verifyLegacySqliteBusinessData(pool, dataDir = getDataDir()) {
    const report = inspectLegacyBusinessData(dataDir);
    if (!report.source) {
        return {
            ok: true,
            skipped: true,
            message: '未找到 data/app.db、data/stats.db 或 appVersions.json，跳过对账。',
            lines: []
        };
    }
    const lines = await compareSnapshot(pool, report.snapshot);
    return {
        ok: lines.every((line) => line.ok),
        skipped: false,
        source: report.source,
        lines
    };
}

module.exports = {
    MIGRATED_META_KEY,
    getDataDir,
    getSqliteLoadCount,
    readLegacySqliteUsers,
    inspectLegacyBusinessData,
    migrateLegacySqliteBusinessData,
    verifyLegacySqliteBusinessData
};
