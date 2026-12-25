const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const db = require('../utils/db');

const COURSE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const COURSEWARE_A_ID = '11111111-1111-4111-8111-111111111111';
const COURSEWARE_B_ID = '33333333-3333-4333-8333-333333333333';
const MISSING_ID = '22222222-2222-4222-8222-222222222222';

function createTestServer(t, state) {
    const authPath = require.resolve('../middleware/auth');
    const prevAuth = require.cache[authPath];
    require.cache[authPath] = {
        id: authPath,
        filename: authPath,
        loaded: true,
        exports: {
            verifyToken: (req, _res, next) => {
                req.user = {username: 'admin', role: 'admin'};
                next();
            },
            checkRole: () => (_req, _res, next) => next()
        }
    };
    t.after(() => {
        if (prevAuth) require.cache[authPath] = prevAuth;
        else delete require.cache[authPath];
        delete require.cache[require.resolve('../routes/courses')];
    });

    t.mock.method(db, 'query', async (sql, params = []) => {
        if (sql.includes('WHERE code IS NULL')) {
            return {rows: [], rowCount: 0};
        }
        if (sql.includes('UPDATE courseware')) {
            const [id, title, originalName, html] = params;
            state.lastSql = sql;
            state.lastParams = params;
            const item = state.courseware.get(id);
            if (!item) return {rows: [], rowCount: 0};
            if (title !== null && title !== undefined) item.title = title;
            if (originalName !== null && originalName !== undefined) {
                item.originalName = originalName;
                item.html = html;
                item.size = Buffer.byteLength(html);
                item.uploadedAt = new Date().toISOString();
            }
            const {html: _ignored, ...meta} = item;
            return {rows: [meta], rowCount: 1};
        }
        if (sql.includes('FROM courses c')) {
            const [includeDrafts, key] = params;
            const rows = state.courses
                .filter(c => (c.published || includeDrafts) && (!key || c.id === key || c.code === key))
                .map(c => ({
                    id: c.id,
                    code: c.code,
                    title: c.title,
                    description: c.description,
                    published: c.published,
                    updatedAt: c.updatedAt,
                    lessons: c.lessonIds.map(id => {
                        const w = state.courseware.get(id);
                        return {id: w.id, code: w.code, title: w.title};
                    })
                }));
            return {rows, rowCount: rows.length};
        }
        if (sql.includes('SELECT w.html FROM course_lessons')) {
            const [courseKey, lessonKey] = params;
            const course = state.courses.find(c => c.published && (c.id === courseKey || c.code === courseKey));
            if (!course) return {rows: [], rowCount: 0};
            const matchedId = course.lessonIds.find(id => {
                const w = state.courseware.get(id);
                return w && (w.id === lessonKey || w.code === lessonKey);
            });
            return matchedId ? {rows: [{html: state.courseware.get(matchedId).html}], rowCount: 1} : {
                rows: [],
                rowCount: 0
            };
        }
        throw new Error('Unexpected SQL: ' + sql);
    });

    delete require.cache[require.resolve('../routes/courses')];
    const coursesRouter = require('../routes/courses');
    const app = express();
    app.use(express.json());
    app.use('/api/courses', coursesRouter);
    return new Promise(resolve => {
        const server = app.listen(0, '127.0.0.1', () => {
            resolve({server, baseUrl: `http://127.0.0.1:${server.address().port}`});
        });
    });
}

