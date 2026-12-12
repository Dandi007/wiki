"""图片排版与匿名下载校验的离线回归；不写 Wiki、不上传云端。"""
import hashlib
import os
import struct
from http.server import BaseHTTPRequestHandler, HTTPServer
import importlib.util
from pathlib import Path
import tempfile
import threading
import unittest


def module(name):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(name + '.py'))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


render = module('render_article')
publish = module('publish_images')


class ToolsTests(unittest.TestCase):
    def test_full_text_and_untrusted_html(self):
        text = '# 核心总结\n\n观点。\n\n## 原文\n\n保留原文结尾。\n\n<script>alert(1)</script>'
        output = render.make_html(text, Path('.'))
        self.assertIn('保留原文结尾。', output)
        self.assertNotIn('<script>', output)
        self.assertIn('&lt;script&gt;', output)

    def test_missing_remote_and_outside_images_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for path in ['missing.png', 'https://example.com/a.png', '../outside.png']:
                with self.subTest(path=path), self.assertRaises(ValueError):
                    render.local_image(path, root)

    def test_local_image_embedded(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'image.png').write_bytes(b'\x89PNG\r\n\x1a\nexample')
            self.assertIn('data:image/png;base64,', render.make_html('![图](image.png)', root))

    def test_public_download_verified_without_credentials(self):
        payload = b'\x89PNG\r\n\x1a\nexample'
        seen = []
        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                seen.append(dict(self.headers))
                self.send_response(200)
                self.send_header('Content-Type', 'image/png')
                self.end_headers()
                self.wfile.write(payload)
            def log_message(self, *args):
                pass
        server = HTTPServer(('127.0.0.1', 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            url = f'http://127.0.0.1:{server.server_port}/test.png'
            publish.public_verify(url, hashlib.sha256(payload).hexdigest(), len(payload))
            with self.assertRaises(ValueError):
                publish.public_verify(url, 'incorrect', len(payload))
            for headers in seen:
                self.assertFalse(any(k.lower() in {'authorization', 'cookie'} for k in headers))
        finally:
            server.shutdown()
            thread.join()
            server.server_close()


@unittest.skipUnless(os.environ.get('ARTICLE_BROWSER'), '设置 ARTICLE_BROWSER 运行真实浏览器分页验收')
class PaginationTests(unittest.TestCase):
    def test_text_heading_and_pixel_dimensions(self):
        from playwright.sync_api import sync_playwright
        with tempfile.TemporaryDirectory() as directory, sync_playwright() as pw:
            root = Path(directory)
            browser = pw.chromium.launch(executable_path=os.environ['ARTICLE_BROWSER'])
            try:
                page = browser.new_page(viewport={'width':720,'height':1800}, device_scale_factor=3)
                text = '# 测试文章\n\n' + '\n\n'.join('## 章节'+str(i)+'\n\n'+('完整段落内容。'*60) for i in range(4))
                doc = render.make_html(text, root)
                page.set_content(doc)
                chunks = page.evaluate(render.PAGINATE, 1200)
                self.assertGreater(len(chunks), 1)
                self.assertTrue(all(not chunk.rstrip().endswith('</h2>') for chunk in chunks))
                page.set_content(doc)
                render.render_pages(page, root/'image.png', 3, 1200)
                files = sorted(root.glob('image-*.png'))
                self.assertEqual(len(files), len(chunks))
                for file in files:
                    width, height = struct.unpack('>II', file.read_bytes()[16:24])
                    self.assertEqual(width, 2160)
                    self.assertGreater(height, 0)
            finally:
                browser.close()


if __name__ == '__main__':
    unittest.main()
