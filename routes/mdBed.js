const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const upload = require('../middleware/mdUpload');
const {verifyToken, checkRole} = require('../middleware/auth');
const {OPERATOR_ROLES} = require('../utils/roles');
const mdDb = require('../utils/mdDb');

const router = express.Router();
const mdDir = upload.uploadDir;
const trashDir = path.join(mdDir, '.trash');
const VALID_FILENAME_RE = /^[A-Za-z0-9_-]{1,64}\.md$/;
const VALID_UNDO_TOKEN_RE = /^[a-f0-9]{32}$/;
const DEFAULT_UNDO_TTL_MS = 15 * 1000;
const MIN_UNDO_TTL_MS = 100;
const MAX_UNDO_TTL_MS = 5 * 60 * 1000;
const ORPHAN_TRASH_MAX_AGE_MS = 60 * 1000;

const keyLocks = new Map();
const trashTimers = new Map();

function getUndoTtlMs() {
    const raw = Number(process.env.MD_UNDO_TTL_MS);
    if (Number.isFinite(raw) && raw >= MIN_UNDO_TTL_MS) {
        return Math.min(raw, MAX_UNDO_TTL_MS);
    }
    return DEFAULT_UNDO_TTL_MS;
}

function withKeyLock(key, fn) {
    const prev = keyLocks.get(key) || Promise.resolve();
    const run = prev.catch(() => {
    }).then(fn);
    const cleanup = run.finally(() => {
        if (keyLocks.get(key) === cleanup) {
            keyLocks.delete(key);
        }
    });
    keyLocks.set(key, cleanup);
    return run;
}

function withFilenameLock(filename, fn) {
    return withKeyLock(`file:${filename}`, fn);
}

function withTokenLock(token, fn) {
    return withKeyLock(`token:${token}`, fn);
}

function getTrashPaths(token) {
    return {
        metaPath: path.join(trashDir, `${token}.json`),
        filePath: path.join(trashDir, `${token}.md`)
    };
}

function unlinkIfExists(targetPath) {
    try {
        if (fs.existsSync(targetPath)) {
            fs.unlinkSync(targetPath);
        }
    } catch (_) {
        // ignore cleanup errors
    }
}

function clearTrashTimer(token) {
    const timer = trashTimers.get(token);
    if (timer) {
        clearTimeout(timer);
        trashTimers.delete(token);
    }
}

function purgeTrashToken(token) {
    clearTrashTimer(token);
    const {metaPath, filePath} = getTrashPaths(token);
    unlinkIfExists(filePath);
    unlinkIfExists(metaPath);
}

function readTrashEntry(token) {
    const {metaPath} = getTrashPaths(token);
    if (!fs.existsSync(metaPath)) {
        return null;
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        if (!parsed || typeof parsed.filename !== 'string' || !VALID_FILENAME_RE.test(parsed.filename)) {
            return null;
        }
        return parsed;
    } catch (_) {
        return null;
    }
}

function scheduleTrashPurge(token, delayMs) {
    clearTrashTimer(token);
    const waitMs = Math.max(0, Number(delayMs) || 0);
    const timer = setTimeout(() => {
        trashTimers.delete(token);
        withTokenLock(token, () => {
            purgeTrashToken(token);
        }).catch(() => {
            // ignore async purge errors
        });
    }, waitMs);
    if (typeof timer.unref === 'function') {
        timer.unref();
    }
    trashTimers.set(token, timer);
}

