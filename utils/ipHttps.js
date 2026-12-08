/**
 * 纯 Node.js 零外部二进制依赖的 Let's Encrypt 公网 IP 免费 HTTPS 管理模块。
 *
 * 遵循 RFC 8555 (ACME v2) + RFC 8738 (IP Identifier) + Let's Encrypt `shortlived` profile（约 6 天有效期）：
 * - 使用 Node 22+ 内置 node:crypto 生成 ECDSA P-256 密钥对、JWS ES256 签名与 PKCS#10 DER CSR（空 Subject + IP SAN）
 * - 通过 HTTP-01（写入 deploy/nginx/html/.well-known/acme-challenge/）完成 IP 归属校验
 * - 签发后使用 crypto.X509Certificate 校验 IP 与私钥匹配，再原子落盘并热重载 Nginx
 * - app.js 每小时调用 renewIfNeeded()，剩余有效期不足 72 小时时自动静默续签
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const {execFileSync} = require('child_process');
const ipaddr = require('ipaddr.js');

const PROD_DIRECTORY_URL = 'https://acme-v02.api.letsencrypt.org/directory';
const STAGING_DIRECTORY_URL = 'https://acme-staging-v02.api.letsencrypt.org/directory';
const RENEW_BEFORE_MS = 72 * 60 * 60 * 1000;
const CHALLENGE_TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;

let activeRenewPromise = null;

function resolvePaths(options = {}) {
    const nginxDir = path.resolve(options.nginxDir || path.join(__dirname, '../deploy/nginx'));
    const certsDir = path.resolve(options.certsDir || path.join(nginxDir, 'certs'));
    const sslConfPath = path.resolve(options.sslConfPath || path.join(nginxDir, 'conf', 'ssl', 'ip-https.conf'));
    const challengeDir = path.resolve(
        options.challengeDir || path.join(nginxDir, 'html', '.well-known', 'acme-challenge')
    );

    return {
        nginxDir,
        certsDir,
        accountKeyPath: path.join(certsDir, 'account.key.pem'),
        accountMetaPath: path.join(certsDir, 'account.json'),
        certKeyPath: path.join(certsDir, 'ip.key.pem'),
        fullchainPath: path.join(certsDir, 'ip.fullchain.pem'),
        metaPath: path.join(certsDir, 'meta.json'),
        sslConfPath,
        challengeDir
    };
}

function ensureDir(dirPath) {
    if (!fs.existsSync(dirPath)) {
        fs.mkdirSync(dirPath, {recursive: true});
    }
}

function writeFileAtomic(filePath, content, mode) {
    ensureDir(path.dirname(filePath));
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, content, mode ? {mode} : undefined);
    fs.renameSync(tmpPath, filePath);
}

function readJsonSafe(filePath) {
    try {
        if (!fs.existsSync(filePath)) {
            return null;
        }
        return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (_) {
        return null;
    }
}

function validatePublicIp(rawIp) {
    const trimmed = String(rawIp || '').trim();
    if (!trimmed) {
        throw new Error('请提供有效的公网 IP 地址');
    }

    let parsed;
    try {
        parsed = ipaddr.parse(trimmed);
    } catch (_) {
        throw new Error(`无效的 IP 地址: ${trimmed}`);
    }

    if (parsed.kind() === 'ipv6' && parsed.isIPv4MappedAddress()) {
        parsed = parsed.toIPv4Address();
    }

    if (parsed.range() !== 'unicast') {
        throw new Error(`Let's Encrypt 仅支持公网 IP，当前地址 ${parsed.toString()} 属于内网或保留地址`);
    }

    return parsed.toString();
}

async function detectPublicIp(timeoutMs = 5000) {
    const endpoints = [
        'https://4.ipw.cn',
        'https://api.ipify.org',
        'https://icanhazip.com'
    ];

    const errors = [];
    for (const url of endpoints) {
        try {
            const res = await fetch(url, {
                signal: AbortSignal.timeout(timeoutMs),
                headers: {'User-Agent': 'dummy-ip-https/1.0'}
            });
            if (!res.ok) {
                throw new Error(`HTTP ${res.status}`);
            }
            const raw = (await res.text()).trim();
            return validatePublicIp(raw);
        } catch (error) {
            errors.push(`${url}: ${error.message}`);
        }
    }

    throw new Error(`自动检测公网 IP 失败，请通过 --ip 手动指定 (${errors.join('; ')})`);
}

function encodeDerLength(length) {
    if (length < 0x80) {
        return Buffer.from([length]);
    }
    const octets = [];
    let remaining = length;
    while (remaining > 0) {
        octets.unshift(remaining & 0xff);
        remaining >>= 8;
    }
    return Buffer.from([0x80 | octets.length, ...octets]);
}

function derTlv(tag, body) {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
    return Buffer.concat([Buffer.from([tag]), encodeDerLength(buf.length), buf]);
}

/**
 * 构造符合 RFC 2986 + RFC 8738 的 PKCS#10 DER CSR：
 * - Subject 为空 SEQUENCE {}（禁止写入 CN=<ip>，满足 Let's Encrypt IP 证书规范）
 * - extensionRequest (1.2.840.113549.1.9.14) -> subjectAltName (2.5.29.17) -> iPAddress [7]
 * - 使用证书私钥以 ecdsa-with-SHA256 (DER 编码) 签名
 */
