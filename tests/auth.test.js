const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const bcrypt = require('bcryptjs');
const {Pool} = require('pg');

require('dotenv').config({path: path.join(__dirname, '..', '.env')});

const BASE_DB_URL = process.env.DATABASE_URL;
assert.ok(BASE_DB_URL, '运行测试前请在 .env 配置 DATABASE_URL 并启动 PostgreSQL (docker compose up -d)');

const TEST_SCHEMA = `test_auth_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
const TEMP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dummy-auth-test-'));

// 预置旧版 SQLite data/app.db（包含空邮箱默认 admin 与普通运营账号 alice，均使用 bcrypt 哈希）
function seedLegacySqliteDb(dataDir) {
    const dbPath = path.join(dataDir, 'app.db');
    const sqlite = new DatabaseSync(dbPath);
    try {
        sqlite.exec(`
            CREATE TABLE users (
                username TEXT PRIMARY KEY,
                password TEXT NOT NULL,
                email TEXT NOT NULL DEFAULT '',
                display_name TEXT NOT NULL DEFAULT '',
                role TEXT NOT NULL DEFAULT 'user',
                created_at TEXT NOT NULL,
                last_login TEXT
            );
        `);
        const now = new Date().toISOString();
        sqlite.prepare(`
            INSERT INTO users (username, password, email, display_name, role, created_at, last_login)
            VALUES (?, ?, ?, ?, ?, ?, NULL)
        `).run('admin', bcrypt.hashSync('LegacyAdmin123!', 10), '', '系统管理员', 'admin', now);
        sqlite.prepare(`
            INSERT INTO users (username, password, email, display_name, role, created_at, last_login)
            VALUES (?, ?, ?, ?, ?, ?, NULL)
        `).run('alice', bcrypt.hashSync('AlicePass123!', 10), 'alice@example.com', 'Alice', 'user', now);
    } finally {
        sqlite.close();
    }
}

let adminPgPool;
let server;
let baseUrl;
let authLib;

function extractCookieHeader(setCookieHeader) {
    const list = Array.isArray(setCookieHeader)
        ? setCookieHeader
        : (setCookieHeader ? [setCookieHeader] : []);
    return list
        .map((c) => String(c).split(';')[0])
        .filter(Boolean)
        .join('; ');
}

function jsonFetch(urlPath, options = {}) {
    return new Promise((resolve, reject) => {
        const parsed = new URL(`${baseUrl}${urlPath}`);
        const headers = Object.assign({Connection: 'close'}, options.headers || {});
        let bodyStr;
        if (options.body !== undefined) {
            bodyStr = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
            if (!headers['Content-Type']) {
                headers['Content-Type'] = 'application/json';
            }
            headers['Content-Length'] = Buffer.byteLength(bodyStr);
        }

        const req = http.request({
            hostname: parsed.hostname,
            port: parsed.port,
            path: parsed.pathname + parsed.search,
            method: options.method || 'GET',
            headers
        }, (res) => {
            const chunks = [];
            res.on('data', (chunk) => chunks.push(chunk));
            res.on('end', () => {
                const text = Buffer.concat(chunks).toString('utf8');
                let json = null;
                try {
                    json = text ? JSON.parse(text) : null;
                } catch (_) {
                    json = null;
                }
                resolve({
                    status: res.statusCode,
                    headers: res.headers,
                    cookie: extractCookieHeader(res.headers['set-cookie']),
                    authToken: res.headers['set-auth-token'] || (json && json.token) || '',
                    json,
                    text
                });
            });
        });

        req.on('error', reject);
        if (bodyStr !== undefined) {
            req.write(bodyStr);
        }
        req.end();
    });
}

before(async () => {
    seedLegacySqliteDb(TEMP_DATA_DIR);

    adminPgPool = new Pool({connectionString: BASE_DB_URL});
    await adminPgPool.query(`CREATE SCHEMA "${TEST_SCHEMA}"`);

    const sep = BASE_DB_URL.includes('?') ? '&' : '?';
    process.env.DATA_DIR = TEMP_DATA_DIR;
    process.env.AUTH_DATABASE_URL = `${BASE_DB_URL}${sep}options=-c%20search_path%3D${TEST_SCHEMA}`;
    process.env.AUTH_ALLOW_SIGNUP = 'true';
    process.env.AUTH_SIGNIN_RATE_LIMIT_MAX = '50';
    process.env.AUTH_SIGNUP_RATE_LIMIT_MAX = '50';
    process.env.PASSKEY_RP_ID = 'localhost';

    const {startServer} = require('../app');
    authLib = require('../lib/auth');
    server = await startServer(0, {
        enableStatsMaintenance: false,
        logAddresses: false
    });
    const port = server.address().port;
    baseUrl = `http://localhost:${port}`;
});

