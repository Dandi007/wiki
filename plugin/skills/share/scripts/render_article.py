#!/usr/bin/env python3
"""将完整 Markdown 分享稿排成 PNG 长图；不允许静默丢图或裁切。"""
import argparse
import base64
import mimetypes
import json
from pathlib import Path
from urllib.parse import unquote, urlsplit

CSS = '''
*{box-sizing:border-box}body{margin:0;background:#e9e6df;color:#24302d;
font-family:"Noto Sans CJK SC","Microsoft YaHei","PingFang SC",sans-serif}
article{width:720px;margin:0 auto;padding:40px 44px;background:#fffdf8;
border-top:12px solid #267567;font-size:26px;line-height:1.85;overflow-wrap:anywhere}
h1{font-size:38px;line-height:1.35;letter-spacing:-.5px;margin:0 0 28px}
h2{font-size:31px;margin:48px 0 20px;padding-top:24px;border-top:1px solid #d8ddd5}
h3{font-size:28px;margin:32px 0 14px}p{margin:16px 0}li{margin:12px 0}
blockquote{margin:24px 0;padding:12px 22px;background:#edf4ef;border-left:4px solid #267567;
font-size:24px;color:#42514b}a{color:#216b60;text-decoration:underline}
pre{padding:20px;background:#eef0eb;border-radius:8px;white-space:pre-wrap;overflow-wrap:anywhere;
font-size:19px;line-height:1.65}code{font-family:"DejaVu Sans Mono",monospace}
img{display:block;max-width:100%;height:auto;margin:24px auto}table{border-collapse:collapse;
width:100%;table-layout:fixed;font-size:20px}td,th{border:1px solid #d8ddd5;padding:12px;text-align:left}
hr{border:0;border-top:1px solid #d8ddd5;margin:32px 0}
'''


def local_image(src, root):
    parts = urlsplit(src)
    if parts.scheme or parts.netloc or parts.query:
        raise ValueError(f'原图需先下载到稿件目录，再用相对路径引用：{src}')
    path = (root / unquote(parts.path)).resolve()
    if not path.is_relative_to(root.resolve()) or not path.is_file():
        raise ValueError(f'图片必须存在且位于稿件目录内：{src}')
    kind = mimetypes.guess_type(path.name)[0]
    if kind not in {'image/png', 'image/jpeg', 'image/webp', 'image/gif'}:
        raise ValueError(f'不支持的图片格式：{src}')
    return f'data:{kind};base64,' + base64.b64encode(path.read_bytes()).decode()


def make_html(text, root):
    from markdown_it import MarkdownIt
    md = MarkdownIt('commonmark', {'html': False}).enable('table')
    tokens = md.parse(text)

    def walk(items):
        for token in items:
            if token.type == 'image':
                token.attrSet('src', local_image(token.attrGet('src'), root))
            if token.children:
                walk(token.children)
    walk(tokens)
    body = md.renderer.render(tokens, md.options, {})
    return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>' + CSS + \
           '</style><body><article>' + body + '</article></body></html>'


# 按真实 DOM 高度分页，段落保持完整，标题与下一块一起移动。
PAGINATE = r"""(limit) => {
    const article = document.querySelector('article');
    const original = article.textContent.replace(/\s/g, '');
    const nodes = Array.from(article.children);
    const groups = []; let group = [];
    for (const node of nodes) {
        group.push(node);
        if (!/^H[1-6]$/.test(node.tagName)) {groups.push(group); group = [];}
    }
    if (group.length) groups.push(group);
    article.replaceChildren();
    const chunks = [];
    for (const items of groups) {
        const oldCount = article.children.length;
        article.append(...items);
        if (article.scrollHeight > limit && oldCount > 0) {
            items.forEach(n => n.remove());
            chunks.push(article.innerHTML);
            article.replaceChildren(...items);
        }
    }
    if (article.children.length) chunks.push(article.innerHTML);
    const combined = chunks.map(s => {const d = document.createElement('div');
        d.innerHTML = s; return d.textContent;}).join('').replace(/\s/g, '');
    if (original !== combined) throw new Error('分页内容与全文不一致');
    return chunks;
}"""


def render_pages(page, output, scale, limit):
    title = page.locator('h1').first.inner_text() if page.locator('h1').count() else '文章分享'
    chunks = page.evaluate(PAGINATE, limit)
    results = []
    for index, chunk in enumerate(chunks, 1):
        page.locator('article').evaluate('(e, html) => e.innerHTML = html', chunk)
        page.locator('article').evaluate("""(e, label) => {
            const f = document.createElement('footer'); f.textContent = label;
            f.style.cssText = 'margin-top:28px;padding-top:16px;border-top:1px solid #d8ddd5;font-size:20px;color:#58655e';
            e.append(f);
        }""", f'{title} · {index} / {len(chunks)}')
        height = page.locator('article').evaluate('(e) => e.scrollHeight')
        if page.evaluate('document.documentElement.scrollWidth > 720'):
            raise ValueError('分页横向溢出，未继续输出')
        target = output.with_name(f'{output.stem}-{index:02d}.png')
        page.locator('article').screenshot(path=str(target))
        results.append({'file': str(target), 'width': 720 * scale, 'height': height * scale})
    output.with_suffix('.pages.json').write_text(json.dumps(results, ensure_ascii=False, indent=2))
    print(f'高清分页完成：{len(results)} 张，文字完整性核验通过，像素宽度 {720 * scale}')


def main():
    from playwright.sync_api import sync_playwright
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--input', required=True, type=Path)
    p.add_argument('--output', required=True, type=Path)
    p.add_argument('--browser', help='可选的 Chrome/Chromium 可执行文件')
    p.add_argument('--max-height', type=int, default=60000)
    p.add_argument('--scale', type=int, choices=[2, 3], default=3)
    p.add_argument('--paged', action='store_true', help='按段落输出高清分页图')
    p.add_argument('--page-height', type=int, default=1800, help='分页目标 CSS 高度；超长段落单独成页')
    args = p.parse_args()
    source = args.input.resolve()
    document = make_html(source.read_text(), source.parent)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.with_suffix('.html').write_text(document)
    with sync_playwright() as pw:
        options = {'executable_path': args.browser} if args.browser else {}
        browser = pw.chromium.launch(**options)
        try:
            page = browser.new_page(viewport={'width': 720, 'height': 1800}, device_scale_factor=args.scale)
            page.route('**/*', lambda route: route.abort())
            page.set_content(document, wait_until='load')
            page.evaluate('document.fonts.ready')
            page.wait_for_function('Array.from(document.images).every(i => i.complete)')
            if page.evaluate('Array.from(document.images).some(i => !i.naturalWidth)'):
                raise SystemExit('原图加载失败；未输出图片')
            if args.paged:
                render_pages(page, args.output, args.scale, args.page_height)
                return
            height = page.locator('article').evaluate('(e) => e.scrollHeight')
            if height > args.max_height:
                raise SystemExit(f'全文高度 {height}px 超限；请按完整章节分成编号稿件分别渲染，不缩小文字或裁切正文')
            if page.evaluate('document.documentElement.scrollWidth > 720'):
                raise SystemExit('正文横向溢出；请处理宽表格/代码后重试')
            page.locator('article').screenshot(path=str(args.output))
            print(f'生成全文长图：{args.output}（{720 * args.scale} × {height * args.scale} 像素）')
        finally:
            browser.close()


if __name__ == '__main__':
    main()