function buildIpCsrDer(ip, certPrivateKey, certPublicKey) {
    const normalizedIp = validatePublicIp(ip);
    const ipBytes = Buffer.from(ipaddr.parse(normalizedIp).toByteArray());
    const spkiDer = certPublicKey.export({type: 'spki', format: 'der'});

    // GeneralNames ::= SEQUENCE { iPAddress [7] IMPLICIT OCTET STRING }
    const generalNames = derTlv(0x30, derTlv(0x87, ipBytes));
    // Extension ::= SEQUENCE { extnID OID(2.5.29.17), extnValue OCTET STRING }
    const sanExtension = derTlv(
        0x30,
        Buffer.concat([
            Buffer.from('0603551d11', 'hex'),
            derTlv(0x04, generalNames)
        ])
    );
    // Attribute ::= SEQUENCE { type OID(1.2.840.113549.1.9.14), values SET { SEQUENCE { Extension } } }
    const extensionRequest = derTlv(
        0x30,
        Buffer.concat([
            Buffer.from('06092a864886f70d01090e', 'hex'),
            derTlv(0x31, derTlv(0x30, sanExtension))
        ])
    );

    // CertificationRequestInfo ::= SEQUENCE { version(0), subject({}), subjectPKInfo, attributes [0] }
    const certReqInfo = derTlv(
        0x30,
        Buffer.concat([
            Buffer.from('020100', 'hex'),
            Buffer.from('3000', 'hex'),
            spkiDer,
            derTlv(0xa0, extensionRequest)
        ])
    );

    // PKCS#10 signature uses standard ASN.1 DER ECDSA-Sig-Value
    const signatureDer = crypto.sign('sha256', certReqInfo, certPrivateKey);
    // AlgorithmIdentifier: ecdsa-with-SHA256 (1.2.840.10045.4.3.2), no NULL parameters per RFC 5758
    const algId = Buffer.from('300a06082a8648ce3d040302', 'hex');
    const signatureBitString = derTlv(0x03, Buffer.concat([Buffer.from([0x00]), signatureDer]));

    return derTlv(0x30, Buffer.concat([certReqInfo, algId, signatureBitString]));
}

function loadOrCreateAccountKey(accountKeyPath) {
    if (fs.existsSync(accountKeyPath)) {
        const pem = fs.readFileSync(accountKeyPath, 'utf8');
        const privateKey = crypto.createPrivateKey(pem);
        const publicKey = crypto.createPublicKey(privateKey);
        return {privateKey, publicKey};
    }

    const {privateKey, publicKey} = crypto.generateKeyPairSync('ec', {namedCurve: 'P-256'});
    const pem = privateKey.export({type: 'pkcs8', format: 'pem'});
    writeFileAtomic(accountKeyPath, pem, 0o600);
    return {privateKey, publicKey};
}

