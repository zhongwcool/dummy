const USER_CACHE_KEY = 'authUserCache';
const CONSOLE_DEFAULT_ROLES = ['admin', 'user', 'guest'];

// 清理历史遗留的 localStorage 明文 JWT Token
try {
    localStorage.removeItem('authToken');
    localStorage.removeItem('authUser');
} catch (error) {
    // ignore storage restrictions
}

let cachedUser = null;

function getUser() {
    if (cachedUser) {
        return cachedUser;
    }
    try {
        cachedUser = JSON.parse(sessionStorage.getItem(USER_CACHE_KEY) || 'null');
        return cachedUser;
    } catch (error) {
        return null;
    }
}

function persistUser(user) {
    if (!user) {
        clearAuth();
        return;
    }
    const prev = getUser() || {};
    cachedUser = {
        id: user.id || prev.id || '',
        username: user.username || prev.username || '',
        displayName: user.displayName || prev.displayName || user.username || '',
        email: user.email !== undefined ? user.email : (prev.email || ''),
        isPlaceholderEmail: Boolean(user.isPlaceholderEmail),
        role: user.role || prev.role || 'member'
    };
    try {
        sessionStorage.setItem(USER_CACHE_KEY, JSON.stringify(cachedUser));
    } catch (error) {
        // ignore storage errors
    }
}

function clearAuth() {
    cachedUser = null;
    try {
        sessionStorage.removeItem(USER_CACHE_KEY);
        localStorage.removeItem('authToken');
        localStorage.removeItem('authUser');
    } catch (error) {
        // ignore storage errors
    }
}

function userRole(user) {
    return (user && user.role) || '';
}

function hasAnyRole(user, roles) {
    return Array.isArray(roles) && roles.indexOf(userRole(user)) !== -1;
}

function isConsoleUser(user) {
    return hasAnyRole(user, CONSOLE_DEFAULT_ROLES);
}

function applyDashboardEntries(user) {
    document.querySelectorAll('[data-roles]').forEach(function (card) {
        const roles = card.getAttribute('data-roles').split(',').map(function (item) {
            return item.trim();
        }).filter(Boolean);
        card.hidden = roles.length > 0 && !hasAnyRole(user, roles);
    });
}

function authHeaders(extra) {
    return extra ? Object.assign({}, extra) : {};
}

function deleteAuthRequestOptions(password) {
    return {
        method: 'DELETE',
        headers: authHeaders({'Content-Type': 'application/json'}),
        body: JSON.stringify({confirmPassword: password})
    };
}

function isPasskeySupportedContext() {
    if (typeof window === 'undefined') {
        return {supported: false, reason: '当前环境不支持 Passkey'};
    }
    const host = (window.location.hostname || '').toLowerCase();
    const isIpLiteral = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':');
    if (isIpLiteral) {
        const portSuffix = window.location.port ? ':' + window.location.port : '';
        return {
            supported: false,
            reason: '当前通过 IP 地址（' + host + '）访问，浏览器安全规范要求必须通过 http://localhost' + portSuffix + ' 或正式 HTTPS 域名访问才能启用系统 Passkey'
        };
    }
    if (!window.isSecureContext && host !== 'localhost') {
        return {
            supported: false,
            reason: '当前为非加密 HTTP 访问，系统 Passkey 仅在 http://localhost 或 https:// 域名下可用'
        };
    }
    if (!window.PublicKeyCredential) {
        return {supported: false, reason: '当前浏览器不支持 WebAuthn / Passkey'};
    }
    return {supported: true, reason: ''};
}

const UNDO_DELETE_MS = 5000;
let pendingUndoDelete = null;
let undoFlushingOnUnload = false;

