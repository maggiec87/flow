#!/usr/bin/env python3
"""把 src/ 下的模板、样式、脚本和 assets/ 图标打包成单文件 index.html。

单文件的意义：线上分享链接带 sharecode 网关，子资源需要 cookie 授权，
老旧/内嵌浏览器丢 cookie 时 CSS/JS 会 403，页面变成无样式裸文本。
全部内联后整页只发一个请求，不再依赖任何子资源。

用法： python build.py
"""
import base64
import io
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
TEMPLATE = os.path.join(ROOT, 'src', 'template.html')
CSS = os.path.join(ROOT, 'src', 'style.css')
JS = os.path.join(ROOT, 'src', 'app.js')
MANIFEST = os.path.join(ROOT, 'manifest.json')
OUT = os.path.join(ROOT, 'index.html')


def read(path):
    with open(path, encoding='utf-8') as f:
        return f.read()


def png_data_uri(path, colors=128, size=None):
    """量化 + 可选缩放，压到适合内联的体积，返回 data URI。

    128 色的 median-cut 配合抖动，渐变看不出色带，体积却只有原图四分之一。
    """
    from PIL import Image
    im = Image.open(path).convert('RGB')
    if size and im.size[0] != size:
        im = im.resize((size, size), Image.LANCZOS)
    q = im.quantize(colors=colors, method=Image.MEDIANCUT, dither=Image.FLOYDSTEINBERG)
    buf = io.BytesIO()
    q.save(buf, 'PNG', optimize=True)
    b64 = base64.b64encode(buf.getvalue()).decode('ascii')
    return 'data:image/png;base64,' + b64


def build_manifest_data_uri():
    """把 manifest 里的图标路径换成 data URI，再整体编成 data URI。

    去掉 start_url / scope：data URI 里没有可解析的基准地址，
    省略后按规范默认取本文档地址，正好是想要的行为。
    """
    mf = json.loads(read(MANIFEST))
    for key in ('start_url', 'scope'):
        mf.pop(key, None)
    # maskable 版多占 30KB，而图形本身居中留白充足，
    # 安卓按 any 图标裁圆角不会有问题，所以内联时省掉这一份。
    mf['icons'] = [i for i in mf.get('icons', []) if 'maskable' not in i.get('purpose', '')]
    for icon in mf.get('icons', []):
        src = icon['src']
        path = os.path.join(ROOT, src)
        if not os.path.exists(path):
            print('  ! 缺少图标 ' + src, file=sys.stderr)
            continue
        icon['src'] = png_data_uri(path, size=int(icon['sizes'].split('x')[0]))
    raw = json.dumps(mf, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    return 'data:application/manifest+json;base64,' + base64.b64encode(raw).decode('ascii')


def main():
    html = read(TEMPLATE)
    css = read(CSS)
    js = read(JS)

    # 内联样式表
    old_css = '<link rel="stylesheet" href="css/style.css">'
    assert old_css in html, '模板里找不到样式表引用'
    html = html.replace(old_css, '<style>\n' + css.rstrip() + '\n</style>')

    # 内联脚本（防止脚本内容里出现结束标签把文档截断）
    old_js = '<script src="js/app.js"></script>'
    assert old_js in html, '模板里找不到脚本引用'
    safe_js = js.replace('</script', '<\\/script')
    html = html.replace(old_js, '<script>\n' + safe_js.rstrip() + '\n</script>')

    # 内联 manifest
    old_manifest = '<link rel="manifest" href="manifest.json">'
    assert old_manifest in html, '模板里找不到 manifest 引用'
    html = html.replace(old_manifest, '<link rel="manifest" href="' + build_manifest_data_uri() + '">')

    # 内联 favicon / 触摸图标
    html = re.sub(
        r'<link rel="icon"[^>]*>',
        lambda m: '<link rel="icon" type="image/png" href="'
        + png_data_uri(os.path.join(ROOT, 'assets', 'favicon.png'), colors=128) + '">',
        html, count=1)
    html = re.sub(
        r'<link rel="apple-touch-icon"[^>]*>',
        lambda m: '<link rel="apple-touch-icon" href="'
        + png_data_uri(os.path.join(ROOT, 'assets', 'apple-touch-icon.png'), size=180) + '">',
        html, count=1)

    with open(OUT, 'w', encoding='utf-8', newline='\n') as f:
        f.write(html)

    # 自检：不应再有指向本地文件的子资源（脚本里拼字符串的模板不算）
    markup = re.sub(r'<script[\s\S]*?</script>', '', html)
    leftovers = re.findall(r'(?:href|src)="(?!data:|https?:|#|javascript:)([^"]+)"', markup)
    size = os.path.getsize(OUT)
    print('index.html  %d 字节 (%.0f KB)' % (size, size / 1024))
    print('残留本地引用:', leftovers if leftovers else '无')
    return 0 if not leftovers else 1


if __name__ == '__main__':
    sys.exit(main())
