const logger = require('../utils/logger');
const {getSessionFromReq} = require('../lib/auth');
const usersDb = require('../utils/usersDb');
const {ROLES} = require('../utils/roles');

const CONFIRM_WINDOW_MS = 5 * 60 * 1000;
const CONFIRM_MAX_FAILURES = 5;
const confirmFailures = new Map();
const LAST_LOGIN_TOUCH_INTERVAL_MS = 5 * 60 * 1000;

function sanitizeHeaders(headers) {
    const copy = Object.assign({}, headers);
    if (copy.authorization) {
        copy.authorization = '[redacted]';
    }
    if (copy.cookie) {
        copy.cookie = '[redacted]';
    }
    if (copy['x-confirm-password']) {
        copy['x-confirm-password'] = '[redacted]';
    }
    return copy;
}

function getConfirmBucket(userId) {
    const now = Date.now();
    const bucket = confirmFailures.get(userId);
    if (!bucket || now - bucket.windowStart >= CONFIRM_WINDOW_MS) {
        return {windowStart: now, count: 0};
    }
    return bucket;
}

function recordConfirmFailure(userId) {
    const bucket = getConfirmBucket(userId);
    bucket.count += 1;
    confirmFailures.set(userId, bucket);
    return bucket.count;
}

function clearConfirmFailure(userId) {
    confirmFailures.delete(userId);
}

function shouldTouchLastLogin(lastLoginAt) {
    if (!lastLoginAt) {
        return true;
    }
    const ts = Date.parse(lastLoginAt);
    if (Number.isNaN(ts)) {
        return true;
    }
    return Date.now() - ts >= LAST_LOGIN_TOUCH_INTERVAL_MS;
}

/**
 * 统一鉴权中间件：同时支持网页端 HttpOnly Cookie 会话与手机/电脑端 Authorization: Bearer <token>。
 */
const verifyToken = async (req, res, next) => {
    try {
        const result = await getSessionFromReq(req);
        if (!result || !result.session || !result.user) {
            return res.status(401).json({
                success: false,
                message: '未登录或会话已失效，请重新登录'
            });
        }

        const u = result.user;
        if (u.banned) {
            return res.status(403).json({
                success: false,
                message: u.banReason ? `账号已被封禁：${u.banReason}` : '账号已被封禁'
            });
        }

        const username = u.displayUsername || u.username || u.email;
        req.user = {
            id: u.id,
            userId: u.id,
            username,
            normalizedUsername: u.username || '',
            email: u.email || '',
            displayName: u.name || username,
            role: u.role || ROLES.MEMBER
        };
        req.authSession = result.session;

        if (shouldTouchLastLogin(u.lastLoginAt)) {
            usersDb.touchLastLogin(u.id).catch(() => {
            });
        }

        return next();
    } catch (error) {
        logger.error('会话校验失败', {
            errorName: error.name,
            errorMessage: error.message,
            requestPath: req.path,
            requestIP: req.ip,
            requestMethod: req.method,
            requestHeaders: sanitizeHeaders(req.headers),
            userAgent: req.get('User-Agent')
        });
        return res.status(401).json({
            success: false,
            message: '会话无效或已过期，请重新登录'
        });
    }
};

// 检查用户角色的中间件
const checkRole = (allowedRoles) => {
    return (req, res, next) => {
        if (!req.user || !allowedRoles.includes(req.user.role)) {
            return res.status(403).json({
                success: false,
                message: '权限不足'
            });
        }
        return next();
    };
};

// 高危操作二次验密中间件（优先从 JSON 请求体 confirmPassword 读取，并带防爆破限流）
const confirmPassword = async (req, res, next) => {
    const userId = req.user && req.user.id;
    if (!userId) {
        return res.status(401).json({
            success: false,
            message: '未登录'
        });
    }

    const bucket = getConfirmBucket(userId);
    if (bucket.count >= CONFIRM_MAX_FAILURES) {
        return res.status(429).json({
            success: false,
            message: '密码错误次数过多，请 5 分钟后再试'
        });
    }

    const bodyPassword = req.body && typeof req.body.confirmPassword === 'string'
        ? req.body.confirmPassword
        : '';
    const headerPassword = typeof req.headers['x-confirm-password'] === 'string'
        ? req.headers['x-confirm-password']
        : '';
    const password = bodyPassword || headerPassword;

    if (!password) {
        return res.status(403).json({
            success: false,
            message: '请输入密码确认删除'
        });
    }

    try {
        const valid = await usersDb.verifyUserPassword(userId, password);
        if (!valid) {
            const failCount = recordConfirmFailure(userId);
            if (failCount >= CONFIRM_MAX_FAILURES) {
                return res.status(429).json({
                    success: false,
                    message: '密码错误次数过多，请 5 分钟后再试'
                });
            }
            return res.status(403).json({
                success: false,
                message: '密码错误'
            });
        }

        clearConfirmFailure(userId);
        return next();
    } catch (error) {
        return res.status(500).json({
            success: false,
            message: '密码确认失败'
        });
    }
};

module.exports = {
    verifyToken,
    checkRole,
    confirmPassword
};
