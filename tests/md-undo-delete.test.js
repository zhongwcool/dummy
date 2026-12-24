const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');

function createMdTestServer(t, options = {}) {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dummy-md-undo-'));
    const dbRows = new Map();
    let currentUser = options.user || {id: 'user-admin', username: 'admin', role: 'admin'};

    const authPath = require.resolve('../middleware/auth');
    const uploadPath = require.resolve('../middleware/mdUpload');
    const mdDbPath = require.resolve('../utils/mdDb');
    const routePath = require.resolve('../routes/mdBed');

    const prevAuth = require.cache[authPath];
    const prevUpload = require.cache[uploadPath];
    const prevMdDb = require.cache[mdDbPath];
    const prevRoute = require.cache[routePath];
    const prevTtl = process.env.MD_UNDO_TTL_MS;

    if (options.undoTtlMs !== undefined) {
        process.env.MD_UNDO_TTL_MS = String(options.undoTtlMs);
    }

    require.cache[authPath] = {
        id: authPath,
        filename: authPath,
        loaded: true,
        exports: {
            verifyToken: (req, _res, next) => {
                req.user = currentUser;
                next();
            },
            checkRole: (roles) => (req, res, next) => {
                if (!req.user || !roles.includes(req.user.role)) {
                    return res.status(403).json({success: false, message: '权限不足'});
                }
                return next();
            }
        }
    };

    const fakeUpload = {
        single: () => (_req, _res, next) => next(),
        uploadDir: tempDir
    };
    require.cache[uploadPath] = {
        id: uploadPath,
        filename: uploadPath,
        loaded: true,
        exports: fakeUpload
    };

    require.cache[mdDbPath] = {
        id: mdDbPath,
        filename: mdDbPath,
        loaded: true,
        exports: {
            upsertFile: async (row) => {
                const saved = {
                    filename: row.filename,
                    originalName: row.originalName || row.filename,
                    title: row.title || '',
                    size: Number(row.size) || 0,
                    uploadedAt: row.uploadedAt || new Date().toISOString()
                };
                dbRows.set(saved.filename, saved);
                return {...saved};
            },
            getFile: async (filename) => {
                const row = dbRows.get(filename);
                return row ? {...row} : null;
            },
            getAllFiles: async () => [...dbRows.values()].map(row => ({...row})),
            deleteFile: async (filename) => {
                dbRows.delete(filename);
            }
        }
    };

    delete require.cache[routePath];
    const mdRouter = require('../routes/mdBed');

    const app = express();
    app.use(express.json());
    app.use('/markdowns', (req, res, next) => {
        if (req.path.split('/').some(seg => seg.startsWith('.'))) {
            return res.status(404).end();
        }
        next();
    }, express.static(tempDir));
    app.use('/api/md', mdRouter);

    t.after(async () => {
        if (prevTtl === undefined) delete process.env.MD_UNDO_TTL_MS;
        else process.env.MD_UNDO_TTL_MS = prevTtl;

        if (prevAuth) require.cache[authPath] = prevAuth;
        else delete require.cache[authPath];

        if (prevUpload) require.cache[uploadPath] = prevUpload;
        else delete require.cache[uploadPath];

        if (prevMdDb) require.cache[mdDbPath] = prevMdDb;
        else delete require.cache[mdDbPath];

        if (prevRoute) require.cache[routePath] = prevRoute;
        else delete require.cache[routePath];

        fs.rmSync(tempDir, {recursive: true, force: true});
    });

    function seedDoc({filename, originalName, title, content, uploadedAt}) {
        const body = content || `# ${title || filename}\n\n正文内容\n`;
        fs.writeFileSync(path.join(tempDir, filename), body, 'utf8');
        dbRows.set(filename, {
            filename,
            originalName: originalName || filename,
            title: title || filename,
            size: Buffer.byteLength(body, 'utf8'),
            uploadedAt: uploadedAt || '2026-12-21T02:36:00.000Z'
        });
    }

    return new Promise((resolve) => {
        const server = app.listen(0, '127.0.0.1', () => {
            t.after(() => new Promise(done => server.close(done)));
            resolve({
                baseUrl: `http://127.0.0.1:${server.address().port}`,
                tempDir,
                dbRows,
                mdRouter,
                seedDoc,
                setUser(user) {
                    currentUser = user;
                }
            });
        });
    });
}

