/**
 * 应用与版本数据访问（apps / app_versions 表）。
 *
 * 对外返回的对象结构与原 appVersions.json 保持一致：
 *   { appName, packageName, latest, history: [], assets: { logo, banner } }
 * latest 为 version_code 最大的版本，history 为其余版本按 version_code 倒序。
 */
const {query, withTransaction, nowIso, todayDate} = require('./db');

const ASSET_KINDS = ['logo', 'banner'];

const VERSION_COLUMNS = `
    app_id,
    version_code,
    version_name,
    update_description,
    download_url,
    force_update,
    file_size,
    md5,
    upload_date
`;

function appNameFromPackage(packageName, fallback) {
    if (fallback && String(fallback).trim()) {
        return String(fallback).trim();
    }
    const parts = String(packageName || '').split('.');
    return parts[parts.length - 1] || packageName || 'app';
}

function asBoolean(value) {
    return value === true || value === 1 || value === '1' || value === 't' || value === 'true';
}

function versionToJson(row, {history = false} = {}) {
    if (!row) {
        return {};
    }
    const json = {
        versionName: row.version_name,
        versionCode: row.version_code == null ? null : Number(row.version_code),
        packageName: row.app_id,
        updateDescription: row.update_description,
        downloadUrl: row.download_url,
        forceUpdate: asBoolean(row.force_update)
    };
    if (row.file_size != null) {
        json.fileSize = Number(row.file_size);
    }
    if (row.md5) {
        json.md5 = row.md5;
    }
    if (row.upload_date) {
        json.uploadDate = row.upload_date;
        if (history) {
            json.releaseDate = row.upload_date;
        }
    }
    return json;
}

function assetsOf(row) {
    return {
        logo: row && typeof row.logo === 'string' ? row.logo : '',
        banner: row && typeof row.banner === 'string' ? row.banner : ''
    };
}

async function rowsOf(text, params, conn) {
    const result = conn ? await conn.query(text, params) : await query(text, params);
    return result.rows;
}

async function selectAppRow(packageName, conn) {
    const rows = await rowsOf(
        'SELECT app_id, app_name, logo, banner, created_at FROM apps WHERE app_id = $1',
        [packageName],
        conn
    );
    return rows[0] || null;
}

async function selectVersionRows(packageName, conn) {
    return rowsOf(`
        SELECT ${VERSION_COLUMNS}
        FROM app_versions
        WHERE app_id = $1
        ORDER BY version_code DESC
    `, [packageName], conn);
}

async function selectVersionRow(packageName, versionCode, conn) {
    const rows = await rowsOf(`
        SELECT ${VERSION_COLUMNS}
        FROM app_versions
        WHERE app_id = $1 AND version_code = $2
    `, [packageName, versionCode], conn);
    return rows[0] || null;
}

function buildApp(appRow, versionRows) {
    const [latest, ...history] = versionRows;
    return {
        appName: appRow.app_name || appNameFromPackage(appRow.app_id),
        packageName: appRow.app_id,
        latest: versionToJson(latest),
        history: history.map((row) => versionToJson(row, {history: true})),
        assets: assetsOf(appRow)
    };
}

/** 所有至少有一个版本的应用。 */
async function listApps() {
    const appRows = await rowsOf(`
        SELECT a.app_id, a.app_name, a.logo, a.banner, a.created_at
        FROM apps a
        WHERE EXISTS (SELECT 1 FROM app_versions v WHERE v.app_id = a.app_id)
        ORDER BY a.created_at ASC, a.app_id ASC
    `);
    const versionRows = await rowsOf(`
        SELECT ${VERSION_COLUMNS}
        FROM app_versions
        ORDER BY app_id ASC, version_code DESC
    `);

    const grouped = new Map();
    for (const row of versionRows) {
        if (!grouped.has(row.app_id)) {
            grouped.set(row.app_id, []);
        }
        grouped.get(row.app_id).push(row);
    }
    return appRows.map((appRow) => buildApp(appRow, grouped.get(appRow.app_id) || []));
}

/** 单个应用（没有版本时 latest 为 {}、history 为 []）；不存在返回 null。 */
async function getApp(packageName) {
    const appRow = await selectAppRow(packageName);
    if (!appRow) {
        return null;
    }
    return buildApp(appRow, await selectVersionRows(packageName));
}

/** 最新版本；应用不存在或没有版本时返回 null。 */
async function getLatestVersion(packageName) {
    const rows = await rowsOf(`
        SELECT ${VERSION_COLUMNS}
        FROM app_versions
        WHERE app_id = $1
        ORDER BY version_code DESC
        LIMIT 1
    `, [packageName]);
    return rows[0] ? versionToJson(rows[0]) : null;
}

/** 所有有版本的应用的最新版本列表。 */
async function listLatestVersions() {
    const rows = await rowsOf(`
        SELECT ${VERSION_COLUMNS}
        FROM app_versions v
        WHERE version_code = (
            SELECT MAX(version_code) FROM app_versions WHERE app_id = v.app_id
        )
        ORDER BY app_id ASC
    `);
    return rows.map((row) => versionToJson(row));
}