function ensureUndoToast() {
    let root = document.getElementById('adminUndoToast');
    if (root) {
        return root;
    }

    root = document.createElement('div');
    root.id = 'adminUndoToast';
    root.className = 'admin-undo';
    root.hidden = true;
    root.setAttribute('role', 'status');
    root.setAttribute('aria-live', 'polite');
    root.innerHTML =
        '<div class="admin-undo-card">' +
            '<p class="admin-undo-msg" id="adminUndoMessage"></p>' +
            '<span class="admin-undo-countdown" id="adminUndoCountdown" aria-hidden="true"></span>' +
            '<button type="button" class="btn btn-light btn-sm" data-undo>撤销</button>' +
        '</div>';
    root.querySelector('[data-undo]').addEventListener('click', undoPendingDelete);
    document.body.appendChild(root);
    return root;
}

function showUndoToast(text, seconds) {
    const root = ensureUndoToast();
    const undoBtn = root.querySelector('[data-undo]');
    if (undoBtn) {
        undoBtn.disabled = false;
        undoBtn.textContent = '撤销';
    }
    document.getElementById('adminUndoMessage').textContent = text;
    document.getElementById('adminUndoCountdown').textContent = seconds + 's';
    root.hidden = false;
}

function hideUndoToast() {
    const root = document.getElementById('adminUndoToast');
    if (root) {
        root.hidden = true;
    }
}

function clearUndoTimers(job) {
    if (!job) {
        return;
    }
    if (job.timer) {
        clearTimeout(job.timer);
        job.timer = null;
    }
    if (job.tick) {
        clearInterval(job.tick);
        job.tick = null;
    }
}

function bindUndoPageFlush() {
    if (bindUndoPageFlush.bound) {
        return;
    }
    bindUndoPageFlush.bound = true;
    window.addEventListener('pagehide', function () {
        const job = pendingUndoDelete;
        if (!job) {
            return;
        }
        pendingUndoDelete = null;
        clearUndoTimers(job);
        hideUndoToast();
        undoFlushingOnUnload = true;
        try {
            if (typeof job.commit === 'function') {
                job.commit({unload: true, replaced: false});
            }
        } catch (error) {
            // ignore unload errors
        } finally {
            undoFlushingOnUnload = false;
        }
    });
}

async function flushPendingUndoDelete(context) {
    const job = pendingUndoDelete;
    if (!job) {
        return;
    }
    pendingUndoDelete = null;
    clearUndoTimers(job);
    hideUndoToast();
    try {
        if (typeof job.commit === 'function') {
            await job.commit(context || {unload: false, replaced: false});
        }
    } catch (error) {
        if (typeof job.restore === 'function') {
            job.restore();
        }
        alert(error.message || '删除失败');
    }
}

async function undoPendingDelete() {
    const job = pendingUndoDelete;
    if (!job) {
        return;
    }
    pendingUndoDelete = null;
    clearUndoTimers(job);

    if (typeof job.undo !== 'function') {
        hideUndoToast();
        if (typeof job.restore === 'function') {
            job.restore();
        }
        return;
    }

    const root = document.getElementById('adminUndoToast');
    const undoBtn = root && root.querySelector('[data-undo]');
    if (undoBtn) {
        undoBtn.disabled = true;
        undoBtn.textContent = '撤销中...';
    }
    try {
        await job.undo();
    } catch (error) {
        if (typeof job.onUndoError === 'function') {
            job.onUndoError(error);
        } else {
            alert(error.message || '撤销失败');
        }
    } finally {
        if (!pendingUndoDelete) {
            hideUndoToast();
            if (undoBtn) {
                undoBtn.disabled = false;
                undoBtn.textContent = '撤销';
            }
        }
    }
}

function cancelPendingUndoDelete(targetJob) {
    if (!targetJob || pendingUndoDelete !== targetJob) {
        return false;
    }
    pendingUndoDelete = null;
    clearUndoTimers(targetJob);
    hideUndoToast();
    return true;
}

