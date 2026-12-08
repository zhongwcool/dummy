// routes/users.js
const express = require('express');
const router = express.Router();
const {verifyToken, checkRole, confirmPassword} = require('../middleware/auth');
const usersDb = require('../utils/usersDb');
const {ALL_ROLES, USER_MANAGER_ROLES, ROLES} = require('../utils/roles');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function sanitizeUser(user, actorUserId, adminCount) {
    const isSelf = user.id === actorUserId;
    const isLastAdmin = user.role === ROLES.ADMIN && !user.banned && adminCount <= 1;
    return {
        id: user.id,
        username: user.username,
        email: user.email,
        isPlaceholderEmail: user.isPlaceholderEmail,
        displayName: user.displayName,
        role: user.role,
        banned: user.banned,
        banReason: user.banReason,
        created_at: user.created_at,
        last_login: user.last_login,
        activeSessionsCount: user.activeSessionsCount,
        passkeysCount: user.passkeysCount,
        canDelete: !isSelf && !isLastAdmin,
        canBan: !isSelf && !isLastAdmin,
        isLastAdmin,
        isSelf
    };
}

// 获取用户列表（需要 admin 权限）
router.get('/', verifyToken, checkRole(USER_MANAGER_ROLES), async (req, res) => {
    try {
        const [adminCount, users] = await Promise.all([
            usersDb.countAdmins(),
            usersDb.listUsers()
        ]);
        return res.json({
            success: true,
            users: users.map((user) => sanitizeUser(user, req.user.id, adminCount))
        });
    } catch (error) {
        console.error('Error getting users:', error);
        return res.status(500).json({
            success: false,
            message: '获取用户列表失败'
        });
    }
});

// 获取当前用户信息
router.get('/me', verifyToken, async (req, res) => {
    try {
        const [user, adminCount] = await Promise.all([
            usersDb.getUserById(req.user.id),
            usersDb.countAdmins()
        ]);

        if (!user) {
            return res.status(404).json({
                success: false,
                message: '用户不存在'
            });
        }

        return res.json({
            success: true,
            user: sanitizeUser(user, req.user.id, adminCount)
        });
    } catch (error) {
        console.error('Error getting user info:', error);
        return res.status(500).json({
            success: false,
            message: '获取用户信息失败'
        });
    }
});

router.post('/', verifyToken, checkRole(USER_MANAGER_ROLES), async (req, res) => {
    try {
        const {username, password, email, displayName, role} = req.body || {};
        const trimmedUsername = String(username || '').trim();
        const trimmedEmail = String(email || '').trim().toLowerCase();

        if (!trimmedUsername || typeof password !== 'string' || !password) {
            return res.status(400).json({
                success: false,
                message: '用户名和密码为必填项'
            });
        }

        if (trimmedUsername.length < 2 || trimmedUsername.length > 32) {
            return res.status(400).json({
                success: false,
                message: '用户名长度需为 2-32 个字符'
            });
        }

        if (password.length < 6) {
            return res.status(400).json({
                success: false,
                message: '密码长度至少为 6 位'
            });
        }

        const targetRole = role || ROLES.USER;
        if (!ALL_ROLES.includes(targetRole)) {
            return res.status(400).json({
                success: false,
                message: '无效的角色'
            });
        }

        if (trimmedEmail && !EMAIL_RE.test(trimmedEmail)) {
            return res.status(400).json({
                success: false,
                message: '请输入有效的邮箱地址'
            });
        }

        if (await usersDb.userExists(trimmedUsername)) {
            return res.status(409).json({
                success: false,
                message: '用户名已存在'
            });
        }

        if (trimmedEmail && await usersDb.emailExists(trimmedEmail)) {
            return res.status(409).json({
                success: false,
                message: '邮箱已被使用'
            });
        }

        const user = await usersDb.createUser({
            username: trimmedUsername,
            password,
            email: trimmedEmail,
            displayName: displayName || trimmedUsername,
            role: targetRole
        });

        const adminCount = await usersDb.countAdmins();
        return res.status(201).json({
            success: true,
            user: sanitizeUser(user, req.user.id, adminCount),
            message: '用户创建成功'
        });
    } catch (error) {
        console.error('Error creating user:', error);
        return res.status(500).json({
            success: false,
            message: '创建用户失败'
        });
    }
});

