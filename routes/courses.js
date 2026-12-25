const express = require('express');
const multer = require('multer');
const {isUtf8} = require('node:buffer');
const {verifyToken, checkRole} = require('../middleware/auth');
const {ROLES} = require('../utils/roles');
const {getTrustedOrigins} = require('../lib/auth');
const coursesDb = require('../utils/coursesDb');
const {withCoursePlayer} = require('../utils/withCoursePlayer');

const router = express.Router();
const MAX_HTML_SIZE = 20 * 1024 * 1024;
const upload = multer({
    storage: multer.memoryStorage(),
    // busboy 在达到限制值时就触发 limit，允许文件恰好为 20 MB。
    limits: {fileSize: MAX_HTML_SIZE + 1, files: 1, fields: 6, fieldSize: 4096}
}).single('file');

function fail(res, status, message) {
    return res.status(status).json({success: false, message});
}

function handle(fn) {
    return (req, res, next) => fn(req, res).catch(next);
}

function validateId(req, res, next, value) {
    const publicRead = (req.method === 'GET' || req.method === 'HEAD') && !req.path.startsWith('/courseware/');
    if (!coursesDb.isValidId(value) && !(publicRead && coursesDb.isPublicCode(value))) {
        return fail(res, 400, '无效的课程或课件编号');
    }
    next();
}

router.param('id', validateId);
router.param('coursewareId', validateId);

// 全站 CORS 允许跨域读取公开资源，管理接口另行限制浏览器来源。
function checkOrigin(req, res, next) {
    const origin = req.get('origin');
    if (origin && req.get('sec-fetch-site') !== 'same-origin' &&
        origin !== req.protocol + '://' + req.get('host') && !getTrustedOrigins().includes(origin)) {
        return fail(res, 403, '不允许跨站访问课程管理接口');
    }
    next();
}

const adminOnly = [verifyToken, checkRole([ROLES.ADMIN]), checkOrigin];

async function sendHtml(res, html) {
    if (!html) return fail(res, 404, '课件不存在或课程未发布');
    // 直接打开内容地址也必须隔离来源，不能让上传的脚本获得本站的会话权限。
    res.set({
        'Content-Security-Policy': [
            "sandbox allow-scripts", "default-src 'none'", "script-src 'unsafe-inline'",
            "style-src 'unsafe-inline'", 'img-src data: blob:', 'media-src data: blob:',
            "font-src data:", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'self'"
        ].join('; '),
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer'
    });
    res.type('html').send(await withCoursePlayer(html));
}

router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
});

router.get('/', handle(async (req, res) => {
    res.json({success: true, courses: await coursesDb.listCourses()});
}));

router.get('/manage', adminOnly, handle(async (req, res) => {
    const [courses, courseware] = await Promise.all([
        coursesDb.listCourses({includeDrafts: true}), coursesDb.listCourseware()
    ]);
    res.json({success: true, courses, courseware});
}));

router.get('/:id', handle(async (req, res) => {
    const [course] = await coursesDb.listCourses({id: req.params.id});
    if (!course) return fail(res, 404, '课程不存在或尚未发布');
    res.json({success: true, course});
}));

router.get('/:id/lessons/:coursewareId', handle(async (req, res) => {
    return sendHtml(res, await coursesDb.getLessonHtml(req.params.id, req.params.coursewareId));
}));

// 先鉴权，再接收 multipart 文件。此后的所有接口仅对管理员开放。
router.use(adminOnly);

router.get('/courseware/:coursewareId/preview', handle(async (req, res) => {
    return sendHtml(res, await coursesDb.getPreviewHtml(req.params.coursewareId));
}));

function receiveFile(req, res, next) {
    upload(req, res, error => {
        if (!error) return next();
        if (error.code === 'LIMIT_FILE_SIZE') return fail(res, 413, '单个课件不能超过 20 MB');
        return fail(res, 400, '请使用 file 字段上传一个 HTML 文件');
    });
}

function readHtml(req, res, next) {
    const file = req.file;
    if (req.method === 'PUT' && !file) return next();
    if (!file || !/\.html?$/i.test(file.originalname)) return fail(res, 400, '只允许上传 .html 或 .htm 课件');
    if (!isUtf8(file.buffer) || file.buffer.includes(0)) return fail(res, 400, '请上传 UTF-8 编码的 HTML 文件');
    const html = file.buffer.toString('utf8');
    const head = html.slice(0, 65536);
    if (!/<(?:!doctype\s+html|html|head|body)(?=[\s>])/i.test(head)) {
        return fail(res, 400, '请上传完整的 HTML 文档');
    }

    // multipart 的文件名默认按 latin1 解码，还原浏览器传入的中文名。
    const raw = Buffer.from(file.originalname, 'latin1');
    const originalName = /^[\x00-\xff]+$/.test(file.originalname) && isUtf8(raw)
        ? raw.toString('utf8') : file.originalname;
    const pageTitle = head.match(/<title\b[^>]*>([^<]{1,500})<\/title\s*>/i)?.[1].trim();
    const title = (pageTitle || originalName.replace(/\.html?$/i, '').trim() || '未命名课件').slice(0, 120);
    req.courseware = {title, originalName, html};
    next();
}