test('DELETE /api/md/:filename?undo=1 立即移除文档（刷新列表不可见），且支持在窗口内恢复与彻底清理', async (t) => {
    const {baseUrl, tempDir, dbRows, seedDoc} = await createMdTestServer(t, {undoTtlMs: 5000});
    seedDoc({
        filename: 'B7e1PZS.md',
        originalName: '跨厂商AI约定.md',
        title: '跨厂商 AI 约定',
        content: '# 跨厂商 AI 约定\n\n测试正文\n',
        uploadedAt: '2026-12-21T02:36:00.000Z'
    });

    // 1. 删除（带 undo=1）：立即生效，列表与读取均不可见，模拟刷新后仍保持已删除
    const delRes = await fetch(`${baseUrl}/api/md/B7e1PZS.md?undo=1`, {method: 'DELETE'});
    assert.equal(delRes.status, 200);
    const delJson = await delRes.json();
    assert.equal(delJson.filename, 'B7e1PZS.md');
    assert.match(delJson.undoToken, /^[a-f0-9]{32}$/);
    assert.equal(fs.existsSync(path.join(tempDir, 'B7e1PZS.md')), false);
    assert.equal(dbRows.has('B7e1PZS.md'), false);

    // 刷新列表（GET /api/md/list）不包含已删文档，且响应禁缓存
    const listAfterDel = await fetch(`${baseUrl}/api/md/list`);
    assert.equal(listAfterDel.status, 200);
    assert.equal(listAfterDel.headers.get('cache-control'), 'no-store');
    assert.deepEqual((await listAfterDel.json()).files, []);

    // 单文档接口与静态目录均返回 404，且 .trash 不可被静态访问
    assert.equal((await fetch(`${baseUrl}/api/md/file/B7e1PZS`)).status, 404);
    assert.equal((await fetch(`${baseUrl}/markdowns/B7e1PZS.md`)).status, 404);
    assert.equal((await fetch(`${baseUrl}/markdowns/.trash/${delJson.undoToken}.md`)).status, 404);

    // 2. 点击撤销：调用 POST /api/md/restore/:token 完整恢复文件与元信息
    const restoreRes = await fetch(`${baseUrl}/api/md/restore/${delJson.undoToken}`, {method: 'POST'});
    assert.equal(restoreRes.status, 200);
    const restoreJson = await restoreRes.json();
    assert.equal(restoreJson.file.filename, 'B7e1PZS.md');
    assert.equal(restoreJson.file.originalName, '跨厂商AI约定.md');
    assert.equal(restoreJson.file.title, '跨厂商 AI 约定');
    assert.equal(restoreJson.file.uploadedAt, '2026-12-21T02:36:00.000Z');
    assert.equal(fs.existsSync(path.join(tempDir, 'B7e1PZS.md')), true);

    const listAfterRestore = await (await fetch(`${baseUrl}/api/md/list`)).json();
    assert.equal(listAfterRestore.files.length, 1);
    assert.equal(listAfterRestore.files[0].filename, 'B7e1PZS.md');

    // 重复撤销同一凭证返回 404
    const restoreAgain = await fetch(`${baseUrl}/api/md/restore/${delJson.undoToken}`, {method: 'POST'});
    assert.equal(restoreAgain.status, 404);

    // 3. 再次删除并主动清理暂存（模拟 5s 到期或刷新触发 pagehide 清理），之后不可再撤销
    const delRes2 = await fetch(`${baseUrl}/api/md/B7e1PZS.md?undo=1`, {method: 'DELETE'});
    const delJson2 = await delRes2.json();
    const purgeRes = await fetch(`${baseUrl}/api/md/trash/${delJson2.undoToken}`, {method: 'DELETE'});
    assert.equal(purgeRes.status, 200);
    assert.equal(fs.existsSync(path.join(tempDir, '.trash', `${delJson2.undoToken}.md`)), false);
    assert.equal(fs.existsSync(path.join(tempDir, '.trash', `${delJson2.undoToken}.json`)), false);
    assert.equal((await fetch(`${baseUrl}/api/md/restore/${delJson2.undoToken}`, {method: 'POST'})).status, 404);
});

