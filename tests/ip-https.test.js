const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {execFileSync, spawn} = require('node:child_process');
const ipaddr = require('ipaddr.js');

const ipHttps = require('../utils/ipHttps');

const REPO_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_NGINX_DIR = path.join(REPO_ROOT, 'deploy', 'nginx');

// --- Minimal ASN.1 DER helpers for verifying CSR & generating real X.509 v3 IP certs in tests ---

function encodeDerLength(len) {
    if (len < 0x80) return Buffer.from([len]);
    const bytes = [];
    let n = len;
    while (n > 0) {
        bytes.unshift(n & 0xff);
        n >>= 8;
    }
    return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTlv(tag, body) {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
    return Buffer.concat([Buffer.from([tag]), encodeDerLength(buf.length), buf]);
}

function readDerTlv(buf, offset = 0) {
    const tag = buf[offset];
    let pos = offset + 1;
    let length = buf[pos++];
    if (length & 0x80) {
        const count = length & 0x7f;
        length = 0;
        for (let i = 0; i < count; i++) {
            length = (length << 8) | buf[pos++];
        }
    }
    const value = buf.subarray(pos, pos + length);
    return {
        tag,
        headerLen: pos - offset,
        totalLen: pos - offset + length,
        raw: buf.subarray(offset, pos + length),
        value,
        next: pos + length
    };
}

function derUtcTime(date) {
    const pad = (n) => String(n).padStart(2, '0');
    const s =
        String(date.getUTCFullYear()).slice(-2) +
        pad(date.getUTCMonth() + 1) +
        pad(date.getUTCDate()) +
        pad(date.getUTCHours()) +
        pad(date.getUTCMinutes()) +
        pad(date.getUTCSeconds()) +
        'Z';
    return derTlv(0x17, Buffer.from(s, 'ascii'));
}

function derIntPositive(bytes) {
    const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
    const padded = buf[0] & 0x80 ? Buffer.concat([Buffer.from([0x00]), buf]) : buf;
    return derTlv(0x02, padded);
}

/**
 * 从 PKCS#10 DER CSR 提取 SubjectPublicKeyInfo 并用测试 CA 私钥签发真实的 X.509 v3 IP 证书。
 */
function signTestIpCertFromCsr(csrDer, ip, caPrivateKey, validHours = 160) {
    const outer = readDerTlv(csrDer, 0);
    const cri = readDerTlv(outer.value, 0);
    const ver = readDerTlv(cri.value, 0);
    const subj = readDerTlv(cri.value, ver.next);
    const spki = readDerTlv(cri.value, subj.next);

    const now = new Date();
    const notBefore = new Date(now.getTime() - 60 * 1000);
    const notAfter = new Date(now.getTime() + validHours * 60 * 60 * 1000);

    const serial = derIntPositive(crypto.randomBytes(8));
    const algId = Buffer.from('300a06082a8648ce3d040302', 'hex'); // ecdsa-with-SHA256
    // Issuer: CN=Mock ACME Test CA
    const issuer = derTlv(
        0x30,
        derTlv(
            0x31,
            derTlv(
                0x30,
                Buffer.concat([
                    Buffer.from('0603550403', 'hex'),
                    derTlv(0x0c, Buffer.from('Mock ACME Test CA', 'utf8'))
                ])
            )
        )
    );
    const validity = derTlv(0x30, Buffer.concat([derUtcTime(notBefore), derUtcTime(notAfter)]));
    const emptySubject = Buffer.from('3000', 'hex');

    const ipBytes = Buffer.from(ipaddr.parse(ip).toByteArray());
    const sanExt = derTlv(
        0x30,
        Buffer.concat([
            Buffer.from('0603551d11', 'hex'),
            Buffer.from('0101ff', 'hex'),
            derTlv(0x04, derTlv(0x30, derTlv(0x87, ipBytes)))
        ])
    );
    const extensions = derTlv(0xa3, derTlv(0x30, sanExt));

    const tbs = derTlv(
        0x30,
        Buffer.concat([
            derTlv(0xa0, Buffer.from('020102', 'hex')), // v3
            serial,
            algId,
            issuer,
            validity,
            emptySubject,
            spki.raw,
            extensions
        ])
    );

    const sig = crypto.sign('sha256', tbs, caPrivateKey);
    const certDer = derTlv(
        0x30,
        Buffer.concat([tbs, algId, derTlv(0x03, Buffer.concat([Buffer.from([0x00]), sig]))])
    );
    const b64 = certDer.toString('base64').match(/.{1,64}/g).join('\n');
    return `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`;
}

function makeTempNginxCopy(t) {
    const baseTemp = path.join(WORKSPACE_NGINX_DIR, 'temp');
    fs.mkdirSync(baseTemp, {recursive: true});
    const tempDir = fs.mkdtempSync(path.join(baseTemp, 'test-https-'));
    t.after(() => {
        fs.rmSync(tempDir, {recursive: true, force: true});
    });

    fs.mkdirSync(path.join(tempDir, 'conf', 'ssl'), {recursive: true});
    fs.mkdirSync(path.join(tempDir, 'logs'), {recursive: true});
    fs.mkdirSync(path.join(tempDir, 'temp'), {recursive: true});
    fs.mkdirSync(path.join(tempDir, 'html'), {recursive: true});

    for (const file of ['nginx.conf', 'dummy-routes.conf', 'dummy-proxy.conf', 'mime.types', 'public-http-guard.conf', 'public-http-redirect.conf']) {
        fs.copyFileSync(
            path.join(WORKSPACE_NGINX_DIR, 'conf', file),
            path.join(tempDir, 'conf', file)
        );
    }

    return tempDir;
}

function startMockAcmeServer(t, {challengeDir, validHours = 160}) {
    const caKey = crypto.generateKeyPairSync('ec', {namedCurve: 'P-256'});
    let nonceCounter = 0;
    let firstPostForcedBadNonce = false;
    let clientPubKey = null;
    let clientThumbprint = null;
    let orderState = 'pending';
    let authzState = 'pending';
    let issuedCertPem = null;
    let observedOrderPayload = null;
    let observedChallengeContent = null;
    let currentValidHours = validHours;
    const challengeToken = 'TestChallengeToken_0123456789abcdef';

    const nextNonce = () => `nonce-${++nonceCounter}`;

    function verifyJws(rawBody) {
        const jws = JSON.parse(rawBody);
        const protectedObj = JSON.parse(Buffer.from(jws.protected, 'base64url').toString('utf8'));
        assert.equal(protectedObj.alg, 'ES256');
        assert.ok(protectedObj.nonce, 'protected header must contain nonce');

        if (protectedObj.jwk) {
            clientPubKey = crypto.createPublicKey({key: protectedObj.jwk, format: 'jwk'});
            const canonical = JSON.stringify({
                crv: protectedObj.jwk.crv,
                kty: protectedObj.jwk.kty,
                x: protectedObj.jwk.x,
                y: protectedObj.jwk.y
            });
            clientThumbprint = crypto.createHash('sha256').update(canonical).digest('base64url');
        }
        assert.ok(clientPubKey, 'account key must be established');

        const signingInput = Buffer.from(`${jws.protected}.${jws.payload}`, 'ascii');
        const sig = Buffer.from(jws.signature, 'base64url');
        assert.equal(sig.length, 64, 'ES256 JWS signature must be 64-byte IEEE P1363');
        const verified = crypto.verify('sha256', signingInput, {
            key: clientPubKey,
            dsaEncoding: 'ieee-p1363'
        }, sig);
        assert.equal(verified, true, 'JWS ES256 signature must verify');

        const payload = jws.payload ? JSON.parse(Buffer.from(jws.payload, 'base64url').toString('utf8')) : null;
        return {protectedObj, payload};
    }

    const server = http.createServer((req, res) => {
        const baseUrl = `http://127.0.0.1:${server.address().port}`;
        if (req.url === '/directory' && req.method === 'GET') {
            res.writeHead(200, {'Content-Type': 'application/json'});
            res.end(JSON.stringify({
                newNonce: `${baseUrl}/new-nonce`,
                newAccount: `${baseUrl}/new-account`,
                newOrder: `${baseUrl}/new-order`,
                meta: {profiles: {classic: 'classic', shortlived: 'shortlived'}}
            }));
            return;
        }

        if (req.url === '/new-nonce') {
            res.writeHead(200, {'Replay-Nonce': nextNonce()});
            res.end();
            return;
        }

        let body = '';
        req.on('data', (chunk) => {
            body += chunk;
        });
        req.on('end', () => {
            if (!firstPostForcedBadNonce) {
                firstPostForcedBadNonce = true;
                res.writeHead(400, {
                    'Content-Type': 'application/problem+json',
                    'Replay-Nonce': nextNonce()
                });
                res.end(JSON.stringify({
                    type: 'urn:ietf:params:acme:error:badNonce',
                    detail: 'Simulated stale nonce'
                }));
                return;
            }

            const {payload} = verifyJws(body);
            const headers = {
                'Content-Type': 'application/json',
                'Replay-Nonce': nextNonce()
            };

            if (req.url === '/new-account') {
                headers.Location = `${baseUrl}/acct/1`;
                res.writeHead(201, headers);
                res.end(JSON.stringify({status: 'valid'}));
                return;
            }

            if (req.url === '/new-order') {
                observedOrderPayload = payload;
                orderState = 'pending';
                authzState = 'pending';
                issuedCertPem = null;
                headers.Location = `${baseUrl}/order/1`;
                res.writeHead(201, headers);
                res.end(JSON.stringify({
                    status: orderState,
                    identifiers: payload.identifiers,
                    authorizations: [`${baseUrl}/authz/1`],
                    finalize: `${baseUrl}/finalize/1`
                }));
                return;
            }

            if (req.url === '/authz/1') {
                res.writeHead(200, headers);
                res.end(JSON.stringify({
                    status: authzState,
                    identifier: observedOrderPayload.identifiers[0],
                    challenges: [
                        {
                            type: 'http-01',
                            url: `${baseUrl}/challenge/1`,
                            token: challengeToken,
                            status: authzState
                        }
                    ]
                }));
                return;
            }

            if (req.url === '/challenge/1') {
                const filePath = path.join(challengeDir, challengeToken);
                assert.equal(fs.existsSync(filePath), true, 'HTTP-01 challenge file must exist during validation');
                observedChallengeContent = fs.readFileSync(filePath, 'utf8');
                assert.equal(observedChallengeContent, `${challengeToken}.${clientThumbprint}`);
                authzState = 'valid';
                orderState = 'ready';
                res.writeHead(200, headers);
                res.end(JSON.stringify({type: 'http-01', status: 'valid', token: challengeToken}));
                return;
            }

            if (req.url === '/order/1') {
                res.writeHead(200, headers);
                res.end(JSON.stringify({
                    status: orderState,
                    identifiers: observedOrderPayload.identifiers,
                    authorizations: [`${baseUrl}/authz/1`],
                    finalize: `${baseUrl}/finalize/1`,
                    certificate: issuedCertPem ? `${baseUrl}/cert/1` : undefined
                }));
                return;
            }

            if (req.url === '/finalize/1') {
                const csrDer = Buffer.from(payload.csr, 'base64url');
                const ip = observedOrderPayload.identifiers[0].value;
                issuedCertPem = signTestIpCertFromCsr(csrDer, ip, caKey.privateKey, currentValidHours);
                orderState = 'valid';
                res.writeHead(200, headers);
                res.end(JSON.stringify({
                    status: 'valid',
                    certificate: `${baseUrl}/cert/1`
                }));
                return;
            }

            if (req.url === '/cert/1') {
                res.writeHead(200, {
                    'Content-Type': 'application/pem-certificate-chain',
                    'Replay-Nonce': nextNonce()
                });
                res.end(issuedCertPem);
                return;
            }

            res.writeHead(404, headers);
            res.end(JSON.stringify({error: 'not found'}));
        });
    });

    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
            t.after(() => server.close());
            resolve({
                directoryUrl: `http://127.0.0.1:${server.address().port}/directory`,
                getObservedOrderPayload: () => observedOrderPayload,
                getChallengeToken: () => challengeToken,
                setValidHours: (h) => {
                    currentValidHours = h;
                }
            });
        });
    });
}

