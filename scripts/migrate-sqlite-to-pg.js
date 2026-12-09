/**
 * 把遗留 SQLite / appVersions.json 中的业务数据迁入 PostgreSQL，或与当前库对账。
 *
 *   node scripts/migrate-sqlite-to-pg.js --dry-run
 *   node scripts/migrate-sqlite-to-pg.js
 *   node scripts/migrate-sqlite-to-pg.js --force
 *   node scripts/migrate-sqlite-to-pg.js --verify
 */
require('dotenv').config({path: require('path').join(__dirname, '..', '.env')});

const args = process.argv.slice(2);
const known = new Set(['--dry-run', '--force', '--verify', '--help', '-h']);
const unknown = args.filter((arg) => !known.has(arg));
const dryRun = args.includes('--dry-run');
const force = args.includes('--force');
const verify = args.includes('--verify');
const help = args.includes('--help') || args.includes('-h');
const selected = [dryRun, force, verify].filter(Boolean).length;

function printUsage() {
    console.log(`用法:
  node scripts/migrate-sqlite-to-pg.js --dry-run   只读预览，不写 PostgreSQL
  node scripts/migrate-sqlite-to-pg.js             幂等迁移（已迁移则跳过）
  node scripts/migrate-sqlite-to-pg.js --force     忽略迁移标记，重新 UPSERT
  node scripts/migrate-sqlite-to-pg.js --verify    清洗后的遗留数据与 PostgreSQL 对账`);
}

function printInspect(report) {
    if (!report.source) {
        console.log('未找到 data/app.db、data/stats.db 或 appVersions.json，无业务数据可迁移。');
        return;
    }
    const from = report.source.dbPath || report.source.jsonPath;
    console.log(`来源: ${from} (${report.source.kind})`);
    if (report.source.dbPath) {
        console.log('原始行数:');
        for (const [name, count] of Object.entries(report.rawCounts)) {
            console.log(`  ${name}: ${count}`);
        }
    }
    if (report.jsonImported) {
        console.log(`appVersions.json: 应用 ${report.jsonImported.apps}，版本 ${report.jsonImported.versions}`);
    }
    console.log(`待清理的 IPv4 映射地址: ${report.ipFixCount}`);
    if (report.accountMerges.length) {
        console.log('将合并的重复账号:');
        for (const merge of report.accountMerges) {
            console.log(
                `  ${merge.appId} / ${merge.account}: 保留 ${merge.keepDeviceId}，合并 ${merge.dropDeviceIds.join(', ')}，上报次数合计 ${merge.reportCount}`
            );
        }
    } else {
        console.log('重复账号: 无');
    }
    if (report.split.applied) {
        console.log(
            `统计产品拆分: 补入 products ${report.split.moved}，从 apps 移除无版本应用 ${report.split.removedOrphans}`
        );
    }
    console.log('清洗后行数:');
    for (const [name, count] of Object.entries(report.cleanedCounts)) {
        console.log(`  ${name}: ${count}`);
    }
    console.log('聚合:');
    for (const [name, count] of Object.entries(report.aggregates)) {
        console.log(`  ${name}: ${count}`);
    }
    console.log('未修改 PostgreSQL。');
}

function printVerify(report) {
    if (report.skipped) {
        console.log(report.message);
        return;
    }
    console.log('对账结果（清洗后基准 vs PostgreSQL）:');
    for (const line of report.lines) {
        const mark = line.ok ? 'OK' : '不一致';
        console.log(`  ${line.name}: 源=${line.source} 目标=${line.target} ${mark}`);
    }
    if (report.ok) {
        console.log('对账通过');
    } else {
        console.error('对账失败');
    }
}

async function main() {
    if (help || unknown.length || selected > 1) {
        printUsage();
        if (!help || unknown.length || selected > 1) {
            process.exitCode = 1;
        }
        return;
    }

    const legacy = require('../utils/legacySqlite');
    if (dryRun) {
        printInspect(legacy.inspectLegacyBusinessData());
        return;
    }

    const {closeAuthPool} = require('../lib/auth');
    const {ensureBusinessSchema, getPool} = require('../utils/db');
    try {
        const pool = getPool();
        await pool.query('SELECT 1');
        if (verify) {
            try {
                const report = await legacy.verifyLegacySqliteBusinessData(pool);
                printVerify(report);
                if (!report.ok) {
                    process.exitCode = 1;
                }
            } catch (error) {
                if (error && error.code === '42P01') {
                    console.error('PostgreSQL 业务表不存在，请先启动服务或执行迁移');
                    process.exitCode = 1;
                    return;
                }
                throw error;
            }
            return;
        }

        await ensureBusinessSchema(pool);
        const result = await legacy.migrateLegacySqliteBusinessData(pool, {force});
        if (result.skipped && !result.fresh) {
            console.log(`业务数据已迁移（${result.marker}），跳过。需要重跑时使用 --force。`);
        } else if (result.skipped && result.forced) {
            console.log('没有遗留业务数据，未修改 PostgreSQL。');
        }
    } finally {
        await closeAuthPool();
    }
}

main().catch((error) => {
    console.error(error.message || error);
    process.exitCode = 1;
});
