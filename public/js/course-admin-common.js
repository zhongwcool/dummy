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

export function confirmVisibility(course, changed = false) {
    if (course.published) {
        return confirm(`确认${changed ? '保存目录并' : ''}下架「${course.title}」？下架后仅管理员可见。`);
    }
    return confirm(`确认${changed ? '保存目录并' : ''}发布「${course.title}」？发布后任何人都可以查看。`);
}
