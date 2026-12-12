#!/usr/bin/env python3
"""上传选定 PNG 到既有公开 TOS 桶，并匿名下载核验；不修改 ACL 或 policy。"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
from urllib.parse import quote
from urllib.request import Request, urlopen


def image_digest(path):
    data = path.read_bytes()
    if not data.startswith(b'\x89PNG\r\n\x1a\n'):
        raise ValueError(f'仅接受 PNG 图片：{path}')
    return hashlib.sha256(data).hexdigest(), len(data)


def public_verify(url, digest, size):
    # 不加授权头、Cookie 或签名参数。
    with urlopen(Request(url), timeout=60) as response:
        if response.status != 200 or response.headers.get_content_type() != 'image/png':
            raise ValueError(f'匿名下载状态或类型不正确：{url}')
        actual = hashlib.sha256()
        length = 0
        while chunk := response.read(1024 * 1024):
            length += len(chunk)
            if length > size:
                raise ValueError(f'匿名下载长度不匹配：{url}')
            actual.update(chunk)
    if length != size or actual.hexdigest() != digest:
        raise ValueError(f'匿名下载内容不匹配：{url}')


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('images', nargs='+', type=Path)
    p.add_argument('--bucket', required=True)
    p.add_argument('--region', required=True)
    p.add_argument('--prefix', required=True, help='本任务独立前缀，如 article-share/<随机标识>')
    p.add_argument('--receipt', required=True, type=Path)
    args = p.parse_args()
    if not re.fullmatch(r'[a-z0-9][a-z0-9-]+', args.bucket) or not re.fullmatch(r'[a-z0-9-]+', args.region):
        raise SystemExit('bucket/region 格式不正确')
    if not re.fullmatch(r'article-share/[a-zA-Z0-9_-]+', args.prefix):
        raise SystemExit('前缀必须为 article-share/<任务标识>')
    files = [(path, *image_digest(path)) for path in args.images]
    ak = os.environ.get('VOLCENGINE_ACCESS_KEY') or os.environ.get('VOLC_ACCESSKEY')
    sk = os.environ.get('VOLCENGINE_SECRET_KEY') or os.environ.get('VOLC_SECRETKEY')
    if not ak or not sk:
        raise SystemExit('缺少 TOS 凭证环境变量；按 volcengine 的凭证入口加载，禁止打印密钥')
    import tos
    client = tos.TosClientV2(ak, sk, f'tos-{args.region}.volces.com', args.region)
    receipt = {'bucket': args.bucket, 'prefix': args.prefix, 'images': []}
    args.receipt.parent.mkdir(parents=True, exist_ok=True)
    for index, (path, digest, size) in enumerate(files, 1):
        key = f'{args.prefix}/{index:02d}-{digest}.png'
        url = f'https://{args.bucket}.tos-{args.region}.volces.com/{quote(key)}'
        entry = {'key': key, 'url': url, 'sha256': digest, 'bytes': size, 'verified': False}
        receipt['images'].append(entry)
        # 内容哈希对象名使重试幂等，同 key 只对应同内容。
        client.put_object_from_file(args.bucket, key, str(path), content_type='image/png',
                                    content_disposition=f'attachment; filename="article-{index:02d}.png"')
        args.receipt.write_text(json.dumps(receipt, ensure_ascii=False, indent=2) + '\n')
        public_verify(url, digest, size)
        entry['verified'] = True
        args.receipt.write_text(json.dumps(receipt, ensure_ascii=False, indent=2) + '\n')
        print(f'匿名下载验证通过：{url}')


if __name__ == '__main__':
    main()