router.put('/:username', verifyToken, checkRole(USER_MANAGER_ROLES), async (req, res) => {
    try {
        const targetKey = req.params.username;
        const {email, displayName, role, password, banned, banReason} = req.body || {};

        const existing = await usersDb.getUser(targetKey);
        if (!existing) {
            return res.status(404).json({
                success: false,
                message: '用户不存在'
            });
        }

        if (role !== undefined && !ALL_ROLES.includes(role)) {
            return res.status(400).json({
                success: false,
                message: '无效的角色'
            });
        }

        if (password !== undefined && password !== '' && (typeof password !== 'string' || password.length < 6)) {
            return res.status(400).json({
                success: false,
                message: '密码长度至少为 6 位'
            });
        }

        if (email !== undefined) {
            const trimmedEmail = String(email || '').trim().toLowerCase();
            if (trimmedEmail && !EMAIL_RE.test(trimmedEmail)) {
                return res.status(400).json({
                    success: false,
                    message: '请输入有效的邮箱地址'
                });
            }
            if (trimmedEmail && await usersDb.emailExists(trimmedEmail, existing.id)) {
                return res.status(409).json({
                    success: false,
                    message: '邮箱已被其他用户使用'
                });
            }
        }

        const soleAdmin = await usersDb.isSoleAdmin(existing.id);
        if (role && role !== ROLES.ADMIN && soleAdmin) {
            return res.status(400).json({
                success: false,
                message: '不能取消最后一个管理员'
            });
        }

        if (banned === true) {
            if (existing.id === req.user.id) {
                return res.status(400).json({
                    success: false,
                    message: '不能封禁当前登录账号'
                });
            }
            if (soleAdmin) {
                return res.status(400).json({
                    success: false,
                    message: '不能封禁最后一个管理员'
                });
            }
        }

        const user = await usersDb.updateUser(existing.id, {
            email,
            displayName,
            role,
            banned,
            banReason,
            password: password || undefined
        });

        const adminCount = await usersDb.countAdmins();
        return res.json({
            success: true,
            user: sanitizeUser(user, req.user.id, adminCount),
            message: '用户更新成功'
        });
    } catch (error) {
        console.error('Error updating user:', error);
        return res.status(500).json({
            success: false,
            message: '更新用户失败'
        });
    }
});

// 强制下线指定用户在所有端的活跃设备
router.post('/:username/revoke-sessions', verifyToken, checkRole(USER_MANAGER_ROLES), async (req, res) => {
    try {
        const existing = await usersDb.getUser(req.params.username);
        if (!existing) {
            return res.status(404).json({
                success: false,
                message: '用户不存在'
            });
        }
        const count = await usersDb.revokeAllUserSessions(existing.id);
        return res.json({
            success: true,
            revokedCount: count,
            message: count > 0 ? `已强制下线 ${existing.username} 的 ${count} 台设备` : '该用户当前没有在线设备'
        });
    } catch (error) {
        console.error('Error revoking sessions:', error);
        return res.status(500).json({
            success: false,
            message: '强制下线失败'
        });
    }
});

router.delete('/:username', verifyToken, checkRole(USER_MANAGER_ROLES), confirmPassword, async (req, res) => {
    try {
        const existing = await usersDb.getUser(req.params.username);
        if (!existing) {
            return res.status(404).json({
                success: false,
                message: '用户不存在'
            });
        }

        if (req.user.id === existing.id) {
            return res.status(400).json({
                success: false,
                message: '不能删除当前登录账号'
            });
        }
        if (await usersDb.isSoleAdmin(existing.id)) {
            return res.status(400).json({
                success: false,
                message: '不能删除最后一个管理员'
            });
        }

        if (!(await usersDb.deleteUser(existing.id))) {
            return res.status(404).json({
                success: false,
                message: '用户不存在'
            });
        }

        return res.json({
            success: true,
            message: '用户删除成功'
        });
    } catch (error) {
        console.error('Error deleting user:', error);
        return res.status(500).json({
            success: false,
            message: '删除用户失败'
        });
    }
});

module.exports = router;