function scheduleUndoableDelete(options) {
    bindUndoPageFlush();
    return flushPendingUndoDelete({unload: false, replaced: true}).then(function () {
        try {
            if (typeof options.apply === 'function') {
                options.apply();
            }
        } catch (error) {
            alert(error.message || '删除失败');
            return null;
        }

        const startedAt = Date.now();
        const message = options.message || '已删除，5s内可以撤销';
        const job = {
            commit: options.commit,
            restore: options.restore,
            undo: options.undo,
            onUndoError: options.onUndoError,
            timer: null,
            tick: null
        };

        function tick() {
            const remain = Math.max(0, UNDO_DELETE_MS - (Date.now() - startedAt));
            const seconds = Math.max(1, Math.ceil(remain / 1000));
            showUndoToast(message, seconds);
        }

        job.tick = setInterval(tick, 200);
        job.timer = setTimeout(function () {
            if (pendingUndoDelete === job) {
                flushPendingUndoDelete({unload: false, replaced: false});
            }
        }, UNDO_DELETE_MS);
        pendingUndoDelete = job;
        tick();
        return job;
    });
}

function ensurePasswordConfirmModal() {
    let modalEl = document.getElementById('adminPasswordConfirmModal');
    if (modalEl) {
        return modalEl;
    }
    modalEl = document.createElement('div');
    modalEl.id = 'adminPasswordConfirmModal';
    modalEl.className = 'modal fade';
    modalEl.tabIndex = -1;
    modalEl.setAttribute('aria-hidden', 'true');
    modalEl.innerHTML =
        '<div class="modal-dialog modal-dialog-centered modal-sm">' +
        '<div class="modal-content">' +
        '<form id="adminPasswordConfirmForm">' +
        '<div class="modal-header">' +
        '<h2 class="modal-title fs-6">安全验证</h2>' +
        '<button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="关闭"></button>' +
        '</div>' +
        '<div class="modal-body">' +
        '<p class="small text-muted mb-2" id="adminPasswordConfirmHint"></p>' +
        '<input type="password" class="form-control" id="adminPasswordConfirmInput" autocomplete="current-password" placeholder="请输入登录密码" required>' +
        '<div class="text-danger small mt-2" id="adminPasswordConfirmError" style="display:none;"></div>' +
        '</div>' +
        '<div class="modal-footer">' +
        '<button type="button" class="btn btn-outline-secondary btn-sm" data-bs-dismiss="modal">取消</button>' +
        '<button type="submit" class="btn btn-danger btn-sm">确认</button>' +
        '</div>' +
        '</form>' +
        '</div>' +
        '</div>';
    document.body.appendChild(modalEl);
    return modalEl;
}

/**
 * 遮罩密码确认弹窗（替代明文 window.prompt）。
 */
function confirmDelete(hint) {
    const promptText = hint || '请输入登录密码以确认删除';
    if (typeof window.bootstrap === 'undefined' || !window.bootstrap.Modal) {
        const fallback = window.prompt(promptText);
        if (!fallback) {
            return Promise.resolve(null);
        }
        return Promise.resolve(String(fallback));
    }

    return new Promise(function (resolve) {
        const modalEl = ensurePasswordConfirmModal();
        const hintEl = document.getElementById('adminPasswordConfirmHint');
        const inputEl = document.getElementById('adminPasswordConfirmInput');
        const errEl = document.getElementById('adminPasswordConfirmError');
        const formEl = document.getElementById('adminPasswordConfirmForm');

        hintEl.textContent = promptText;
        inputEl.value = '';
        errEl.style.display = 'none';
        errEl.textContent = '';

        let resolved = false;
        let submittedPassword = null;
        const modal = window.bootstrap.Modal.getOrCreateInstance(modalEl);

        function cleanup() {
            formEl.removeEventListener('submit', onSubmit);
            modalEl.removeEventListener('hidden.bs.modal', onHidden);
            modalEl.removeEventListener('shown.bs.modal', onShown);
        }

        function finish(value) {
            if (resolved) {
                return;
            }
            resolved = true;
            cleanup();
            resolve(value);
        }

        function onShown() {
            inputEl.focus();
        }

        function onSubmit(event) {
            event.preventDefault();
            const val = inputEl.value;
            if (!val) {
                errEl.textContent = '请输入密码';
                errEl.style.display = 'block';
                return;
            }
            submittedPassword = val;
            modal.hide();
        }

        function onHidden() {
            inputEl.value = '';
            finish(submittedPassword);
        }

        formEl.addEventListener('submit', onSubmit);
        modalEl.addEventListener('hidden.bs.modal', onHidden);
        modalEl.addEventListener('shown.bs.modal', onShown);
        modal.show();
    });
}

