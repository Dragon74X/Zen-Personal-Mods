#!/usr/bin/env python3
import argparse
from pathlib import Path
import shutil
import subprocess
import tempfile

MODULE = "modules/zen/browsertoolbar/ZenBrowserToolbar.sys.mjs"
OLD = "  refresh() {\n    for (const tab of this.window.gBrowser.tabs) {\n"
GUARD = "      if (!tab.linkedPanel) {\n        continue;\n      }\n"

def patch_text(text):
    if OLD + GUARD in text:
        return text
    if text.count(OLD) != 1:
        raise SystemExit("refresh() not found once in " + MODULE + ": this Zen differs from 1.26b/1.27b; check the upstream patch by hand")
    return text.replace(OLD, OLD + GUARD)

def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--zen", type=Path, required=True, help="path to the zen executable")
    parser.add_argument("--output", type=Path, required=True, help="new folder for the patched copy")
    args = parser.parse_args()
    source = args.zen.resolve().parent
    if args.output.exists():
        raise SystemExit(f"{args.output} exists; pass a new folder")
    shutil.copytree(source, args.output)
    omni = (args.output / "browser" / "omni.ja").resolve()
    with tempfile.TemporaryDirectory() as tmp:
        unpacked = Path(tmp)
        subprocess.run(["unzip", "-q", str(omni), "-d", str(unpacked)], stderr=subprocess.DEVNULL)
        module = unpacked / MODULE
        if not module.is_file():
            raise SystemExit("unzip could not read " + MODULE + " from " + str(omni))
        module.write_text(patch_text(module.read_text()))
        omni.unlink()
        subprocess.run(["zip", "-qr9XD", str(omni), "."], cwd=unpacked, check=True)
    print(args.output / args.zen.name)

if __name__ == "__main__":
    main()
