"""Fetch bounded public HTML and extract readable article text."""
import http.client
import ipaddress
import json
import re
import socket
from urllib.parse import quote, urljoin, urlsplit
from urllib.request import getproxies

from .contracts import article_url
from .tls import tls_context

MAX_HTML = 3_000_000
MAX_TEXT = 120_000
FAKE_IP_RANGE = ipaddress.ip_network("198.18.0.0/15")


def public_destination(host, ips, scheme):
    if not ips:
        return False
    if all(ipaddress.ip_address(ip).is_global for ip in ips):
        return True
    # Local proxy clients may supply RFC 2544 fake DNS addresses for public hostnames.
    # Only use this route when the host OS explicitly has a loopback proxy configured.
    proxy = getproxies().get(scheme, "")
    if urlsplit(proxy).hostname not in ("127.0.0.1", "::1", "localhost"):
        return False
    try:
        ipaddress.ip_address(host)
    except ValueError:
        return "." in host and not host.endswith((".local", ".localhost", ".internal", ".test")) and all(
            ipaddress.ip_address(ip) in FAKE_IP_RANGE for ip in ips)
    return False


def fetch_resource(url, accepted=("text/html", "application/xhtml+xml", "text/plain")):
    for _ in range(5):
        url = article_url(url)
        address = urlsplit(url)
        host = address.hostname.encode("idna").decode("ascii")
        port = address.port or (443 if address.scheme == "https" else 80)
        addresses = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
        ips = list(dict.fromkeys(item[4][0] for item in addresses))
        if not public_destination(host.rstrip("."), ips, address.scheme):
            raise ValueError("文章地址必须指向公开站点。")
        conn = (http.client.HTTPSConnection(host, port, timeout=16, context=tls_context()) if address.scheme == "https"
                else http.client.HTTPConnection(host, port, timeout=16))
        # Reuse the verified address set for the socket. HTTPS still verifies the original host.
        def connect(_address, timeout, source_address):
            for ip in ips:
                try:
                    return socket.create_connection((ip, port), timeout, source_address)
                except OSError as error:
                    last_error = error
            raise last_error
        conn._create_connection = connect
        try:
            path = quote(address.path or "/", safe="/%:@!$&'()*+,;=-._~")
            if address.query:
                path += "?" + quote(address.query, safe="=&%+/:?@!$'()*;,%-._~")
            conn.request("GET", path, headers={"User-Agent": "VidFlow/1.0", "Accept": ", ".join(accepted)})
            response = conn.getresponse()
            if response.status in (301, 302, 303, 307, 308) and response.getheader("Location"):
                url = urljoin(url, response.getheader("Location"))
                continue
            if response.status != 200:
                raise ValueError(f"文章站点返回 HTTP {response.status}。")
            mime = response.headers.get_content_type()
            if mime not in accepted:
                raise ValueError("链接返回的内容不是可读取的文章页面。")
            raw = response.read(MAX_HTML + 1)
            if len(raw) > MAX_HTML:
                raise ValueError("文章页面超过抓取大小限制。")
            encoding = response.headers.get_content_charset() or "utf-8"
            try:
                content = raw.decode(encoding, errors="replace")
            except LookupError:
                content = raw.decode("utf-8", errors="replace")
            return mime, content, url
        finally:
            conn.close()
    raise ValueError("文章链接重定向次数过多。")


def fetch_article(url, extract):
    url = article_url(url)
    parsed = urlsplit(url)
    host = parsed.hostname.lower().removeprefix('www.')
    match = re.fullmatch(r'/([A-Za-z0-9_]{1,15})/status/(\d+)/?', parsed.path)
    is_x_post = host in ('x.com', 'twitter.com', 'mobile.twitter.com') and bool(match)
    if is_x_post:
        username, status_id = match.groups()
        try:
            _, raw, _ = fetch_resource(f'https://api.fxtwitter.com/{username}/status/{status_id}', ('application/json',))
            payload = json.loads(raw)
            tweet = payload.get('tweet')
            if not isinstance(tweet, dict) or str(tweet.get('id')) != status_id:
                raise ValueError('没有读取到对应的 X 帖子。')
            article = tweet.get('article')
            if isinstance(article, dict):
                blocks = (article.get('content') or {}).get('blocks') or []
                text = '\n\n'.join(block['text'].strip() for block in blocks
                                   if isinstance(block, dict) and isinstance(block.get('text'), str) and block['text'].strip())
                if not text:
                    raise ValueError('没有读取到 X 长文正文，请检查文章是否公开或稍后重试。')
                title = article.get('title') or 'X 长文'
            else:
                text = tweet.get('text') or ''
                if 'x.com/i/article/' in text or 'twitter.com/i/article/' in text:
                    raise ValueError('没有读取到 X 长文正文，请检查文章是否公开或稍后重试。')
                title = 'X 帖子'
            author = tweet.get('author') or {}
            data = {'title': title, 'byline': author.get('name') or username, 'text': text}
        except (OSError, ValueError, TypeError, AttributeError, json.JSONDecodeError) as error:
            if isinstance(error, ValueError) and 'X 长文正文' in str(error):
                raise
            raise ValueError('无法读取 X 帖子正文，请确认帖子公开或稍后重试。') from error
    else:
        mime, content, url = fetch_resource(url)
        data = ({'title': host, 'byline': '', 'text': content} if mime == 'text/plain'
                else extract({'url': url, 'html': content}))
    text = data.get('text', '').strip()
    if 'log in or sign up for x' in text.lower():
        raise ValueError('读取到登录页面，没有获取到文章正文。')
    if not text or (not is_x_post and len(text) < 160):
        raise ValueError('没有读取到足够的文章正文。')
    if len(text) > MAX_TEXT:
        raise ValueError(f'文章正文超过 {MAX_TEXT} 字，请缩短后重试。')
    return {'url': url, 'title': (data.get('title') or host)[:180],
            'byline': (data.get('byline') or '')[:120], 'text': text}
