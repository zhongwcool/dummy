import {
    $,
    api,
    confirmVisibility,
    date,
    icon,
    notify,
    openDialog,
    outlineUrl,
    preview,
    publicLinks,
    replaceCourseware,
    run,
    saveCourse,
    stateLabel,
    validateCoursewareFile
} from './course-admin-common.js?v=7';
import {initOutline} from './course-outline.js?v=7';
import {enableCourseLinks} from './course-links.js?v=1';

const path = location.pathname.replace(/\/$/, '');
const onCourses = path === '/admin/courses/list';
let courses, files;
let filter = 'all';
const selected = new Set();
let visible = [];

function replaceCourse(updated) {
    courses = [updated, ...courses.filter(c => c.id !== updated.id)];
    if (onCourses) renderCourses();
    else renderFiles();
}

// 只在保存时上传。取消编辑时释放本地预览，保留原文件。
function editArt(id, path) {
    const input = $(id);
    const image = input.parentElement.querySelector('img');
    const clear = input.parentElement.querySelector('button');
    let preview;
    function show(src) {
        if (preview) URL.revokeObjectURL(preview);
        preview = null;
        image.hidden = clear.hidden = !src;
        if (src) image.src = src;
        else image.removeAttribute('src');
    }
    input.value = '';
    show(path);
    input.closest('dialog').addEventListener('close', () => show(''), {once: true});
    clear.onclick = () => {
        input.value = '';
        path = '';
        show('');
    };
    input.onchange = () => {
        const file = input.files[0];
        if (!file) return show(path);
        if (file.size > 1024 * 1024) {
            input.value = '';
            show(path);
            notify('图片不能超过 1 MB', true, input.form.querySelector('[role=alert]'));
            return;
        }
        const url = URL.createObjectURL(file);
        show(url);
        preview = url;
    };
    return async () => {
        const file = input.files[0];
        if (file) {
            const body = new FormData();
            body.append('image', file);
            const result = await apiRequest('/api/image/upload', {method: 'POST', body});
            path = '/images/' + result.filename;
            input.value = '';
            show(path);
        }
        return path || '';
    };
}

function courseDialog(course, initialIds = []) {
    $('courseDialogTitle').textContent = course ? '编辑课程' : '新建课程';
    $('courseTitle').value = course?.title || '';
    $('description').value = course?.description || '';
    $('subject').value = course?.subject || '';
    $('stage').value = course?.stage || '';
    const cover = editArt('courseCover', course?.cover);
    $('courseHint').textContent = course
        ? (course.published ? '修改会同步到已发布的课程。' : '')
        : (initialIds.length ? `将加入已选的 ${initialIds.length} 份课件。` : '') + '课程会先保存为草稿。';
    $('submitCourse').textContent = course ? '保存修改' : '创建并编排课程';
    $('courseForm').onsubmit = event => {
        event.preventDefault();
        run(async () => {
            const fields = {title: $('courseTitle').value.trim(), description: $('description').value.trim()};
            if (!fields.title) throw new Error('请填写课程名称');
            fields.subject = $('subject').value.trim();
            fields.stage = $('stage').value.trim();
            fields.cover = await cover();
            if (!course) fields.coursewareIds = initialIds;
            const saved = await saveCourse(course, fields);
            $('courseDialog').close();
            if (!course) {
                location.assign(outlineUrl(saved.id));
                return;
            }
            replaceCourse(saved);
            notify('课程信息已更新。');
        });
    };
    openDialog('courseDialog');
}

