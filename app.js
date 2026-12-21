require('dotenv').config();
const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const app = express();
const PORT = process.env.PORT || 5000;
const LISTEN_HOST = String(process.env.HOST || '127.0.0.1').trim() || '127.0.0.1';
const statsDb = require('./utils/statsDb');
const serviceVersion = require('./utils/serviceVersion');
const ipHttps = require('./utils/ipHttps');
const {initAuth, getAuthNodeHandler, getTrustedOrigins, isPrivateOrLoopbackOrigin} = require('./lib/auth');
const {initBusinessDb} = require('./utils/db');

// 中间件
app.set('trust proxy', true);
app.use(cors({
    origin: (origin, callback) => {
        // 手机 App、电脑桌面客户端及同源请求可能不带 Origin，直接放行
        if (!origin) {
            return callback(null, true);
        }
        const trusted = getTrustedOrigins();
        if (trusted.includes(origin) || isPrivateOrLoopbackOrigin(origin)) {
            return callback(null, true);
        }
        // 非受信跨域来源也允许读取公开只读 API，仅受 Better Auth trustedOrigins 约束认证写操作
        return callback(null, true);
    },
    credentials: true,
    exposedHeaders: ['set-auth-token']
}));

// Better Auth 认证处理器必须挂载在 express.json() 之前以读取原始请求流
app.all('/api/auth/*', (req, res, next) => {
    try {
        if (!req.headers['x-real-ip'] && !req.headers['x-forwarded-for'] && req.socket && req.socket.remoteAddress) {
            req.headers['x-real-ip'] = req.socket.remoteAddress;
        }
        Promise.resolve(getAuthNodeHandler()(req, res)).catch(next);
    } catch (error) {
        next(error);
    }
});

app.use(express.json()); // 解析 JSON 请求体
app.use(express.urlencoded({extended: true})); // 解析 URL 编码的请求体

app.get('/', (req, res) => {
    res.redirect('/apps');
});

app.get('/apps', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get('/details', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'details.html'));
});

app.get('/image', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'image.html'));
});

app.get('/md', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'md.html'));
});

app.get('/markdown', (req, res) => {
    res.redirect('/md');
});

app.get('/md/:id', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'md-view.html'));
});

app.get('/courses', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'courses.html'));
});
app.get('/courses/:id', require('./routes/coursePage'));

app.get('/login', (req, res) => {
    res.redirect('/admin');
});

app.get('/account', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'admin-account.html'));
});

app.get('/device', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'device.html'));
});

app.get('/admin', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

app.get('/admin/account', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'admin-account.html'));
});

app.get('/admin/apps', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'admin-apps.html'));
});

app.get('/admin/apk', (req, res) => {
    res.redirect('/admin/apps');
});

app.get('/admin/users', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'admin-users.html'));
});

app.get('/admin/image', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'admin-images.html'));
});

app.get('/admin/images', (req, res) => {
    res.redirect('/admin/image');
});

app.get('/admin/md', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'admin-md.html'));
});

app.get(['/admin/courses', '/admin/courses/list', '/admin/courses/:id/outline'], (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'admin-courses.html'));
});

app.get('/admin/markdown', (req, res) => {
    res.redirect('/admin/md');
});

app.get('/admin/stats', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'admin-stats.html'));
});

// Let's Encrypt HTTP-01 验证目录兜底（即便 80 端口反代直连 Express 也能正常响应）
app.use('/.well-known/acme-challenge', express.static(
    path.join(__dirname, 'deploy', 'nginx', 'html', '.well-known', 'acme-challenge'),
    {
        dotfiles: 'allow',
        setHeaders: (res) => {
            res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        }
    }
));

// 静态文件服务
app.use('/markdowns', (req, res, next) => {
    if (req.path.split('/').some((seg) => seg.startsWith('.'))) {
        return res.status(404).end();
    }
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    next();
});
app.use(express.static(path.join(__dirname, 'public')));

