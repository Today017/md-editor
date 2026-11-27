// 数式レンダリングと、表セル用の小さなインライン Markdown レンダラ
import katex from 'katex';

const mathCache = new Map<string, string>();

export function renderMath(tex: string, display: boolean): string {
  const key = (display ? 'D:' : 'I:') + tex;
  let html = mathCache.get(key);
  if (html === undefined) {
    try {
      html = katex.renderToString(tex, { displayMode: display, throwOnError: false, output: 'html' });
    } catch (e) {
      html = `<span class="math-error">${escapeHtml(String(e))}</span>`;
    }
    if (mathCache.size > 500) mathCache.clear();
    mathCache.set(key, html);
  }
  return html;
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function safeUrl(url: string): string | null {
  return /^(https?:|mailto:|#|\/|\.)/i.test(url) ? url : null;
}

function renderText(s: string): string {
  let h = escapeHtml(s.replace(/\\\|/g, '|'));
  h = h.replace(/\*\*(.+?)\*\*|__(.+?)__/g, (_m, a, b) => `<strong>${a ?? b}</strong>`);
  h = h.replace(/(^|[^*])\*(?!\s)(.+?)\*/g, (_m, p, a) => `${p}<em>${a}</em>`);
  h = h.replace(/~~(.+?)~~/g, '<del>$1</del>');
  h = h.replace(/\[([^\]]+)\]\(([^)\s]+)[^)]*\)/g, (m, text, url) => {
    const u = safeUrl(url.replace(/&amp;/g, '&'));
    return u ? `<a href="${escapeHtml(u)}" target="_blank" rel="noopener">${text}</a>` : m;
  });
  return h;
}

/** 表のセルなど、1 行分のインライン Markdown を HTML にする */
export function renderInline(src: string): string {
  const parts = src.split(/(`[^`]+`|\$\$[^$]+\$\$|\$[^\s$][^$]*?\$)/g);
  return parts
    .map((p, i) => {
      if (i % 2 === 0) return renderText(p);
      if (p.startsWith('`')) return `<code>${escapeHtml(p.slice(1, -1))}</code>`;
      if (p.startsWith('$$')) return renderMath(p.slice(2, -2), false);
      return renderMath(p.slice(1, -1), false);
    })
    .join('');
}