test('PUT /api/courses/courseware/:id 支持单文件原位替换且不影响已发布课程列表', async t => {
    const state = {
        courseware: new Map([
            [COURSEWARE_A_ID, {
                id: COURSEWARE_A_ID,
                code: 'k7m2p9qx',
                title: '小兔皮普的四季野餐',
                originalName: '03 小兔皮普的四季野餐.html',
                html: '<!doctype html><title>旧版</title><body>v1</body>',
                size: 51,
                uploadedAt: '2026-12-14T00:00:00.000Z'
            }],
            [COURSEWARE_B_ID, {
                id: COURSEWARE_B_ID,
                code: 'a3n8c1wd',
                title: '麦克斯的假日',
                originalName: '02 麦克斯的假日.html',
                html: '<!doctype html><body>lesson B</body>',
                size: 36,
                uploadedAt: '2026-12-14T00:00:00.000Z'
            }]
        ]),
        courses: [{
            id: COURSE_ID,
            code: 'm8p3q2rn',
            title: '绘本英语启蒙',
            description: '公开课程',
            published: true,
            updatedAt: '2026-12-15T08:00:00.000Z',
            lessonIds: [COURSEWARE_B_ID, COURSEWARE_A_ID]
        }]
    };
    const {server, baseUrl} = await createTestServer(t, state);
    t.after(() => new Promise(resolve => {
        server.closeAllConnections?.();
        server.close(resolve);
    }));

    const publishedBefore = await (await fetch(`${baseUrl}/api/courses`)).json();

    // TV 首选短码。写操作仍必须使用 UUID。
    const publicUrl = `${baseUrl}/api/courses/m8p3q2rn`;
    assert.equal((await fetch(publicUrl)).status, 200);
    assert.match(await (await fetch(publicUrl + '/lessons/k7m2p9qx')).text(), /v1/);
    assert.equal((await fetch(publicUrl, {method: 'DELETE'})).status, 400);

    const editUrl = `${baseUrl}/api/courses/courseware/${COURSEWARE_A_ID}`;
    const metadata = new FormData();
    metadata.append('cover', '/images/card.webp');
    metadata.append('hero', '/images/hero.jpg');
    metadata.append('pageCount', '30');
    metadata.append('subtitle', 'Picnic');
    metadata.append('description', '认识四季');
    assert.equal((await fetch(editUrl, {method: 'PUT', body: metadata})).status, 200);
    assert.deepEqual(state.lastParams[4], {
        cover: '/images/card.webp', hero: '/images/hero.jpg', pageCount: 30, subtitle: 'Picnic', description: '认识四季'
    });
    for (const change of [{pageCount: -1}, {pageCount: 1.5}, {cover:'//example.org/a.jpg'}, {hero:'/images/../a.png'}]) {
        const res = await fetch(editUrl, {method: 'PUT', headers: {'Content-Type':'application/json'},
            body: JSON.stringify(change)});
        assert.equal(res.status, 400);
    }

    // 1. 既不传 title 也不传 file -> 400
    assert.equal((await fetch(`${baseUrl}/api/courses/courseware/${COURSEWARE_A_ID}`, {
        method: 'PUT',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({})
    })).status, 400);

    // 2. 传空 title -> 400；非法 ID -> 400
    assert.equal((await fetch(`${baseUrl}/api/courses/courseware/${COURSEWARE_A_ID}`, {
        method: 'PUT',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({title: '   '})
    })).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/courses/courseware/not-a-uuid`, {
        method: 'PUT',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({title: 'ok'})
    })).status, 400);

    // 3. 仅上传替换文件（不传 title）-> 200，保留原名称、id、code，原位更新 HTML，且不影响已发布课程列表
    const v2Html = '<!doctype html><title>新文件内部标题</title><body>v2 更新版</body>';
    const fileOnlyForm = new FormData();
    fileOnlyForm.append('file', new Blob([v2Html], {type: 'text/html'}), '03 小兔皮普的四季野餐_v2.html');
    const fileOnlyRes = await fetch(`${baseUrl}/api/courses/courseware/${COURSEWARE_A_ID}`, {
        method: 'PUT',
        body: fileOnlyForm
    });
    assert.equal(fileOnlyRes.status, 200);
    const fileOnlyJson = await fileOnlyRes.json();
    assert.equal(fileOnlyJson.success, true);
    assert.equal(fileOnlyJson.courseware.id, COURSEWARE_A_ID);
    assert.equal(fileOnlyJson.courseware.code, 'k7m2p9qx');
    assert.equal(fileOnlyJson.courseware.title, '小兔皮普的四季野餐');
    assert.equal(fileOnlyJson.courseware.originalName, '03 小兔皮普的四季野餐_v2.html');
    assert.equal(fileOnlyJson.courseware.size, Buffer.byteLength(v2Html));
    assert.equal(state.lastParams[1], null);
    assert.match(state.lastSql, /COALESCE\(\$2,\s*title\)/);

    const publishedAfter = await (await fetch(`${baseUrl}/api/courses`)).json();
    assert.deepEqual(publishedAfter, publishedBefore);
    const playedHtml = await (await fetch(`${baseUrl}/api/courses/${COURSE_ID}/lessons/${COURSEWARE_A_ID}`)).text();
    assert.equal(playedHtml, v2Html);

    // 4. 同时上传替换文件与新名称 -> 200，两者一起更新，已发布课程列表顺序与编码保持不变
    const v3Html = '<html><body>v3</body></html>';
    const bothForm = new FormData();
    bothForm.append('title', '小兔皮普的四季野餐 · 童话版');
    bothForm.append('file', new Blob([v3Html], {type: 'text/html'}), '03 童话版.html');
    const bothRes = await fetch(`${baseUrl}/api/courses/courseware/${COURSEWARE_A_ID}`, {
        method: 'PUT',
        body: bothForm
    });
    assert.equal(bothRes.status, 200);
    const bothJson = await bothRes.json();
    assert.equal(bothJson.courseware.title, '小兔皮普的四季野餐 · 童话版');
    assert.equal(bothJson.courseware.originalName, '03 童话版.html');
    const publishedRenamed = await (await fetch(`${baseUrl}/api/courses`)).json();
    assert.equal(publishedRenamed.courses[0].updatedAt, publishedBefore.courses[0].updatedAt);
    assert.deepEqual(
        publishedRenamed.courses[0].lessons.map(l => ({id: l.id, code: l.code})),
        publishedBefore.courses[0].lessons.map(l => ({id: l.id, code: l.code}))
    );
    assert.equal(publishedRenamed.courses[0].lessons[1].title, '小兔皮普的四季野餐 · 童话版');

    // 5. 上传非 HTML / 非 .html 扩展名 / 含 NUL 字节 -> 400 且原记录不受影响
    for (const [name, content] of [
        ['bad.html', 'not html at all'],
        ['bad.txt', '<html><body>x</body></html>'],
        ['nul.html', Buffer.from([0x3c, 0x68, 0x74, 0x6d, 0x6c, 0x3e, 0x00])]
    ]) {
        const badForm = new FormData();
        badForm.append('file', new Blob([content], {type: 'text/html'}), name);
        const badRes = await fetch(`${baseUrl}/api/courses/courseware/${COURSEWARE_A_ID}`, {
            method: 'PUT',
            body: badForm
        });
        assert.equal(badRes.status, 400, `应拦截非法文件 ${name}`);
    }
    assert.equal(state.courseware.get(COURSEWARE_A_ID).html, v3Html);
    assert.equal(state.courseware.get(COURSEWARE_A_ID).originalName, '03 童话版.html');

    // 6. 替换不存在的课件 -> 404
    const missingForm = new FormData();
    missingForm.append('file', new Blob([v3Html], {type: 'text/html'}), 'missing.html');
    assert.equal((await fetch(`${baseUrl}/api/courses/courseware/${MISSING_ID}`, {
        method: 'PUT',
        body: missingForm
    })).status, 404);
});

test('admin-courses 页面 DOM ID 与模块引用保持一致', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'admin-courses.html'), 'utf8');
    const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
    for (const file of ['admin-courses.js', 'course-admin-common.js', 'course-outline.js']) {
        const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', file), 'utf8');
        for (const [, id] of source.matchAll(/\$\('([^']+)'\)|openDialog\('([^']+)'\)/g)) {
            const targetId = id;
            if (targetId) assert.ok(htmlIds.has(targetId), `${file} 引用了不存在的 DOM ID: #${targetId}`);
        }
        for (const [, id] of source.matchAll(/openDialog\('([^']+)'\)/g)) {
            assert.ok(htmlIds.has(id), `${file} openDialog 引用了不存在的 DOM ID: #${id}`);
        }
    }
    assert.match(html, /id="replaceDialog"/);
    assert.match(html, /admin-courses\.css\?v=7/);
    assert.match(html, /admin-courses\.js\?v=8/);
});