// 导入路由
const userRouter = require('./routes/users');
const accountRouter = require('./routes/account');
const updateRouter = require('./routes/update');
const imageBedRouter = require('./routes/imageBed');
const mdBedRouter = require('./routes/mdBed');
const coursesRouter = require('./routes/courses');
const statsRouter = require('./routes/stats');

// 使用路由模块
app.use('/api/users', userRouter);
app.use('/api/account', accountRouter);
app.use('/api/update', updateRouter);
app.use('/api/image', imageBedRouter);
app.use('/api/md', mdBedRouter);
app.use('/api/courses', coursesRouter);
app.use('/api/stats', statsRouter);

app.get('/api/version', (req, res) => {
    res.json(serviceVersion);
});

// 404 处理
app.use((req, res) => {
    res.status(404).json({error: 'Endpoint not found'});
});

// 错误处理
app.use((err, req, res, next) => {
    console.error(err.stack);
    res.status(500).json({error: 'Something went wrong!'});
});

let statsMaintenanceTimer = null;

function scheduleStatsMaintenance() {
    if (statsMaintenanceTimer) {
        return;
    }
    const run = async () => {
        try {
            await statsDb.runMaintenance();
        } catch (error) {
            console.error('统计维护任务失败:', error);
        }
    };
    run();
    statsMaintenanceTimer = setInterval(run, 60 * 60 * 1000);
    if (typeof statsMaintenanceTimer.unref === 'function') {
        statsMaintenanceTimer.unref();
    }
}

let ipHttpsMaintenanceTimer = null;
let ipHttpsInitialTimer = null;

function scheduleIpHttpsMaintenance() {
    if (process.env.DISABLE_IP_HTTPS_RENEW === 'true' || ipHttpsMaintenanceTimer) {
        return;
    }
    const run = async () => {
        try {
            const res = await ipHttps.renewIfNeeded({
                log: (msg) => console.log(msg)
            });
            if (!res.skipped && res.renewed && res.result) {
                console.log(`[https] IP 证书自动续期成功 (${res.result.ip})，新有效期至 ${res.result.validTo}`);
            }
        } catch (error) {
            console.error('[https] 自动续期检查失败:', error.message);
        }
    };
    ipHttpsInitialTimer = setTimeout(run, 15 * 1000);
    if (typeof ipHttpsInitialTimer.unref === 'function') {
        ipHttpsInitialTimer.unref();
    }
    ipHttpsMaintenanceTimer = setInterval(run, 60 * 60 * 1000);
    if (typeof ipHttpsMaintenanceTimer.unref === 'function') {
        ipHttpsMaintenanceTimer.unref();
    }
}

async function startServer(listenPort = PORT, options = {}) {
    await initAuth();
    await initBusinessDb();
    return new Promise((resolve, reject) => {
        const server = app.listen(listenPort, LISTEN_HOST, () => {
            if (options.enableStatsMaintenance !== false) {
                scheduleStatsMaintenance();
            }
            if (options.enableIpHttpsMaintenance !== false) {
                scheduleIpHttpsMaintenance();
            }
            if (options.logAddresses !== false) {
                const bound = server.address();
                const boundHost = bound.address && String(bound.address).includes(':')
                    ? `[${bound.address}]`
                    : bound.address;
                console.log(`Node listening on http://${boundHost}:${bound.port}`);
                console.log(`Passkey / Local Dev: http://localhost:${bound.port}/admin`);
                console.log(serviceVersion.display);
            }
            resolve(server);
        });
        server.on('error', reject);
    });
}

function writeStartupErrorLog(label, error) {
    try {
        const logsDir = path.join(__dirname, 'logs');
        fs.mkdirSync(logsDir, {recursive: true});
        const detail = error && error.stack ? error.stack : String(error);
        const line = `[${new Date().toISOString()}] ${label}: ${detail}\n`;
        fs.appendFileSync(path.join(logsDir, 'startup-error.log'), line, 'utf8');
    } catch (_) {
        // ignore log write failures
    }
}

if (require.main === module) {
    startServer().catch((error) => {
        console.error('服务器启动失败:', error);
        writeStartupErrorLog('服务器启动失败', error);
        process.exit(1);
    });
}

module.exports = {
    app,
    startServer
};