function purgeExpiredTrash(now = Date.now()) {
    if (!fs.existsSync(trashDir)) {
        return;
    }
    let entries;
    try {
        entries = fs.readdirSync(trashDir, {withFileTypes: true});
    } catch (_) {
        return;
    }

    const activeFileTokens = new Set();
    for (const item of entries) {
        if (!item.isFile() || !item.name.endsWith('.json')) {
            continue;
        }
        const token = item.name.slice(0, -5);
        if (!VALID_UNDO_TOKEN_RE.test(token)) {
            unlinkIfExists(path.join(trashDir, item.name));
            continue;
        }
        const meta = readTrashEntry(token);
        if (!meta || !Number.isFinite(meta.expiresAt) || now >= meta.expiresAt) {
            purgeTrashToken(token);
            continue;
        }
        activeFileTokens.add(token);
        if (!trashTimers.has(token)) {
            scheduleTrashPurge(token, meta.expiresAt - now);
        }
    }

    for (const item of entries) {
        if (!item.isFile() || !item.name.endsWith('.md')) {
            continue;
        }
        const token = item.name.slice(0, -3);
        if (activeFileTokens.has(token)) {
            continue;
        }
        const full = path.join(trashDir, item.name);
        try {
            const stat = fs.statSync(full);
            if (!VALID_UNDO_TOKEN_RE.test(token) || now - stat.mtimeMs >= ORPHAN_TRASH_MAX_AGE_MS) {
                unlinkIfExists(full);
            }
        } catch (_) {
            // ignore stat errors
        }
    }
}

function purgeTrashByFilename(filename) {
    if (!fs.existsSync(trashDir)) {
        return;
    }
    let entries;
    try {
        entries = fs.readdirSync(trashDir, {withFileTypes: true});
    } catch (_) {
        return;
    }
    for (const item of entries) {
        if (!item.isFile() || !item.name.endsWith('.json')) {
            continue;
        }
        const token = item.name.slice(0, -5);
        if (!VALID_UNDO_TOKEN_RE.test(token)) {
            continue;
        }
        const entry = readTrashEntry(token);
        if (entry && entry.filename === filename) {
            purgeTrashToken(token);
        }
    }
}

function canManageTrashEntry(req, entry) {
    if (!entry || !entry.deletedBy) {
        return true;
    }
    if (req.user && req.user.role === 'admin') {
        return true;
    }
    return Boolean(req.user && req.user.id && req.user.id === entry.deletedBy);
}

purgeExpiredTrash();

function normalizeFilename(rawParam) {
    const base = path.basename(String(rawParam || '').trim());
    if (!base) return null;
    const filename = base.toLowerCase().endsWith('.md') ? `${base.slice(0, -3)}.md` : `${base}.md`;
    if (!VALID_FILENAME_RE.test(filename)) {
        return null;
    }
    return filename;
}

function getIdFromFilename(filename) {
    return filename.replace(/\.md$/i, '');
}

/**
 * Multer/busboy 默认以 latin1 解析 multipart 头中的非 ASCII 文件名，
 * 这里将其还原为 UTF-8，确保中文等文件名显示正常。
 */
function decodeOriginalName(rawName) {
    const name = path.basename(String(rawName || '').trim());
    if (!name) return 'untitled.md';

    let hasHighUnicode = false;
    for (let i = 0; i < name.length; i++) {
        if (name.charCodeAt(i) > 0xff) {
            hasHighUnicode = true;
            break;
        }
    }
    if (hasHighUnicode) {
        return name;
    }

    try {
        const decoded = Buffer.from(name, 'latin1').toString('utf8');
        if (decoded && !decoded.includes('\uFFFD')) {
            return path.basename(decoded).trim() || name;
        }
    } catch (_) {
        // fallback to rawName
    }
    return name;
}

function stripMarkdownInline(text) {
    return String(text || '')
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/(\*\*|__|\*|_|~~)/g, '')
        .replace(/<[^>]+>/g, '')
        .trim();
}

