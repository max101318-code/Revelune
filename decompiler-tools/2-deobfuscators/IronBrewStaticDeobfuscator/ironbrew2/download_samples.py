import concurrent.futures
import json
import os
import urllib.request

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
SAMPLES_DIR = os.path.join(BASE_DIR, "samples")
API_URL = "https://api.github.com/repos/terrorlua/obfuscator-samples/contents/IronBrew2?ref=main"
LIMIT = 100


def fetch_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": "ironbrew2-analyzer"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def download_file(item):
    name = item["name"]
    url = item["download_url"]
    dest = os.path.join(SAMPLES_DIR, name)
    if os.path.exists(dest) and os.path.getsize(dest) > 0:
        return name, True, "exists"
    req = urllib.request.Request(url, headers={"User-Agent": "ironbrew2-analyzer"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = resp.read()
    with open(dest, "wb") as f:
        f.write(data)
    return name, True, f"{len(data)} bytes"


def main():
    os.makedirs(SAMPLES_DIR, exist_ok=True)
    items = fetch_json(API_URL)
    files = [x for x in items if x.get("type") == "file" and x.get("name", "").endswith(".lua")][:LIMIT]
    print(f"Found {len(files)} files to download")
    ok = 0
    failed = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool:
        futures = [pool.submit(download_file, item) for item in files]
        for fut in concurrent.futures.as_completed(futures):
            try:
                name, success, info = fut.result()
                if success:
                    ok += 1
            except Exception as exc:
                failed += 1
                print(f"Failed: {exc}")
    print(f"Done. Downloaded: {ok}, Failed: {failed}")


if __name__ == "__main__":
    main()
