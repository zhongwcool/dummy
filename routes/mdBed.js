const express = require('express');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const upload = require('../middleware/mdUpload');
const {verifyToken, checkRole} = require('../middleware/auth');
const {OPERATOR_ROLES} = require('../utils/roles');
const mdDb = require('../utils/mdDb');

const router = express.Router();
const mdDir = upload.uploadDir;
const VALID_FILENAME_RE = /^[A-Za-z0-9_-]{1,64}\.md$/;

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

router.delete('/:filename', verifyToken, checkRole(OPERATOR_ROLES), async (req, res) => {
    try {
        const filename = normalizeFilename(req.params.filename);
        if (!filename) {
            return res.status(400).json({error: '无效的文件名'});
        }

        const fullPath = path.join(mdDir, filename);
        const existedOnDisk = fs.existsSync(fullPath);
        const existedInDb = Boolean(await mdDb.getFile(filename));

        if (!existedOnDisk && !existedInDb) {
            return res.status(404).json({error: 'Markdown 文档不存在'});
        }

        if (existedOnDisk) {
            fs.unlinkSync(fullPath);
        }
        await mdDb.deleteFile(filename);

        return res.json({message: '删除成功'});
    } catch (error) {
        return res.status(500).json({error: '删除 Markdown 文档失败'});
    }
});

module.exports = router;