function extractTitle(content, fallbackFilename) {
    const fallback = path.basename(fallbackFilename || '', path.extname(fallbackFilename || '')) || '未命名文档';
    if (!content) return fallback;

    const normalized = content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    let body = normalized;

    // 1. 尝试从 YAML Frontmatter 提取 title
    if (body.startsWith('---\n')) {
        const endIdx = body.indexOf('\n---', 4);
        if (endIdx !== -1) {
            const fm = body.slice(4, endIdx);
            const titleMatch = fm.match(/^title\s*:\s*(.+)$/m);
            if (titleMatch) {
                const rawTitle = titleMatch[1].trim().replace(/^["']|["']$/g, '').trim();
                if (rawTitle) {
                    return rawTitle.slice(0, 120);
                }
            }
            body = body.slice(endIdx + 4);
        }
    }

    // 2. 尝试从正文第一个一级标题提取（跳过围栏代码块）
    const lines = body.split('\n');
    let inFence = false;
    let fenceChar = '';
    for (const line of lines) {
        const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
        if (fenceMatch) {
            const ch = fenceMatch[1][0];
            if (!inFence) {
                inFence = true;
                fenceChar = ch;
            } else if (ch === fenceChar) {
                inFence = false;
                fenceChar = '';
            }
            continue;
        }
        if (inFence) continue;

        const h1 = line.match(/^\s*#\s+(.+?)\s*#*\s*$/);
        if (h1) {
            const cleaned = stripMarkdownInline(h1[1]);
            if (cleaned) {
                return cleaned.slice(0, 120);
            }
        }
    }

    return fallback;
}

function formatItem(req, meta) {
    const baseUrl = `${req.protocol}://${req.get('host')}`;
    const id = getIdFromFilename(meta.filename);
    return {
        id,
        filename: meta.filename,
        originalName: meta.originalName || meta.filename,
        title: meta.title || getIdFromFilename(meta.originalName || meta.filename),
        size: meta.size,
        uploadedAt: meta.uploadedAt,
        url: `${baseUrl}/md/${encodeURIComponent(id)}`,
        rawUrl: `${baseUrl}/markdowns/${encodeURIComponent(meta.filename)}`
    };
}

router.get('/list', async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'no-store');
        if (!fs.existsSync(mdDir)) {
            return res.json({files: []});
        }

        const diskFiles = fs.readdirSync(mdDir, {withFileTypes: true})
            .filter((item) => item.isFile() && VALID_FILENAME_RE.test(item.name))
            .map((item) => item.name);

        const dbMap = new Map();
        for (const row of await mdDb.getAllFiles()) {
            dbMap.set(row.filename, row);
        }

        const items = [];
        for (const filename of diskFiles) {
            const fullPath = path.join(mdDir, filename);
            const stat = fs.statSync(fullPath);
            let meta = dbMap.get(filename);

            if (!meta) {
                let title = getIdFromFilename(filename);
                try {
                    const snippet = fs.readFileSync(fullPath, 'utf8').slice(0, 8192);
                    title = extractTitle(snippet, filename);
                } catch (_) {
                    // ignore read errors
                }
                meta = await mdDb.upsertFile({
                    filename,
                    originalName: filename,
                    title,
                    size: stat.size,
                    uploadedAt: stat.birthtime.toISOString()
                });
            }

            const uploadedMs = Date.parse(meta.uploadedAt) || stat.birthtimeMs;
            items.push({
                uploadedMs,
                item: formatItem(req, {
                    ...meta,
                    size: stat.size
                })
            });
        }
        items.sort((a, b) => b.uploadedMs - a.uploadedMs);
        const files = items.map(({item}) => item);

        return res.json({files});
    } catch (error) {
        return res.status(500).json({error: '获取 Markdown 列表失败'});
    }
});

router.get('/file/:id', async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'no-store');
        const filename = normalizeFilename(req.params.id);
        if (!filename) {
            return res.status(400).json({error: '无效的文档标识'});
        }

        const fullPath = path.join(mdDir, filename);
        if (!fs.existsSync(fullPath)) {
            return res.status(404).json({error: 'Markdown 文档不存在'});
        }

        const stat = fs.statSync(fullPath);
        const content = fs.readFileSync(fullPath, 'utf8').replace(/^\uFEFF/, '');
        let meta = await mdDb.getFile(filename);

        if (!meta) {
            meta = await mdDb.upsertFile({
                filename,
                originalName: filename,
                title: extractTitle(content, filename),
                size: stat.size,
                uploadedAt: stat.birthtime.toISOString()
            });
        }

        return res.json({
            ...formatItem(req, {
                ...meta,
                size: stat.size
            }),
            content
        });
    } catch (error) {
        return res.status(500).json({error: '读取 Markdown 文档失败'});
    }
});

