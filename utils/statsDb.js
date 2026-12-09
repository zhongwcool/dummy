/**
 * 客户端统计（设备 / 日活 / 打开次数）。
 * 表结构由 utils/db.js 在 PostgreSQL 中创建。产品档案在 products 表，按上报的 appId 自动建档，
 * 与应用商店的 apps / app_versions 互不影响。
 */
const {getPool, query, withTransaction, nowIso, toIsoString} = require('./db');

const PLATFORMS = ['android', 'ios', 'windows', 'mac', 'linux'];
const EXCLUSION_KINDS = ['ip', 'account'];

const OPTIONAL_DEVICE_FIELDS = [
    ['account', 'account'],
    ['versionName', 'version_name'],
    ['versionCode', 'version_code'],
    ['osVersion', 'os_version'],
    ['deviceModel', 'device_model'],
    ['arch', 'arch'],
    ['locale', 'locale'],
    ['channel', 'channel']
];

function getDb() {
    return getPool();
}

function localDate(date = new Date()) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function addDays(date, days) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

function startOfLocalDayIso(dateStr) {
    const [year, month, day] = dateStr.split('-').map(Number);
    return new Date(year, month - 1, day).toISOString();
}

function startOfNextLocalDayIso(dateStr) {
    const [year, month, day] = dateStr.split('-').map(Number);
    return new Date(year, month - 1, day + 1).toISOString();
}

function isoDaysAgo(days) {
    return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
}

function appNameFromId(appId) {
    const parts = String(appId || '').split('.');
    return parts[parts.length - 1] || appId;
}

function hasField(payload, key) {
    return Object.prototype.hasOwnProperty.call(payload, key);
}

function optionalValue(payload, key) {
    if (!hasField(payload, key) || payload[key] === undefined) {
        return null;
    }
    return payload[key];
}

function binder(initial = []) {
    const params = [...initial];
    return {
        params,
        add(value) {
            params.push(value);
            return `$${params.length}`;
        }
    };
}

function run(conn, text, params) {
    if (conn) {
        return conn.query(text, params);
    }
    return query(text, params);
}

function isLaunchEvent(payload) {
    return payload.event !== 'heartbeat';
}

function normalizeMappedIp(ip) {
    if (ip == null) {
        return null;
    }
    const text = String(ip);
    if (!/::ffff:/i.test(text)) {
        return text;
    }
    return text.replace(/^.*::ffff:/i, '');
}

function asNumber(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
}

function mapBrief(row) {
    if (!row) {
        return null;
    }
    return {
        deviceId: row.deviceId,
        countedDate: row.countedDate,
        firstSeen: toIsoString(row.firstSeen),
        reportCount: asNumber(row.reportCount)
    };
}

/** 该行 IP 或账号命中本产品排除名单。 */
function excludedMatchSql(alias) {
    return `EXISTS (
        SELECT 1 FROM stats_exclusions e
        WHERE e.app_id = ${alias}.app_id
          AND (
            (e.kind = 'ip' AND COALESCE(${alias}.ip, '') <> '' AND ${alias}.ip = e.value)
            OR (
                e.kind = 'account'
                AND COALESCE(BTRIM(${alias}.account), '') <> ''
                AND BTRIM(${alias}.account) = e.value
            )
          )
    )`;
}

function countedDeviceSql(alias) {
    return `NOT ${excludedMatchSql(alias)}`;
}

function avgLaunches(total, days) {
    if (!days) {
        return 0;
    }
    return Math.round((Number(total) || 0) / days * 10) / 10;
}

function platformAllowed(platform) {
    return Boolean(platform && PLATFORMS.includes(platform));
}

async function selectDeviceRow(conn, appId, deviceId) {
    const result = await run(conn, `
        SELECT device_id AS "deviceId", counted_date AS "countedDate",
               first_seen AS "firstSeen", report_count AS "reportCount"
        FROM devices
        WHERE app_id = $1 AND device_id = $2
    `, [appId, deviceId]);
    return mapBrief(result.rows[0]);
}

