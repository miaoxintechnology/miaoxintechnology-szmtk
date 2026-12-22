#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""数之谜题库离线版：本地静态服务器启动器。

用法：python serve.py
浏览器会自动打开 http://127.0.0.1:8123/，按 Ctrl+C 停止。
"""
import http.server
import os
import socketserver
import sys
import threading
import time
import webbrowser
from functools import partial

ROOT = os.path.dirname(os.path.abspath(__file__))
HOST = "127.0.0.1"
PORTS = range(8123, 8131)


class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        # 本地文件从不缓存，避免改了文件后浏览器仍用旧版本
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def open_browser(url):
    time.sleep(0.7)
    try:
        webbrowser.open(url)
    except Exception:
        pass


def main():
    httpd = None
    for port in PORTS:
        try:
            httpd = Server((HOST, port), partial(Handler, directory=ROOT))
            break
        except OSError:
            continue
    if httpd is None:
        print("端口 8123-8130 都被占用，无法启动本地服务器。")
        return 1

    url = "http://%s:%d/" % (HOST, httpd.server_port)
    print("=" * 56)
    print("数之谜题库离线版已启动：%s" % url)
    print("浏览器会自动打开；如未打开请手动访问上面的地址。")
    print("保持这个窗口开启，按 Ctrl+C 可停止。")
    print("=" * 56)
    if not os.environ.get("SZ_OFFLINE_NO_OPEN"):
        threading.Thread(target=open_browser, args=(url,), daemon=True).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n已停止。")
    finally:
        httpd.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
