#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
wb-probe.py — Probe a SeeleLink WebBridge server from the command line.

Usage:
  python3 wb-probe.py <ws-url> <token> <action> [json-args]

Examples:
  python3 wb-probe.py ws://10.18.69.156:9382 TOKEN android:devices
  python3 wb-probe.py ws://10.18.69.156:9382 TOKEN exec:adb '{"args":["devices","-l"]}'
  python3 wb-probe.py ws://10.18.69.156:9382 TOKEN webBridge:getConfig

Prints the JSON response to stdout. Exits nonzero on auth/response error.
"""
import asyncio, json, sys

async def main():
    if len(sys.argv) < 4:
        print("usage: wb-probe.py <ws-url> <token> <action> [json-args]", file=sys.stderr)
        sys.exit(2)
    url, token, action = sys.argv[1], sys.argv[2], sys.argv[3]
    data = json.loads(sys.argv[4]) if len(sys.argv) >= 5 else {}

    import websockets
    import websockets.exceptions

    async with websockets.connect(url, max_size=None, timeout=10) as ws:
        # 1) Authenticate
        await ws.send(json.dumps({"type": "auth", "token": token}))
        while True:
            msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=10))
            if msg.get("type") == "connected":
                print("[ok] authenticated clientId=%s" % msg.get("clientId"), file=sys.stderr)
                break
            if msg.get("type") == "error":
                print("[fail] auth error:", msg.get("error"), file=sys.stderr)
                sys.exit(1)

        # 2) Invoke
        rid = "probe-1"
        await ws.send(json.dumps({"type": "invoke", "id": rid, "action": action, "data": data}))
        while True:
            msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=60))
            if msg.get("type") == "response" and msg.get("id") == rid:
                print(json.dumps(msg.get("result"), ensure_ascii=False, indent=2))
                return

asyncio.get_event_loop().run_until_complete(main())