async function selectAccountRow(conn, appId, account) {
    const result = await run(conn, `
        SELECT device_id AS "deviceId", counted_date AS "countedDate",
               first_seen AS "firstSeen", report_count AS "reportCount"
        FROM devices
        WHERE app_id = $1
          AND account IS NOT NULL
          AND BTRIM(account) <> ''
          AND BTRIM(account) = $2
        ORDER BY last_seen DESC, device_id DESC
        LIMIT 1
    `, [appId, account]);
    return mapBrief(result.rows[0]);
}

async function mergeDeviceDaily(conn, appId, fromDeviceId, toDeviceId) {
    if (!fromDeviceId || !toDeviceId || fromDeviceId === toDeviceId) {
        return;
    }
    const existing = await conn.query(`
        SELECT date, launches
        FROM device_daily
        WHERE app_id = $1 AND device_id = $2
    `, [appId, fromDeviceId]);
    if (!existing.rows.length) {
        return;
    }
    for (const row of existing.rows) {
        await conn.query(`
            INSERT INTO device_daily (app_id, device_id, date, launches)
            VALUES ($1, $2, $3, $4)
            ON CONFLICT (app_id, device_id, date)
            DO UPDATE SET launches = device_daily.launches + EXCLUDED.launches
        `, [appId, toDeviceId, row.date, asNumber(row.launches)]);
    }
    await conn.query(
        'DELETE FROM device_daily WHERE app_id = $1 AND device_id = $2',
        [appId, fromDeviceId]
    );
}

async function incrementDeviceDaily(conn, appId, deviceId, dateStr) {
    await conn.query(`
        INSERT INTO device_daily (app_id, device_id, date, launches)
        VALUES ($1, $2, $3, 1)
        ON CONFLICT (app_id, device_id, date)
        DO UPDATE SET launches = device_daily.launches + 1
    `, [appId, deviceId, dateStr]);
}

async function getProduct(appId) {
    const {rows} = await query(
        'SELECT app_id, app_name, created_at FROM products WHERE app_id = $1',
        [appId]
    );
    return rows[0] || null;
}