test('validatePublicIp rejects private/loopback IPs and accepts public IPv4/IPv6', () => {
    assert.equal(ipHttps.validatePublicIp('47.100.194.111'), '47.100.194.111');
    assert.equal(ipHttps.validatePublicIp('2606:4700:4700::1111'), '2606:4700:4700::1111');
    assert.throws(() => ipHttps.validatePublicIp('127.0.0.1'), /公网 IP/);
    assert.throws(() => ipHttps.validatePublicIp('192.168.1.10'), /公网 IP/);
    assert.throws(() => ipHttps.validatePublicIp('10.0.0.1'), /公网 IP/);
    assert.throws(() => ipHttps.validatePublicIp('not-an-ip'), /无效的 IP/);
});

test('buildIpCsrDer generates valid PKCS#10 DER with empty Subject and IPv4 SAN', () => {
    const {privateKey, publicKey} = crypto.generateKeyPairSync('ec', {namedCurve: 'P-256'});
    const csrDer = ipHttps.buildIpCsrDer('47.100.194.111', privateKey, publicKey);

    const outer = readDerTlv(csrDer, 0);
    assert.equal(outer.tag, 0x30);
    const cri = readDerTlv(outer.value, 0);
    const alg = readDerTlv(outer.value, cri.next);
    const sigBits = readDerTlv(outer.value, alg.next);

    // Check empty subject (30 00)
    const version = readDerTlv(cri.value, 0);
    const subject = readDerTlv(cri.value, version.next);
    assert.equal(subject.raw.toString('hex'), '3000');

    // Check IPv4 SAN bytes [0x87, 0x04, 47, 100, 194, 111] exist in attributes
    const expectedSanMarker = Buffer.from([0x87, 0x04, 47, 100, 194, 111]);
    assert.notEqual(cri.raw.indexOf(expectedSanMarker), -1);

    // Verify CSR signature cryptographically
    assert.equal(sigBits.value[0], 0x00);
    const sigDer = sigBits.value.subarray(1);
    assert.equal(crypto.verify('sha256', cri.raw, publicKey, sigDer), true);
});