test('暂存文档超过 TTL 自动彻底清理，且非本人非管理员无权撤销他人的删除', async (t) => {
    const {baseUrl, tempDir, seedDoc, setUser} = await createMdTestServer(t, {
        undoTtlMs: 180,
        user: {id: 'op-1', username: 'op1', role: 'user'}
    });
    seedDoc({filename: 'TXowEP4.md', title: '测试自动过期'});

    const delRes = await fetch(`${baseUrl}/api/md/TXowEP4.md?undo=1`, {method: 'DELETE'});
    assert.equal(delRes.status, 200);
    const {undoToken} = await delRes.json();

    // 另一位非管理员运营尝试撤销或清理他人删除的文档应被 403 拦截
    setUser({id: 'op-2', username: 'op2', role: 'user'});
    assert.equal((await fetch(`${baseUrl}/api/md/restore/${undoToken}`, {method: 'POST'})).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/md/trash/${undoToken}`, {method: 'DELETE'})).status, 403);

    // 等待超过 TTL 后，服务端定时器自动清除 .trash 文件且原用户也无法再恢复
    await new Promise(resolve => setTimeout(resolve, 320));
    assert.equal(fs.existsSync(path.join(tempDir, '.trash', `${undoToken}.md`)), false);
    assert.equal(fs.existsSync(path.join(tempDir, '.trash', `${undoToken}.json`)), false);

    setUser({id: 'op-1', username: 'op1', role: 'user'});
    assert.equal((await fetch(`${baseUrl}/api/md/restore/${undoToken}`, {method: 'POST'})).status, 404);
});

test('不带 undo 参数的 DELETE /api/md/:filename 保持原有立即永久删除语义，并清理同文件残留暂存', async (t) => {
    const {baseUrl, tempDir, seedDoc} = await createMdTestServer(t, {undoTtlMs: 5000});
    seedDoc({filename: 'ZTmWt8o.md', title: '直接删除'});

    const delRes = await fetch(`${baseUrl}/api/md/ZTmWt8o.md`, {method: 'DELETE'});
    assert.equal(delRes.status, 200);
    const body = await delRes.json();
    assert.equal(body.message, '删除成功');
    assert.equal(body.undoToken, undefined);
    assert.equal(fs.existsSync(path.join(tempDir, 'ZTmWt8o.md')), false);
    assert.equal(fs.existsSync(path.join(tempDir, '.trash')), false);

    // 模拟刷新兜底：先软删再调用无 undo 参数的 DELETE，应清理残留 .trash 并返回 404
    seedDoc({filename: 'xRPfppv.md', title: '刷新兜底'});
    const soft = await (await fetch(`${baseUrl}/api/md/xRPfppv.md?undo=1`, {method: 'DELETE'})).json();
    assert.equal(fs.existsSync(path.join(tempDir, '.trash', `${soft.undoToken}.md`)), true);
    const hardRes = await fetch(`${baseUrl}/api/md/xRPfppv.md`, {method: 'DELETE'});
    assert.equal(hardRes.status, 404);
    assert.equal(fs.existsSync(path.join(tempDir, '.trash', `${soft.undoToken}.md`)), false);
});

test('admin-common.js 在 pagehide 刷新时通过 keepalive 提交待删除任务，且支持异步撤销', async () => {
    const scriptSource = fs.readFileSync(path.join(__dirname, '../public/js/admin-common.js'), 'utf8');
    const listeners = new Map();
    const fetchCalls = [];
    const elementsById = new Map();
    const toastBtnListeners = [];

    const undoBtn = {
        disabled: false,
        textContent: '撤销',
        addEventListener(type, fn) {
            if (type === 'click') toastBtnListeners.push(fn);
        }
    };
    const msgEl = {id: 'adminUndoMessage', textContent: ''};
    const countdownEl = {id: 'adminUndoCountdown', textContent: ''};
    const toastRoot = {
        id: '',
        className: '',
        hidden: true,
        setAttribute() {
        },
        set innerHTML(_) {
            elementsById.set('adminUndoMessage', msgEl);
            elementsById.set('adminUndoCountdown', countdownEl);
        },
        querySelector(sel) {
            return sel === '[data-undo]' ? undoBtn : null;
        }
    };

    const storage = () => {
        const m = new Map();
        return {
            getItem: k => (m.has(k) ? m.get(k) : null),
            setItem: (k, v) => m.set(k, String(v)),
            removeItem: k => m.delete(k)
        };
    };

    const sandbox = {
        console,
        Date,
        Math,
        Array,
        Object,
        Promise,
        Error,
        JSON,
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        alert: () => {
        },
        localStorage: storage(),
        sessionStorage: storage(),
        location: {
            pathname: '/admin/md', replace: () => {
            }
        },
        fetch: async (url, opts) => {
            fetchCalls.push({url, opts});
            return {
                ok: true,
                status: 200,
                json: async () => ({message: 'ok'})
            };
        },
        document: {
            readyState: 'loading',
            body: {
                appendChild(node) {
                    if (node.id) elementsById.set(node.id, node);
                }
            },
            addEventListener() {
            },
            getElementById: id => elementsById.get(id) || null,
            querySelector: () => null,
            querySelectorAll: () => [],
            createElement: () => toastRoot
        },
        window: {
            addEventListener(type, fn) {
                if (!listeners.has(type)) listeners.set(type, []);
                listeners.get(type).push(fn);
            }
        }
    };
    sandbox.globalThis = sandbox;
    vm.runInNewContext(scriptSource, sandbox);

    // 1. 传统延迟删除调用者在 pagehide 时，apiRequest 自动附带 keepalive: true
    let commitContext = null;
    await sandbox.scheduleUndoableDelete({
        message: '图片已删除，5s内可以撤销',
        apply: () => {
        },
        restore: () => {
        },
        commit: (ctx) => {
            commitContext = ctx;
            return sandbox.apiRequest('/api/image/demo.png', {method: 'DELETE'});
        }
    });
    assert.equal(toastRoot.hidden, false);

    for (const fn of listeners.get('pagehide') || []) {
        fn();
    }
    assert.equal(commitContext.unload, true);
    assert.equal(commitContext.replaced, false);
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].url, '/api/image/demo.png');
    assert.equal(fetchCalls[0].opts.method, 'DELETE');
    assert.equal(fetchCalls[0].opts.keepalive, true);
    assert.equal(toastRoot.hidden, true);

    // 2. 异步 undo 期间若触发 pagehide，不应误触发 commit
    let undoResolved = false;
    let commitCalledAfterUndo = false;
    let releaseUndo;
    const undoWait = new Promise(resolve => {
        releaseUndo = resolve;
    });
    await sandbox.scheduleUndoableDelete({
        message: '文档已删除，5s内可以撤销',
        apply: () => {
        },
        undo: async () => {
            await undoWait;
            undoResolved = true;
        },
        commit: () => {
            commitCalledAfterUndo = true;
        }
    });
    const clickPromise = toastBtnListeners[0]();
    assert.equal(undoBtn.disabled, true);
    for (const fn of listeners.get('pagehide') || []) {
        fn();
    }
    assert.equal(commitCalledAfterUndo, false);
    releaseUndo();
    await clickPromise;
    assert.equal(undoResolved, true);
    assert.equal(toastRoot.hidden, true);
    assert.equal(undoBtn.disabled, false);

    // 3. cancelPendingUndoDelete 只取消匹配的 job
    const jobA = await sandbox.scheduleUndoableDelete({
        message: 'A',
        apply: () => {
        },
        commit: () => {
        }
    });
    const jobB = await sandbox.scheduleUndoableDelete({
        message: 'B',
        apply: () => {
        },
        commit: () => {
        }
    });
    assert.equal(sandbox.cancelPendingUndoDelete(jobA), false);
    assert.equal(toastRoot.hidden, false);
    assert.equal(sandbox.cancelPendingUndoDelete(jobB), true);
    assert.equal(toastRoot.hidden, true);
});

test('admin-md.html 内联脚本语法正确，且刷新兜底逻辑先完成未落盘删除再拉取列表', async () => {
    const html = fs.readFileSync(path.join(__dirname, '../public/admin-md.html'), 'utf8');
    assert.match(html, /\/js\/admin-common\.js\?v=undo1/);

    const inlineScriptMatch = html.match(/<script>\s*([\s\S]*?)<\/script>\s*<\/body>/);
    assert.ok(inlineScriptMatch, '未找到 admin-md.html 内联脚本');
    const inlineCode = inlineScriptMatch[1];

    // 确认脚本语法无误
    assert.doesNotThrow(() => new vm.Script(inlineCode, {filename: 'admin-md.html'}));

    const storageMap = new Map();
    const requestLog = [];
    const sandbox = {
        console,
        Date,
        Math,
        Array,
        Object,
        Map,
        Promise,
        Error,
        JSON,
        encodeURIComponent,
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        FormData: function () {
        },
        bootstrap: {
            Modal: function () {
                return {
                    hide() {
                    }
                };
            }
        },
        requireAdminAuth: async () => ({id: 'u1', username: 'admin', role: 'admin'}),
        hasAnyRole: () => true,
        fillAuthBar: () => {
        },
        authHeaders: () => ({}),
        clearAuth: () => {
        },
        location: {
            replace: () => {
            }
        },
        sessionStorage: {
            getItem: k => (storageMap.has(k) ? storageMap.get(k) : null),
            setItem: (k, v) => storageMap.set(k, String(v)),
            removeItem: k => storageMap.delete(k)
        },
        fetch: async (url, opts) => {
            requestLog.push({method: (opts && opts.method) || 'GET', url});
            return {ok: false, status: 404, json: async () => ({error: 'Markdown 文档不存在'})};
        },
        document: {
            addEventListener() {
            },
            getElementById: () => ({
                textContent: '',
                className: '',
                innerHTML: '',
                querySelectorAll: () => [],
                querySelector: () => null
            })
        }
    };
    vm.runInNewContext(inlineCode, sandbox);

    // 模拟删除请求尚未收到响应即刷新页面：sessionStorage 中留有 mdInflightDeletes
    sandbox.addInflightDelete('B7e1PZS.md');
    assert.deepEqual(Array.from(sandbox.readInflightDeletes()), ['B7e1PZS.md']);

    await sandbox.flushInflightDeletes();
    assert.deepEqual(requestLog, [{method: 'DELETE', url: '/api/md/B7e1PZS.md'}]);
    assert.deepEqual(Array.from(sandbox.readInflightDeletes()), []);
});
