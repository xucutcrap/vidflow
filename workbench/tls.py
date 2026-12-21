"""Use the host CA bundle when macOS framework Python has no default roots."""
from pathlib import Path
import ssl
import sys


def tls_context():
    context = ssl.create_default_context()
    bundle = Path("/etc/ssl/cert.pem")
    if sys.platform == "darwin" and not context.get_ca_certs() and bundle.is_file():
        context.load_verify_locations(cafile=str(bundle))
    return context