test('end-to-end ACME IP issuance, badNonce retry, renewal policy, and real nginx -t', async (t) => {
    const tempNginxDir = makeTempNginxCopy(t);
    const paths = ipHttps.resolvePaths({nginxDir: tempNginxDir});
    const mockAcme = await startMockAcmeServer(t, {challengeDir: paths.challengeDir, validHours: 160});

    // Unconfigured status before setup
    const before = ipHttps.getCertificateStatus({nginxDir: tempNginxDir});
    assert.equal(before.configured, false);
    const skipUnconfigured = await ipHttps.renewIfNeeded({nginxDir: tempNginxDir, ignoreMutex: true});
    assert.equal(skipUnconfigured.skipped, true);
    assert.equal(skipUnconfigured.reason, 'not_configured');

    // Issue certificate against mock ACME server
    const issued = await ipHttps.issueIpCertificate({
        ip: '47.100.194.111',
        nginxDir: tempNginxDir,
        directoryUrl: mockAcme.directoryUrl,
        skipLocalPrecheck: true,
        skipNginx: true,
        pollIntervalMs: 10
    });

    assert.equal(issued.ip, '47.100.194.111');
    assert.deepEqual(mockAcme.getObservedOrderPayload(), {
        identifiers: [{type: 'ip', value: '47.100.194.111'}],
        profile: 'shortlived'
    });

    // Temporary challenge file must be cleaned up
    assert.equal(
        fs.existsSync(path.join(paths.challengeDir, mockAcme.getChallengeToken())),
        false,
        'challenge file should be deleted after validation'
    );

    // Certificate files and Nginx SSL conf exist and validate
    assert.equal(fs.existsSync(paths.certKeyPath), true);
    assert.equal(fs.existsSync(paths.fullchainPath), true);
    assert.equal(fs.existsSync(paths.sslConfPath), true);
    const x509 = new crypto.X509Certificate(fs.readFileSync(paths.fullchainPath, 'utf8'));
    assert.equal(x509.checkIP('47.100.194.111'), '47.100.194.111');
    assert.equal(x509.checkPrivateKey(crypto.createPrivateKey(fs.readFileSync(paths.certKeyPath, 'utf8'))), true);

    // Real deploy/nginx/nginx.exe -t verification WITH generated 443 SSL config
    const workspaceNginxExe = path.join(WORKSPACE_NGINX_DIR, 'nginx.exe');
    if (process.platform === 'win32' && fs.existsSync(workspaceNginxExe)) {
        const out = execFileSync(workspaceNginxExe, ['-p', tempNginxDir, '-t'], {
            encoding: 'utf8',
            stdio: ['pipe', 'pipe', 'pipe']
        });
        assert.equal(typeof out, 'string');
    }

    // Status should report healthy and renewIfNeeded should skip
    const after = ipHttps.getCertificateStatus({nginxDir: tempNginxDir});
    assert.equal(after.configured, true);
    assert.equal(after.needsRenewal, false);
    assert.ok(after.remainingHours > 150);

    const skippedValid = await ipHttps.renewIfNeeded({
        nginxDir: tempNginxDir,
        skipLocalPrecheck: true,
        skipNginx: true,
        pollIntervalMs: 10,
        ignoreMutex: true
    });
    assert.equal(skippedValid.skipped, true);
    assert.equal(skippedValid.reason, 'still_valid');

    // Simulate expiring cert (< 72h remaining) via renewBeforeMs threshold -> triggers renewal
    mockAcme.setValidHours(160);
    const renewed = await ipHttps.renewIfNeeded({
        nginxDir: tempNginxDir,
        renewBeforeMs: 200 * 60 * 60 * 1000,
        skipLocalPrecheck: true,
        skipNginx: true,
        pollIntervalMs: 10,
        ignoreMutex: true
    });
    assert.equal(renewed.skipped, false);
    assert.equal(renewed.renewed, true);
    assert.equal(renewed.result.ip, '47.100.194.111');
});