function renderCourses() {
    const query = $('courseSearch').value.trim().toLowerCase();
    const items = courses.filter(c => (filter === 'all' || c.published === (filter === 'published')) &&
        [c.title, c.description, c.subject, c.stage].join(' ').toLowerCase().includes(query));
    $('courseCount').textContent = courses.length + ' 门';
    $('courseList').innerHTML = items.map(c => `
        <li class="record" data-id="${c.id}">
            ${c.cover ? `<img class="course-thumb" alt="" src="${escapeHtml(c.cover)}">` : icon('book')}
            <div class="grow">
                <div class="row-line">
                    <a class="item-title" href="${outlineUrl(c.id)}">${escapeHtml(c.title)}</a>
                    ${stateLabel(c)}
                    <small>${escapeHtml([c.subject, c.stage].filter(Boolean).join(' · '))}</small>
                </div>
                ${c.description ? `<p class="summary">${escapeHtml(c.description)}</p>` : ''}
                <small class="row-line wrap">${c.lessons.length} 个课件 · 更新于 ${date(c.updatedAt)}${publicLinks(c)}</small>
            </div>
            <div class="actions">
                <button data-action="edit">编辑课程</button>
                <a class="btn accent" href="${outlineUrl(c.id)}">编排目录</a>
                <button data-action="preview" ${c.lessons.length ? '' : 'disabled'}>预览</button>
                <button data-action="publish" ${c.lessons.length || c.published ? '' : 'disabled'}>${c.published ? '下架' : '发布'}</button>
                <button data-action="delete" class="danger">删除</button>
            </div>
        </li>`).join('') || (courses.length
        ? '<li class="empty">没有匹配的课程</li>'
        : `<li class="empty">${icon('book')}<h3>还没有课程</h3><button class="primary" data-action="create">创建第一门课程</button></li>`);
}

function initCourses() {
    $('coursePage').hidden = false;
    $('newCourse').onclick = () => courseDialog(null);
    $('courseSearch').oninput = renderCourses;
    $('filters').onclick = event => {
        if (!event.target.dataset.filter) return;
        filter = event.target.dataset.filter;
        for (const button of $('filters').children) {
            button.setAttribute('aria-pressed', String(button.dataset.filter === filter));
        }
        renderCourses();
    };
    $('courseList').onclick = event => {
        const action = event.target.dataset.action;
        if (!action) return;
        if (action === 'create') return courseDialog(null);
        const course = courses.find(c => c.id === event.target.closest('li').dataset.id);
        if (action === 'edit') return courseDialog(course);
        if (action === 'preview') return preview(course.lessons);
        if (action === 'publish' && confirmVisibility(course)) {
            run(async () => {
                replaceCourse(await saveCourse(course, {published: !course.published}));
                notify(course.published ? '课程已下架，已移入草稿。' : '课程已发布到课程中心。');
            });
        }
        if (action === 'delete' && confirm(`确定删除「${course.title}」？课件库中的文件会保留。`)) {
            run(async () => {
                await apiRequest(api + '/' + course.id, {method: 'DELETE'});
                courses = courses.filter(c => c.id !== course.id);
                renderCourses();
                notify('课程已删除。');
            });
        }
    };
    renderCourses();
}

function references(id) {
    return courses.filter(course => course.lessons.some(lesson => lesson.id === id));
}

function updateSelection() {
    $('selection').hidden = !files.length;
    $('selectAll').disabled = !visible.length;
    const checked = visible.filter(file => selected.has(file.id)).length;
    $('selectAll').checked = checked > 0 && checked === visible.length;
    $('selectAll').indeterminate = checked > 0 && checked < visible.length;
    $('selectedCount').textContent = selected.size ? `（${selected.size}）` : '';
    $('clearSelection').hidden = !selected.size;
    $('addSelected').disabled = !selected.size;
}

function renderFiles() {
    const q = $('search').value.trim().toLowerCase();
    visible = files.filter(f => (f.title + ' ' + f.originalName).toLowerCase().includes(q));
    $('libraryCount').textContent = files.length + ' 份';
    $('library').innerHTML = visible.map(f => {
        const count = references(f.id).length;
        const title = escapeHtml(f.title);
        const name = escapeHtml(f.originalName);
        return `<li class="record" data-id="${f.id}">
            <input type="checkbox" aria-label="选择 ${title}" ${selected.has(f.id) ? 'checked' : ''}>
            ${f.cover ? `<img class="course-thumb" alt="" src="${escapeHtml(f.cover)}">` : icon('file')}
            <div class="grow">
                <strong class="item-title" title="${title}">${title}</strong>
                <small class="file-meta">
                    <span class="file-name" title="${name}">${name}</span>
                    <span>· ${formatFileSize(f.size)}</span>
                    <span class="details"><time title="上传日期">${date(f.uploadedAt)}</time> · ${count
            ? `<button class="link" data-action="usage">关联 ${count} 门课程</button>` : '未使用'}</span>
                </small>
            </div>
            <div class="actions" role="group" aria-label="${title}">
                <button data-action="preview">预览</button>
                <button data-action="replace">替换</button>
                <button data-action="edit">编辑</button>
                <button data-action="add" class="accent" aria-label="添加到课程">添加<span>到课程</span></button>
                <button data-action="delete" class="danger">删除</button>
            </div>
        </li>`;
    }).join('') || `<li class="empty">${q ? '没有匹配的课件' : icon('file') + '<h3>还没有课件</h3>上传 HTML 文件后，可在这里管理和预览。'}</li>`;
    updateSelection();
}

