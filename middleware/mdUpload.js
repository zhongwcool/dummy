const multer = require('multer');
const path = require('path');
const fs = require('fs');

const uploadDir = path.join(__dirname, '../public/markdowns');
if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, {recursive: true});
}

const RANDOM_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const ALLOWED_EXTS = new Set(['.md', '.markdown', '.mdown', '.mkd']);
const MAX_MD_SIZE = 5 * 1024 * 1024; // 5MB

function generateRandomName(length = 7) {
    let result = '';
    for (let i = 0; i < length; i++) {
        const index = Math.floor(Math.random() * RANDOM_CHARS.length);
        result += RANDOM_CHARS[index];
    }
    return result;
}

const storage = multer.diskStorage({
    destination: function (req, file, cb) {
        cb(null, uploadDir);
    },
    filename: function (req, file, cb) {
        let filename = `${generateRandomName(7)}.md`;

        // 极小概率重名时重新生成，避免覆盖已有文件
        while (fs.existsSync(path.join(uploadDir, filename))) {
            filename = `${generateRandomName(7)}.md`;
        }

        cb(null, filename);
    }
});

const fileFilter = (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (ALLOWED_EXTS.has(ext)) {
        cb(null, true);
        return;
    }
    cb(new Error('只允许上传 md / markdown 文件'), false);
};

const upload = multer({
    storage,
    fileFilter,
    limits: {
        fileSize: MAX_MD_SIZE
    }
});

module.exports = upload;
module.exports.uploadDir = uploadDir;
module.exports.ALLOWED_EXTS = ALLOWED_EXTS;
module.exports.MAX_MD_SIZE = MAX_MD_SIZE;
