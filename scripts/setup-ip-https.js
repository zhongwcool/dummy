#!/usr/bin/env node
/**
 * 一键为公网 IP 申请 Let's Encrypt 免费短期 HTTPS 证书并配置 deploy/nginx。
 *
 * 常用用法：
 *   npm run https:setup                       # 自动识别公网 IP 并申请正式证书
 *   npm run https:setup -- --ip 47.100.194.111
 *   npm run https:setup -- --staging          # 测试环境试跑（不占正式限额）
 *   npm run https:status                      # 查看证书状态与剩余有效期
 *   npm run https:renew                       # 检查并按需续期（可加 --force 强制续期）
 */
require('dotenv').config();
const {execFileSync} = require('child_process');
const ipHttps = require('../utils/ipHttps');

function parseArgs(argv) {
    const args = {
        ip: '',
        email: '',
        staging: false,
        status: false,
        renew: false,
        force: false,
        help: false
    };

    for (let i = 0; i < argv.length; i++) {
        const token = argv[i];
        if (token === '--ip' && argv[i + 1]) {
            args.ip = argv[++i];
        } else if (token.startsWith('--ip=')) {
            args.ip = token.slice('--ip='.length);
        } else if (token === '--email' && argv[i + 1]) {
            args.email = argv[++i];
        } else if (token.startsWith('--email=')) {
            args.email = token.slice('--email='.length);
        } else if (token === '--staging') {
            args.staging = true;
        } else if (token === '--status') {
            args.status = true;
        } else if (token === '--renew') {
            args.renew = true;
        } else if (token === '--force') {
            args.force = true;
        } else if (token === '--help' || token === '-h') {
            args.help = true;
        }
    }

    return args;
}

function printHelp() {
    console.log([
        '用法: node scripts/setup-ip-https.js [选项]',
        '',
        '选项:',
        '  --ip <公网IP>     指定公网 IP（默认按 PUBLIC_IP -> 已保存配置 -> 自动检测）',
        '  --email <邮箱>    可选，ACME 账户联系邮箱（默认读 ACME_EMAIL）',
        '  --staging         使用 Let\'s Encrypt Staging 测试环境（浏览器不信任，仅测试用）',
        '  --status          查看当前 IP HTTPS 证书状态',
        '  --renew           若证书剩余不足 72 小时则自动续期（配合 --force 可强制续期）',
        '  --force           配合 --renew 强制立即重新签发',
        '  -h, --help        显示帮助'
    ].join('\n'));
}

function ensureWindowsFirewallPort443() {
    if (process.platform !== 'win32') {
        return;
    }

    const ruleName = 'Dummy HTTPS (TCP-In 443)';
    try {
        execFileSync('netsh', ['advfirewall', 'firewall', 'show', 'rule', `name=${ruleName}`], {
            stdio: 'pipe',
            encoding: 'utf8'
        });
        return;
    } catch (_) {
        // 规则不存在，尝试创建
    }

    try {
        execFileSync(
            'netsh',
            [
                'advfirewall', 'firewall', 'add', 'rule',
                `name=${ruleName}`,
                'dir=in',
                'action=allow',
                'protocol=TCP',
                'localport=443'
            ],
            {stdio: 'pipe', encoding: 'utf8'}
        );
        console.log('[https] 已在 Windows 防火墙放行 TCP 443 入站端口');
    } catch (_) {
        console.warn(
            '[https] 提示: 当前非管理员权限，未能自动添加 Windows 防火墙 443 规则。' +
            '如外网无法访问 https://，请以管理员身份运行 PowerShell 执行：\n' +
            `        netsh advfirewall firewall add rule name="${ruleName}" dir=in action=allow protocol=TCP localport=443`
        );
    }
}

function printStatus(status) {
    if (!status.configured) {
        console.log('IP HTTPS 状态: 未配置');
        console.log('如需在云主机上启用免费公网 IP HTTPS，请先放行安全组 80/443 端口并执行: npm run https:setup');
        return;
    }

    console.log(`IP HTTPS 状态: 已配置${status.staging ? ' (Staging 测试证书)' : ' (正式证书)'}`);
    console.log(`绑定公网 IP  : ${status.ip}`);
    console.log(`Nginx 配置   : ${status.sslConfExists ? '已生成' : '缺失'} (${status.paths.sslConfPath})`);
    if (status.validTo) {
        console.log(`有效期开始   : ${status.validFrom}`);
        console.log(`有效期截止   : ${status.validTo}`);
        console.log(`剩余时间     : ${status.remainingHours} 小时`);
    } else {
        console.log('证书文件     : 缺失或损坏，需要重新签发');
    }
    console.log(`是否需要续期 : ${status.needsRenewal ? '是（剩余不足 72 小时）' : '否'}`);
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
        printHelp();
        return;
    }

    if (args.status) {
        printStatus(ipHttps.getCertificateStatus());
        return;
    }

    if (args.renew) {
        const res = await ipHttps.renewIfNeeded({
            force: args.force,
            log: (msg) => console.log(msg)
        });
        if (res.skipped) {
            if (res.reason === 'not_configured') {
                console.log('[https] 尚未配置 IP HTTPS，请先运行 npm run https:setup');
            } else {
                console.log(`[https] 证书仍在有效期内（剩余 ${res.status.remainingHours} 小时），无需续期`);
            }
            return;
        }
        console.log(`[https] 续期完成！IP: ${res.result.ip}，新有效期至: ${res.result.validTo}`);
        if (res.result.nginx && !res.result.nginx.reloaded) {
            console.log('[https] 提示: 未检测到运行中的 Nginx，请启动 deploy/nginx 使新证书生效');
        }
        return;
    }

    ensureWindowsFirewallPort443();

    const current = ipHttps.getCertificateStatus();
    let targetIp = args.ip || process.env.PUBLIC_IP || current.ip || '';
    if (!targetIp) {
        console.log('[https] 正在自动检测当前服务器公网 IP...');
        targetIp = await ipHttps.detectPublicIp();
    } else {
        targetIp = ipHttps.validatePublicIp(targetIp);
    }

    const email = args.email || process.env.ACME_EMAIL || '';
    const result = await ipHttps.issueIpCertificate({
        ip: targetIp,
        email,
        staging: args.staging,
        log: (msg) => console.log(msg)
    });

    console.log('');
    console.log('==============================================');
    console.log(`✅ 免费公网 IP HTTPS 配置成功${result.staging ? '（Staging 测试模式）' : ''}！`);
    console.log(`   证书 IP   : ${result.ip}`);
    console.log(`   有效期至  : ${result.validTo}`);
    console.log(`   Nginx 配置: ${result.paths.sslConfPath}`);
    if (result.nginx.reloaded) {
        console.log('   Nginx 状态: 已校验通过并完成热重载');
    } else {
        console.log('   Nginx 状态: 配置校验通过，但未检测到运行中的 Nginx，请手动启动 deploy/nginx');
    }
    console.log(`   访问验证  : https://${result.ip}/apps  |  https://${result.ip}/admin`);
    console.log('   自动续期  : node app.js 运行期间将每小时自动检测，剩余不足 72 小时自动续签并重载 Nginx');
    console.log('==============================================');
}

main().catch((error) => {
    console.error(`[https] 执行失败: ${error.message}`);
    process.exit(1);
});