async function upsertReport(payload) {
    const now = nowIso();
    const today = localDate();
    const appId = payload.appId;
    const deviceId = payload.deviceId;
    const platform = payload.platform;
    const appName = (hasField(payload, 'appName') && payload.appName) ? payload.appName : appNameFromId(appId);
    const normalizedAccount = hasField(payload, 'account') && payload.account != null
        ? String(payload.account).trim()
        : '';
    const loggedIn = normalizedAccount !== '';
    const launch = isLaunchEvent(payload);
    const launchInc = launch ? 1 : 0;
    const ip = normalizeMappedIp(payload.ip);

    await withTransaction(async (client) => {
        const lockKeys = Array.from(new Set([
            `dev:${deviceId}`,
            ...(loggedIn ? [`acc:${normalizedAccount}`] : [])
        ])).sort();
        for (const key of lockKeys) {
            await client.query(
                'SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))',
                [appId, key]
            );
        }

        await client.query(`
            INSERT INTO products (app_id, app_name, created_at)
            VALUES ($1, $2, $3)
            ON CONFLICT (app_id) DO NOTHING
        `, [appId, appName, now]);

        const deviceRow = await selectDeviceRow(client, appId, deviceId);
        let keepRow = deviceRow;
        let extraRow = null;

        if (loggedIn) {
            const accountRow = await selectAccountRow(client, appId, normalizedAccount);
            if (accountRow && accountRow.deviceId !== deviceId) {
                keepRow = accountRow;
                extraRow = deviceRow;
                if (extraRow) {
                    await mergeDeviceDaily(client, appId, extraRow.deviceId, keepRow.deviceId);
                    await client.query(
                        'DELETE FROM devices WHERE app_id = $1 AND device_id = $2',
                        [appId, deviceId]
                    );
                }
            }
        }

        if (!keepRow) {
            await client.query(`
                INSERT INTO devices (
                    app_id, device_id, platform, account, version_name, version_code,
                    os_version, device_model, arch, locale, channel, ip,
                    first_seen, last_seen, report_count, counted_date
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
            `, [
                appId,
                deviceId,
                platform,
                optionalValue(payload, 'account'),
                optionalValue(payload, 'versionName'),
                optionalValue(payload, 'versionCode'),
                optionalValue(payload, 'osVersion'),
                optionalValue(payload, 'deviceModel'),
                optionalValue(payload, 'arch'),
                optionalValue(payload, 'locale'),
                optionalValue(payload, 'channel'),
                ip,
                now,
                now,
                launchInc,
                today
            ]);
        } else {
            const extraCount = extraRow ? asNumber(extraRow.reportCount) : 0;
            const reportCount = asNumber(keepRow.reportCount) + extraCount + launchInc;
            let firstSeen = keepRow.firstSeen || now;
            if (extraRow && extraRow.firstSeen && extraRow.firstSeen < firstSeen) {
                firstSeen = extraRow.firstSeen;
            }

            const values = [];
            const sets = [];
            const addSet = (column, value) => {
                values.push(value === undefined ? null : value);
                sets.push(`${column} = $${values.length}`);
            };
            addSet('device_id', deviceId);
            addSet('platform', platform);
            addSet('ip', ip);
            addSet('last_seen', now);
            addSet('report_count', reportCount);
            addSet('first_seen', firstSeen);
            for (const [key, column] of OPTIONAL_DEVICE_FIELDS) {
                if (hasField(payload, key)) {
                    addSet(column, payload[key]);
                }
            }
            values.push(appId);
            const appParam = `$${values.length}`;
            values.push(keepRow.deviceId);
            const deviceParam = `$${values.length}`;
            await client.query(
                `UPDATE devices SET ${sets.join(', ')} WHERE app_id = ${appParam} AND device_id = ${deviceParam}`,
                values
            );
            if (keepRow.deviceId !== deviceId) {
                await mergeDeviceDaily(client, appId, keepRow.deviceId, deviceId);
            }
        }

        if (launchInc) {
            await incrementDeviceDaily(client, appId, deviceId, today);
        }

        const alreadyCounted = Boolean(
            keepRow && (
                keepRow.countedDate === today ||
                (extraRow && extraRow.countedDate === today)
            )
        );
        const activeInc = alreadyCounted ? 0 : 1;
        if (activeInc || launchInc) {
            const current = await client.query(`
                SELECT platform, COALESCE(version_name, '') AS version_name
                FROM devices
                WHERE app_id = $1 AND device_id = $2
            `, [appId, deviceId]);
            const row = current.rows[0];
            if (!row) {
                throw new Error('设备写入后未能读回');
            }
            await client.query(`
                INSERT INTO daily_stats (app_id, date, platform, version_name, active_devices, launches)
                VALUES ($1, $2, $3, $4, $5, $6)
                ON CONFLICT (app_id, date, platform, version_name)
                DO UPDATE SET
                    active_devices = daily_stats.active_devices + EXCLUDED.active_devices,
                    launches = daily_stats.launches + EXCLUDED.launches
            `, [appId, today, row.platform, row.version_name, activeInc, launchInc]);
        }
        if (!keepRow || !alreadyCounted || keepRow.countedDate !== today) {
            await client.query(
                'UPDATE devices SET counted_date = $1 WHERE app_id = $2 AND device_id = $3',
                [today, appId, deviceId]
            );
        }
    });
}