router.post('/courseware', receiveFile, readHtml, handle(async (req, res) => {
    const courseware = await coursesDb.addCourseware(req.courseware);
    res.status(201).json({success: true, courseware});
}));

// 只接受本站图床的相对路径，迁移域名后仍能使用。省略的字段保留原值。
function readMetadata(type) {
    const limits = type === 'course'
        ? {subject: 32, stage: 48, cover: 255}
        : {subtitle: 120, description: 500, cover: 255, hero: 255};
    return (req, res, next) => {
        const body = req.body || {};
        const patch = {};
        for (const [key, limit] of Object.entries(limits)) {
            if (!Object.hasOwn(body, key)) continue;
            const value = body[key];
            if (typeof value !== 'string' || value.includes('\0') || value.trim().length > limit) {
                return fail(res, 400, '课程资料格式有误或超出字数限制');
            }
            patch[key] = value.trim();
            if ((key === 'cover' || key === 'hero') && patch[key] &&
                !/^\/images\/[a-zA-Z0-9_-]+\.(?:png|jpe?g|webp|gif)$/i.test(patch[key])) {
                return fail(res, 400, '请使用本站图床上传的图片');
            }
        }
        if (type === 'lesson' && Object.hasOwn(body, 'pageCount')) {
            const value = body.pageCount;
            if (value === '' || value === null) patch.pageCount = null;
            else if (['number', 'string'].includes(typeof value) && /^[1-9]\d{0,3}$/.test(String(value))) {
                patch.pageCount = Number(value);
            } else return fail(res, 400, '课件页数应为 1 至 9999 的整数');
        }
        req.courseMetadata = patch;
        next();
    };
}

router.put('/courseware/:coursewareId', receiveFile, readHtml, readMetadata('lesson'), handle(async (req, res) => {
    const hasTitle = Boolean(req.body && Object.hasOwn(req.body, 'title') && req.body.title !== undefined);
    let nextTitle = null;
    if (hasTitle) {
        const title = req.body.title;
        if (typeof title !== 'string' || !title.trim() || title.trim().length > 120 || title.includes('\0')) {
            return fail(res, 400, '请填写 1 至 120 字的课件名称');
        }
        nextTitle = title.trim();
    } else if (!req.courseware && !Object.keys(req.courseMetadata).length) {
        return fail(res, 400, '请填写课件名称或上传替换文件');
    }
    const courseware = await coursesDb.updateCourseware(req.params.coursewareId, nextTitle, req.courseware, req.courseMetadata);
    if (!courseware) return fail(res, 404, '课件不存在');
    res.json({success: true, courseware});
}));

router.delete('/courseware/:coursewareId', handle(async (req, res) => {
    if (!await coursesDb.deleteCourseware(req.params.coursewareId)) return fail(res, 404, '课件不存在');
    res.json({success: true});
}));

async function saveCourse(req, res) {
    const {title, description = '', published = false, coursewareIds = [], updatedAt} = req.body;
    if (updatedAt !== undefined && (typeof updatedAt !== 'string' || !Number.isFinite(Date.parse(updatedAt)))) {
        return fail(res, 400, '无效的课程更新时间');
    }
    if (typeof title !== 'string' || !title.trim() || title.trim().length > 120 || title.includes('\0')) {
        return fail(res, 400, '请填写 1 至 120 字的课程名称');
    }
    if (typeof description !== 'string' || description.length > 1000 || description.includes('\0')) {
        return fail(res, 400, '课程简介不能超过 1000 字');
    }
    if (!Array.isArray(coursewareIds) || !coursewareIds.every(coursesDb.isValidId) ||
        new Set(coursewareIds.map(id => id.toLowerCase())).size !== coursewareIds.length) {
        return fail(res, 400, '目录中存在无效或重复的课件');
    }
    if (typeof published !== 'boolean') return fail(res, 400, '无效的发布状态');
    if (published && !coursewareIds.length) {
        return fail(res, 400, '发布前请至少添加一个课件');
    }
    const course = await coursesDb.saveCourse(req.params.id, {
        title: title.trim(), description: description.trim(), published, coursewareIds,
        metadata: req.courseMetadata, updatedAt: updatedAt ? new Date(updatedAt) : undefined
    });
    if (!course) return fail(res, 404, '课程不存在');
    res.status(req.params.id ? 200 : 201).json({success: true, course});
}

router.post('/', readMetadata('course'), handle(saveCourse));
router.put('/:id', readMetadata('course'), handle(saveCourse));
router.delete('/:id', handle(async (req, res) => {
    if (!await coursesDb.deleteCourse(req.params.id)) return fail(res, 404, '课程不存在');
    res.json({success: true});
}));

router.use((error, req, res, next) => {
    if (error.code === 'COURSE_CHANGED') return fail(res, 409, error.message);
    if (error.code === '23503') {
        return fail(res, 409, req.method === 'DELETE'
            ? '课件仍被课程使用，请先从相关课程中移除并保存'
            : '目录中有课件已不存在，请刷新后重试');
    }
    next(error);
});

module.exports = router;
