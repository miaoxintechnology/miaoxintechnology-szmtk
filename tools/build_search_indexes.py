#!/usr/bin/env python3
"""根据 data/library.json 和卷文件生成全库搜索索引。

用法：
    python tools/build_search_indexes.py
    python tools/build_search_indexes.py --out-dir some_tmp_dir   # 只写到临时目录检查
    python tools/build_search_indexes.py --dry-run                # 只计算，不写文件

生成的是 data/library.json -> files 中登记的索引文件：
    search_index.json      全库精简索引（含题干纯文本）
    search_meta.json       全库轻量浏览索引（不含题干纯文本，供全库首屏先显示）
    search_desc_rich.json  完整 Markdown 题干，行号与精简索引一致
    search_sol.json        解析纯文本检索内容
    search_sol_rich.json   完整 Markdown 解析
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import datetime
from pathlib import Path
from typing import Any


ROOT = Path(__file__).resolve().parents[1]
INDEX_KEYS = ("searchIndex", "searchDesc", "searchSol", "searchSolRich")
OPTIONAL_KEYS = ("searchMeta",)
MATH_RE = re.compile(r"\\\(.*?\\\)|\\\[.*?\\\]", re.S)
IMAGE_RE = re.compile(r"!\[[^\]]*\]\([^)]*\)")
HEADING_RE = re.compile(r"(?m)^\s{0,3}#{1,6}[ \t]+.*(?:\n|$)")
QUOTE_RE = re.compile(r"(?m)^\s{0,3}>.*(?:\n|$)")
LINK_RE = re.compile(r"\[([^\]]+)\]\([^)]*\)")
CODE_RE = re.compile(r"`([^`]*)`")
ESCAPE_RE = re.compile(r"\\([\\`*_{}\[\]()#+\-.!|>~$&<])")
PLACEHOLDER_RE = re.compile(r"\x00M(\d+)\x00")


def default_data_dir() -> Path:
    """优先使用同级内容仓库；旧的本地 data/ 存在时也兼容。"""
    local = ROOT / "data"
    if local.is_dir():
        return local
    sibling = ROOT.parent / (ROOT.name + "-content") / "data"
    if sibling.is_dir():
        return sibling
    return local


def rich_markdown_to_plain(markdown: str) -> str:
    """把题干/解析的 Markdown+LaTeX 转成用于搜索的纯文本。

    LaTeX 内容原样保留（只去掉 \\( \\) / \\[ \\] 分隔符），因此公式里的
    \\frac、\\{、\\[ 等仍可按原文搜索。标题、相关题引用块、图片、粗体等
    展示标记不进入纯文本检索字段。
    """
    source = markdown or ""
    formulas: list[str] = []

    def stash_formula(match: re.Match[str]) -> str:
        raw = match.group(0)
        formulas.append(raw[2:-2])
        return "\x00M" + str(len(formulas) - 1) + "\x00"

    text = MATH_RE.sub(stash_formula, source)
    text = IMAGE_RE.sub(" ", text)
    text = HEADING_RE.sub(" ", text)
    text = QUOTE_RE.sub(" ", text)
    text = LINK_RE.sub(r"\1", text)
    text = CODE_RE.sub(r"\1", text)
    text = text.replace("**", "").replace("__", "")
    text = ESCAPE_RE.sub(r"\1", text)
    text = PLACEHOLDER_RE.sub(lambda m: " " + formulas[int(m.group(1))] + " ", text)
    return re.sub(r"\s+", " ", text).strip()


def load_json(path: Path) -> Any:
    with path.open("r", encoding="utf-8-sig") as f:
        return json.load(f)


def save_json(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(path.name + ".tmp")
    with temp.open("w", encoding="utf-8", newline="\n") as f:
        json.dump(value, f, ensure_ascii=False, separators=(",", ":"))
    temp.replace(path)


def build_data_indexes(data_dir: Path) -> tuple[dict[str, Any], list[str]]:
    manifest_path = data_dir / "library.json"
    manifest = load_json(manifest_path)
    files = manifest.get("files") or {}
    missing = [key for key in INDEX_KEYS if not files.get(key)]
    if missing:
        raise ValueError("data/library.json 缺少 files 字段: " + ", ".join(missing))
    volumes = manifest.get("volumes")
    if not isinstance(volumes, list) or not volumes:
        raise ValueError("data/library.json 缺少 volumes 列表")

    ordered = []
    for position, volume in enumerate(volumes):
        if not isinstance(volume, dict) or not volume.get("id") or not volume.get("file"):
            raise ValueError(f"volumes[{position}] 缺少 id 或 file")
        ordered.append((float(volume.get("order", position)), position, volume))
    ordered.sort(key=lambda item: (item[0], item[1]))

    warnings: list[str] = []
    rows: list[list[Any]] = []
    desc_rich: list[str] = []
    sol_plain: list[str] = []
    sol_rich: list[str] = []
    vols: dict[str, str] = {}
    seen_ids: set[str] = set()
    seen_qids: set[str] = set()
    built = datetime.now().strftime("%Y-%m-%d %H:%M")

    for _, _, volume in ordered:
        vid = str(volume["id"])
        if vid in seen_ids:
            raise ValueError(f"library.json 中题库 id 重复: {vid}")
        seen_ids.add(vid)
        vols[vid] = str(volume.get("name") or vid)
        volume_path = data_dir / str(volume["file"]).replace("\\", "/")
        if not volume_path.is_file():
            raise FileNotFoundError(f"题库文件不存在: {volume_path}")
        data = load_json(volume_path)
        questions = data.get("questions")
        if not isinstance(questions, list):
            raise ValueError(f"{volume_path} 缺少 questions 数组")
        if volume.get("count") != len(questions):
            warnings.append(f"{vid} {vols[vid]} 的 count={volume.get('count')}，实际 {len(questions)} 题，请同步 library.json")
        for q in questions:
            qid = str(q.get("qid") or "")
            if qid:
                if qid in seen_qids:
                    warnings.append(f"qid 重复: {qid}")
                seen_qids.add(qid)
            desc = str(q.get("desc") or "")
            sol = str(q.get("sol") or "")
            rows.append([
                vid, q.get("y", ""), q.get("n"), q.get("d"), q.get("e"),
                1 if q.get("has") else 0,
                rich_markdown_to_plain(desc), q.get("cat") or "未分类", qid,
            ])
            desc_rich.append(desc)
            sol_plain.append(rich_markdown_to_plain(sol))
            sol_rich.append(sol)

    indexes = {
        "searchIndex": {"built": built, "count": len(rows), "vols": vols, "q": rows},
        "searchMeta": {"built": built, "count": len(rows), "vols": vols,
                       "q": [[r[0], r[1], r[2], r[3], r[4], r[5], r[7], r[8]] for r in rows]},
        "searchDesc": {"built": built, "q": desc_rich},
        "searchSol": {"q": sol_plain},
        "searchSolRich": {"built": built, "q": sol_rich},
    }
    return indexes, warnings


def main() -> int:
    parser = argparse.ArgumentParser(description="根据 library.json 重新生成全库搜索索引（含轻量 search_meta）")
    parser.add_argument("--data-dir", type=Path, default=default_data_dir(), help="默认: 本地 data/，否则使用同级 <项目名>-content/data/")
    parser.add_argument("--out-dir", type=Path, default=None, help="输出到指定目录，默认覆盖 data 中登记的索引")
    parser.add_argument("--dry-run", action="store_true", help="只计算数量，不写文件")
    args = parser.parse_args()
    data_dir = args.data_dir.resolve()
    manifest = load_json(data_dir / "library.json")
    files = manifest.get("files") or {}
    indexes, warnings = build_data_indexes(data_dir)

    for warning in warnings:
        print("WARN:", warning, file=sys.stderr)
    count = indexes["searchIndex"]["count"]
    print(f"题库数: {len(indexes['searchIndex']['vols'])}，题目数: {count}")
    if count != len(indexes["searchMeta"]["q"]) or count != len(indexes["searchDesc"]["q"]) or count != len(indexes["searchSol"]["q"]) or count != len(indexes["searchSolRich"]["q"]):
        raise RuntimeError("各索引的题目数量不一致，生成中止")
    if args.dry_run:
        print("dry-run：未写文件")
        return 0

    out_root = (args.out_dir.resolve() if args.out_dir else data_dir)
    output_keys = INDEX_KEYS + tuple(k for k in OPTIONAL_KEYS if files.get(k))
    if not files.get("searchMeta"):
        print("WARN: library.json 未登记 files.searchMeta，跳过 search_meta.json", file=sys.stderr)
    for key in output_keys:
        rel = str(files[key]).replace("\\", "/")
        if re.match(r"^(?:[a-z][a-z0-9+.-]*:)?//", rel, re.I) or rel.startswith("/"):
            raise ValueError(f"files.{key} 不是本地相对路径，无法写入: {rel}")
        target = (out_root / rel).resolve()
        if out_root not in target.parents and target != out_root:
            raise ValueError(f"files.{key} 指向输出目录之外: {rel}")
        save_json(target, indexes[key])
        print(f"写入 {target.relative_to(out_root)} ({target.stat().st_size:,} 字节)")
    print("完成")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
