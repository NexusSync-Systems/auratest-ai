"""Expose only the pilot's two Azure token audiences on a local Unix socket."""
import http.client
from http.server import BaseHTTPRequestHandler
import os
import socketserver
from urllib.parse import urlencode

AUDIENCES = {
    "/storage": "https://storage.azure.com/",
    "/monitor": "https://monitor.azure.com/",
}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        audience = AUDIENCES.get(self.path)
        if audience is None:
            self.send_error(404)
            return
        connection = http.client.HTTPConnection("169.254.169.254", timeout=4)
        try:
            query = urlencode({"api-version": "2018-02-01", "resource": audience})
            connection.request("GET", "/metadata/identity/oauth2/token?" + query,
                               headers={"Metadata": "true"})
            response = connection.getresponse()
            body = response.read(32769)
            if response.status != 200 or len(body) > 32768:
                self.send_error(502)
                return
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except OSError:
            self.close_connection = True
        finally:
            connection.close()


if __name__ == "__main__":
    path = "/run/nexussync-azure/identity.sock"
    if os.path.exists(path):
        os.unlink(path)
    with socketserver.UnixStreamServer(path, Handler) as server:
        os.chmod(path, 0o600)
        server.serve_forever()
