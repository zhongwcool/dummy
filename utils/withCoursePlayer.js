const {readFile} = require('node:fs/promises');
const {join} = require('node:path');
const {createHash} = require('node:crypto');

// Uploaded courses run in a sandbox without network access. Use the same
// static assets as Nginx and keep both the CSP and the saved HTML unchanged.
const playerDir = join(__dirname, '..', 'deploy', 'nginx', 'html', 'player');
const playerSlot = '/* NGINX_PLAYER */ null';

async function withCoursePlayer(html, directory = playerDir) {
    if (typeof html !== 'string' || !html.includes(playerSlot)) return html;
    try {
        const info = JSON.parse(await readFile(join(directory, 'version.json'), 'utf8'));
        if (info.api !== 1 || !Number.isSafeInteger(info.revision) || info.revision < 1 ||
            !/^\d+\.\d+\.\d+$/.test(info.version) || typeof info.signature !== 'string' ||
            info.signature.length !== 88) return html;
        const code = await readFile(join(directory, 'controls.js'), 'utf8');
        if (code.length > 131072 || createHash('sha256').update(code).digest('base64') !== info.sha256) return html;
        const {api, revision, version, sha256, signature} = info;
        const payload = JSON.stringify({api, revision, version, sha256, signature, code}).replaceAll('<', '\\u003c');
        // The browser checks the signature and revision before executing any update.
        return html.replace(playerSlot, () => payload);
    } catch {
        // An offline/mid-deploy server should still serve the original lesson.
        return html;
    }
}

module.exports = {withCoursePlayer};