function chooseCourse(ids) {
    const picker = $('destination');
    const remaining = course => ids.filter(id => !course.lessons.some(item => item.id === id));
    picker.replaceChildren();
    for (const course of courses) {
        const option = new Option(`${course.published ? '已发布' : '草稿'} · ${course.title}`, course.id);
        option.disabled = !remaining(course).length;
        if (option.disabled) option.text += '（已包含）';
        picker.add(option);
    }
    const available = courses.find(c => remaining(c).length);
    picker.value = available?.id || '';
    picker.disabled = $('confirmAdd').disabled = !available;
    picker.onchange = () => {
        const course = courses.find(c => c.id === picker.value);
        if (!course) {
            $('addHint').textContent = courses.length ? '现有课程均已包含所选课件。' : '还没有课程，可用所选课件新建课程。';
            return;
        }
        const count = remaining(course).length;
        $('addHint').textContent = `将按选择顺序追加 ${count} 份课件到目录末尾。` +
            (count < ids.length ? `已跳过 ${ids.length - count} 份重复课件。` : '') +
            (course.published ? '该课程已发布，确认后立即公开。' : '');
    };
    picker.onchange();
    $('createWithFiles').onclick = () => {
        $('addDialog').close();
        courseDialog(null, ids);
    };
    $('addForm').onsubmit = event => {
        event.preventDefault();
        run(async () => {
            const course = courses.find(c => c.id === picker.value);
            const coursewareIds = course.lessons.map(item => item.id).concat(remaining(course));
            const saved = await saveCourse(course, {coursewareIds});
            $('addDialog').close();
            ids.forEach(id => selected.delete(id));
            replaceCourse(saved);
            notify(`已添加到「${course.title}」。`);
        });
    };
    openDialog('addDialog');
}

function applyUpdatedFile(updated) {
    files = files.map(f => f.id === updated.id ? updated : f)
        .sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt));
    for (const course of courses) {
        for (const lesson of course.lessons) {
            if (lesson.id === updated.id) Object.assign(lesson, updated);
        }
    }
    renderFiles();
}

function editFile(file, used) {
    $('fileForm').reset();
    $('fileTitle').value = file.title;
    $('subtitle').value = file.subtitle || '';
    $('pageCount').value = file.pageCount || '';
    $('fileDescription').value = file.description || '';
    const cover = editArt('fileCover', file.cover);
    const hero = editArt('fileHero', file.hero);
    $('fileHint').textContent = `当前文件为 ${file.originalName}。` +
        (used.length ? `修改会同步到关联的 ${used.length} 门课程，目录顺序不变。` : '');
    $('fileForm').onsubmit = event => {
        event.preventDefault();
        run(async () => {
            const title = $('fileTitle').value.trim();
            if (!title) throw new Error('请填写课件名称');
            const body = new FormData();
            body.append('title', title);
            const replacement = $('replacement').files[0];
            if (replacement) {
                validateCoursewareFile(replacement);
                body.append('file', replacement);
            }
            body.append('subtitle', $('subtitle').value.trim());
            body.append('pageCount', $('pageCount').value);
            body.append('description', $('fileDescription').value.trim());
            body.append('cover', await cover());
            body.append('hero', await hero());
            const data = await apiRequest(api + '/courseware/' + file.id, {method: 'PUT', body});
            $('fileDialog').close();
            applyUpdatedFile(data.courseware);
            notify('课件已更新。');
        });
    };
    openDialog('fileDialog');
}