/**
 * 新增或覆盖一个版本（按 packageName + versionCode 唯一）。
 * @param {{packageName:string, appName?:string, version:{versionName:string, versionCode:number,
 *          updateDescription?:string, downloadUrl?:string, forceUpdate?:boolean,
 *          fileSize?:number|null, md5?:string|null, uploadDate?:string}}} input
 * @returns {{appName:string, version:object, replaced:object|null}} replaced 为被覆盖的同版本号旧记录
 */
async function upsertVersion(input) {
    const packageName = String(input.packageName || '').trim();
    const version = input.version || {};
    const versionCode = parseInt(version.versionCode, 10);
    if (!packageName) {
        throw new Error('packageName 不能为空');
    }
    if (!Number.isFinite(versionCode)) {
        throw new Error('versionCode 必须是整数');
    }

    return withTransaction(async (client) => {
        const now = nowIso();
        const explicitName = input.appName && String(input.appName).trim()
            ? String(input.appName).trim()
            : null;
        await client.query(`
            INSERT INTO apps (app_id, app_name, created_at)
            VALUES ($1, $2, $3) ON CONFLICT (app_id) DO
            UPDATE SET
                app_name = COALESCE ($4, apps.app_name)
        `, [packageName, explicitName || appNameFromPackage(packageName), now, explicitName]);

        const previous = await selectVersionRow(packageName, versionCode, client);
        await client.query(`
            INSERT INTO app_versions (
                app_id, version_code, version_name, update_description, download_url,
                force_update, file_size, md5, upload_date, created_at
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
            ON CONFLICT (app_id, version_code) DO UPDATE SET
                version_name = EXCLUDED.version_name,
                update_description = EXCLUDED.update_description,
                download_url = EXCLUDED.download_url,
                force_update = EXCLUDED.force_update,
                file_size = EXCLUDED.file_size,
                md5 = EXCLUDED.md5,
                upload_date = EXCLUDED.upload_date
        `, [
            packageName,
            versionCode,
            String(version.versionName || ''),
            String(version.updateDescription || ''),
            String(version.downloadUrl || ''),
            version.forceUpdate === true || version.forceUpdate === 'true',
            version.fileSize != null ? Number(version.fileSize) : null,
            version.md5 || null,
            version.uploadDate || todayDate(),
            now
        ]);

        const appRow = await selectAppRow(packageName, client);
        return {
            appName: appRow.app_name || appNameFromPackage(packageName),
            version: versionToJson(await selectVersionRow(packageName, versionCode, client)),
            replaced: previous ? versionToJson(previous) : null
        };
    });
}

/**
 * 设置 logo / banner 地址（传空串表示清除）。
 * @returns 更新后的 assets，应用不存在返回 null
 */
async function setAsset(packageName, kind, url) {
    if (!ASSET_KINDS.includes(kind)) {
        throw new Error(`素材类型无效: ${kind}`);
    }
    const updated = await query(
        `UPDATE apps SET ${kind} = $1 WHERE app_id = $2`,
        [url || '', packageName]
    );
    if (!updated.rowCount) {
        return null;
    }
    return assetsOf(await selectAppRow(packageName));
}

/**
 * 删除一个版本。若删除后应用不再有任何版本，则连 apps 行一起删除，
 * 并返回待删除的素材地址（removedAssets）供调用方清理文件。
 * @returns {{version:object, appRemoved:boolean, removedAssets:{logo:string,banner:string}|null}|null}
 *          应用或版本不存在返回 null
 */
async function deleteVersion(packageName, versionCode) {
    const code = parseInt(versionCode, 10);
    if (!Number.isFinite(code)) {
        return null;
    }

    return withTransaction(async (client) => {
        const appRow = await selectAppRow(packageName, client);
        if (!appRow) {
            return null;
        }
        const versionRow = await selectVersionRow(packageName, code, client);
        if (!versionRow) {
            return null;
        }

        await client.query(
            'DELETE FROM app_versions WHERE app_id = $1 AND version_code = $2',
            [packageName, code]
        );

        const remaining = await rowsOf(
            'SELECT COUNT(*)::int AS n FROM app_versions WHERE app_id = $1',
            [packageName],
            client
        );

        let appRemoved = false;
        let removedAssets = null;
        if (!remaining[0].n) {
            removedAssets = assetsOf(appRow);
            await client.query('DELETE FROM apps WHERE app_id = $1', [packageName]);
            appRemoved = true;
        }

        return {
            version: versionToJson(versionRow),
            appRemoved,
            removedAssets
        };
    });
}

module.exports = {
    ASSET_KINDS,
    appNameFromPackage,
    listApps,
    getApp,
    getLatestVersion,
    listLatestVersions,
    upsertVersion,
    setAsset,
    deleteVersion
};
