/**
 * 个人账号与多端安全自服务接口（所有已登录角色含 member 均可访问）。
 */
const express = require('express');
const router = express.Router();
const {verifyToken} = require('../middleware/auth');
const usersDb = require('../utils/usersDb');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

router.use(verifyToken);

// 获取当前登录用户的完整档案与当前会话信息
router.get('/me', async (req, res) => {
    try {
        const user = await usersDb.getUserById(req.user.id);
        if (!user) {
            return res.status(404).json({
                success: false,
                message: '用户不存在'
            });
        }
        const hasPassword = await usersDb.hasCredentialPassword(user.id);
        return res.json({
            success: true,
            user: {
                id: user.id,
                username: user.username,
                displayName: user.displayName,
                email: user.email,
                isPlaceholderEmail: user.isPlaceholderEmail,
                role: user.role,
                created_at: user.created_at,
                last_login: user.last_login,
                activeSessionsCount: user.activeSessionsCount,
                passkeysCount: user.passkeysCount,
                hasPassword
            },
            session: {
                id: req.authSession.id,
                expiresAt: req.authSession.expiresAt || null
            }
        });
    } catch (error) {
        console.error('获取个人资料失败:', error);
        return res.status(500).json({
            success: false,
            message: '获取个人资料失败'
        });
    }
});

// 修改个人显示名与邮箱
router.put('/profile', async (req, res) => {
    try {
        const {displayName, email} = req.body || {};
        const updates = {};

        if (displayName !== undefined) {
            const trimmedName = String(displayName || '').trim();
            if (!trimmedName || trimmedName.length > 64) {
                return res.status(400).json({
                    success: false,
                    message: '显示名不能为空且不能超过 64 个字符'
                });
            }
            updates.displayName = trimmedName;
        }

        if (email !== undefined) {
            const trimmedEmail = String(email || '').trim().toLowerCase();
            if (trimmedEmail) {
                if (!EMAIL_RE.test(trimmedEmail)) {
                    return res.status(400).json({
                        success: false,
                        message: '请输入有效的邮箱地址'
                    });
                }
                if (await usersDb.emailExists(trimmedEmail, req.user.id)) {
                    return res.status(409).json({
                        success: false,
                        message: '该邮箱已被其他账号使用'
                    });
                }
            }
            updates.email = trimmedEmail;
        }

        const updated = await usersDb.updateUser(req.user.id, updates);
        if (!updated) {
            return res.status(404).json({
                success: false,
                message: '用户不存在'
            });
        }

        return res.json({
            success: true,
            message: '个人资料已更新',
            user: {
                id: updated.id,
                username: updated.username,
                displayName: updated.displayName,
                email: updated.email,
                isPlaceholderEmail: updated.isPlaceholderEmail,
                role: updated.role
            }
        });
    } catch (error) {
        console.error('更新个人资料失败:', error);
        return res.status(500).json({
            success: false,
            message: '更新个人资料失败'
        });
    }
});

// 自助修改密码（可选同时踢出其他所有已登录设备）
router.post('/change-password', async (req, res) => {
    try {
        const {currentPassword, newPassword, revokeOtherSessions = true} = req.body || {};

        if (typeof newPassword !== 'string' || newPassword.length < 6) {
            return res.status(400).json({
                success: false,
                message: '新密码长度至少为 6 位'
            });
        }

        const hasExistingPassword = await usersDb.hasCredentialPassword(req.user.id);
        if (hasExistingPassword) {
            if (typeof currentPassword !== 'string' || !currentPassword) {
                return res.status(400).json({
                    success: false,
                    message: '请输入当前密码'
                });
            }
            const valid = await usersDb.verifyUserPassword(req.user.id, currentPassword);
            if (!valid) {
                return res.status(403).json({
                    success: false,
                    message: '当前密码错误'
                });
            }
        }

        await usersDb.updateUser(req.user.id, {
            password: newPassword,
            revokeSessions: Boolean(revokeOtherSessions),
            preserveSessionId: revokeOtherSessions ? req.authSession.id : undefined
        });

        return res.json({
            success: true,
            message: revokeOtherSessions ? '密码已修改，其他设备已下线' : '密码已修改'
        });
    } catch (error) {
        console.error('修改密码失败:', error);
        return res.status(500).json({
            success: false,
            message: '修改密码失败'
        });
    }
});

// 获取当前账号在所有端的在线设备列表
router.get('/sessions', async (req, res) => {
    try {
        const sessions = await usersDb.listUserSessions(req.user.id, req.authSession.id);
        return res.json({
            success: true,
            sessions
        });
    } catch (error) {
        console.error('获取登录设备失败:', error);
        return res.status(500).json({
            success: false,
            message: '获取登录设备失败'
        });
    }
});

// 远程踢出单台指定设备
router.delete('/sessions/:sessionId', async (req, res) => {
    try {
        const sessionId = String(req.params.sessionId || '').trim();
        if (!sessionId) {
            return res.status(400).json({
                success: false,
                message: '无效的会话标识'
            });
        }
        const removed = await usersDb.revokeSingleUserSession(req.user.id, sessionId);
        if (!removed) {
            return res.status(404).json({
                success: false,
                message: '未找到该设备会话'
            });
        }
        return res.json({
            success: true,
            revokedCurrent: sessionId === req.authSession.id,
            message: '已下线该设备'
        });
    } catch (error) {
        console.error('踢出设备失败:', error);
        return res.status(500).json({
            success: false,
            message: '踢出设备失败'
        });
    }
});

// 一键退出除当前设备外的所有其他端
router.post('/sessions/revoke-others', async (req, res) => {
    try {
        const count = await usersDb.revokeAllUserSessions(req.user.id, req.authSession.id);
        return res.json({
            success: true,
            revokedCount: count,
            message: count > 0 ? `已下线其他 ${count} 台设备` : '没有其他在线设备'
        });
    } catch (error) {
        console.error('退出其他设备失败:', error);
        return res.status(500).json({
            success: false,
            message: '操作失败'
        });
    }
});

module.exports = router;