async function listProducts() {
    const today = localDate();
    const sinceToday = startOfLocalDayIso(today);
    const {rows} = await query(`
        SELECT
            p.app_id AS "appId",
            COALESCE(NULLIF(p.app_name, ''), p.app_id) AS "appName",
            p.created_at AS "createdAt",
            COUNT(d.device_id)::int AS "deviceCount",
            COALESCE(SUM(CASE WHEN d.last_seen >= $1 AND ${countedDeviceSql('d')} THEN 1 ELSE 0 END), 0)::int AS "active1d",
            COALESCE((
                SELECT SUM(dd.launches)::int
                FROM device_daily dd
                INNER JOIN devices dx ON dx.app_id = dd.app_id AND dx.device_id = dd.device_id
                WHERE dd.app_id = p.app_id AND dd.date = $2
                  AND ${countedDeviceSql('dx')}
            ), 0)::int AS "launches1d",
            STRING_AGG(DISTINCT d.platform, ',') AS "platforms"
        FROM products p
        LEFT JOIN devices d ON d.app_id = p.app_id
        GROUP BY p.app_id
        ORDER BY "active1d" DESC, "deviceCount" DESC, p.app_id ASC
    `, [sinceToday, today]);

    return rows.map((row) => ({
        appId: row.appId,
        appName: row.appName,
        createdAt: toIsoString(row.createdAt),
        deviceCount: asNumber(row.deviceCount),
        active1d: asNumber(row.active1d),
        launches1d: asNumber(row.launches1d),
        platforms: row.platforms ? row.platforms.split(',').filter(Boolean) : []
    }));
}

async function listExclusionsRows(appId) {
    const {rows} = await query(`
        SELECT kind, value, created_at AS "createdAt"
        FROM stats_exclusions
        WHERE app_id = $1
        ORDER BY kind ASC, value ASC
    `, [appId]);
    return rows.map((row) => ({
        kind: row.kind,
        value: row.value,
        createdAt: toIsoString(row.createdAt)
    }));
}

function normalizeExclusion(kind, value) {
    const normalizedKind = String(kind || '').trim().toLowerCase();
    if (!EXCLUSION_KINDS.includes(normalizedKind)) {
        return {error: 'kind 必须是 ip 或 account'};
    }
    const text = String(value == null ? '' : value).trim();
    if (!text) {
        return {error: '请提供要排除的 IP 或账号'};
    }
    const max = normalizedKind === 'ip' ? 45 : 128;
    if (text.length > max) {
        return {error: '排除项过长'};
    }
    return {kind: normalizedKind, value: text};
}

