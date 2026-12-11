#!/usr/bin/env python3
"""生成导入测试文件：打包 zip（含照片）+ GBK 编码 csv。"""
import io
import os
import zipfile

from PIL import Image
import openpyxl

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'fixtures')
os.makedirs(OUT, exist_ok=True)


def jpeg(color, size=(640, 480)):
    buf = io.BytesIO()
    Image.new('RGB', size, color).save(buf, 'JPEG', quality=82)
    return buf.getvalue()


def make_zip():
    """records.xlsx 用 openpyxl 写（deflate + sharedStrings），照片两张。"""
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = '日记'
    ws.append(['日期', '星期', '时间', '分类', '图片', '内容'])
    ws.append(['2026-12-03', '星期四', '10:00', '日常',
               'photos/2026-12-03_10-00_1.jpg；photos/2026-12-03_10-00_2.jpg',
               '打包导入：这条带两张照片'])
    ws.append(['2026-12-04', '星期五', '19:40', '学习', '', '打包导入：无照片那条'])
    xbuf = io.BytesIO()
    wb.save(xbuf)

    path = os.path.join(OUT, 'bundle.zip')
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('records.xlsx', xbuf.getvalue())
        z.writestr('photos/2026-12-03_10-00_1.jpg', jpeg((120, 180, 160)))
        z.writestr('photos/2026-12-03_10-00_2.jpg', jpeg((210, 160, 190), (480, 640)))
        z.writestr('records.html', '<html><body>hi</body></html>')
    print('bundle.zip', os.path.getsize(path), 'bytes')


def make_gbk_csv():
    rows = [
        '日期,星期,时间,分类,图片,内容',
        '2026-12-05,星期六,07:20,运动,,GBK 编码的表格也要能读',
        '2026-12-05,星期六,22:15,日常,,第二行内容',
    ]
    path = os.path.join(OUT, 'gbk.csv')
    with open(path, 'wb') as f:
        f.write('\r\n'.join(rows).encode('gbk'))
    print('gbk.csv', os.path.getsize(path), 'bytes')


def make_native_xlsx():
    """模拟「用 Excel 打开过再另存」：日期/时间变成真日期序列号。"""
    from datetime import date, time

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.append(['日期', '星期', '时间', '分类', '图片', '内容'])
    ws.append([date(2026, 12, 6), '星期日', time(9, 5), '学习', '1 张', '重新保存过的日期列'])
    ws.append([date(2026, 12, 6), '星期日', time(23, 40), '日常', '', '深夜那条'])
    path = os.path.join(OUT, 'native-dates.xlsx')
    wb.save(path)
    print('native-dates.xlsx', os.path.getsize(path), 'bytes')


if __name__ == '__main__':
    make_zip()
    make_gbk_csv()
    make_native_xlsx()
