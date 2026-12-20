export const $ = id => document.getElementById(id);
export const api = '/api/courses';
export const outlineUrl = id => '/admin/courses/' + id + '/outline';
export const date = value => new Date(value).toLocaleDateString('sv-SE', {timeZone: 'Asia/Shanghai'});
export const icon = name => `<span class="item-icon"><svg aria-hidden="true"><use href="#icon-${name}"/></svg></span>`;
export const stateLabel = course => course.published
    ? '<span class="badge live">已发布</span>'
    : '<span class="badge">草稿</span>';

export const publicLinks = course => course.published ? `
    <span class="public-links">
        <a class="link" href="/courses/${course.code}" target="_blank" rel="noopener">打开授课页 ↗</a>
        <button class="link" data-copy-course="${course.code}"><span aria-live="polite">复制链接</span></button>
    </span>` : '';

export function notify(text = '', error = false, target = $('status')) {
    target.textContent = text;
    target.classList.toggle('error', error);
}

export function openDialog(id) {
    const dialog = $(id);
    const error = dialog.querySelector('[role=alert]');
    if (error) error.textContent = '';
    dialog.showModal();
}

export async function run(action) {
    const dialog = document.querySelector('dialog[open]');
    const area = dialog || $('workspace');
    if (area.inert) return;
    area.inert = true;
    notify();
    try {
        await action();
    } catch (error) {
        const alert = dialog?.open && dialog.querySelector('[role=alert]');
        notify(error.message, true, alert || $('status'));
    } finally {
        area.inert = false;
    }
}

document.querySelectorAll('dialog').forEach(dialog => {
    dialog.addEventListener('cancel', event => {
        if (dialog.inert) event.preventDefault();
    });
    dialog.querySelectorAll('[data-close]').forEach(btn => btn.onclick = () => dialog.close());
});

export function preview(lessons) {
    const dialog = $('preview');
    let index = 0;

    function show(i) {
        index = i;
        const item = lessons[i];
        $('previewTitle').textContent = item.title;
        $('position').textContent = lessons.length > 1 ? `${i + 1} / ${lessons.length}` : '';
        $('prevLesson').disabled = i === 0;
        $('nextLesson').disabled = i === lessons.length - 1;
        $('prevLesson').hidden = $('nextLesson').hidden = lessons.length === 1;
        const frame = dialog.querySelector('iframe');
        // 每次切换都替换 iframe，避免预览课件进入管理页的后退历史。
        const next = frame.cloneNode(false);
        next.src = api + '/courseware/' + item.id + '/preview';
        frame.replaceWith(next);
    }

    $('prevLesson').onclick = () => show(index - 1);
    $('nextLesson').onclick = () => show(index + 1);
    dialog.onclose = () => dialog.querySelector('iframe').removeAttribute('src');
    show(0);
    dialog.showModal();
}

export async function saveCourse(course, changes) {
    const body = course ? {
        title: course.title, description: course.description, published: course.published,
        coursewareIds: course.lessons.map(item => item.id), updatedAt: course.updatedAt,
        ...changes
    } : changes;
    const result = await apiRequest(course ? api + '/' + course.id : api, {
        method: course ? 'PUT' : 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(body)
    });
    return result.course;
}

export function validateCoursewareFile(file) {
    if (!file || !/\.html?$/i.test(file.name)) throw new Error('请选择 .html 或 .htm 文件');
    if (!file.size) throw new Error('文件内容为空，请选择完整的 HTML 文件');
    if (file.size > 20 * 1024 * 1024) throw new Error('文件超过 20 MB');
}

async function extractHtmlTitle(file) {
    try {
        const head = await file.slice(0, 65536).text();
        const pageTitle = head.match(/<title\b[^>]*>([^<]{1,500})<\/title\s*>/i)?.[1].trim();
        const title = (pageTitle || file.name.replace(/\.html?$/i, '').trim() || '未命名课件').slice(0, 120);
        return title.includes('\0') ? '' : title;
    } catch {
        return '';
    }
}

function replacementHint(used) {
    if (!used.length) return '替换后将原位更新该课件文件，课件编号不变。';
    const liveCount = used.filter(course => course.published).length;
    if (liveCount === used.length) {
        return `已关联 ${used.length} 门已发布课程。替换后仅更新本课件内容，不影响已发布课程的列表、目录顺序与分享链接，立即生效。`;
    }
    if (liveCount > 0) {
        return `已关联 ${used.length} 门课程（含 ${liveCount} 门已发布）。替换后仅更新本课件内容，不影响课程列表、目录顺序与分享链接。`;
    }
    return `已关联 ${used.length} 门草稿课程。替换后仅更新本课件内容，目录顺序不变。`;
}