router.post('/upload', (req, res) => {
    upload.single('file')(req, res, async (err) => {
        const fullPath = req.file && req.file.path;
        try {
            if (err instanceof multer.MulterError) {
                if (err.code === 'LIMIT_FILE_SIZE') {
                    return res.status(400).json({error: 'Markdown 文件大小不能超过 5MB'});
                }
                return res.status(400).json({error: err.message});
            }

            if (err) {
                return res.status(400).json({error: err.message});
            }

            if (!req.file) {
                return res.status(400).json({error: '请上传 Markdown 文件'});
            }

            const buffer = fs.readFileSync(fullPath);
            // 简单拒绝二进制文件（含 NUL 字节）
            if (buffer.includes(0)) {
                fs.unlinkSync(fullPath);
                return res.status(400).json({error: '文件内容不是有效的文本 Markdown'});
            }

            const content = buffer.toString('utf8').replace(/^\uFEFF/, '');
            const originalName = decodeOriginalName(req.file.originalname);
            const title = extractTitle(content, originalName);
            const uploadedAt = new Date().toISOString();

            const saved = await mdDb.upsertFile({
                filename: req.file.filename,
                originalName,
                title,
                size: req.file.size,
                uploadedAt
            });

            return res.status(201).json({
                message: '上传成功',
                ...formatItem(req, saved)
            });
        } catch (error) {
            try {
                if (fs.existsSync(fullPath)) {
                    fs.unlinkSync(fullPath);
                }
            } catch (_) {
                // ignore cleanup errors
            }
            return res.status(500).json({error: '保存 Markdown 文件失败'});
        }
    });
});

router.post('/restore/:token', verifyToken, checkRole(OPERATOR_ROLES), async (req, res) => {
    try {
        const token = String(req.params.token || '').trim().toLowerCase();
        if (!VALID_UNDO_TOKEN_RE.test(token)) {
            return res.status(400).json({error: '无效的撤销凭证'});
        }

        const result = await withTokenLock(token, async () => {
            const entry = readTrashEntry(token);
            if (!entry) {
                return {status: 404, body: {error: '撤销已过期或记录不存在'}};
            }
            if (!Number.isFinite(entry.expiresAt) || Date.now() > entry.expiresAt) {
                purgeTrashToken(token);
                return {status: 404, body: {error: '撤销已过期或记录不存在'}};
            }
            if (!canManageTrashEntry(req, entry)) {
                return {status: 403, body: {error: '无权撤销他人的删除操作'}};
            }

            return withFilenameLock(entry.filename, async () => {
                const freshEntry = readTrashEntry(token);
                if (!freshEntry) {
                    return {status: 404, body: {error: '撤销已过期或记录不存在'}};
                }

                const {metaPath, filePath: trashFilePath} = getTrashPaths(token);
                const fullPath = path.join(mdDir, freshEntry.filename);
                if (freshEntry.hasFile) {
                    if (!fs.existsSync(trashFilePath)) {
                        purgeTrashToken(token);
                        return {status: 404, body: {error: '撤销已过期或记录不存在'}};
                    }
                    if (fs.existsSync(fullPath)) {
                        return {status: 409, body: {error: '目标文档已存在，无法撤销删除'}};
                    }
                }

                clearTrashTimer(token);
                let movedBack = false;
                try {
                    if (freshEntry.hasFile) {
                        fs.mkdirSync(mdDir, {recursive: true});
                        fs.renameSync(trashFilePath, fullPath);
                        movedBack = true;
                    }
                    const restored = await mdDb.upsertFile(freshEntry.meta);
                    unlinkIfExists(metaPath);
                    return {
                        status: 200,
                        body: {
                            message: '已撤销删除',
                            file: formatItem(req, restored)
                        }
                    };
                } catch (error) {
                    if (movedBack && fs.existsSync(fullPath)) {
                        try {
                            fs.mkdirSync(trashDir, {recursive: true});
                            fs.renameSync(fullPath, trashFilePath);
                            scheduleTrashPurge(token, Math.max(1000, freshEntry.expiresAt - Date.now()));
                        } catch (_) {
                            // ignore rollback errors
                        }
                    }
                    throw error;
                }
            });
        });

        return res.status(result.status).json(result.body);
    } catch (error) {
        return res.status(500).json({error: '撤销删除失败'});
    }
});

