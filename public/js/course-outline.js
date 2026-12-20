import {
    $,
    api,
    confirmVisibility,
    notify,
    openDialog,
    preview,
    publicLinks,
    replaceCourseware,
    run,
    saveCourse,
    stateLabel
} from './course-admin-common.js?v=7';

export function initOutline(course, files, courses = [course]) {
    const outline = course.lessons.map(lesson => lesson.id);
    const list = $('outline');
    const shelf = $('shelf');
    const pending = new Set();
    $('outlinePage').hidden = false;
    $('outlineTitle').textContent = course.title;
    document.title = course.title + ' · 编排目录';

    const dirty = () => outline.length !== course.lessons.length ||
        outline.some((id, i) => course.lessons[i].id !== id);

    function updateSelection() {
        $('shelfCount').textContent = `已选 ${pending.size} 份`;
        $('confirmShelf').disabled = !pending.size;
    }

    function renderShelf() {
        const query = $('shelfSearch').value.trim().toLowerCase();
        const added = new Set(outline);
        const matching = files.filter(f => (f.title + ' ' + f.originalName).toLowerCase().includes(query));
        shelf.innerHTML = matching.map(item => `
            <li class="row-line" data-id="${item.id}">
                <label class="row-line grow">
                    <input type="checkbox" ${added.has(item.id) ? 'disabled checked' : pending.has(item.id) ? 'checked' : ''}>
                    <span class="grow">
                        <strong>${escapeHtml(item.title)}</strong>
                        <small>${escapeHtml(item.originalName)}</small>
                    </span>
                </label>
                ${added.has(item.id) ? '<span class="badge live">已添加</span>' : ''}
                <button data-action="preview">预览</button>
            </li>`).join('') || `<li class="empty">${query ? '没有匹配的课件' : '请先上传课件，然后刷新课件库。'}</li>`;
        updateSelection();
    }

    function render() {
        const changed = dirty();
        const index = new Map(files.map(f => [f.id, f]));
        $('state').innerHTML = stateLabel(course) + publicLinks(course);
        $('changeState').textContent = changed ? '目录未保存' : '';
        $('lessonCount').textContent = outline.length + ' 课';
        $('sortHint').hidden = outline.length < 2;
        $('saveCourse').disabled = !changed;
        $('saveCourse').textContent = changed && course.published ? '保存并更新' : '保存目录';
        $('previewOutline').disabled = !outline.length;
        $('publish').textContent = course.published ? '下架' : '发布';
        $('publish').disabled = !course.published && !outline.length;
        list.innerHTML = outline.map((id, i) => {
            const item = index.get(id);
            return `
            <li class="row-line" data-id="${id}" draggable="true">
                <span class="grip" aria-hidden="true">⠿</span>
                <span class="number">${i + 1}</span>
                <strong class="grow">${escapeHtml(item?.title || '课件已被删除，请移除')}</strong>
                ${item ? `<button data-action="replace" aria-label="替换第 ${i + 1} 课课件文件">替换<span>文件</span></button>` : ''}
                <button data-action="up" aria-label="上移第 ${i + 1} 课" ${i === 0 ? 'disabled' : ''}>↑</button>
                <button data-action="down" aria-label="下移第 ${i + 1} 课" ${i === outline.length - 1 ? 'disabled' : ''}>↓</button>
                <button data-action="remove">移除</button>
            </li>`;
        }).join('') || '<li class="empty">目录为空，点击「添加课件」选择课程内容。</li>';
    }

    function move(from, to) {
        if (from === to || from < 0 || to < 0 || to >= outline.length) return;
        const [id] = outline.splice(from, 1);
        outline.splice(to, 0, id);
        notify();
        render();
    }

    let dragging = null;

    function clearDrop() {
        list.querySelectorAll('.above, .below').forEach(row => row.classList.remove('above', 'below'));
    }

    list.ondragstart = event => {
        dragging = event.target.closest('li[data-id]');
        if (!dragging) return;
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', dragging.dataset.id);
        dragging.classList.add('moving');
    };
    list.ondragover = event => {
        const row = event.target.closest('li[data-id]');
        if (!dragging || !row) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        clearDrop();
        if (row !== dragging) row.classList.add(outline.indexOf(dragging.dataset.id) < outline.indexOf(row.dataset.id) ? 'below' : 'above');
    };
    list.ondrop = event => {
        event.preventDefault();
        const row = event.target.closest('li[data-id]');
        if (dragging && row) move(outline.indexOf(dragging.dataset.id), outline.indexOf(row.dataset.id));
        dragging = null;
    };
    list.ondragend = () => {
        list.querySelector('.moving')?.classList.remove('moving');
        dragging = null;
        clearDrop();
    };
    list.onclick = event => {
        const action = event.target.closest('button')?.dataset.action;
        if (!action) return;
        const id = event.target.closest('li').dataset.id;
        const i = outline.indexOf(id);
        if (action === 'replace') {
            const file = files.find(item => item.id === id);
            if (!file) return;
            const used = courses.filter(c => c.lessons.some(lesson => lesson.id === id));
            replaceCourseware(file, used, updated => {
                files = files.map(item => item.id === updated.id ? updated : item);
                for (const c of courses) {
                    for (const lesson of c.lessons) {
                        if (lesson.id === updated.id) lesson.title = updated.title;
                    }
                }
                render();
            });
            return;
        }
        if (action === 'remove') {
            outline.splice(i, 1);
            notify();
            render();
        } else {
            move(i, i + (action === 'up' ? -1 : 1));
        }
    };
    $('openShelf').onclick = () => {
        pending.clear();
        $('shelfSearch').value = '';
        renderShelf();
        openDialog('shelfDialog');
        shelf.scrollTop = 0;
    };
    shelf.onchange = event => {
        const id = event.target.closest('li').dataset.id;
        if (event.target.checked) pending.add(id);
        else pending.delete(id);
        updateSelection();
    };
    shelf.onclick = event => {
        if (event.target.dataset.action !== 'preview') return;
        const id = event.target.closest('li').dataset.id;
        preview([files.find(file => file.id === id)]);
    };
    $('confirmShelf').onclick = () => {
        outline.push(...pending);
        $('shelfDialog').close();
        notify();
        render();
    };
    $('shelfSearch').oninput = renderShelf;
    $('refreshShelf').onclick = () => run(async () => {
        const data = await apiRequest(api + '/manage');
        files = data.courseware;
        courses = data.courses;
        const available = new Set(files.map(file => file.id));
        for (const id of pending) {
            if (!available.has(id)) pending.delete(id);
        }
        $('shelfDialog').querySelector('[role=alert]').textContent = '';
        renderShelf();
        render();
    });
    $('previewOutline').onclick = () => {
        const items = outline.map(id => files.find(file => file.id === id));
        if (items.includes(undefined)) return notify('请先移除已被删除的课件。', true);
        preview(items);
    };

    async function persist(published) {
        if (published && !outline.length) throw new Error('已发布课程至少需要一份课件，也可以先下架。');
        course = await saveCourse(course, {published, coursewareIds: outline});
        courses = courses.map(c => c.id === course.id ? course : c);
        render();
        notify(published ? '课程已公开，目录已同步到课程中心。' : '已保存为草稿，仅管理员可见。');
    }

    $('saveCourse').onclick = () => run(() => persist(course.published));
    $('publish').onclick = () => {
        if (confirmVisibility(course, dirty())) run(() => persist(!course.published));
    };
    window.addEventListener('beforeunload', event => {
        if (dirty()) event.preventDefault();
    });
    render();
}