after(async () => {
    if (server) {
        if (typeof server.closeAllConnections === 'function') {
            server.closeAllConnections();
        }
        await new Promise((resolve) => server.close(resolve));
    }
    if (authLib) {
        await authLib.closeAuthPool();
    }
    if (adminPgPool) {
        await adminPgPool.query(`DROP SCHEMA IF EXISTS "${TEST_SCHEMA}" CASCADE`);
        await adminPgPool.end();
    }
    try {
        fs.rmSync(TEMP_DATA_DIR, {recursive: true, force: true});
    } catch (_) {
        // Windows SQLite WAL handle cleanup fallback
    }
});

test('1. 旧版 SQLite bcrypt 账号与空邮箱 admin 无感迁移到 PostgreSQL 并可直接登录', async () => {
    const login = await jsonFetch('/api/auth/sign-in/username', {
        method: 'POST',
        headers: {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0'},
        body: {username: 'admin', password: 'LegacyAdmin123!'}
    });
    assert.equal(login.status, 200, `登录应成功，实际: ${login.text}`);
    assert.ok(login.cookie, '网页登录应返回 HttpOnly Cookie');
    assert.ok(login.authToken, '应同时返回 Bearer Token');

    const me = await jsonFetch('/api/account/me', {
        headers: {Cookie: login.cookie}
    });
    assert.equal(me.status, 200);
    assert.equal(me.json.user.username, 'admin');
    assert.equal(me.json.user.role, 'admin');
    assert.equal(me.json.user.isPlaceholderEmail, true);
    assert.equal(me.json.user.email, '');
});

test('2. 公开自助注册默认授予 member 角色，且严格拦截后台越权操作', async () => {
    const signup = await jsonFetch('/api/auth/sign-up/email', {
        method: 'POST',
        headers: {'User-Agent': 'DummyApp/2.1.0 (Android 14; Pixel 8)'},
        body: {
            username: 'bob',
            displayUsername: 'bob',
            email: 'bob@example.com',
            name: 'Bob Member',
            password: 'BobPassword123!'
        }
    });
    assert.equal(signup.status, 200, `公开注册应成功，实际: ${signup.text}`);
    assert.ok(signup.authToken, '注册后应获得 Bearer Token');

    const bearerHeaders = {Authorization: `Bearer ${signup.authToken}`};

    // member 可访问个人账号自服务接口
    const me = await jsonFetch('/api/account/me', {headers: bearerHeaders});
    assert.equal(me.status, 200);
    assert.equal(me.json.user.role, 'member');
    assert.equal(me.json.user.username, 'bob');

    // member 访问后台用户管理、客户端统计、APK 上传、图床/MD 删除均必须被 403 拦截
    const usersRes = await jsonFetch('/api/users', {headers: bearerHeaders});
    assert.equal(usersRes.status, 403);

    const statsRes = await jsonFetch('/api/stats/products', {headers: bearerHeaders});
    assert.equal(statsRes.status, 403);

    const uploadRes = await jsonFetch('/api/update/upload', {
        method: 'POST',
        headers: bearerHeaders
    });
    assert.equal(uploadRes.status, 403);

    const delImgRes = await jsonFetch('/api/image/nonexistent.png', {
        method: 'DELETE',
        headers: bearerHeaders
    });
    assert.equal(delImgRes.status, 403);

    const delMdRes = await jsonFetch('/api/md/nonexistent.md', {
        method: 'DELETE',
        headers: bearerHeaders
    });
    assert.equal(delMdRes.status, 403);

    for (const url of ['/api/courses', '/api/courses/courseware']) {
        assert.equal((await jsonFetch(url, {method: 'POST', headers: bearerHeaders})).status, 403);
    }
});

test('3. 网页 Cookie + Android 手机 App + Windows 电脑客户端三端并存与单端精准踢下线', async () => {
    const webLogin = await jsonFetch('/api/auth/sign-in/username', {
        method: 'POST',
        headers: {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0'},
        body: {username: 'alice', password: 'AlicePass123!'}
    });
    assert.equal(webLogin.status, 200);

    const androidLogin = await jsonFetch('/api/auth/sign-in/username', {
        method: 'POST',
        headers: {'User-Agent': 'DummyApp/2.3.1 (Android 14; Pixel 8)'},
        body: {username: 'alice', password: 'AlicePass123!'}
    });
    assert.equal(androidLogin.status, 200);
    assert.ok(androidLogin.authToken);

    const desktopLogin = await jsonFetch('/api/auth/sign-in/email', {
        method: 'POST',
        headers: {'User-Agent': 'DummyDesktop/1.4.0 (Windows 11; x64)'},
        body: {email: 'alice@example.com', password: 'AlicePass123!'}
    });
    assert.equal(desktopLogin.status, 200);
    assert.ok(desktopLogin.authToken);

    // 通过网页端 Cookie 查看全部在线设备，应识别出网页 + Android + Windows 三端
    const sessionsRes = await jsonFetch('/api/account/sessions', {
        headers: {Cookie: webLogin.cookie}
    });
    assert.equal(sessionsRes.status, 200);
    assert.equal(sessionsRes.json.sessions.length, 3);

    const androidSession = sessionsRes.json.sessions.find((s) => s.kind === 'mobile');
    const desktopSession = sessionsRes.json.sessions.find((s) => s.kind === 'desktop');
    const webSession = sessionsRes.json.sessions.find((s) => s.isCurrent);
    assert.ok(androidSession, '应识别出 Android 手机 App 会话');
    assert.ok(desktopSession, '应识别出 Windows 电脑客户端会话');
    assert.ok(webSession, '应标注当前网页会话');

    // 远程精准踢出 Android 手机端
    const kickRes = await jsonFetch(`/api/account/sessions/${encodeURIComponent(androidSession.id)}`, {
        method: 'DELETE',
        headers: {Cookie: webLogin.cookie}
    });
    assert.equal(kickRes.status, 200);

    // 验证 Android Bearer Token 立即返回 401，而网页 Cookie 与 Windows 客户端依然正常 200
    const androidCheck = await jsonFetch('/api/account/me', {
        headers: {Authorization: `Bearer ${androidLogin.authToken}`}
    });
    assert.equal(androidCheck.status, 401);

    const desktopCheck = await jsonFetch('/api/account/me', {
        headers: {Authorization: `Bearer ${desktopLogin.authToken}`}
    });
    assert.equal(desktopCheck.status, 200);

    const webCheck = await jsonFetch('/api/account/me', {
        headers: {Cookie: webLogin.cookie}
    });
    assert.equal(webCheck.status, 200);
});

test('APK 上传从二进制清单读取版本，兼容手动填写并清理损坏的文件', async t => {
    const login = await jsonFetch('/api/auth/sign-in/username', {
        method: 'POST', body: {username: 'admin', password: 'LegacyAdmin123!'}
    });
    assert.equal(login.status, 200);
    const uploadDir = fs.mkdtempSync(path.join(TEMP_DATA_DIR, 'apk-'));
    // 确保测试文件不会写入正在提供下载的 public/files。
    t.mock.method(require('../middleware/fileUpload').storage, 'getDestination',
        (_req, _file, callback) => callback(null, uploadDir));

    async function uploadApk(bytes, fields = {}) {
        const form = new FormData();
        form.append('apk', new Blob([bytes], {type: 'application/vnd.android.package-archive'}), 'test.apk');
        form.append('updateDescription', '版本测试');
        for (const [key, value] of Object.entries(fields)) form.append(key, value);
        const response = await fetch(baseUrl + '/api/update/upload', {
            method: 'POST', headers: {Cookie: login.cookie}, body: form
        });
        return {status: response.status, ...await response.json()};
    }

    assert.equal((await uploadApk('not an apk')).status, 400);
    assert.deepEqual(fs.readdirSync(uploadDir), []);

    // 自制的最小 ZIP 仅包含 AndroidManifest.xml，没有可执行代码。
    const bytes = fs.readFileSync(path.join(__dirname, 'fixtures', 'manifest-only.apk'));
    const auto = await uploadApk(bytes);
    assert.equal(auto.status, 201);
    assert.equal(auto.version.packageName, 'com.example.upload');
    assert.equal(auto.version.versionCode, 42);
    assert.equal(auto.version.versionName, '2.3.0-beta');
    assert.equal(auto.version.fileSize, bytes.length);
    const latest = await jsonFetch('/api/update/check?packageName=com.example.upload');
    assert.deepEqual(latest.json, auto.version);

    const manual = await uploadApk(bytes, {packageName: 'com.example.manual', versionCode: '10', versionName: '1.0'});
    assert.equal(manual.status, 201);
    assert.equal(manual.version.packageName, 'com.example.manual');
    assert.equal(manual.version.versionCode, 10);
    assert.equal(manual.version.versionName, '1.0');
});

test('课程管理仅限 admin，鉴权先于文件接收和课程写入', async () => {
    const login = await jsonFetch('/api/auth/sign-in/username', {
        method: 'POST', body: {username: 'alice', password: 'AlicePass123!'}
    });
    assert.equal(login.status, 200);
    const id = '12345678-1234-1234-1234-123456789abc';
    for (const [method, suffix] of [
        ['GET', '/manage'], ['POST', '/courseware'], ['GET', '/courseware/' + id + '/preview'],
        ['PUT', '/courseware/' + id], ['DELETE', '/courseware/' + id],
        ['POST', ''], ['PUT', '/' + id], ['DELETE', '/' + id]
    ]) {
        const url = '/api/courses' + suffix;
        assert.equal((await jsonFetch(url, {method})).status, 401);
        assert.equal((await jsonFetch(url, {method, headers: {Cookie: login.cookie}})).status, 403);
    }
});

test('HTML 课件上传、草稿隔离、课程排序、发布、撤回及引用保护', async () => {
    const login = await jsonFetch('/api/auth/sign-in/username', {
        method: 'POST', body: {username: 'admin', password: 'LegacyAdmin123!'}
    });
    const headers = {Cookie: login.cookie};
    const api = '/api/courses';
    const write = (method, path, body) => jsonFetch(api + path, {method, headers, body});
    const upload = async (filename, html) => {
        const form = new FormData();
        form.append('file', new Blob([html], {type: 'text/html'}), filename);
        const res = await fetch(baseUrl + api + '/courseware', {method: 'POST', headers, body: form});
        return {status: res.status, ...await res.json()};
    };
    const html = '<!doctype html><title>英语探险</title><script>document.body.textContent = "Hello"</script>';
    assert.equal((await upload('test.js', html)).status, 400);
    assert.equal((await upload('test.html', '这不是 HTML')).status, 400);
    assert.equal((await upload('test.html', Buffer.from([0, 255]))).status, 400);
    assert.equal((await jsonFetch(api + '/courseware', {
        method: 'POST', headers: {...headers, Origin: 'https://untrusted.example'}
    })).status, 403);
    const a = await upload('小小英语探险家.html', html);
    const b = await upload('复习.HTM', '<html><body>Review</body></html>');
    assert.equal(a.status, 201);
    assert.equal(a.courseware.originalName, '小小英语探险家.html');
    assert.equal(a.courseware.title, '英语探险');
    assert.equal(a.courseware.size, Buffer.byteLength(html));
    assert.equal(b.courseware.title, '复习');
    const first = a.courseware.id;
    const second = b.courseware.id;
    const preview = await jsonFetch(api + '/courseware/' + first + '/preview', {headers});
    assert.equal(preview.text, html);
    assert.match(preview.headers['content-security-policy'], /sandbox allow-scripts;/);
    assert.doesNotMatch(preview.headers['content-security-policy'], /allow-same-origin/);

    assert.equal((await write('POST', '', {title: ' '})).status, 400);
    assert.equal((await write('POST', '', {title: '空课程', published: true})).status, 400);
    const draft = {title: '英语入门 & <听说>', description: '练习"><script>1</script>', coursewareIds: [first, second]};
    const created = await write('POST', '', draft);
    assert.equal(created.status, 201);
    assert.match(created.json.course.code, /^[2-9a-hj-km-np-z]{8}$/);
    assert.match(a.courseware.code, /^[2-9a-hj-km-np-z]{8}$/);
    const path = '/' + created.json.course.id;
    const publicUrl = '/courses/' + created.json.course.code;
    const legacyUrl = '/courses' + path;
    const lesson = api + path + '/lessons/' + first;
    assert.equal((await jsonFetch('/courses')).status, 200);
    assert.equal((await jsonFetch('/courses/bad-id')).status, 404);
    const draftPage = await jsonFetch(legacyUrl);
    assert.equal(draftPage.status, 404);
    const draftShort = await jsonFetch(publicUrl);
    assert.equal(draftShort.status, 404);
    assert.doesNotMatch(draftPage.text, /英语入门|复习|英语探险/);
    assert.equal((await jsonFetch(publicUrl, {headers})).status, 404);
    assert.deepEqual((await jsonFetch(api)).json.courses, []);
    assert.equal((await jsonFetch(api + path)).status, 404);
    assert.equal((await jsonFetch(lesson)).status, 404);
    const manage = await jsonFetch(api + '/manage', {headers});
    assert.equal(manage.json.courseware.length, 2);
    assert.equal(manage.json.courseware[0].html, undefined);
    assert.equal(manage.json.courses[0].published, false);
    assert.equal((await write('DELETE', '/courseware/' + first)).status, 409);
    assert.equal((await write('PUT', path, {...draft, coursewareIds: [first, first]})).status, 400);

    const published = {...draft, published: true, coursewareIds: [second, first]};
    const updatedAt = created.json.course.updatedAt;
    assert.equal((await write('PUT', path, {...published, updatedAt})).status, 200);
    assert.equal((await write('PUT', path, {...draft, updatedAt})).status, 409);
    const missing = '12345678-1234-1234-1234-123456789abc';
    const failed = await write('PUT', path, {...draft, title: '应回滚', coursewareIds: [first, missing]});
    assert.equal(failed.status, 409);
    const saved = (await jsonFetch(api + path)).json.course;
    assert.equal(saved.title, draft.title);
    assert.deepEqual(saved.lessons.map(item => item.id), [second, first]);
    assert.deepEqual((await jsonFetch(api)).json.courses, [saved]);
    const legacy = await jsonFetch(legacyUrl);
    assert.equal(legacy.status, 302);
    assert.equal(legacy.headers.location, publicUrl);
    const page = await jsonFetch(publicUrl);
    assert.equal(page.status, 200);
    assert.match(page.headers['content-type'], /text\/html/);
    assert.equal(page.headers['cache-control'], 'no-store');
    assert.match(page.text, /<h1>英语入门 &amp; &lt;听说&gt;<\/h1>/);
    assert.match(page.text, /练习&quot;&gt;&lt;script&gt;1&lt;\/script&gt;/);
    assert.doesNotMatch(page.text, /<script>1|\/admin|\/account|\/manage|\/preview|document\.body/);
    assert.match(page.text, /<iframe sandbox="allow-scripts"/);
    assert.deepEqual([...page.text.matchAll(/href="#([^"]+)"/g)].map(m => m[1]), saved.lessons.map(item => item.code));
    assert.match(page.text, new RegExp('data-copy-course="' + saved.code + '"'));
    assert.equal((await jsonFetch(publicUrl, {headers})).text, page.text);
    const content = await jsonFetch(lesson);
    assert.equal(content.text, html);
    assert.match(content.headers['content-type'], /text\/html/);
    assert.equal(content.headers['cache-control'], 'no-store');
    assert.equal(content.headers['content-security-policy'], preview.headers['content-security-policy']);

    const fileUrl = '/courseware/' + first;
    assert.equal((await write('PUT', fileUrl, {})).status, 400);
    assert.equal((await write('PUT', fileUrl, {title: ' '})).status, 400);
    const renamed = await write('PUT', fileUrl, {title: '课件新名称'});
    assert.equal(renamed.status, 200);
    assert.equal(renamed.json.courseware.title, '课件新名称');
    assert.equal(renamed.json.courseware.originalName, '小小英语探险家.html');
    assert.equal((await jsonFetch(lesson)).text, html);
    const replace = (name, body, title) => {
        const form = new FormData();
        if (title !== undefined) form.append('title', title);
        form.append('file', new Blob([body], {type: 'text/html'}), name);
        return fetch(baseUrl + api + fileUrl, {method: 'PUT', headers, body: form});
    };
    assert.equal((await replace('无效.html', 'not HTML', '英语探险第二版')).status, 400);
    assert.equal((await jsonFetch(lesson)).text, html);
    const newHtml = '<html><body>第二版</body></html>';
    const replacement = await replace('新版.html', newHtml, '英语探险第二版');
    assert.equal(replacement.status, 200);
    assert.equal((await replacement.json()).courseware.originalName, '新版.html');
    assert.equal((await jsonFetch(lesson)).text, newHtml);
    assert.deepEqual((await jsonFetch(api + path)).json.course.lessons.map(({id, title}) => ({id, title})), [
        {id: second, title: '复习'}, {id: first, title: '英语探险第二版'}
    ]);

    // 仅替换单个课件文件（不传 title）：保留原名称与短码，且不影响已发布课程列表、更新时间与目录顺序
    const publishedListBefore = (await jsonFetch(api)).json.courses;
    assert.equal((await replace('无效单替.html', 'plain text')).status, 400);
    assert.equal((await jsonFetch(lesson)).text, newHtml);
    const thirdHtml = '<!doctype html><title>新文件内部标题</title><body>第三版</body>';
    const fileOnlyRes = await replace('第三版.html', thirdHtml);
    assert.equal(fileOnlyRes.status, 200);
    const fileOnlyData = await fileOnlyRes.json();
    assert.equal(fileOnlyData.courseware.id, first);
    assert.equal(fileOnlyData.courseware.code, a.courseware.code);
    assert.equal(fileOnlyData.courseware.title, '英语探险第二版');
    assert.equal(fileOnlyData.courseware.originalName, '第三版.html');
    assert.equal(fileOnlyData.courseware.size, Buffer.byteLength(thirdHtml));
    assert.equal((await jsonFetch(lesson)).text, thirdHtml);
    assert.deepEqual((await jsonFetch(api)).json.courses, publishedListBefore);
    const pageAfterReplace = await jsonFetch(publicUrl);
    assert.equal(pageAfterReplace.status, 200);
    assert.deepEqual(
        [...pageAfterReplace.text.matchAll(/href="#([^"]+)"/g)].map(m => m[1]),
        publishedListBefore[0].lessons.map(item => item.code)
    );

    const other = await write('POST', '', {...published, coursewareIds: [second]});
    const otherPath = '/' + other.json.course.id;
    assert.equal((await jsonFetch(api + otherPath + '/lessons/' + first)).status, 404);
    assert.equal((await write('PUT', path, draft)).status, 200);
    assert.equal((await jsonFetch(lesson)).status, 404);
    assert.equal((await jsonFetch(publicUrl)).status, 404);
    assert.equal((await write('DELETE', path)).status, 200);
    assert.equal((await write('DELETE', '/courseware/' + first)).status, 200);
    assert.equal((await write('DELETE', '/courseware/' + second)).status, 409);
    assert.equal((await write('DELETE', otherPath)).status, 200);
    assert.equal((await write('DELETE', '/courseware/' + second)).status, 200);
});

test('4. 管理员封禁/改密即时吊销目标全端 Token，且严格保护最后一个管理员', async () => {
    const adminLogin = await jsonFetch('/api/auth/sign-in/username', {
        method: 'POST',
        body: {username: 'admin', password: 'LegacyAdmin123!'}
    });
    assert.equal(adminLogin.status, 200);
    const adminHeaders = {Authorization: `Bearer ${adminLogin.authToken}`};

    // 不能降级或封禁最后一个 admin
    const demoteSoleAdmin = await jsonFetch('/api/users/admin', {
        method: 'PUT',
        headers: adminHeaders,
        body: {role: 'user'}
    });
    assert.equal(demoteSoleAdmin.status, 400);

    const banSoleAdmin = await jsonFetch('/api/users/admin', {
        method: 'PUT',
        headers: adminHeaders,
        body: {banned: true}
    });
    assert.equal(banSoleAdmin.status, 400);

    // 重新登录 alice 拿到一个新 Token，随后管理员封禁 alice -> Token 立即失效
    const aliceLogin = await jsonFetch('/api/auth/sign-in/username', {
        method: 'POST',
        headers: {'User-Agent': 'DummyDesktop/1.4.0 (macOS 15; arm64)'},
        body: {username: 'alice', password: 'AlicePass123!'}
    });
    assert.equal(aliceLogin.status, 200);

    const banAlice = await jsonFetch('/api/users/alice', {
        method: 'PUT',
        headers: adminHeaders,
        body: {banned: true, banReason: '测试封禁'}
    });
    assert.equal(banAlice.status, 200);

    const aliceAfterBan = await jsonFetch('/api/account/me', {
        headers: {Authorization: `Bearer ${aliceLogin.authToken}`}
    });
    assert.equal(aliceAfterBan.status, 401);
});

test('5. 系统 Passkey、电脑端 RFC 8628 设备码授权与 JWKS 端点可用', async () => {
    // Passkey 登录挑战端点
    const passkeyOpts = await jsonFetch('/api/auth/passkey/generate-authenticate-options', {
        method: 'GET'
    });
    assert.equal(passkeyOpts.status, 200, `Passkey 挑战生成失败: ${passkeyOpts.text}`);
    assert.ok(passkeyOpts.json && passkeyOpts.json.challenge, '应返回 WebAuthn challenge');
    assert.equal(passkeyOpts.json.rpId, 'localhost');

    // 电脑客户端 RFC 8628 设备码申请端点
    const deviceCodeRes = await jsonFetch('/api/auth/device/code', {
        method: 'POST',
        body: {client_id: 'dummy-desktop'}
    });
    assert.equal(deviceCodeRes.status, 200, `设备码生成失败: ${deviceCodeRes.text}`);
    assert.ok(deviceCodeRes.json.device_code);
    assert.ok(deviceCodeRes.json.user_code);

    // 管理员先认领校验设备码（GET /api/auth/device），再批准设备码，随后电脑客户端轮询换取 Bearer Token
    const adminLogin = await jsonFetch('/api/auth/sign-in/username', {
        method: 'POST',
        body: {username: 'admin', password: 'LegacyAdmin123!'}
    });
    const claimRes = await jsonFetch(`/api/auth/device?user_code=${encodeURIComponent(deviceCodeRes.json.user_code)}`, {
        method: 'GET',
        headers: {Cookie: adminLogin.cookie}
    });
    assert.equal(claimRes.status, 200, `设备码认领校验失败: ${claimRes.text}`);

    const approveRes = await jsonFetch('/api/auth/device/approve', {
        method: 'POST',
        headers: {
            Origin: 'http://localhost:5000',
            Cookie: adminLogin.cookie
        },
        body: {userCode: deviceCodeRes.json.user_code}
    });
    assert.equal(approveRes.status, 200, `设备码批准失败: ${approveRes.text}`);

    const tokenRes = await jsonFetch('/api/auth/device/token', {
        method: 'POST',
        body: {
            grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
            device_code: deviceCodeRes.json.device_code,
            client_id: 'dummy-desktop'
        }
    });
    assert.equal(tokenRes.status, 200, `设备码换 Token 失败: ${tokenRes.text}`);
    assert.ok(tokenRes.json.access_token, '应签发电脑客户端 access_token');

    // 用设备码换来的 Token 访问 /api/account/me
    const desktopMe = await jsonFetch('/api/account/me', {
        headers: {Authorization: `Bearer ${tokenRes.json.access_token}`}
    });
    assert.equal(desktopMe.status, 200);
    assert.equal(desktopMe.json.user.username, 'admin');

    // JWKS 与 JWT 签发端点
    const jwtRes = await jsonFetch('/api/auth/token', {
        headers: {Authorization: `Bearer ${adminLogin.authToken}`}
    });
    assert.equal(jwtRes.status, 200, `JWT 签发失败: ${jwtRes.text}`);
    assert.ok(jwtRes.json && jwtRes.json.token);

    const jwksRes = await jsonFetch('/api/auth/jwks');
    assert.equal(jwksRes.status, 200);
    assert.ok(Array.isArray(jwksRes.json.keys) && jwksRes.json.keys.length >= 1);
});

test('6. 高危删除二次验密错误限流（触发 429 防爆破）与局域网 Origin / 跨站 CSRF 校验', async () => {
    // 私有局域网 Origin 允许登录，非法公网跨站 Origin 被拦截
    const lanLogin = await jsonFetch('/api/auth/sign-in/username', {
        method: 'POST',
        headers: {Origin: 'http://192.168.2.101:5000'},
        body: {username: 'admin', password: 'LegacyAdmin123!'}
    });
    assert.equal(lanLogin.status, 200, `局域网 Origin 登录应允许，实际: ${lanLogin.text}`);

    const evilOriginLogin = await jsonFetch('/api/auth/sign-in/username', {
        method: 'POST',
        headers: {
            Origin: 'https://evil-attacker.example.com',
            Cookie: lanLogin.cookie
        },
        body: {username: 'admin', password: 'LegacyAdmin123!'}
    });
    assert.equal(evilOriginLogin.status, 403, `非法跨站 Origin 必须被拒绝，实际: ${evilOriginLogin.text}`);

    // 公网 IP 同源（Host 与 Origin 一致，如 Nginx 反代阿里云公网 IP）允许登录，跨站 Origin 仍被拦截
    const publicSameHostLogin = await jsonFetch('/api/auth/sign-in/username', {
        method: 'POST',
        headers: {
            Host: '47.100.194.111',
            Origin: 'http://47.100.194.111',
            Cookie: lanLogin.cookie
        },
        body: {username: 'admin', password: 'LegacyAdmin123!'}
    });
    assert.equal(publicSameHostLogin.status, 200, `公网 IP 同源 Origin 登录应允许，实际: ${publicSameHostLogin.text}`);

    const publicCrossSiteLogin = await jsonFetch('/api/auth/sign-in/username', {
        method: 'POST',
        headers: {
            Host: '47.100.194.111',
            Origin: 'https://evil-attacker.example.com',
            Cookie: lanLogin.cookie
        },
        body: {username: 'admin', password: 'LegacyAdmin123!'}
    });
    assert.equal(publicCrossSiteLogin.status, 403, `公网 IP 下的跨站 Origin 必须被拒绝，实际: ${publicCrossSiteLogin.text}`);

    const adminLogin = lanLogin;
    const adminHeaders = {Authorization: `Bearer ${adminLogin.authToken}`};

    let lastStatus = 0;
    for (let i = 0; i < 6; i++) {
        const res = await jsonFetch('/api/users/bob', {
            method: 'DELETE',
            headers: adminHeaders,
            body: {confirmPassword: 'wrong-password-' + i}
        });
        lastStatus = res.status;
    }
    assert.equal(lastStatus, 429, '连续输错二次确认密码应触发 429 限流');
});