router.delete('/trash/:token', verifyToken, checkRole(OPERATOR_ROLES), async (req, res) => {
    try {
        const token = String(req.params.token || '').trim().toLowerCase();
        if (!VALID_UNDO_TOKEN_RE.test(token)) {
            return res.status(400).json({error: '无效的清理凭证'});
        }

        const result = await withTokenLock(token, async () => {
            const entry = readTrashEntry(token);
            if (entry && !canManageTrashEntry(req, entry)) {
                return {status: 403, body: {error: '权限不足'}};
            }
            purgeTrashToken(token);
            return {status: 200, body: {message: '已清理'}};
        });

        return res.status(result.status).json(result.body);
    } catch (error) {
        return res.status(500).json({error: '清理暂存文档失败'});
    }
});

router.delete('/:filename', verifyToken, checkRole(OPERATOR_ROLES), async (req, res) => {
    try {
        const filename = normalizeFilename(req.params.filename);
        if (!filename) {
            return res.status(400).json({error: '无效的文件名'});
        }

        const allowUndo = req.query.undo === '1' || req.query.undo === 'true';
        purgeExpiredTrash();

        const result = await withFilenameLock(filename, async () => {
            const fullPath = path.join(mdDir, filename);
            const existedOnDisk = fs.existsSync(fullPath);
            const existingMeta = await mdDb.getFile(filename);
            const existedInDb = Boolean(existingMeta);

            if (!existedOnDisk && !existedInDb) {
                if (!allowUndo) {
                    purgeTrashByFilename(filename);
                }
                return {status: 404, body: {error: 'Markdown 文档不存在'}};
            }

            if (!allowUndo) {
                if (existedOnDisk) {
                    fs.unlinkSync(fullPath);
                }
                await mdDb.deleteFile(filename);
                purgeTrashByFilename(filename);
                return {status: 200, body: {message: '删除成功'}};
            }

            const stat = existedOnDisk ? fs.statSync(fullPath) : null;
            let metaSnapshot;
            if (existingMeta) {
                metaSnapshot = {
                    filename,
                    originalName: existingMeta.originalName || filename,
                    title: existingMeta.title || getIdFromFilename(existingMeta.originalName || filename),
                    size: stat ? stat.size : existingMeta.size,
                    uploadedAt: existingMeta.uploadedAt
                };
            } else {
                let title = getIdFromFilename(filename);
                try {
                    const snippet = fs.readFileSync(fullPath, 'utf8').slice(0, 8192);
                    title = extractTitle(snippet, filename);
                } catch (_) {
                    // ignore read errors
                }
                metaSnapshot = {
                    filename,
                    originalName: filename,
                    title,
                    size: stat ? stat.size : 0,
                    uploadedAt: stat ? stat.birthtime.toISOString() : new Date().toISOString()
                };
            }

            fs.mkdirSync(trashDir, {recursive: true});
            const token = crypto.randomBytes(16).toString('hex');
            const ttlMs = getUndoTtlMs();
            const expiresAt = Date.now() + ttlMs;
            const {metaPath, filePath: trashFilePath} = getTrashPaths(token);

            let movedToTrash = false;
            try {
                if (existedOnDisk) {
                    fs.renameSync(fullPath, trashFilePath);
                    movedToTrash = true;
                }
                fs.writeFileSync(metaPath, JSON.stringify({
                    token,
                    filename,
                    hasFile: existedOnDisk,
                    meta: metaSnapshot,
                    deletedBy: req.user && req.user.id ? String(req.user.id) : '',
                    expiresAt
                }), 'utf8');
                await mdDb.deleteFile(filename);
                scheduleTrashPurge(token, ttlMs);
                return {
                    status: 200,
                    body: {
                        message: '删除成功',
                        filename,
                        undoToken: token,
                        expiresAt
                    }
                };
            } catch (error) {
                unlinkIfExists(metaPath);
                if (movedToTrash && fs.existsSync(trashFilePath)) {
                    try {
                        fs.renameSync(trashFilePath, fullPath);
                    } catch (_) {
                        // ignore rollback errors
                    }
                }
                throw error;
            }
        });

        return res.status(result.status).json(result.body);
    } catch (error) {
        return res.status(500).json({error: '删除 Markdown 文档失败'});
    }
});

router.purgeExpiredTrash = purgeExpiredTrash;
module.exports = router;
