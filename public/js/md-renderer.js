(function (global) {
    'use strict';

    const ALERT_CONFIG = {
        note: {
            label: 'Note',
            icon: '<svg class="octicon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8Zm8-6.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM6.5 7.75A.75.75 0 0 1 7.25 7h1a.75.75 0 0 1 .75.75v2.75h.25a.75.75 0 0 1 0 1.5h-2a.75.75 0 0 1 0-1.5h.25v-2h-.25a.75.75 0 0 1-.75-.75ZM8 6a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z"></path></svg>'
        },
        tip: {
            label: 'Tip',
            icon: '<svg class="octicon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M8 1.5c-2.363 0-4 1.69-4 3.75 0 .984.424 1.625.984 2.304l.214.253c.223.264.47.556.673.848.284.411.537.896.621 1.49a.75.75 0 0 1-1.484.211c-.04-.282-.163-.547-.37-.847a8.456 8.456 0 0 0-.542-.68c-.084-.1-.173-.205-.268-.32C3.201 7.75 2.5 6.766 2.5 5.25 2.5 2.31 4.863 0 8 0s5.5 2.31 5.5 5.25c0 1.516-.701 2.5-1.328 3.259-.095.115-.184.22-.268.319-.207.245-.383.453-.541.681-.208.3-.33.565-.37.847a.751.751 0 0 1-1.485-.212c.084-.593.337-1.078.621-1.489.203-.292.45-.584.673-.848.075-.088.147-.173.213-.253.561-.679.985-1.32.985-2.304 0-2.06-1.637-3.75-4-3.75ZM5.75 12h4.5a.75.75 0 0 1 0 1.5h-4.5a.75.75 0 0 1 0-1.5ZM6 15.25a.75.75 0 0 1 .75-.75h2.5a.75.75 0 0 1 0 1.5h-2.5a.75.75 0 0 1-.75-.75Z"></path></svg>'
        },
        important: {
            label: 'Important',
            icon: '<svg class="octicon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M0 1.75C0 .784.784 0 1.75 0h12.5C15.216 0 16 .784 16 1.75v9.5A1.75 1.75 0 0 1 14.25 13H8.06l-2.573 2.573A1.458 1.458 0 0 1 3 14.543V13H1.75A1.75 1.75 0 0 1 0 11.25Zm1.75-.25a.25.25 0 0 0-.25.25v9.5c0 .138.112.25.25.25h2a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h6.5a.25.25 0 0 0 .25-.25v-9.5a.25.25 0 0 0-.25-.25Zm7 2.25v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 9a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z"></path></svg>'
        },
        warning: {
            label: 'Warning',
            icon: '<svg class="octicon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M6.457 1.047c.659-1.234 2.427-1.234 3.086 0l6.082 11.378A1.75 1.75 0 0 1 14.082 15H1.918a1.75 1.75 0 0 1-1.543-2.575Zm1.763.707a.25.25 0 0 0-.44 0L1.698 13.132a.25.25 0 0 0 .22.368h12.164a.25.25 0 0 0 .22-.368Zm.53 3.996v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 11a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z"></path></svg>'
        },
        caution: {
            label: 'Caution',
            icon: '<svg class="octicon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M4.47.22A.749.749 0 0 1 5 0h6c.199 0 .389.079.53.22l4.25 4.25c.141.14.22.331.22.53v6a.749.749 0 0 1-.22.53l-4.25 4.25A.749.749 0 0 1 11 16H5a.749.749 0 0 1-.53-.22L.22 11.53A.749.749 0 0 1 0 11V5c0-.199.079-.389.22-.53Zm.84 1.28L1.5 5.31v5.38l3.81 3.81h5.38l3.81-3.81V5.31L10.69 1.5ZM8 4a.75.75 0 0 1 .75.75v3.5a.75.75 0 0 1-1.5 0v-3.5A.75.75 0 0 1 8 4Zm0 8a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z"></path></svg>'
        }
    };

    const ANCHOR_ICON = '<svg class="octicon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="m7.775 3.275 1.25-1.25a3.5 3.5 0 1 1 4.95 4.95l-2.5 2.5a3.5 3.5 0 0 1-4.95 0 .751.751 0 0 1 .018-1.042.751.751 0 0 1 1.042-.018 1.998 1.998 0 0 0 2.83 0l2.5-2.5a2.002 2.002 0 0 0-2.83-2.83l-1.25 1.25a.751.751 0 0 1-1.042-.018.751.751 0 0 1-.018-1.042Zm-4.69 9.64a1.998 1.998 0 0 0 2.83 0l1.25-1.25a.751.751 0 0 1 1.042.018.751.751 0 0 1 .018 1.042l-1.25 1.25a3.5 3.5 0 1 1-4.95-4.95l2.5-2.5a3.5 3.5 0 0 1 4.95 0 .751.751 0 0 1-.018 1.042.751.751 0 0 1-1.042.018 1.998 1.998 0 0 0-2.83 0l-2.5 2.5a1.998 1.998 0 0 0 0 2.83Z"></path></svg>';
    const COPY_ICON = '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path fill="currentColor" d="M0 6.75C0 5.784.784 5 1.75 5h1.5a.75.75 0 0 1 0 1.5h-1.5a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h7.5a.25.25 0 0 0 .25-.25v-1.5a.75.75 0 0 1 1.5 0v1.5A1.75 1.75 0 0 1 9.25 16h-7.5A1.75 1.75 0 0 1 0 14.25Z"></path><path fill="currentColor" d="M5 1.75C5 .784 5.784 0 6.75 0h7.5C15.216 0 16 .784 16 1.75v7.5A1.75 1.75 0 0 1 14.25 11h-7.5A1.75 1.75 0 0 1 5 9.25Zm1.75-.25a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h7.5a.25.25 0 0 0 .25-.25v-7.5a.25.25 0 0 0-.25-.25Z"></path></svg>';
    const CHECK_ICON = '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path fill="currentColor" d="M13.78 4.22a.75.75 0 0 1 0 1.06l-7.25 7.25a.75.75 0 0 1-1.06 0L2.22 9.28a.751.751 0 0 1 .018-1.042.751.751 0 0 1 1.042-.018L6 10.94l6.72-6.72a.75.75 0 0 1 1.06 0Z"></path></svg>';

    let mermaidLoadPromise = null;
    let mermaidRenderSeq = 0;

    function escapeHtml(text) {
        return String(text == null ? '' : text)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    async function copyText(text) {
        if (!text) return false;
        if (navigator.clipboard && window.isSecureContext) {
            try {
                await navigator.clipboard.writeText(text);
                return true;
            } catch (_) {
                // fallback below
            }
        }

        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.top = '-9999px';
        textarea.style.left = '-9999px';
        document.body.appendChild(textarea);
        textarea.focus();
        textarea.select();
        textarea.setSelectionRange(0, textarea.value.length);

        let ok = false;
        try {
            ok = document.execCommand('copy');
        } catch (_) {
            ok = false;
        }
        document.body.removeChild(textarea);
        return ok;
    }

    /**
     * 解析 YAML Frontmatter（仅顶部 --- ... ---），输出 GitHub 风格元数据表。
     */
    function extractFrontmatter(source) {
        const normalized = String(source || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
        if (!normalized.startsWith('---\n')) {
            return {frontmatter: null, body: normalized};
        }
        const match = normalized.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
        if (!match) {
            return {frontmatter: null, body: normalized};
        }

        const entries = [];
        const rawLines = match[1].split('\n');
        let current = null;
        for (const line of rawLines) {
            if (!line.trim() || line.trim().startsWith('#')) continue;
            const kv = line.match(/^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/);
            if (kv) {
                current = {
                    key: kv[1].trim(),
                    value: kv[2].trim().replace(/^["']|["']$/g, '')
                };
                entries.push(current);
            } else if (current && /^\s*-\s+(.+)$/.test(line)) {
                const item = line.replace(/^\s*-\s+/, '').trim().replace(/^["']|["']$/g, '');
                current.value = current.value ? `${current.value}, ${item}` : item;
            }
        }

        if (!entries.length) {
            return {frontmatter: null, body: normalized};
        }
        return {
            frontmatter: entries,
            body: normalized.slice(match[0].length)
        };
    }

    function renderFrontmatterTable(entries) {
        if (!entries || !entries.length) return '';
        const heads = entries.map((e) => `<th>${escapeHtml(e.key)}</th>`).join('');
        const cells = entries.map((e) => `<td>${escapeHtml(e.value || '-')}</td>`).join('');
        return `<div class="md-frontmatter"><div class="md-table-scroll"><table><thead><tr>${heads}</tr></thead><tbody><tr>${cells}</tr></tbody></table></div></div>`;
    }

    /**
     * 拆分代码块与非代码块，避免对围栏代码内的数学/脚注误处理。
     */
    function splitCodeFences(text) {
        const lines = text.split('\n');
        const segments = [];
        let buf = [];
        let inFence = false;
        let fenceMarker = '';
        let fenceLang = '';

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (!inFence) {
                const open = line.match(/^(\s*)(`{3,}|~{3,})([^\n]*)$/);
                if (open) {
                    if (buf.length) {
                        segments.push({type: 'text', content: buf.join('\n')});
                        buf = [];
                    }
                    inFence = true;
                    fenceMarker = open[2];
                    fenceLang = (open[3] || '').trim().split(/\s+/)[0].toLowerCase();
                    buf.push(line);
                    continue;
                }
                buf.push(line);
            } else {
                buf.push(line);
                const closeRe = new RegExp(`^\\s*${fenceMarker[0]}{${fenceMarker.length},}\\s*$`);
                if (closeRe.test(line)) {
                    segments.push({type: 'fence', lang: fenceLang, content: buf.join('\n')});
                    buf = [];
                    inFence = false;
                    fenceMarker = '';
                    fenceLang = '';
                }
            }
        }
        if (buf.length) {
            segments.push({type: inFence ? 'fence' : 'text', lang: fenceLang, content: buf.join('\n')});
        }
        return segments;
    }

    /**
     * 提取 GFM Footnotes 定义（[^id]: ...）并替换为文末渲染所需的引用占位。
     */
    function processFootnotes(text) {
        const segments = splitCodeFences(text);
        const defs = new Map();

        // 第一遍：从非代码段提取脚注定义
        const cleanedSegments = segments.map((seg) => {
            if (seg.type !== 'text') return seg;
            const lines = seg.content.split('\n');
            const out = [];
            for (let i = 0; i < lines.length; i++) {
                const defMatch = lines[i].match(/^\[\^([^\]]+)\]:\s*(.*)$/);
                if (defMatch) {
                    const id = defMatch[1].trim();
                    const defLines = [defMatch[2]];
                    while (i + 1 < lines.length && (/^(?: {2,4}|\t)/.test(lines[i + 1]) || lines[i + 1].trim() === '')) {
                        if (lines[i + 1].trim() === '') {
                            // 仅当后续还有缩进延续行时才并入该脚注
                            if (i + 2 < lines.length && /^(?: {2,4}|\t)/.test(lines[i + 2])) {
                                defLines.push('');
                                i += 1;
                                continue;
                            }
                            break;
                        }
                        defLines.push(lines[i + 1].replace(/^(?: {1,4}|\t)/, ''));
                        i += 1;
                    }
                    defs.set(id, defLines.join('\n').trim());
                } else {
                    out.push(lines[i]);
                }
            }
            return {type: 'text', content: out.join('\n')};
        });

        if (!defs.size) {
            return {text, footnotes: []};
        }

        // 第二遍：替换正文中的 [^id] 引用（跳过行内代码）
        const order = [];
        const refCounts = new Map();
        const finalText = cleanedSegments.map((seg) => {
            if (seg.type !== 'text') return seg.content;
            return replaceOutsideInlineCode(seg.content, (chunk) => {
                return chunk.replace(/\[\^([^\]]+)\]/g, (full, rawId) => {
                    const id = rawId.trim();
                    if (!defs.has(id)) return full;
                    let idx = order.indexOf(id);
                    if (idx === -1) {
                        order.push(id);
                        idx = order.length - 1;
                    }
                    const count = (refCounts.get(id) || 0) + 1;
                    refCounts.set(id, count);
                    const safeId = encodeSlug(id);
                    const refId = count === 1 ? `fnref-${safeId}` : `fnref-${safeId}-${count}`;
                    return `<sup id="${refId}" class="footnote-ref-wrap"><a href="#fn-${safeId}" class="footnote-ref">[${idx + 1}]</a></sup>`;
                });
            });
        }).join('\n');

        const footnotes = order.map((id, i) => ({
            num: i + 1,
            id,
            safeId: encodeSlug(id),
            content: defs.get(id),
            refCount: refCounts.get(id) || 1
        }));

        return {text: finalText, footnotes};
    }

    function replaceOutsideInlineCode(text, transform) {
        const parts = text.split(/(`+[^`]*`+)/g);
        return parts.map((part, idx) => (idx % 2 === 1 ? part : transform(part))).join('');
    }

    /**
     * 保护 LaTeX 数学公式（```math、$$...$$、$...$），防止被 Markdown 语法改写。
     */
    function protectMath(text) {
        const tokens = [];
        const addToken = (expr, display) => {
            const idx = tokens.length;
            tokens.push({expr: expr.trim(), display});
            return display ? `\n\n<!--MD_MATH_TOKEN_${idx}-->\n\n` : `<!--MD_MATH_TOKEN_${idx}-->`;
        };

        const segments = splitCodeFences(text);
        const processed = segments.map((seg) => {
            if (seg.type === 'fence') {
                if (seg.lang === 'math' || seg.lang === 'latex') {
                    const lines = seg.content.split('\n');
                    const inner = lines.slice(1, lines.length > 1 ? -1 : lines.length).join('\n');
                    return addToken(inner, true);
                }
                return seg.content;
            }

            // 块级公式 $$ ... $$
            let chunk = seg.content.replace(/(^|\n)\$\$\s*\n([\s\S]*?)\n\$\$(?=\n|$)/g, (_, lead, expr) => {
                return `${lead}${addToken(expr, true)}`;
            });

            chunk = replaceOutsideInlineCode(chunk, (part) => {
                // 单行 $$...$$
                let next = part.replace(/\$\$([^\n$]+?)\$\$/g, (_, expr) => addToken(expr, true));
                // 行内 $...$（避免普通价格如 $100）
                next = next.replace(/(^|[^\\$])\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\d)/g, (full, prefix, expr) => {
                    return `${prefix}${addToken(expr, false)}`;
                });
                return next;
            });

            return chunk;
        });

        return {text: processed.join('\n'), mathTokens: tokens};
    }

    function restoreMathHtml(html, mathTokens) {
        if (!mathTokens || !mathTokens.length) return html;
        return html.replace(/(?:<p>)?<!--MD_MATH_TOKEN_(\d+)-->(?:<\/p>)?/g, (full, idxStr) => {
            const item = mathTokens[Number(idxStr)];
            if (!item) return full;
            if (global.katex) {
                try {
                    const rendered = global.katex.renderToString(item.expr, {
                        displayMode: item.display,
                        throwOnError: false,
                        strict: false
                    });
                    return item.display ? `<div class="md-math-block">${rendered}</div>` : rendered;
                } catch (_) {
                    // fallback to raw code
                }
            }
            return item.display
                ? `<pre class="md-math-fallback"><code>${escapeHtml(item.expr)}</code></pre>`
                : `<code>${escapeHtml(item.expr)}</code>`;
        });
    }

    function encodeSlug(text) {
        const cleaned = String(text || '')
            .trim()
            .toLowerCase()
            .replace(/[^\p{L}\p{N}\s_-]+/gu, '')
            .replace(/\s+/g, '-')
            .replace(/-+/g, '-')
            .replace(/^-|-$/g, '');
        return cleaned || 'section';
    }

    function transformGitHubAlerts(root) {
        const blockquotes = Array.from(root.querySelectorAll('blockquote'));
        blockquotes.forEach((bq) => {
            const firstP = bq.querySelector(':scope > p');
            if (!firstP) return;

            const html = firstP.innerHTML.trim();
            const match = html.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:<br\s*\/?>|\s*\n|\s+)?([\s\S]*)$/i);
            if (!match) return;

            const type = match[1].toLowerCase();
            const cfg = ALERT_CONFIG[type];
            if (!cfg) return;

            const restHtml = (match[2] || '').trim();
            const alertDiv = document.createElement('div');
            alertDiv.className = `markdown-alert markdown-alert-${type}`;

            const titleEl = document.createElement('p');
            titleEl.className = 'markdown-alert-title';
            titleEl.innerHTML = `${cfg.icon}<span>${cfg.label}</span>`;
            alertDiv.appendChild(titleEl);

            if (restHtml) {
                const bodyP = document.createElement('p');
                bodyP.innerHTML = restHtml;
                alertDiv.appendChild(bodyP);
            }

            let sibling = firstP.nextSibling;
            while (sibling) {
                const next = sibling.nextSibling;
                alertDiv.appendChild(sibling);
                sibling = next;
            }

            bq.replaceWith(alertDiv);
        });
    }

    function enhanceTaskLists(root) {
        root.querySelectorAll('li > input[type="checkbox"]').forEach((checkbox) => {
            checkbox.disabled = true;
            const li = checkbox.parentElement;
            if (li) {
                li.classList.add('task-list-item');
                if (li.parentElement && (li.parentElement.tagName === 'UL' || li.parentElement.tagName === 'OL')) {
                    li.parentElement.classList.add('contains-task-list');
                }
            }
        });
    }

    function enhanceHeadings(root) {
        const slugCounts = new Map();
        const headings = [];

        root.querySelectorAll('h1, h2, h3, h4, h5, h6').forEach((el) => {
            const text = (el.textContent || '').trim();
            const base = encodeSlug(text);
            const count = slugCounts.get(base) || 0;
            slugCounts.set(base, count + 1);
            const id = count === 0 ? base : `${base}-${count}`;
            el.id = id;
            el.classList.add('md-heading');

            const anchor = document.createElement('a');
            anchor.className = 'md-heading-anchor';
            anchor.href = `#${id}`;
            anchor.setAttribute('aria-label', `定位到标题：${text}`);
            anchor.innerHTML = ANCHOR_ICON;
            el.prepend(anchor);

            headings.push({
                id,
                level: Number(el.tagName.slice(1)),
                text
            });
        });

        return headings;
    }

    function enhanceTables(root) {
        root.querySelectorAll('table').forEach((table) => {
            if (table.closest('.md-table-scroll')) return;
            const wrap = document.createElement('div');
            wrap.className = 'md-table-scroll';
            table.parentNode.insertBefore(wrap, table);
            wrap.appendChild(table);
        });
    }

    function enhanceLinks(root) {
        root.querySelectorAll('a[href]').forEach((a) => {
            const href = a.getAttribute('href') || '';
            if (href.startsWith('#') || a.classList.contains('md-heading-anchor')) {
                return;
            }
            if (/^https?:\/\//i.test(href)) {
                a.setAttribute('target', '_blank');
                a.setAttribute('rel', 'noopener noreferrer');
            }
        });
    }

    function enhanceCodeBlocks(root) {
        const mermaidNodes = [];
        root.querySelectorAll('pre').forEach((pre) => {
            if (pre.closest('.md-code-wrap')) return;
            const code = pre.querySelector('code');
            const className = code ? code.className : '';
            const langMatch = className.match(/language-([A-Za-z0-9_+#.-]+)/);
            const lang = langMatch ? langMatch[1].toLowerCase() : '';

            // Mermaid 图表单独交由 Mermaid 渲染
            if (lang === 'mermaid' && code) {
                const src = code.textContent || '';
                const box = document.createElement('div');
                box.className = 'md-mermaid';
                box.setAttribute('data-mermaid-src', src);
                box.innerHTML = '<div class="md-mermaid-loading">正在渲染 Mermaid 图表...</div>';
                pre.replaceWith(box);
                mermaidNodes.push(box);
                return;
            }

            if (code && global.hljs && !pre.classList.contains('md-math-fallback')) {
                try {
                    if (lang && global.hljs.getLanguage(lang)) {
                        const result = global.hljs.highlight(code.textContent || '', {language: lang});
                        code.innerHTML = result.value;
                        code.classList.add('hljs');
                    } else {
                        global.hljs.highlightElement(code);
                    }
                } catch (_) {
                    // ignore highlight errors
                }
            }

            const wrap = document.createElement('div');
            wrap.className = 'md-code-wrap';
            pre.parentNode.insertBefore(wrap, pre);
            wrap.appendChild(pre);

            const tools = document.createElement('div');
            tools.className = 'md-code-tools';

            if (lang) {
                const badge = document.createElement('span');
                badge.className = 'md-code-lang';
                badge.textContent = lang;
                tools.appendChild(badge);
            }

            const copyBtn = document.createElement('button');
            copyBtn.type = 'button';
            copyBtn.className = 'md-code-copy';
            copyBtn.title = '复制代码';
            copyBtn.setAttribute('aria-label', '复制代码');
            copyBtn.innerHTML = COPY_ICON;
            copyBtn.addEventListener('click', async () => {
                const text = code ? code.textContent : pre.textContent;
                const ok = await copyText(text || '');
                if (ok) {
                    copyBtn.classList.add('copied');
                    copyBtn.innerHTML = CHECK_ICON;
                    setTimeout(() => {
                        copyBtn.classList.remove('copied');
                        copyBtn.innerHTML = COPY_ICON;
                    }, 1800);
                }
            });
            tools.appendChild(copyBtn);
            wrap.appendChild(tools);
        });

        return mermaidNodes;
    }

    function loadMermaid() {
        if (global.mermaid) {
            return Promise.resolve(global.mermaid);
        }
        if (!mermaidLoadPromise) {
            mermaidLoadPromise = new Promise((resolve, reject) => {
                const script = document.createElement('script');
                script.src = 'https://cdn.jsdelivr.net/npm/mermaid@11.4.1/dist/mermaid.min.js';
                script.onload = () => resolve(global.mermaid);
                script.onerror = () => reject(new Error('Mermaid 加载失败'));
                document.head.appendChild(script);
            });
        }
        return mermaidLoadPromise;
    }

    async function renderMermaidNodes(container, theme) {
        const nodes = Array.from(container.querySelectorAll('.md-mermaid[data-mermaid-src]'));
        if (!nodes.length) return;

        try {
            const mermaid = await loadMermaid();
            mermaid.initialize({
                startOnLoad: false,
                securityLevel: 'strict',
                theme: theme === 'dark' ? 'dark' : 'default'
            });

            for (const box of nodes) {
                const src = box.getAttribute('data-mermaid-src') || '';
                const renderId = `md-mermaid-svg-${++mermaidRenderSeq}`;
                try {
                    const result = await mermaid.render(renderId, src);
                    box.innerHTML = result.svg;
                    box.classList.add('md-mermaid-ready');
                } catch (err) {
                    box.innerHTML = `<pre class="md-mermaid-error"><code>${escapeHtml(src)}</code></pre>`;
                }
            }
        } catch (_) {
            nodes.forEach((box) => {
                const src = box.getAttribute('data-mermaid-src') || '';
                box.innerHTML = `<pre><code>${escapeHtml(src)}</code></pre>`;
            });
        }
    }

    function renderMarkdownInto(container, markdownText, options) {
        const opts = options || {};
        const theme = opts.theme === 'dark' ? 'dark' : 'light';

        const {frontmatter, body} = extractFrontmatter(markdownText);
        const {text: withoutFootnotes, footnotes} = processFootnotes(body);
        const {text: safeMathText, mathTokens} = protectMath(withoutFootnotes);

        const markedLib = global.marked;
        let rawHtml = '';
        if (markedLib && typeof markedLib.parse === 'function') {
            rawHtml = markedLib.parse(safeMathText, {
                gfm: true,
                breaks: false
            });
        } else {
            rawHtml = `<pre>${escapeHtml(markdownText)}</pre>`;
        }

        // 拼接脚注区域
        if (footnotes.length && markedLib && typeof markedLib.parse === 'function') {
            const fnItems = footnotes.map((fn) => {
                const fnBody = markedLib.parse(fn.content, {gfm: true, breaks: false}).trim();
                const backLink = `<a href="#fnref-${fn.safeId}" class="footnote-backref" aria-label="返回正文">↩</a>`;
                const withBack = fnBody.endsWith('</p>')
                    ? `${fnBody.slice(0, -4)} ${backLink}</p>`
                    : `${fnBody} ${backLink}`;
                return `<li id="fn-${fn.safeId}">${withBack}</li>`;
            }).join('');
            rawHtml += `<section class="footnotes" data-footnotes><hr><ol>${fnItems}</ol></section>`;
        }

        let html = renderFrontmatterTable(frontmatter) + restoreMathHtml(rawHtml, mathTokens);

        if (global.DOMPurify) {
            html = global.DOMPurify.sanitize(html, {
                USE_PROFILES: {html: true, svg: true, mathMl: true},
                ADD_TAGS: ['input', 'details', 'summary', 'kbd', 'mark'],
                ADD_ATTR: ['target', 'rel', 'align', 'disabled', 'checked', 'type', 'aria-hidden', 'aria-label', 'open', 'colspan', 'rowspan']
            });
        }

        container.innerHTML = html;

        transformGitHubAlerts(container);
        enhanceTaskLists(container);
        const headings = enhanceHeadings(container);
        enhanceTables(container);
        enhanceLinks(container);
        const mermaidNodes = enhanceCodeBlocks(container);

        if (mermaidNodes.length) {
            renderMermaidNodes(container, theme);
        }

        return {headings};
    }

    global.MdRenderer = {
        renderMarkdownInto,
        renderMermaidNodes,
        copyText,
        escapeHtml
    };
})(window);