async function logout() {
    try {
        await fetch('/api/auth/sign-out', {
            method: 'POST',
            credentials: 'same-origin',
            headers: {'Content-Type': 'application/json'},
            body: '{}'
        });
    } catch (error) {
        // ignore network errors on logout
    }
    clearAuth();
    location.replace('/admin');
}

async function verifyAuth() {
    try {
        const response = await fetch('/api/account/me', {
            credentials: 'same-origin'
        });
        if (!response.ok) {
            clearAuth();
            return null;
        }
        const data = await response.json();
        if (!data || !data.success || !data.user) {
            clearAuth();
            return null;
        }
        persistUser(data.user);
        return data.user;
    } catch (error) {
        clearAuth();
        return null;
    }
}

async function requireAdminAuth(allowedRoles) {
    const user = await verifyAuth();
    if (!user) {
        location.replace('/admin');
        return null;
    }
    const targetRoles = Array.isArray(allowedRoles) && allowedRoles.length
        ? allowedRoles
        : CONSOLE_DEFAULT_ROLES;

    if (!hasAnyRole(user, targetRoles)) {
        location.replace(isConsoleUser(user) ? '/admin' : '/account');
        return null;
    }
    return user;
}

function fillAuthBar() {
    const root = document.querySelector('.account-menu');
    const user = getUser();
    if (root && user) {
        if (!root.querySelector('.account-menu-trigger')) {
            bindAccountMenu(root);
        }
        const roles = {admin: '系统管理员', user: '内部运营', guest: '受限访客', member: '普通用户'};
        const label = user.displayName?.trim() || user.username || '已登录';
        const role = roles[user.role] || '普通用户';
        const initial = Array.from(label)[0].toUpperCase();
        root.querySelectorAll('.account-avatar').forEach(el => {
            el.textContent = initial;
        });
        root.querySelectorAll('.account-name').forEach(el => {
            el.textContent = label;
            el.title = label;
        });
        root.querySelector('.account-menu-trigger').setAttribute('aria-label', `账户菜单，${label}，${role}`);
        root.querySelector('.account-role').textContent = role;
        const login = root.querySelector('.account-login');
        login.hidden = !user.username || user.username === label;
        login.textContent = login.hidden ? '' : '@' + user.username;
        login.title = login.textContent;
    }
    fillServiceVersion();
}