async function getSummary(appId, platform) {
    const product = await getProduct(appId);
    if (!product) {
        return null;
    }

    const countDevices = async (sinceIso) => {
        const b = binder([appId]);
        let filterSql = '';
        if (platformAllowed(platform)) {
            filterSql = ` AND d.platform = ${b.add(platform)}`;
        }
        let extraSql = '';
        if (sinceIso) {
            extraSql = ` AND d.last_seen >= ${b.add(sinceIso)}`;
        }
        const {rows} = await query(
            `SELECT COUNT(*)::int AS n FROM devices d
             WHERE d.app_id = $1${filterSql} AND ${countedDeviceSql('d')}${extraSql}`,
            b.params
        );
        return asNumber(rows[0].n);
    };

    const inventoryBinder = binder([appId]);
    let inventoryFilter = '';
    if (platformAllowed(platform)) {
        inventoryFilter = ` AND d.platform = ${inventoryBinder.add(platform)}`;
    }
    const inventoryCount = asNumber((await query(
        `SELECT COUNT(*)::int AS n FROM devices d WHERE d.app_id = $1${inventoryFilter}`,
        inventoryBinder.params
    )).rows[0].n);

    const byPlatform = (await query(`
        SELECT d.platform, COUNT(*)::int AS count
        FROM devices d
        WHERE d.app_id = $1
        GROUP BY d.platform
        ORDER BY count DESC
    `, [appId])).rows.map((row) => ({
        platform: row.platform,
        count: asNumber(row.count)
    }));

    const versionBinder = binder([appId]);
    let versionFilter = '';
    if (platformAllowed(platform)) {
        versionFilter = ` AND d.platform = ${versionBinder.add(platform)}`;
    }
    const byVersion = (await query(`
        SELECT COALESCE(d.version_name, '') AS "versionName", COUNT(*)::int AS count
        FROM devices d
        WHERE d.app_id = $1${versionFilter}
        GROUP BY d.version_name
        ORDER BY count DESC
        LIMIT 20
    `, versionBinder.params)).rows.map((row) => ({
        versionName: row.versionName == null ? '' : row.versionName,
        count: asNumber(row.count)
    }));

    const accountBinder = binder([appId]);
    let accountFilter = '';
    if (platformAllowed(platform)) {
        accountFilter = ` AND d.platform = ${accountBinder.add(platform)}`;
    }
    const uniqueAccounts = asNumber((await query(`
        SELECT COUNT(DISTINCT d.account)::int AS n
        FROM devices d
        WHERE d.app_id = $1${accountFilter} AND ${countedDeviceSql('d')}
          AND d.account IS NOT NULL AND BTRIM(d.account) <> ''
    `, accountBinder.params)).rows[0].n);

    const sumLaunches = async (sinceDate) => {
        const b = binder([appId, sinceDate]);
        let filterSql = '';
        if (platformAllowed(platform)) {
            filterSql = ` AND d.platform = ${b.add(platform)}`;
        }
        const {rows} = await query(`
            SELECT COALESCE(SUM(dd.launches), 0)::int AS n
            FROM device_daily dd
            INNER JOIN devices d ON d.app_id = dd.app_id AND d.device_id = dd.device_id
            WHERE dd.app_id = $1 AND dd.date >= $2${filterSql} AND ${countedDeviceSql('d')}
        `, b.params);
        return asNumber(rows[0].n);
    };

    const today = localDate();
    const launches1d = await sumLaunches(today);
    const launches7d = await sumLaunches(localDate(addDays(new Date(), -6)));
    const launches30d = await sumLaunches(localDate(addDays(new Date(), -29)));
    const active1d = await countDevices(isoDaysAgo(1));
    const active7d = await countDevices(isoDaysAgo(7));
    const active30d = await countDevices(isoDaysAgo(30));

    return {
        appId: product.app_id,
        appName: product.app_name || product.app_id,
        createdAt: toIsoString(product.created_at),
        totalDevices: inventoryCount,
        active1d,
        active7d,
        active30d,
        uniqueAccounts,
        launches1d,
        launches7d,
        launches30d,
        avgLaunches7d: avgLaunches(launches7d, active7d),
        byPlatform,
        byVersion,
        exclusions: await listExclusionsRows(appId)
    };
}

