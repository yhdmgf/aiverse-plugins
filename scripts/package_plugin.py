#!/usr/bin/env python3
"""把某个插件目录打成商店认的 zip。

用法：
    python3 scripts/package_plugin.py                    # 打包仓库根下全部插件
    python3 scripts/package_plugin.py aiverse.gateway    # 按目录名或插件 id 打一个

产物：.artifacts/<id>_<version>.zip，zip 根目录直接是 plugin.json，
资产文件名与上游商店规范一致（{id}_{version}.zip）。
"""

from __future__ import annotations

import json
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUTPUT = ROOT / ".artifacts"
SKIP_DIRS = {"node_modules", ".git", ".github", "__pycache__", ".artifacts", ".cache"}
SKIP_FILES = {".DS_Store", "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "README.md"}


def collect_files(plugin_dir: Path) -> list[Path]:
    files: list[Path] = []
    for path in sorted(plugin_dir.rglob("*")):
        if any(part in SKIP_DIRS for part in path.relative_to(plugin_dir).parts):
            continue
        if path.is_symlink():
            raise SystemExit(f"不支持符号链接: {path}")
        if path.is_file() and path.name not in SKIP_FILES:
            files.append(path)
    return files


def zip_plugin(plugin_dir: Path) -> Path:
    manifest = json.loads((plugin_dir / "plugin.json").read_text(encoding="utf-8"))
    target = OUTPUT / f"{manifest['id']}_{manifest['version']}.zip"
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.exists():
        target.unlink()

    files = collect_files(plugin_dir)
    if not files:
        raise SystemExit(f"{plugin_dir.name}: 没有可打包的文件")
    with zipfile.ZipFile(target, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for candidate in files:
            archive.write(candidate, candidate.relative_to(plugin_dir).as_posix())
    print(f"打包 {plugin_dir.name} -> {target.relative_to(ROOT)}（{len(files)} 个文件）")
    return target


def main(argv: list[str]) -> int:
    wanted = set(argv)
    plugins = []
    for plugin_dir in sorted(p for p in ROOT.iterdir() if p.is_dir() and not p.name.startswith(".")):
        manifest_file = plugin_dir / "plugin.json"
        if not manifest_file.is_file():
            continue
        manifest = json.loads(manifest_file.read_text(encoding="utf-8"))
        if wanted and plugin_dir.name not in wanted and manifest.get("id") not in wanted:
            continue
        plugins.append(plugin_dir)
    if not plugins:
        raise SystemExit("没有找到可打包的插件")
    for plugin_dir in plugins:
        zip_plugin(plugin_dir)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