function bindAccountMenu(root) {
    root.innerHTML = `
        <button type="button" class="account-menu-trigger" aria-expanded="false" aria-controls="accountMenu">
            <span class="account-avatar" aria-hidden="true"></span>
            <span class="account-name" id="currentUser" dir="auto"></span>
            <svg class="account-menu-caret" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
        </button>
        <div class="account-menu-pop" id="accountMenu" role="group" aria-label="账户操作" hidden>
            <div class="account-summary">
                <span class="account-avatar" aria-hidden="true"></span>
                <div class="account-info">
                    <strong class="account-name" dir="auto"></strong>
                    <div class="account-meta">
                        <span class="account-role"></span>
                        <span class="account-login"></span>
                    </div>
                </div>
            </div>
            <a class="account-action" href="/admin/account">
                <svg viewBox="0 0 24 24" aria-hidden="true">
                    <rect x="2.5" y="4" width="17" height="12" rx="2"/>
                    <path d="M6 20h7m-3-4v4"/>
                    <rect x="15" y="9" width="6.5" height="12" rx="1.5" fill="white"/>
                    <path d="M18 18.5h.5"/>
                </svg>
                账号与设备
                <svg class="account-next" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>
            </a>
            <button class="account-action account-logout" type="button" id="logoutBtn">
                <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M10 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5m0-8h11m-5-5 5 5-5 5"/>
                </svg>
                退出登录
            </button>
        </div>`;
    const trigger = root.querySelector('.account-menu-trigger');
    const menu = root.querySelector('.account-menu-pop');
    const actions = [...menu.querySelectorAll('.account-action')];
    if (location.pathname === '/account' || location.pathname === '/admin/account') {
        menu.querySelector('a').href = '#profileForm';
    }

    function setOpen(open) {
        menu.hidden = !open;
        trigger.setAttribute('aria-expanded', String(open));
    }

    trigger.addEventListener('click', () => {
        trigger.focus({preventScroll: true});
        setOpen(menu.hidden);
    });
    menu.querySelector('a').addEventListener('click', () => setOpen(false));
    menu.querySelector('#logoutBtn').addEventListener('click', logout);

    function closeOutside(event) {
        if (!menu.hidden && !root.contains(event.target)) setOpen(false);
    }

    document.addEventListener('click', closeOutside);
    document.addEventListener('focusin', closeOutside);
    root.addEventListener('keydown', event => {
        if (event.key === 'Escape' && !menu.hidden) {
            setOpen(false);
            trigger.focus();
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            setOpen(true);
            const step = event.key === 'ArrowDown' ? 1 : -1;
            const index = actions.indexOf(document.activeElement);
            const next = index < 0 ? (step > 0 ? 0 : -1) : (index + step) % actions.length;
            actions.at(next).focus();
        }
    });
}

let serviceVersionPromise;

function loadServiceVersion() {
    if (!serviceVersionPromise) {
        serviceVersionPromise = fetch('/api/version')
            .then(function (response) {
                if (!response.ok) {
                    throw new Error('version request failed');
                }
                return response.json();
            })
            .catch(function () {
                return null;
            });
    }
    return serviceVersionPromise;
}

function ensureServiceVersionEl() {
    let el = document.querySelector('[data-service-version]');
    if (el) {
        return el;
    }

    const footer = document.createElement('footer');
    footer.className = 'service-footer';
    el = document.createElement('p');
    el.className = 'service-version';
    el.setAttribute('data-service-version', '');
    footer.appendChild(el);
    document.body.appendChild(footer);
    return el;
}

function fillServiceVersion() {
    const el = ensureServiceVersionEl();
    loadServiceVersion().then(function (data) {
        if (!data || !data.display) {
            return;
        }
        el.textContent = data.display;
        if (data.commitFull) {
            el.title = data.commitFull;
        }
    });
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', fillServiceVersion);
} else {
    fillServiceVersion();
}

async function apiRequest(url, options) {
    const isUnloadRequest = undoFlushingOnUnload;
    const opts = Object.assign({credentials: 'same-origin'}, options || {});
    if (isUnloadRequest && opts.keepalive === undefined) {
        opts.keepalive = true;
    }
    const response = await fetch(url, opts);
    let data = {};
    try {
        data = await response.json();
    } catch (error) {
        data = {};
    }

    if (response.status === 401) {
        clearAuth();
        if (!isUnloadRequest) {
            location.replace('/admin');
        }
        throw new Error(data.message || '登录已过期，请重新登录');
    }

    if (!response.ok) {
        const err = new Error(data.error || data.message || '请求失败');
        err.status = response.status;
        throw err;
    }

    return data;
}

function escapeHtml(text) {
    return String(text == null ? '' : text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function formatFileSize(bytes) {
    if (!bytes) {
        return '';
    }

    const units = ['B', 'KB', 'MB', 'GB'];
    let size = bytes;
    let unitIndex = 0;
    while (size >= 1024 && unitIndex < units.length - 1) {
        size /= 1024;
        unitIndex++;
    }
    return `${size.toFixed(2)} ${units[unitIndex]}`;
}

function formatDescription(text) {
    return escapeHtml(text || '').replace(/\n/g, '<br>');
}