async function listDevices(options) {
    const appId = options.appId;
    if (!await getProduct(appId)) {
        return null;
    }

    const b = binder([appId]);
    const where = ['d.app_id = $1'];
    if (platformAllowed(options.platform)) {
        where.push(`d.platform = ${b.add(options.platform)}`);
    }
    if (options.version) {
        where.push(`d.version_name = ${b.add(options.version)}`);
    }
    if (options.q || options.account) {
        const keyword = options.q || options.account;
        const like = b.add(`%${keyword}%`);
        where.push(`(COALESCE(d.ip, '') LIKE ${like} OR COALESCE(d.device_model, '') LIKE ${like} OR COALESCE(d.account, '') LIKE ${like} OR d.device_id LIKE ${like})`);
    }

    const page = Math.max(1, parseInt(options.page, 10) || 1);
    const pageSize = Math.min(100, Math.max(1, parseInt(options.pageSize, 10) || 20));
    const whereSql = where.join(' AND ');
    const excludedSql = excludedMatchSql('d');
    const filterParams = [...b.params];
    const total = asNumber((await query(
        `SELECT COUNT(*)::int AS n FROM devices d WHERE ${whereSql}`,
        filterParams
    )).rows[0].n);
    const excludedCount = asNumber((await query(
        `SELECT COUNT(*)::int AS n FROM devices d WHERE ${whereSql} AND ${excludedSql}`,
        filterParams
    )).rows[0].n);

    const listParams = [...filterParams, pageSize, (page - 1) * pageSize];
    const limitPh = `$${filterParams.length + 1}`;
    const offsetPh = `$${filterParams.length + 2}`;
    const devices = (await query(`
        SELECT
            d.app_id AS "appId",
            d.device_id AS "deviceId",
            d.platform,
            d.account,
            d.version_name AS "versionName",
            d.version_code AS "versionCode",
            d.os_version AS "osVersion",
            d.device_model AS "deviceModel",
            d.arch,
            d.locale,
            d.channel,
            d.ip,
            d.first_seen AS "firstSeen",
            d.last_seen AS "lastSeen",
            d.report_count AS "reportCount",
            CASE WHEN COALESCE(d.ip, '') <> '' AND EXISTS (
                SELECT 1 FROM stats_exclusions e
                WHERE e.app_id = d.app_id AND e.kind = 'ip' AND e.value = d.ip
            ) THEN TRUE ELSE FALSE END AS "excludedByIp",
            CASE WHEN COALESCE(BTRIM(d.account), '') <> '' AND EXISTS (
                SELECT 1 FROM stats_exclusions e
                WHERE e.app_id = d.app_id AND e.kind = 'account' AND e.value = BTRIM(d.account)
            ) THEN TRUE ELSE FALSE END AS "excludedByAccount"
        FROM devices d
        WHERE ${whereSql}
        ORDER BY d.last_seen DESC
        LIMIT ${limitPh} OFFSET ${offsetPh}
    `, listParams)).rows;

    return {
        total,
        page,
        pageSize,
        excludedCount,
        devices: devices.map((row) => ({
            appId: row.appId,
            deviceId: row.deviceId,
            platform: row.platform,
            account: row.account,
            versionName: row.versionName,
            versionCode: row.versionCode == null ? null : Number(row.versionCode),
            osVersion: row.osVersion,
            deviceModel: row.deviceModel,
            arch: row.arch,
            locale: row.locale,
            channel: row.channel,
            ip: row.ip,
            firstSeen: toIsoString(row.firstSeen),
            lastSeen: toIsoString(row.lastSeen),
            reportCount: asNumber(row.reportCount),
            excludedByIp: Boolean(row.excludedByIp),
            excludedByAccount: Boolean(row.excludedByAccount),
            excluded: Boolean(row.excludedByIp || row.excludedByAccount)
        }))
    };
}

async function getDeviceDaily(appId, deviceId, days) {
    if (!await getProduct(appId)) {
        return null;
    }
    const device = await selectDeviceRow(null, appId, deviceId);
    if (!device) {
        return null;
    }

    const span = Math.min(90, Math.max(1, parseInt(days, 10) || 30));
    const startDate = localDate(addDays(new Date(), 1 - span));
    const {rows} = await query(`
        SELECT date, launches
        FROM device_daily
        WHERE app_id = $1 AND device_id = $2 AND date >= $3
        ORDER BY date ASC
    `, [appId, deviceId, startDate]);

    const totals = {};
    for (let i = 0; i < span; i++) {
        totals[localDate(addDays(new Date(), i - (span - 1)))] = 0;
    }
    for (const row of rows) {
        if (Object.prototype.hasOwnProperty.call(totals, row.date)) {
            totals[row.date] = asNumber(row.launches);
        }
    }

    return {
        deviceId,
        days: span,
        series: Object.keys(totals).sort().map((date) => ({
            date,
            launches: totals[date]
        }))
    };
}

