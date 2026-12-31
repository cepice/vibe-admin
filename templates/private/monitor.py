"""Denní kontrola jednoho webu. Výstup obsahuje jen číselné metriky."""
import datetime
import html.parser
import json
import os
import socket
import ssl
import subprocess
import tempfile
import urllib.parse
import urllib.request


class Links(html.parser.HTMLParser):
    def __init__(self, base):
        super().__init__()
        self.base = base
        self.links = set()

    def handle_starttag(self, tag, attrs):
        if tag != "a":
            return
        link = urllib.parse.urljoin(self.base, dict(attrs).get("href") or "")
        url = urllib.parse.urlsplit(link)
        if url.scheme == "https" and url.netloc == urllib.parse.urlsplit(self.base).netloc:
            self.links.add(url._replace(fragment="").geturl())


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def days(key):
    return (datetime.date.fromisoformat(os.environ[key]) - datetime.datetime.now(datetime.timezone.utc).date()).days


def measure():
    url = os.environ["SITE_URL"]
    host = urllib.parse.urlsplit(url).hostname
    data = dict(http=0, tls=-1, domain=days("DOMAIN_UNTIL"), token=days("TOKEN_UNTIL"), broken=-1, score=-1)
    opener = urllib.request.build_opener(NoRedirect)
    try:
        with socket.create_connection((host, 443), timeout=8) as sock:
            with ssl.create_default_context().wrap_socket(sock, server_hostname=host) as conn:
                end = ssl.cert_time_to_seconds(conn.getpeercert()["notAfter"])
                data["tls"] = int((end - datetime.datetime.now(datetime.timezone.utc).timestamp()) // 86400)
        with opener.open(url, timeout=10) as page:
            data["http"] = page.status
            parser = Links(url)
            parser.feed(page.read(1000000).decode("utf-8", "replace"))
        data["broken"] = 0
        for link in sorted(parser.links)[:20]:
            try:
                with opener.open(link, timeout=4):
                    pass
            except urllib.error.HTTPError as error:
                data["broken"] += int(error.code >= 400)
            except (OSError, ValueError):
                data["broken"] += 1
        with tempfile.TemporaryDirectory() as folder:
            path = folder + "/report.json"
            subprocess.run(["npx", "--yes", "lighthouse@13.9.1", url, "--quiet", "--output=json",
                            "--output-path=" + path, "--chrome-flags=--headless"], check=True,
                           timeout=120, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            with open(path, encoding="utf-8") as file:
                data["score"] = round(100 * json.load(file)["categories"]["performance"]["score"])
    except (OSError, ValueError, subprocess.SubprocessError, KeyError, TypeError):
        pass
    return data


if __name__ == "__main__":
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
        print("metrics=" + json.dumps(measure()), file=output)
