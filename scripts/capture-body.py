"""mitmproxy addon: save every streamGenerateContent request body for wire diffing.

Pair with scripts/probe-detect-markers.ts, which replays a captured
`systemInstruction` with one class of marker removed at a time.

    mitmdump -q -s scripts/capture-body.py --listen-port 8097
    HTTPS_PROXY=http://127.0.0.1:8097 NODE_EXTRA_CA_CERTS=~/.mitmproxy/mitmproxy-ca-cert.pem \
      pi --no-session -ns -np -p --model antigravity/gemini-3.8-flash "Reply with OK"
    node scripts/run-ts.mjs scripts/probe-detect-markers.ts /tmp/bodies

Bodies land in /tmp/bodies, one file per model, with the request headers kept and
`Authorization` left in place: the file is a local capture, so treat it as a secret.
"""

import json
import os

from mitmproxy import http

OUT = os.environ.get("BODY_OUT", "/tmp/bodies")
os.makedirs(OUT, exist_ok=True)


def request(flow: http.HTTPFlow) -> None:
    if "streamGenerateContent" not in flow.request.pretty_url:
        return
    body = flow.request.get_text()
    try:
        payload = json.loads(body)
    except json.JSONDecodeError:
        payload = {"__raw": body[:2000]}
    model = str(payload.get("model", "unknown")).replace("/", "_")
    path = os.path.join(OUT, f"{model}.json")
    index = 0
    while os.path.exists(path):
        index += 1
        path = os.path.join(OUT, f"{model}_{index}.json")
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(
            {"headers": dict(flow.request.headers), "payload": payload},
            handle,
            ensure_ascii=False,
            indent=1,
        )
