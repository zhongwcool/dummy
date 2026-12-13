// 每一课单独记录。同一课件被几门课程引用时，完成状态互不影响。
const prefix = 'course-progress:v1:';

export function courseProgress(courseId, lessonIds) {
    const key = id => prefix + courseId + ':' + id;
    const completed = new Set();
    let persistent = true;

    function refresh() {
        if (!persistent) return;
        try {
            for (const id of lessonIds) {
                if (localStorage.getItem(key(id)) === '1') completed.add(id);
                else completed.delete(id);
            }
        } catch {
            persistent = false;
        }
    }

    function mark(id, done) {
        if (done) completed.add(id);
        else completed.delete(id);
        if (!persistent) return;
        try {
            if (done) localStorage.setItem(key(id), '1');
            else localStorage.removeItem(key(id));
        } catch {
            // 浏览器禁用存储或空间不足时，仍允许在当前页面使用完成标记。
            persistent = false;
        }
    }

    function startIndex(requestedId) {
        const requested = lessonIds.indexOf(requestedId);
        if (requested !== -1) return requested;
        const next = lessonIds.findIndex(id => !completed.has(id));
        return next === -1 ? 0 : next;
    }

    refresh();
    return {
        completed, mark, startIndex, refresh, get persistent() {
            return persistent;
        }
    };
}

// 其他标签页修改进度或浏览器从后退缓存恢复时，只更新标记，不打断授课。
export function onProgressChange(update) {
    window.addEventListener('storage', event => {
        if (event.key === null || event.key.startsWith(prefix)) update();
    });
    window.addEventListener('pageshow', event => {
        if (event.persisted) update();
    });
}