function getAccountJwkAndThumbprint(publicKey) {
    const raw = publicKey.export({format: 'jwk'});
    const jwk = {
        crv: raw.crv,
        kty: raw.kty,
        x: raw.x,
        y: raw.y
    };
    const canonical = JSON.stringify(jwk);
    const thumbprint = crypto.createHash('sha256').update(canonical).digest('base64url');
    return {jwk, thumbprint};
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function createAcmeClient({directoryUrl, accountPrivateKey, accountPublicKey, timeoutMs = 20000}) {
    const {jwk, thumbprint} = getAccountJwkAndThumbprint(accountPublicKey);
    let directory = null;
    let currentNonce = null;
    let accountUrl = null;

    async function fetchDirectory() {
        const res = await fetch(directoryUrl, {
            signal: AbortSignal.timeout(timeoutMs),
            headers: {'User-Agent': 'dummy-ip-https/1.0'}
        });
        if (!res.ok) {
            throw new Error(`拉取 ACME 目录失败 (${directoryUrl}): HTTP ${res.status}`);
        }
        directory = await res.json();
        return directory;
    }

    async function fetchNonce() {
        if (!directory) {
            await fetchDirectory();
        }
        let res = await fetch(directory.newNonce, {
            method: 'HEAD',
            signal: AbortSignal.timeout(timeoutMs),
            headers: {'User-Agent': 'dummy-ip-https/1.0'}
        });
        let nonce = res.headers.get('replay-nonce');
        if (!nonce) {
            res = await fetch(directory.newNonce, {
                method: 'GET',
                signal: AbortSignal.timeout(timeoutMs),
                headers: {'User-Agent': 'dummy-ip-https/1.0'}
            });
            nonce = res.headers.get('replay-nonce');
        }
        if (!nonce) {
            throw new Error('未能从 ACME 服务器获取 Replay-Nonce');
        }
        currentNonce = nonce;
        return nonce;
    }

    async function takeNonce() {
        if (currentNonce) {
            const nonce = currentNonce;
            currentNonce = null;
            return nonce;
        }
        return fetchNonce();
    }

    function signJws(url, payload, nonce, useJwk) {
        const protectedHeader = {
            alg: 'ES256',
            nonce,
            url
        };
        if (useJwk) {
            protectedHeader.jwk = jwk;
        } else {
            protectedHeader.kid = accountUrl;
        }

        const protectedB64 = Buffer.from(JSON.stringify(protectedHeader)).toString('base64url');
        const payloadB64 = payload === null
            ? ''
            : Buffer.from(JSON.stringify(payload)).toString('base64url');
        const signingInput = Buffer.from(`${protectedB64}.${payloadB64}`, 'ascii');

        // RFC 7515 ES256 requires raw 64-byte IEEE P1363 signature (r || s)
        const sig = crypto.sign('sha256', signingInput, {
            key: accountPrivateKey,
            dsaEncoding: 'ieee-p1363'
        });

        return JSON.stringify({
            protected: protectedB64,
            payload: payloadB64,
            signature: sig.toString('base64url')
        });
    }

    async function post(url, payload, {useJwk = false, accept = 'application/json'} = {}) {
        for (let attempt = 0; attempt < 4; attempt++) {
            const nonce = await takeNonce();
            const body = signJws(url, payload, nonce, useJwk);
            const res = await fetch(url, {
                method: 'POST',
                signal: AbortSignal.timeout(timeoutMs),
                headers: {
                    'Content-Type': 'application/jose+json',
                    Accept: accept,
                    'User-Agent': 'dummy-ip-https/1.0'
                },
                body
            });

            const nextNonce = res.headers.get('replay-nonce');
            if (nextNonce) {
                currentNonce = nextNonce;
            }

            const text = await res.text();
            let json = null;
            try {
                json = text ? JSON.parse(text) : null;
            } catch (_) {
                json = null;
            }

            if (res.status === 400 && json && typeof json.type === 'string' && json.type.endsWith(':badNonce')) {
                if (attempt < 3) {
                    continue;
                }
            }

            if (!res.ok) {
                const detail = (json && (json.detail || json.type)) || text || `HTTP ${res.status}`;
                const err = new Error(`ACME 请求失败 (${url}): ${detail}`);
                err.status = res.status;
                err.problem = json;
                throw err;
            }

            return {
                status: res.status,
                headers: res.headers,
                text,
                json
            };
        }

        throw new Error(`ACME 请求多次遇到 badNonce (${url})`);
    }

    function setAccountUrl(url) {
        accountUrl = url;
    }

    function getDirectory() {
        return directory;
    }

    return {
        thumbprint,
        fetchDirectory,
        getDirectory,
        setAccountUrl,
        post
    };
}

function buildNginxSslConf() {
    return [
        '# 由 scripts/setup-ip-https.js 自动生成与维护（无需手工编辑）',
        'server {',
        '    listen       443 ssl;',
        '    http2        on;',
        '    server_name  _;',
        '',
        '    ssl_certificate      ../certs/ip.fullchain.pem;',
        '    ssl_certificate_key  ../certs/ip.key.pem;',
        '',
        '    ssl_session_cache    shared:SSL:10m;',
        '    ssl_session_timeout  1d;',
        '    ssl_session_tickets  off;',
        '    ssl_protocols        TLSv1.2 TLSv1.3;',
        '    ssl_prefer_server_ciphers off;',
        '',
        '    include dummy-routes.conf;',
        '}',
        ''
    ].join('\n');
}

function writeNginxSslConf(sslConfPath) {
    writeFileAtomic(sslConfPath, buildNginxSslConf());
}

function findNginxBinary(nginxDir) {
    if (process.platform === 'win32') {
        const localExe = path.join(nginxDir, 'nginx.exe');
        if (fs.existsSync(localExe)) {
            return localExe;
        }
    }
    return 'nginx';
}

function testNginxConfig(nginxDir) {
    const bin = findNginxBinary(nginxDir);
    execFileSync(bin, ['-p', nginxDir, '-t'], {
        stdio: 'pipe',
        encoding: 'utf8'
    });
    return true;
}

function reloadNginxIfRunning(nginxDir) {
    const bin = findNginxBinary(nginxDir);
    const pidPath = path.join(nginxDir, 'logs', 'nginx.pid');
    if (!fs.existsSync(pidPath)) {
        return {reloaded: false, reason: 'pid_missing'};
    }
    const pidText = fs.readFileSync(pidPath, 'utf8').trim();
    if (!pidText) {
        return {reloaded: false, reason: 'pid_empty'};
    }

    try {
        execFileSync(bin, ['-p', nginxDir, '-s', 'reload'], {
            stdio: 'pipe',
            encoding: 'utf8'
        });
        return {reloaded: true, reason: 'ok'};
    } catch (error) {
        const stderr = String(error.stderr || error.message || '');
        if (/nginx\.pid|OpenEvent|No such process|invalid PID/i.test(stderr)) {
            return {reloaded: false, reason: 'not_running'};
        }
        throw error;
    }
}

function testAndReloadNginx(paths, {hadSslConfBefore = false} = {}) {
    try {
        testNginxConfig(paths.nginxDir);
    } catch (error) {
        if (!hadSslConfBefore && fs.existsSync(paths.sslConfPath)) {
            try {
                fs.unlinkSync(paths.sslConfPath);
            } catch (_) {
                // ignore rollback failure
            }
        }
        const detail = String(error.stderr || error.stdout || error.message || '').trim();
        throw new Error(`Nginx 配置校验失败，已回滚 HTTPS 配置: ${detail}`);
    }

    const reloadResult = reloadNginxIfRunning(paths.nginxDir);
    return {
        tested: true,
        ...reloadResult
    };
}

function getCertificateStatus(options = {}) {
    const paths = resolvePaths(options);
    const renewBeforeMs = Number.isFinite(options.renewBeforeMs) ? options.renewBeforeMs : RENEW_BEFORE_MS;
    const meta = readJsonSafe(paths.metaPath);
    const sslConfExists = fs.existsSync(paths.sslConfPath);

    if (!meta || !meta.ip) {
        return {
            configured: false,
            ip: null,
            staging: false,
            directoryUrl: null,
            validFrom: null,
            validTo: null,
            remainingMs: 0,
            remainingHours: 0,
            needsRenewal: false,
            sslConfExists,
            paths
        };
    }

    if (!fs.existsSync(paths.fullchainPath) || !fs.existsSync(paths.certKeyPath)) {
        return {
            configured: true,
            ip: meta.ip,
            staging: Boolean(meta.staging),
            directoryUrl: meta.directoryUrl || (meta.staging ? STAGING_DIRECTORY_URL : PROD_DIRECTORY_URL),
            validFrom: null,
            validTo: null,
            remainingMs: 0,
            remainingHours: 0,
            needsRenewal: true,
            sslConfExists,
            paths
        };
    }

    try {
        const pem = fs.readFileSync(paths.fullchainPath, 'utf8');
        const x509 = new crypto.X509Certificate(pem);
        const validToMs = Date.parse(x509.validTo);
        const remainingMs = Number.isFinite(validToMs) ? validToMs - Date.now() : 0;
        const remainingHours = Math.round((remainingMs / (60 * 60 * 1000)) * 10) / 10;

        return {
            configured: true,
            ip: meta.ip,
            staging: Boolean(meta.staging),
            directoryUrl: meta.directoryUrl || (meta.staging ? STAGING_DIRECTORY_URL : PROD_DIRECTORY_URL),
            validFrom: x509.validFrom,
            validTo: x509.validTo,
            remainingMs,
            remainingHours,
            needsRenewal: !sslConfExists || remainingMs <= renewBeforeMs,
            sslConfExists,
            paths
        };
    } catch (_) {
        return {
            configured: true,
            ip: meta.ip,
            staging: Boolean(meta.staging),
            directoryUrl: meta.directoryUrl || (meta.staging ? STAGING_DIRECTORY_URL : PROD_DIRECTORY_URL),
            validFrom: null,
            validTo: null,
            remainingMs: 0,
            remainingHours: 0,
            needsRenewal: true,
            sslConfExists,
            paths
        };
    }
}

async function pollUntil(fn, {intervalMs = 1500, maxAttempts = 30, label = 'ACME 状态'} = {}) {
    for (let i = 0; i < maxAttempts; i++) {
        const result = await fn();
        if (result.done) {
            return result.value;
        }
        const waitMs = result.retryAfterMs ? Math.min(result.retryAfterMs, 5000) : intervalMs;
        await sleep(waitMs);
    }
    throw new Error(`等待 ${label} 超时`);
}

function parseRetryAfterMs(headers) {
    const raw = headers && headers.get ? headers.get('retry-after') : null;
    if (!raw) {
        return 0;
    }
    const seconds = Number.parseInt(raw, 10);
    if (Number.isFinite(seconds) && seconds > 0) {
        return seconds * 1000;
    }
    return 0;
}

async function issueIpCertificate(options = {}) {
    const log = typeof options.log === 'function' ? options.log : () => {
    };
    const paths = resolvePaths(options);
    const staging = Boolean(options.staging);
    const directoryUrl = options.directoryUrl || (staging ? STAGING_DIRECTORY_URL : PROD_DIRECTORY_URL);
    const ip = validatePublicIp(options.ip);
    const email = String(options.email || '').trim();
    const pollIntervalMs = Number.isFinite(options.pollIntervalMs) ? options.pollIntervalMs : 1500;
    const pollMaxAttempts = Number.isFinite(options.pollMaxAttempts) ? options.pollMaxAttempts : 30;

    ensureDir(paths.certsDir);
    ensureDir(paths.challengeDir);

    log(`[https] 正在连接 ACME 服务器: ${directoryUrl}`);
    const {privateKey: accountPrivateKey, publicKey: accountPublicKey} = loadOrCreateAccountKey(paths.accountKeyPath);
    const acme = createAcmeClient({
        directoryUrl,
        accountPrivateKey,
        accountPublicKey,
        timeoutMs: options.timeoutMs || 20000
    });

    const directory = await acme.fetchDirectory();

    const accountPayload = {termsOfServiceAgreed: true};
    if (email) {
        accountPayload.contact = [`mailto:${email}`];
    }

    const accountRes = await acme.post(directory.newAccount, accountPayload, {useJwk: true});
    const accountUrl = accountRes.headers.get('location');
    if (!accountUrl) {
        throw new Error('ACME 注册账户成功但响应缺少 Location 头');
    }
    acme.setAccountUrl(accountUrl);

    const accountsMap = readJsonSafe(paths.accountMetaPath) || {};
    accountsMap[directoryUrl] = {
        accountUrl,
        updatedAt: new Date().toISOString()
    };
    writeFileAtomic(paths.accountMetaPath, JSON.stringify(accountsMap, null, 2));

    const orderPayload = {
        identifiers: [{type: 'ip', value: ip}]
    };
    if (!directory.meta || !directory.meta.profiles || directory.meta.profiles.shortlived) {
        orderPayload.profile = 'shortlived';
    }

    log(`[https] 正在为公网 IP ${ip} 创建短期证书订单 (profile: ${orderPayload.profile || 'default'})...`);
    const orderRes = await acme.post(directory.newOrder, orderPayload);
    const orderUrl = orderRes.headers.get('location');
    let order = orderRes.json;
    if (!orderUrl || !order || !Array.isArray(order.authorizations)) {
        throw new Error('ACME 创建订单响应不完整');
    }

    for (const authzUrl of order.authorizations) {
        const authzRes = await acme.post(authzUrl, null);
        const authz = authzRes.json;
        if (!authz) {
            throw new Error(`无法读取授权状态: ${authzUrl}`);
        }
        if (authz.status === 'valid') {
            continue;
        }

        const httpChallenge = (authz.challenges || []).find((ch) => ch.type === 'http-01');
        if (!httpChallenge || !httpChallenge.token || !httpChallenge.url) {
            throw new Error('ACME 服务器未提供 http-01 校验方式');
        }
        if (!CHALLENGE_TOKEN_RE.test(httpChallenge.token)) {
            throw new Error(`ACME challenge token 格式异常: ${httpChallenge.token}`);
        }

        const keyAuthorization = `${httpChallenge.token}.${acme.thumbprint}`;
        const challengeFilePath = path.join(paths.challengeDir, httpChallenge.token);
        fs.writeFileSync(challengeFilePath, keyAuthorization, 'utf8');

        try {
            if (!options.skipLocalPrecheck) {
                try {
                    const checkRes = await fetch(`http://127.0.0.1/.well-known/acme-challenge/${httpChallenge.token}`, {
                        signal: AbortSignal.timeout(2000)
                    });
                    const checkText = checkRes.ok ? (await checkRes.text()).trim() : '';
                    if (checkText !== keyAuthorization) {
                        log(
                            `[https] 提示: 本机 127.0.0.1:80 暂未返回预期校验文件内容（状态 ${checkRes.status}），` +
                            '请确认 deploy/nginx 已启动；将继续尝试由 Let\'s Encrypt 验证...'
                        );
                    }
                } catch (_) {
                    log('[https] 提示: 未检测到本机 80 端口响应（如 Nginx 未启动或非 80 端口），将继续尝试由 Let\'s Encrypt 验证...');
                }
            }

            log('[https] 已写入 HTTP-01 校验文件，通知 ACME 服务器进行验证...');
            await acme.post(httpChallenge.url, {});

            await pollUntil(
                async () => {
                    const pollRes = await acme.post(authzUrl, null);
                    const state = pollRes.json || {};
                    if (state.status === 'valid') {
                        return {done: true, value: state};
                    }
                    if (state.status === 'invalid') {
                        const failed = (state.challenges || []).find((c) => c.type === 'http-01') || {};
                        const detail = (failed.error && failed.error.detail) || JSON.stringify(failed.error || state);
                        throw new Error(
                            `HTTP-01 IP 归属校验失败: ${detail}\n` +
                            '请检查: 1) deploy/nginx 已运行并监听 80 端口; 2) 阿里云安全组已放行 TCP 80 与 443; 3) 本机公网 IP 确实为 ' +
                            ip
                        );
                    }
                    return {done: false, retryAfterMs: parseRetryAfterMs(pollRes.headers)};
                },
                {intervalMs: pollIntervalMs, maxAttempts: pollMaxAttempts, label: 'HTTP-01 校验'}
            );
        } finally {
            try {
                if (fs.existsSync(challengeFilePath)) {
                    fs.unlinkSync(challengeFilePath);
                }
            } catch (_) {
                // ignore cleanup failure
            }
        }
    }

    order = await pollUntil(
        async () => {
            const pollRes = await acme.post(orderUrl, null);
            const state = pollRes.json || {};
            if (state.status === 'ready' || state.status === 'valid') {
                return {done: true, value: state};
            }
            if (state.status === 'invalid') {
                throw new Error(`ACME 订单状态变为 invalid: ${JSON.stringify(state.error || state)}`);
            }
            return {done: false, retryAfterMs: parseRetryAfterMs(pollRes.headers)};
        },
        {intervalMs: pollIntervalMs, maxAttempts: pollMaxAttempts, label: '订单就绪'}
    );

    log('[https] 校验通过，正在生成证书私钥与 IP CSR 并提交签发...');
    const {privateKey: certPrivateKey, publicKey: certPublicKey} = crypto.generateKeyPairSync('ec', {
        namedCurve: 'P-256'
    });
    const csrDer = buildIpCsrDer(ip, certPrivateKey, certPublicKey);

    if (order.status !== 'valid') {
        await acme.post(order.finalize, {csr: csrDer.toString('base64url')});
        order = await pollUntil(
            async () => {
                const pollRes = await acme.post(orderUrl, null);
                const state = pollRes.json || {};
                if (state.status === 'valid' && state.certificate) {
                    return {done: true, value: state};
                }
                if (state.status === 'invalid') {
                    throw new Error(`ACME 签发失败: ${JSON.stringify(state.error || state)}`);
                }
                return {done: false, retryAfterMs: parseRetryAfterMs(pollRes.headers)};
            },
            {intervalMs: pollIntervalMs, maxAttempts: pollMaxAttempts, label: '证书签发'}
        );
    }

    if (!order.certificate) {
        throw new Error('ACME 订单已完成但未返回证书下载地址');
    }

    const certRes = await acme.post(order.certificate, null, {
        accept: 'application/pem-certificate-chain'
    });
    const fullchainPem = certRes.text.trim() + '\n';
    const x509 = new crypto.X509Certificate(fullchainPem);

    if (!x509.checkIP(ip)) {
        throw new Error(`签发的证书不包含目标 IP (${ip})，SAN: ${x509.subjectAltName || '无'}`);
    }
    if (!x509.checkPrivateKey(certPrivateKey)) {
        throw new Error('签发的证书与本地生成的私钥不匹配');
    }

    const certKeyPem = certPrivateKey.export({type: 'pkcs8', format: 'pem'});
    const hadSslConfBefore = fs.existsSync(paths.sslConfPath);

    writeFileAtomic(paths.certKeyPath, certKeyPem, 0o600);
    writeFileAtomic(paths.fullchainPath, fullchainPem);
    writeNginxSslConf(paths.sslConfPath);

    let nginxResult = {tested: false, reloaded: false, reason: 'skipped'};
    if (!options.skipNginx) {
        nginxResult = testAndReloadNginx(paths, {hadSslConfBefore});
    }

    const meta = {
        ip,
        staging,
        directoryUrl,
        validFrom: x509.validFrom,
        validTo: x509.validTo,
        updatedAt: new Date().toISOString()
    };
    writeFileAtomic(paths.metaPath, JSON.stringify(meta, null, 2));

    return {
        ip,
        staging,
        validFrom: x509.validFrom,
        validTo: x509.validTo,
        paths,
        nginx: nginxResult
    };
}

async function renewIfNeeded(options = {}) {
    if (activeRenewPromise && !options.ignoreMutex) {
        return activeRenewPromise;
    }

    const run = async () => {
        const status = getCertificateStatus(options);
        if (!status.configured || !status.ip) {
            return {skipped: true, reason: 'not_configured', status};
        }
        if (!options.force && !status.needsRenewal) {
            return {skipped: true, reason: 'still_valid', status};
        }

        const result = await issueIpCertificate({
            ...options,
            ip: status.ip,
            staging: status.staging,
            directoryUrl: options.directoryUrl || status.directoryUrl
        });
        return {skipped: false, renewed: true, result};
    };

    if (options.ignoreMutex) {
        return run();
    }

    activeRenewPromise = run().finally(() => {
        activeRenewPromise = null;
    });
    return activeRenewPromise;
}

module.exports = {
    PROD_DIRECTORY_URL,
    STAGING_DIRECTORY_URL,
    RENEW_BEFORE_MS,
    resolvePaths,
    validatePublicIp,
    detectPublicIp,
    buildIpCsrDer,
    buildNginxSslConf,
    writeNginxSslConf,
    testNginxConfig,
    reloadNginxIfRunning,
    getCertificateStatus,
    issueIpCertificate,
    renewIfNeeded
};