test('workspace deploy/nginx config passes nginx -t without generated SSL certs', () => {
    const workspaceNginxExe = path.join(WORKSPACE_NGINX_DIR, 'nginx.exe');
    if (process.platform !== 'win32' || !fs.existsSync(workspaceNginxExe)) {
        return;
    }
    execFileSync(workspaceNginxExe, ['-p', WORKSPACE_NGINX_DIR, '-t'], {
        encoding: 'utf8',
        stdio: 'pipe'
    });
});

test('public-http-guard exempts ACME HTTP-01 and LAN traffic while redirecting public POST with 308', async (t) => {
    const workspaceNginxExe = path.join(WORKSPACE_NGINX_DIR, 'nginx.exe');
    if (process.platform !== 'win32' || !fs.existsSync(workspaceNginxExe)) {
        return;
    }

    const tempNginxDir = makeTempNginxCopy(t);
    const challengeDir = path.join(tempNginxDir, 'html', '.well-known', 'acme-challenge');
    fs.mkdirSync(challengeDir, {recursive: true});
    const tokenName = 'TestToken_PublicGuard308';
    const tokenValue = `${tokenName}.expected-thumbprint`;
    fs.writeFileSync(path.join(challengeDir, tokenName), tokenValue, 'utf8');

    const backend = http.createServer((req, res) => {
        res.writeHead(200, {'Content-Type': 'application/json'});
        res.end(JSON.stringify({ok: true, method: req.method, url: req.url}));
    });
    await new Promise((resolve) => backend.listen(0, '127.0.0.1', resolve));
    const backendPort = backend.address().port;

    const reservePort = () => new Promise((resolve) => {
        const probe = http.createServer();
        probe.listen(0, '127.0.0.1', () => {
            const port = probe.address().port;
            probe.close(() => resolve(port));
        });
    });

    const httpRequest = (port, urlPath, headers = {}, method = 'GET', body = '') => new Promise((resolve, reject) => {
        const reqHeaders = {...headers};
        if (body) {
            reqHeaders['Content-Type'] = 'application/json';
            reqHeaders['Content-Length'] = Buffer.byteLength(body);
        }
        const req = http.request({host: '127.0.0.1', port, path: urlPath, method, headers: reqHeaders}, (res) => {
            let text = '';
            res.on('data', (chunk) => {
                text += chunk;
            });
            res.on('end', () => resolve({
                status: res.statusCode,
                location: res.headers.location || '',
                body: text
            }));
        });
        req.on('error', reject);
        if (body) {
            req.write(body);
        }
        req.end();
    });

    const stopProc = async (proc) => {
        if (!proc || proc.exitCode !== null) {
            return;
        }
        await new Promise((resolve) => {
            const timer = setTimeout(resolve, 1000);
            proc.once('exit', () => {
                clearTimeout(timer);
                resolve();
            });
            try {
                proc.kill();
            } catch (_) {
                clearTimeout(timer);
                resolve();
            }
        });
    };

    const waitReady = async (port) => {
        const deadline = Date.now() + 4000;
        while (Date.now() < deadline) {
            try {
                await httpRequest(port, '/api/version');
                return;
            } catch (_) {
                await new Promise((r) => setTimeout(r, 80));
            }
        }
        throw new Error(`Timed out waiting for test nginx on 127.0.0.1:${port}`);
    };

    const portReal = await reservePort();
    const portSim = await reservePort();
    let procReal = null;
    let procSim = null;

    try {
        const baseConf = fs.readFileSync(path.join(tempNginxDir, 'conf', 'nginx.conf'), 'utf8')
            .replace('server 127.0.0.1:5000;', `server 127.0.0.1:${backendPort};`)
            .replace('listen       80 default_server;', `listen       127.0.0.1:${portReal} default_server;`)
            + '\ndaemon off;\nmaster_process off;\n';

        const simGuard = fs.readFileSync(path.join(tempNginxDir, 'conf', 'public-http-guard.conf'), 'utf8')
            .replace('geo $remote_addr $plaintext_ok', 'geo $http_x_sim_ip $plaintext_ok');

        fs.writeFileSync(path.join(tempNginxDir, 'conf', 'nginx-real.conf'), baseConf, 'utf8');
        fs.writeFileSync(path.join(tempNginxDir, 'conf', 'sim-guard.conf'), simGuard, 'utf8');
        fs.writeFileSync(
            path.join(tempNginxDir, 'conf', 'nginx-sim.conf'),
            baseConf
                .replace('include public-http-guard.conf;', 'include sim-guard.conf;')
                .replace(`127.0.0.1:${portReal}`, `127.0.0.1:${portSim}`),
            'utf8'
        );

        // 1. Unmodified public-http-guard.conf + public-http-redirect.conf for loopback 127.0.0.1
        procReal = spawn(workspaceNginxExe, ['-p', tempNginxDir, '-c', 'conf/nginx-real.conf'], {stdio: 'ignore'});
        await waitReady(portReal);
        const localApi = await httpRequest(portReal, '/api/version');
        assert.equal(localApi.status, 200);
        const localAcme = await httpRequest(portReal, `/.well-known/acme-challenge/${tokenName}`);
        assert.equal(localAcme.status, 200);
        assert.equal(localAcme.body, tokenValue);
        await stopProc(procReal);
        procReal = null;

        // 2. Simulated public IP vs LAN IP through the exact geo/map/redirect rules
        procSim = spawn(workspaceNginxExe, ['-p', tempNginxDir, '-c', 'conf/nginx-sim.conf'], {stdio: 'ignore'});
        await waitReady(portSim);

        const lanApi = await httpRequest(portSim, '/api/version', {'X-Sim-Ip': '192.168.3.9', Host: '192.168.3.9'});
        assert.equal(lanApi.status, 200);

        const pubAcme = await httpRequest(portSim, `/.well-known/acme-challenge/${tokenName}`, {
            'X-Sim-Ip': '223.5.5.5',
            Host: '47.100.194.111'
        });
        assert.equal(pubAcme.status, 200);
        assert.equal(pubAcme.body, tokenValue);

        const pubGet = await httpRequest(portSim, '/apps?tab=1', {
            'X-Sim-Ip': '223.5.5.5',
            Host: '47.100.194.111'
        });
        assert.equal(pubGet.status, 308);
        assert.equal(pubGet.location, 'https://47.100.194.111/apps?tab=1');

        const pubPost = await httpRequest(
            portSim,
            '/api/stats/report',
            {'X-Sim-Ip': '223.5.5.5', Host: '47.100.194.111'},
            'POST',
            JSON.stringify({appId: 'demo', deviceId: '12345678', platform: 'android'})
        );
        assert.equal(pubPost.status, 308);
        assert.equal(pubPost.location, 'https://47.100.194.111/api/stats/report');

        const pubTraversal = await httpRequest(portSim, '/.well-known/acme-challenge/../../apps', {
            'X-Sim-Ip': '223.5.5.5',
            Host: '47.100.194.111'
        });
        assert.equal(pubTraversal.status, 308);
        assert.equal(pubTraversal.location, 'https://47.100.194.111/.well-known/acme-challenge/../../apps');
    } finally {
        await stopProc(procReal);
        await stopProc(procSim);
        backend.close();
    }
});