async function getTrend(appId, days, platform) {
    if (!await getProduct(appId)) {
        return null;
    }

    const span = Math.min(365, Math.max(1, parseInt(days, 10) || 30));
    const startDate = localDate(addDays(new Date(), 1 - span));
    const dailyBinder = binder([appId, startDate]);
    let filterSql = '';
    if (platformAllowed(platform)) {
        filterSql = ` AND platform = ${dailyBinder.add(platform)}`;
    }
    const rows = (await query(`
        SELECT date, platform, version_name AS "versionName",
               active_devices AS "activeDevices", COALESCE(launches, 0)::int AS launches
        FROM daily_stats
        WHERE app_id = $1 AND date >= $2${filterSql}
        ORDER BY date ASC
    `, dailyBinder.params)).rows.map((row) => ({
        date: row.date,
        platform: row.platform,
        versionName: row.versionName == null ? '' : row.versionName,
        activeDevices: asNumber(row.activeDevices),
        launches: asNumber(row.launches)
    }));

    const deviceBinder = binder([appId, startDate]);
    let deviceFilterSql = '';
    if (platformAllowed(platform)) {
        deviceFilterSql = ` AND d.platform = ${deviceBinder.add(platform)}`;
    }
    const omitted = (await query(`
        SELECT dd.date AS date,
               COUNT(*)::int AS "activeDevices",
               COALESCE(SUM(dd.launches), 0)::int AS launches
        FROM device_daily dd
        INNER JOIN devices d ON d.app_id = dd.app_id AND d.device_id = dd.device_id
        WHERE dd.app_id = $1 AND dd.date >= $2${deviceFilterSql}
          AND ${excludedMatchSql('d')}
        GROUP BY dd.date
    `, deviceBinder.params)).rows;

    const omittedActive = {};
    const omittedLaunches = {};
    for (const row of omitted) {
        omittedActive[row.date] = asNumber(row.activeDevices);
        omittedLaunches[row.date] = asNumber(row.launches);
    }

    const totals = {};
    const launchTotals = {};
    for (let i = 0; i < span; i++) {
        const date = localDate(addDays(new Date(), i - (span - 1)));
        totals[date] = 0;
        launchTotals[date] = 0;
    }
    for (const row of rows) {
        if (Object.prototype.hasOwnProperty.call(totals, row.date)) {
            totals[row.date] += row.activeDevices;
            launchTotals[row.date] += row.launches;
        }
    }
    for (const date of Object.keys(totals)) {
        totals[date] = Math.max(0, totals[date] - (omittedActive[date] || 0));
        launchTotals[date] = Math.max(0, launchTotals[date] - (omittedLaunches[date] || 0));
    }

    const excludedBinder = binder([appId]);
    let excludedFilter = '';
    if (platformAllowed(platform)) {
        excludedFilter = ` AND d.platform = ${excludedBinder.add(platform)}`;
    }
    const excludedDevices = (await query(`
        SELECT d.counted_date AS "countedDate", d.last_seen AS "lastSeen"
        FROM devices d
        WHERE d.app_id = $1${excludedFilter}
          AND ${excludedMatchSql('d')}
    `, excludedBinder.params)).rows;
    for (const row of excludedDevices) {
        const dates = new Set();
        if (row.countedDate) {
            dates.add(row.countedDate);
        }
        if (row.lastSeen) {
            const seen = new Date(toIsoString(row.lastSeen));
            if (!Number.isNaN(seen.getTime())) {
                dates.add(localDate(seen));
            }
        }
        for (const date of dates) {
            if (!Object.prototype.hasOwnProperty.call(totals, date) || omittedActive[date]) {
                continue;
            }
            totals[date] = Math.max(0, totals[date] - 1);
        }
    }

    return {
        days: span,
        series: Object.keys(totals).sort().map((date) => ({
            date,
            activeDevices: totals[date],
            launches: launchTotals[date],
            avgLaunches: avgLaunches(launchTotals[date], totals[date])
        })),
        breakdown: rows
    };
}

async function renameProduct(appId, appName) {
    const result = await query(
        'UPDATE products SET app_name = $1 WHERE app_id = $2',
        [appName, appId]
    );
    return result.rowCount > 0;
}

/** 删除产品及其全部统计数据。 */
async function deleteProduct(appId) {
    return withTransaction(async (client) => {
        await client.query('DELETE FROM device_daily WHERE app_id = $1', [appId]);
        await client.query('DELETE FROM daily_stats WHERE app_id = $1', [appId]);
        await client.query('DELETE FROM stats_exclusions WHERE app_id = $1', [appId]);
        await client.query('DELETE FROM devices WHERE app_id = $1', [appId]);
        const result = await client.query('DELETE FROM products WHERE app_id = $1', [appId]);
        return result.rowCount > 0;
    });
}