export function replaceCourseware(file, used, onUpdated) {
    const dialog = $('replaceDialog');
    const zone = $('replaceZone');
    const input = $('replaceInput');
    const submit = $('confirmReplace');
    const alert = dialog.querySelector('[role=alert]');
    let pending = null;
    let pickToken = 0;

    function resetZone() {
        pending = null;
        zone.classList.remove('selected', 'dragging');
        $('replaceZoneTitle').textContent = '拖拽新的 HTML 文件到这里';
        $('replaceZoneAction').textContent = '选择文件';
        $('replaceZoneMeta').textContent = '仅支持单个 .html / .htm 文件，不超过 20 MB';
        $('syncTitle').checked = false;
        $('syncTitleWrap').hidden = true;
        submit.disabled = true;
    }

    function pickFile(candidate) {
        const token = ++pickToken;
        alert.textContent = '';
        try {
            validateCoursewareFile(candidate);
        } catch (error) {
            resetZone();
            alert.textContent = error.message;
            return;
        }
        pending = candidate;
        zone.classList.add('selected');
        $('replaceZoneTitle').textContent = candidate.name;
        $('replaceZoneAction').textContent = '重新选择';
        $('replaceZoneMeta').textContent = `${formatFileSize(candidate.size) || '0 B'} · 点击或拖拽可更换文件`;
        $('syncTitle').checked = false;
        $('syncTitleWrap').hidden = true;
        submit.disabled = false;
        extractHtmlTitle(candidate).then(nextTitle => {
            if (token !== pickToken || !dialog.open || pending !== candidate) return;
            if (nextTitle && nextTitle !== file.title) {
                $('syncTitleText').textContent = nextTitle;
                $('syncTitleWrap').hidden = false;
            }
        });
    }

    $('replaceCurrentTitle').textContent = file.title;
    $('replaceCurrentTitle').title = file.title;
    $('replaceCurrentMeta').textContent = `当前文件：${file.originalName} · ${formatFileSize(file.size)} · 上传于 ${date(file.uploadedAt)}`;
    $('replaceHint').textContent = replacementHint(used);
    input.value = '';
    resetZone();

    zone.onclick = () => input.click();
    input.onchange = event => {
        const candidate = event.target.files[0];
        event.target.value = '';
        if (candidate) pickFile(candidate);
    };
    zone.ondragover = event => {
        event.preventDefault();
        zone.classList.add('dragging');
    };
    zone.ondragleave = () => zone.classList.remove('dragging');
    zone.ondrop = event => {
        event.preventDefault();
        zone.classList.remove('dragging');
        const dropped = [...event.dataTransfer.files];
        if (!dropped.length) return;
        if (dropped.length > 1) {
            resetZone();
            alert.textContent = '单次只能替换一个课件文件，请只拖入 1 份 HTML 文件';
            return;
        }
        pickFile(dropped[0]);
    };
    dialog.onclose = () => {
        pickToken++;
        input.value = '';
        resetZone();
    };
    $('replaceForm').onsubmit = event => {
        event.preventDefault();
        run(async () => {
            if (!pending) throw new Error('请先选择用于替换的 HTML 文件');
            validateCoursewareFile(pending);
            const body = new FormData();
            body.append('file', pending);
            if (!$('syncTitleWrap').hidden && $('syncTitle').checked) {
                body.append('title', $('syncTitleText').textContent);
            }
            submit.textContent = '正在替换…';
            try {
                const data = await apiRequest(api + '/courseware/' + file.id, {method: 'PUT', body});
                dialog.close();
                onUpdated(data.courseware);
                notify(used.length
                    ? `课件「${data.courseware.title}」已替换，已同步到 ${used.length} 门关联课程。`
                    : `课件「${data.courseware.title}」已替换。`);
            } finally {
                submit.textContent = '确认替换';
            }
        });
    };
    openDialog('replaceDialog');
}

export function confirmVisibility(course, changed = false) {
    if (course.published) {
        return confirm(`确认${changed ? '保存目录并' : ''}下架「${course.title}」？下架后仅管理员可见。`);
    }
    return confirm(`确认${changed ? '保存目录并' : ''}发布「${course.title}」？发布后任何人都可以查看。`);
}