function fileAction(event) {
    const action = event.target.closest('button')?.dataset.action;
    if (!action) return;
    const file = files.find(f => f.id === event.target.closest('li').dataset.id);
    const used = references(file.id);
    if (action === 'preview') return preview([file]);
    if (action === 'replace') return replaceCourseware(file, used, applyUpdatedFile);
    if (action === 'edit') return editFile(file, used);
    if (action === 'add') return chooseCourse([file.id]);
    if (action === 'usage' || (action === 'delete' && used.length)) {
        $('usageTitle').textContent = action === 'delete' ? '删除前请先从以下课程移除课件' : '关联课程';
        $('references').innerHTML = used.map(c =>
            `<li><a class="row-line" href="${outlineUrl(c.id)}"><strong class="grow">${escapeHtml(c.title)}</strong>${stateLabel(c)} 编排 →</a></li>`
        ).join('');
        openDialog('usage');
        return;
    }
    if (action === 'delete' && confirm(`确定从课件库删除「${file.title}」？`)) {
        run(async () => {
            await apiRequest(api + '/courseware/' + file.id, {method: 'DELETE'});
            files = files.filter(f => f.id !== file.id);
            selected.delete(file.id);
            renderFiles();
            notify('课件已删除。');
        });
    }
}

async function uploadFiles(batch) {
    const status = $('uploadStatus');
    const errors = [];
    $('search').value = '';
    for (const [i, file] of batch.entries()) {
        notify(`正在上传 ${i + 1} / ${batch.length} · ${file.name}`, false, status);
        try {
            validateCoursewareFile(file);
            const body = new FormData();
            body.append('file', file);
            const data = await apiRequest(api + '/courseware', {method: 'POST', body});
            files.unshift(data.courseware);
        } catch (error) {
            errors.push(file.name + ' · ' + error.message);
        }
    }
    renderFiles();
    notify(`已上传 ${batch.length - errors.length} 份课件。` + errors.join('，'), !!errors.length, status);
}

function initFiles() {
    $('filePage').hidden = false;
    const zone = $('uploadZone');
    zone.onclick = () => $('fileInput').click();
    $('fileInput').onchange = event => {
        const batch = [...event.target.files];
        event.target.value = '';
        if (batch.length) run(() => uploadFiles(batch));
    };
    zone.ondragover = event => {
        event.preventDefault();
        zone.classList.add('dragging');
    };
    zone.ondragleave = () => zone.classList.remove('dragging');
    zone.ondrop = event => {
        event.preventDefault();
        zone.classList.remove('dragging');
        const batch = [...event.dataTransfer.files];
        if (batch.length) run(() => uploadFiles(batch));
    };
    $('search').oninput = renderFiles;
    $('library').onclick = fileAction;
    $('library').onchange = event => {
        const id = event.target.closest('li').dataset.id;
        if (event.target.checked) selected.add(id);
        else selected.delete(id);
        updateSelection();
    };
    $('selectAll').onchange = event => {
        for (const file of visible) {
            if (event.target.checked) selected.add(file.id);
            else selected.delete(file.id);
        }
        renderFiles();
    };
    $('clearSelection').onclick = () => {
        selected.clear();
        renderFiles();
    };
    $('addSelected').onclick = () => chooseCourse([...selected]);
    renderFiles();
}

run(async () => {
    if (!await requireAdminAuth(['admin'])) return;
    fillAuthBar();
    enableCourseLinks($('workspace'));
    const data = await apiRequest(api + '/manage');
    courses = data.courses;
    files = data.courseware;
    const editor = path.match(/^\/admin\/courses\/([^/]+)\/outline$/);
    if (editor) {
        const course = courses.find(c => c.id === editor[1]);
        if (!course) {
            $('tabs').hidden = false;
            throw new Error('该课程不存在或已被删除，请返回课程管理。');
        }
        initOutline(course, files, courses);
    } else {
        $('tabs').hidden = false;
        $(onCourses ? 'courseTab' : 'fileTab').setAttribute('aria-current', 'page');
        if (onCourses) initCourses();
        else initFiles();
        window.addEventListener('pageshow', event => {
            if (event.persisted) location.reload();
        });
    }
    $('workspace').hidden = false;
});