async function rollupDate(dateStr) {
    await query(`
        INSERT INTO daily_stats (app_id, date, platform, version_name, active_devices, launches)
        SELECT d.app_id, $1, COALESCE(d.platform, ''), COALESCE(d.version_name, ''), COUNT(*)::int, 0
        FROM devices d
        WHERE d.last_seen >= $2 AND d.last_seen < $3
          AND ${countedDeviceSql('d')}
        GROUP BY d.app_id, d.platform, d.version_name
        ON CONFLICT (app_id, date, platform, version_name) DO NOTHING
    `, [dateStr, startOfLocalDayIso(dateStr), startOfNextLocalDayIso(dateStr)]);
}

async function rollupYesterday() {
    await rollupDate(localDate(addDays(new Date(), -1)));
}

async function purgeStale(deviceDays = 180, dailyDays = 365, deviceDailyDays = 60) {
    const deviceCutoff = isoDaysAgo(deviceDays);
    const dailyCutoff = localDate(addDays(new Date(), -dailyDays));
    const deviceDailyCutoff = localDate(addDays(new Date(), -deviceDailyDays));
    const deviceDaily = await query(`
        DELETE FROM device_daily
        WHERE date < $1
           OR EXISTS (
               SELECT 1 FROM devices d
               WHERE d.app_id = device_daily.app_id
                 AND d.device_id = device_daily.device_id
                 AND d.last_seen < $2
           )
    `, [deviceDailyCutoff, deviceCutoff]);
    const devices = await query('DELETE FROM devices WHERE last_seen < $1', [deviceCutoff]);
    const daily = await query('DELETE FROM daily_stats WHERE date < $1', [dailyCutoff]);
    return {
        devices: devices.rowCount || 0,
        daily: daily.rowCount || 0,
        deviceDaily: deviceDaily.rowCount || 0
    };
}

async function runMaintenance() {
    const yesterday = localDate(addDays(new Date(), -1));
    const {rows} = await query("SELECT value FROM meta WHERE key = 'last_rollup_date'");
    const last = rows[0];
    if (last && last.value >= yesterday) {
        return {rolledUp: false, date: last.value};
    }

    await rollupDate(yesterday);
    await query(`
        INSERT INTO meta (key, value) VALUES ('last_rollup_date', $1)
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
    `, [yesterday]);
    const purged = await purgeStale();
    return {rolledUp: true, date: yesterday, purged};
}

async function listExclusions(appId) {
    if (!await getProduct(appId)) {
        return null;
    }
    return listExclusionsRows(appId);
}

async function addExclusion(appId, kind, value) {
    const parsed = normalizeExclusion(kind, value);
    if (parsed.error) {
        return parsed;
    }
    if (!await getProduct(appId)) {
        return null;
    }
    await query(`
        INSERT INTO stats_exclusions (app_id, kind, value, created_at)
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (app_id, kind, value) DO NOTHING
    `, [appId, parsed.kind, parsed.value, nowIso()]);
    return {kind: parsed.kind, value: parsed.value, exclusions: await listExclusions(appId)};
}

async function removeExclusion(appId, kind, value) {
    const parsed = normalizeExclusion(kind, value);
    if (parsed.error) {
        return parsed;
    }
    if (!await getProduct(appId)) {
        return null;
    }
    await query(
        'DELETE FROM stats_exclusions WHERE app_id = $1 AND kind = $2 AND value = $3',
        [appId, parsed.kind, parsed.value]
    );
    return {kind: parsed.kind, value: parsed.value, exclusions: await listExclusions(appId)};
}

module.exports = {
    PLATFORMS,
    EXCLUSION_KINDS,
    getDb,
    getProduct,
    upsertReport,
    listProducts,
    getSummary,
    listDevices,
    getDeviceDaily,
    getTrend,
    listExclusions,
    addExclusion,
    removeExclusion,
    renameProduct,
    deleteProduct,
    rollupYesterday,
    purgeStale,
    runMaintenance
};
