// 总是分享课程首页，避免把后台路径、查询参数或当前选中的课时带入链接。
export function enableCourseLinks(container) {
    container.addEventListener('click', async event => {
        const button = event.target.closest('button[data-copy-course]');
        if (!button) return;
        const url = new URL('/courses/' + button.dataset.copyCourse, location.origin).href;
        try {
            await navigator.clipboard.writeText(url);
        } catch {
            // 局域网通过 HTTP 访问时，浏览器可能不提供 Clipboard API。
            window.prompt('请复制课程链接', url);
            return;
        }
        const label = button.querySelector('span');
        const original = label.textContent;
        if (original === '已复制') return;
        label.textContent = '已复制';
        setTimeout(() => {
            label.textContent = original;
        }, 1800);
    });
}
